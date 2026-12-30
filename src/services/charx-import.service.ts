import { uuidv4 } from "../utils/uuid";
/**
 * Shared CHARX post-extraction processing.
 *
 * Single source of truth for applying everything a Lumiverse .charx archive
 * carries beyond card.json: the lumiverse_modules.json payload (expressions,
 * expression groups, alternate fields/avatars, world books, bundled regex
 * scripts), gallery uploads, inline asset-reference resolution, RisuAI module
 * regex + expression assets, multi-character expression grouping, and embedded
 * world-book auto-import.
 *
 * Every CHARX import path — single import, bulk import, URL import, and the
 * LumiHub installer — MUST funnel through `applyCharxModulesAndAssets` so they
 * cannot drift out of parity with the exporter (character-export.service.ts).
 * Mirror any new exported module field here, not in an individual handler.
 */
import * as svc from "./characters.service";
import * as images from "./images.service";
import * as gallerySvc from "./character-gallery.service";
import * as regexSvc from "./regex-scripts.service";
import * as exprSvc from "./expressions.service";
import * as wbSvc from "./world-books.service";
import * as cardSvc from "./character-card.service";
import { getCharacterWorldBookIds, setCharacterWorldBookIds } from "../utils/character-world-books";
import { LANDING_PERSPECTIVE_LAYERS_KEY } from "./characters.service";
import { mapWithConcurrency } from "../utils/concurrency";
import { validateImageMagicBytes } from "../utils/image-signature";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";
import {
  galleryReferenceFromArchivePath,
  remapGreetingBackgrounds,
} from "../utils/gallery-image-reference";

const GALLERY_UPLOAD_CONCURRENCY = 6;

// ─── RisuAI module regex import helper ────────────────────────────────────

function importRisuModuleRegexScripts(
  userId: string,
  characterId: string,
  module: cardSvc.RisuModule | null,
): number {
  if (!module?.regex?.length) return 0;
  const scripts = cardSvc.convertRisuRegexScripts(module.regex, characterId);
  let imported = 0;
  for (const script of scripts) {
    const result = regexSvc.createRegexScript(userId, script);
    if (typeof result !== "string") imported++;
  }
  return imported;
}

async function importRisuExpressionAssets(
  userId: string,
  characterId: string,
  assets: cardSvc.CharxExpressionAsset[],
): Promise<number> {
  if (!assets.length) return 0;
  const config = await exprSvc.importFromAssets(userId, characterId, assets);
  return Object.keys(config.mappings).length;
}

// ─── Auto-import embedded character book as world book ───────────────────

/**
 * Import a card's embedded CCSv3 `character_book` as a managed world book and
 * link it to the character. No-op if there are no entries, or if the character
 * already has world books linked (e.g. from lumiverse_modules.world_books — a
 * Lumiverse export carries the same lore in both places, so this guard prevents
 * a double import).
 */
export function autoImportEmbeddedWorldbook(userId: string, characterId: string): void {
  const character = svc.getCharacter(userId, characterId);
  if (!character) return;

  const charBook = character.extensions?.character_book;
  if (wbSvc.countImportedWorldBookEntries(charBook?.entries) === 0) return;

  // Skip if world books are already linked (e.g. from Lumiverse modules)
  const existingIds = getCharacterWorldBookIds(character.extensions);
  if (existingIds.length > 0) return;

  try {
    const { worldBook } = wbSvc.importCharacterBook(userId, characterId, character.name, charBook, {
      autoManagedByCharacter: true,
    });
    const nextExtensions = setCharacterWorldBookIds(
      { ...(character.extensions || {}) },
      [...existingIds, worldBook.id],
    );
    svc.updateCharacter(userId, characterId, { extensions: nextExtensions });
  } catch {
    // Non-critical — character is still imported without the world book
  }
}

export interface ApplyCharxOptions {
  /** Abort signal forwarded to world-book import (HTTP request cancellation). */
  signal?: AbortSignal;
  /** Emit IMPORT_GALLERY_PROGRESS events during gallery upload (single import UI). */
  emitGalleryProgress?: boolean;
  /**
   * Whether to import world books (both lumiverse_modules.world_books and the
   * embedded character_book). Defaults to true. The LumiHub installer passes
   * the user's opt-in here so "don't import the worldbook" is honored — and
   * because a Lumiverse export carries the same lore in both places, this single
   * flag must gate both sources.
   */
  importWorldBooks?: boolean;
  /** Selective updates preserve the primary avatar, regex and unselected text. */
  assetMode?: "merge" | "replace";
  updatedTextFields?: ReadonlySet<string>;
  updatedGreetingIndices?: ReadonlySet<number>;
}

/**
 * Apply all post-extraction CHARX side-content to an already-created character.
 * Returns the lumiverse_modules summary (counts of what was imported), if a
 * lumiverse_modules.json payload was present.
 */
export async function applyCharxModulesAndAssets(
  userId: string,
  character: any,
  charxResult: cardSvc.CharxResult,
  options: ApplyCharxOptions = {},
): Promise<{ lumiverseModulesSummary?: Record<string, any> }> {
  const { avatarFile, risuModule, expressionAssets, lumiverseModules, assetFiles, expressionGroupAnalysis } = charxResult;
  const importWorldBooks = options.importWorldBooks !== false;
  const selective = options.assetMode !== undefined;
  const merge = options.assetMode === "merge";
  // Attach new assets on the connection that wrote the card, avatar, and
  // gallery rows. Selective edits can remove existing image references and
  // use the worker for that cleanup.
  const updateCharacter = selective ? svc.updateCharacterAsync : svc.updateCharacter;

  if (avatarFile && !selective) {
    const image = await images.uploadImage(userId, avatarFile);
    svc.setCharacterImage(userId, character.id, image.id);
    svc.setCharacterAvatar(userId, character.id, image.filename);
  }

  // Track archive-path → image-id for resolving inline asset references, and
  // which paths the modules already consumed so the rest fall through to gallery.
  const assetImageMap = new Map<string, string>();
  const consumedPaths = new Set<string>();
  let lumiverseModulesSummary: Record<string, any> | undefined;

  if (lumiverseModules) {
    const extensions: Record<string, any> = { ...(character.extensions || {}) };

    // Expressions
    if (lumiverseModules.expressions?.mappings) {
      const exprMappings: Record<string, string> = merge ? { ...extensions.expressions?.mappings } : {};
      for (const [label, archivePath] of Object.entries(lumiverseModules.expressions.mappings)) {
        if (merge && exprMappings[label]) {
          consumedPaths.add(archivePath);
          assetImageMap.set(archivePath, exprMappings[label]);
          continue;
        }
        const assetFile = assetFiles.get(archivePath);
        if (assetFile) {
          const img = await images.uploadImage(userId, assetFile);
          exprMappings[label] = img.id;
          consumedPaths.add(archivePath);
          assetImageMap.set(archivePath, img.id);
        }
      }
      if (Object.keys(exprMappings).length > 0) {
        extensions.expressions = {
          enabled: merge && extensions.expressions ? extensions.expressions.enabled : lumiverseModules.expressions.enabled,
          useAsAvatar: exprSvc.getExpressionConfig(userId, character.id)?.useAsAvatar ?? false,
          defaultExpression: merge && extensions.expressions ? extensions.expressions.defaultExpression : lumiverseModules.expressions.defaultExpression,
          mappings: exprMappings,
        };
      }
    }

    // Expression groups (multi-character)
    if (lumiverseModules.expression_groups?.groups) {
      const expressionGroups: Record<string, Record<string, string>> = merge ? { ...extensions.expression_groups } : {};
      for (const [groupName, labelMap] of Object.entries(lumiverseModules.expression_groups.groups)) {
        const groupMappings: Record<string, string> = merge ? { ...expressionGroups[groupName] } : {};
        for (const [label, archivePath] of Object.entries(labelMap)) {
          if (merge && groupMappings[label]) {
            consumedPaths.add(archivePath);
            assetImageMap.set(archivePath, groupMappings[label]);
            continue;
          }
          const assetFile = assetFiles.get(archivePath);
          if (assetFile) {
            const img = await images.uploadImage(userId, assetFile);
            groupMappings[label] = img.id;
            consumedPaths.add(archivePath);
            assetImageMap.set(archivePath, img.id);
          }
        }
        if (Object.keys(groupMappings).length > 0) {
          expressionGroups[groupName] = groupMappings;
        }
      }
      if (Object.keys(expressionGroups).length > 0) {
        extensions.expression_groups = expressionGroups;
      }
    }

    // Alternate fields. The card's own extensions may already carry converted
    // SillyTavern alternates from parseCardJson, so merge rather than replace;
    // module entries win on a key collision.
    if (lumiverseModules.alternate_fields) {
      if (!merge) {
        const cardAlternates = extensions.alternate_fields;
        extensions.alternate_fields = {
          ...(cardAlternates && typeof cardAlternates === "object" && !Array.isArray(cardAlternates)
            ? cardAlternates
            : {}),
          ...lumiverseModules.alternate_fields,
        };
      } else {
        const alternateFields = { ...extensions.alternate_fields };
        for (const [field, variants] of Object.entries(lumiverseModules.alternate_fields)) {
          if (!Array.isArray(variants)) continue;
          const kept = Array.isArray(alternateFields[field]) ? [...alternateFields[field]] : [];
          const seen = new Set(kept.map((v: any) => String(v?.content ?? "").trim()));
          const ids = new Set(kept.map((v: any) => v?.id));
          for (const variant of variants) {
            const key = String(variant?.content ?? "").trim();
            if (variant && !seen.has(key)) {
              const id = variant.id && !ids.has(variant.id) ? variant.id : uuidv4();
              kept.push({ ...variant, id });
              seen.add(key);
              ids.add(id);
            }
          }
          alternateFields[field] = kept;
        }
        extensions.alternate_fields = alternateFields;
      }
    }

    // Alternate avatars
    const altAvatars: Array<{ id: string; image_id: string; label: string }> = merge && Array.isArray(extensions.alternate_avatars) ? [...extensions.alternate_avatars] : [];
    if (Array.isArray(lumiverseModules.alternate_avatars)) {
      for (const [position, av] of lumiverseModules.alternate_avatars.entries()) {
        const stableId = cardSvc.stableCharxAlternateAvatarId(av.id, position);
        const kept = merge ? altAvatars.find((item) => item.id === stableId || (av.label && item.label === av.label)) : undefined;
        if (kept) {
          consumedPaths.add(av.path);
          assetImageMap.set(av.path, kept.image_id);
          continue;
        }
        const assetFile = assetFiles.get(av.path);
        if (assetFile) {
          const img = await images.uploadImage(userId, assetFile);
          altAvatars.push({
            id: cardSvc.stableCharxAlternateAvatarId(av.id, position),
            image_id: img.id,
            label: av.label,
          });
          consumedPaths.add(av.path);
          assetImageMap.set(av.path, img.id);
        }
      }
      if (altAvatars.length > 0) {
        extensions.alternate_avatars = altAvatars;
      }
    }

    if (!selective && lumiverseModules.avatar_bindings && typeof lumiverseModules.avatar_bindings === "object") {
      extensions.avatar_bindings = lumiverseModules.avatar_bindings;
    }

    // Landing perspective layers (ordered back → front)
    const landingLayers: Array<{ id: string; image_id: string; label?: string; intensity: number }> = [];
    if (Array.isArray(lumiverseModules.landing_perspective_layers)) {
      for (const layer of lumiverseModules.landing_perspective_layers) {
        if (!layer || typeof layer !== "object") continue;
        const path = typeof layer.path === "string" ? layer.path : null;
        if (!path) continue;
        const kept = merge && Array.isArray(extensions[LANDING_PERSPECTIVE_LAYERS_KEY])
          ? extensions[LANDING_PERSPECTIVE_LAYERS_KEY].find((item: any) => item.id === layer.id)
          : undefined;
        if (kept) {
          consumedPaths.add(path);
          assetImageMap.set(path, kept.image_id);
          landingLayers.push(kept);
          continue;
        }
        const assetFile = assetFiles.get(path);
        if (!assetFile) continue;
        const ownership = { owner_character_id: character.id };
        const isWebp = assetFile.type === "image/webp"
          && validateImageMagicBytes(await assetFile.slice(0, 12).bytes(), "image/webp");
        const img = isWebp
          ? await images.uploadImage(userId, assetFile, ownership)
          : await images.uploadOptimizedWebpImage(userId, assetFile, ownership);
        landingLayers.push({
          id: typeof layer.id === "string" && layer.id ? layer.id : uuidv4(),
          image_id: img.id,
          ...(typeof layer.label === "string" && layer.label ? { label: layer.label } : {}),
          intensity: typeof layer.intensity === "number" && Number.isFinite(layer.intensity)
            ? Math.max(0, Math.min(1.5, Math.round(layer.intensity * 100) / 100))
            : 0.6,
        });
        consumedPaths.add(path);
        assetImageMap.set(path, img.id);
        if (landingLayers.length >= 5) break;
      }
      if (landingLayers.length > 0) {
        extensions[LANDING_PERSPECTIVE_LAYERS_KEY] = merge && Array.isArray(extensions[LANDING_PERSPECTIVE_LAYERS_KEY])
          ? [...extensions[LANDING_PERSPECTIVE_LAYERS_KEY], ...landingLayers.filter((layer) => !extensions[LANDING_PERSPECTIVE_LAYERS_KEY].some((item: any) => item.id === layer.id))].slice(0, 5)
          : landingLayers;
      }
    }

    // World books
    let importedWorldBookCount = 0;
    if (importWorldBooks && Array.isArray(lumiverseModules.world_books) && lumiverseModules.world_books.length > 0) {
      const importedBookIds: string[] = [];
      for (const bookData of lumiverseModules.world_books) {
        try {
          const result = wbSvc.importLumiverseWorldBook(userId, character.id, bookData, { signal: options.signal });
          importedBookIds.push(result.worldBook.id);
        } catch { /* skip individual failures */ }
      }
      if (importedBookIds.length > 0) {
        const currentIds = getCharacterWorldBookIds(extensions);
        Object.assign(extensions, setCharacterWorldBookIds(extensions, [...currentIds, ...importedBookIds]));
        importedWorldBookCount = importedBookIds.length;
      }
    }

    await updateCharacter(userId, character.id, { extensions });

    // Bundled regex scripts — rebound to the new character on import
    let regexScriptCount = 0;
    if (!selective && lumiverseModules.regex_scripts?.length) {
      regexScriptCount = regexSvc.importCharacterBoundRegexScripts(
        userId,
        character.id,
        { lumiverse_modules: { regex_scripts: lumiverseModules.regex_scripts } },
        { bundleSource: "charx_bundle" },
      );
    }

    lumiverseModulesSummary = {
      has_expressions: !!extensions.expressions,
      has_alternate_fields: !!lumiverseModules.alternate_fields,
      has_alternate_avatars: altAvatars.length > 0,
      has_landing_perspective_layers: landingLayers.length > 0,
      landing_perspective_layer_count: landingLayers.length,
      has_world_books: importedWorldBookCount > 0,
      world_book_count: importedWorldBookCount,
      expression_count: Object.keys(extensions.expressions?.mappings || {}).length,
      regex_script_count: regexScriptCount,
      alternate_field_counts: lumiverseModules.alternate_fields
        ? Object.fromEntries(
            Object.entries(lumiverseModules.alternate_fields).map(
              ([k, v]) => [k, Array.isArray(v) ? v.length : 0],
            ),
          )
        : undefined,
    };
  }

  // Upload remaining (unconsumed) asset images to the gallery, tracking
  // archive path → image ID for inline asset resolution.
  const existingGallery = merge ? gallerySvc.listGallery(userId, character.id, { registerReferences: false }) : [];
  const remainingGalleryEntries: Array<{ path: string; file: File }> = [];
  for (const [path, assetFile] of assetFiles) {
    if (consumedPaths.has(path)) continue;
    if (avatarFile && assetFile.name === avatarFile.name) continue;
    if (/^assets\/(icon|other)\//i.test(path)) {
      const reference = galleryReferenceFromArchivePath(path);
      const kept = existingGallery.find((item) => reference && item.reference === reference);
      if (kept) { assetImageMap.set(path, kept.image_id); continue; }
      remainingGalleryEntries.push({ path, file: assetFile });
    }
  }
  const galleryTotal = remainingGalleryEntries.length;
  // Progress is reported by completion count — workers finish out of order
  // but the current/total ratio remains meaningful for UI feedback.
  let galleryCompleted = 0;
  await mapWithConcurrency(remainingGalleryEntries, GALLERY_UPLOAD_CONCURRENCY, async ({ path, file: gf }) => {
    try {
      const img = await images.uploadImage(userId, gf);
      gallerySvc.addToGallery(userId, character.id, img.id, undefined, { registerReference: false });
      assetImageMap.set(path, img.id);
    } catch { /* skip individual failures */ }
    galleryCompleted++;
    if (options.emitGalleryProgress && galleryTotal > 3) {
      eventBus.emit(
        EventType.IMPORT_GALLERY_PROGRESS,
        { characterId: character.id, current: galleryCompleted, total: galleryTotal, filename: gf.name },
        userId,
      );
    }
  });

  // Resolve inline asset references (embeded://, relative filenames, Risu
  // <img="...">) in character text fields, and store the Risu asset name →
  // image ID map for display-time resolution of AI-generated <img="..."> tags.
  const risuAssetMap: Record<string, string> = selective ? { ...character.extensions?.risu_asset_map } : {};
  if (assetImageMap.size > 0) {
    const fields: Record<string, string | string[]> = {};
    for (const field of ["first_mes", "description", "personality", "scenario", "mes_example", "system_prompt", "post_history_instructions", "creator_notes"] as const) {
      if (!options.updatedTextFields || options.updatedTextFields.has(field)) fields[field] = character[field] ?? "";
    }
    if (!options.updatedTextFields || options.updatedTextFields.has("alternate_greetings")) {
      fields.alternate_greetings = character.alternate_greetings ?? [];
    }
    const resolvedFields = cardSvc.resolveInlineAssetReferences(fields, assetImageMap);
    if (Array.isArray(resolvedFields.alternate_greetings) && options.updatedGreetingIndices) {
      resolvedFields.alternate_greetings = resolvedFields.alternate_greetings.map((g, index) =>
        options.updatedGreetingIndices!.has(index) ? g : character.alternate_greetings[index]);
    }
    if (Object.keys(resolvedFields).length > 0) {
      await updateCharacter(userId, character.id, resolvedFields);
    }

    const portableToLocal = new Map<string, string>();
    for (const [archivePath, imageId] of assetImageMap) {
      const galleryReference = galleryReferenceFromArchivePath(archivePath);
      const key = galleryReference ?? cardSvc.fileStem(archivePath);
      if ((selective && !merge) || !risuAssetMap[key]) risuAssetMap[key] = imageId;
      if (galleryReference) portableToLocal.set(galleryReference, imageId);
    }
    if (Object.keys(risuAssetMap).length > 0) {
      const char = svc.getCharacter(userId, character.id);
      if (char) {
        const extensions: Record<string, any> = {
          ...(char.extensions || {}),
          risu_asset_map: risuAssetMap,
        };
        const greetingBackgrounds = remapGreetingBackgrounds(
          extensions.greeting_backgrounds,
          portableToLocal,
        );
        if (greetingBackgrounds !== extensions.greeting_backgrounds) {
          extensions.greeting_backgrounds = greetingBackgrounds;
        }
        await updateCharacter(userId, character.id, {
          extensions,
        });
      }
    }
  }

  if (!selective) importRisuModuleRegexScripts(userId, character.id, risuModule);

  // Multi-character expression handling: when expression assets span multiple
  // characters (detected by prefix grouping), store structured expression_groups
  // instead of a flat expression mapping. Skip if Lumiverse modules already
  // imported expression_groups.
  const charForExprCheck = svc.getCharacter(userId, character.id);
  const hasLumiverseGroups = selective
    ? !!lumiverseModules?.expression_groups
    : !!charForExprCheck?.extensions?.expression_groups;
  if (!hasLumiverseGroups && expressionGroupAnalysis?.isMultiCharacter && Object.keys(risuAssetMap).length > 0) {
    const expressionGroups: Record<string, Record<string, string>> = merge ? { ...charForExprCheck?.extensions?.expression_groups } : {};
    for (const [groupName, labelMap] of Object.entries(expressionGroupAnalysis.groups)) {
      const groupMappings: Record<string, string> = merge ? { ...expressionGroups[groupName] } : {};
      for (const [cleanLabel, originalLabel] of Object.entries(labelMap)) {
        // risuAssetMap is keyed by stem (no extension); originalLabel may carry the
        // archive's extension, so fall back to stem.
        const imageId = risuAssetMap[originalLabel]
          ?? risuAssetMap[cardSvc.fileStem(originalLabel)];
        if (imageId && (!merge || !groupMappings[cleanLabel])) {
          groupMappings[cleanLabel] = imageId;
        }
      }
      if (Object.keys(groupMappings).length > 0) {
        expressionGroups[groupName] = groupMappings;
      }
    }

    if (charForExprCheck && Object.keys(expressionGroups).length > 0) {
      await updateCharacter(userId, character.id, {
        extensions: { ...charForExprCheck.extensions, expression_groups: expressionGroups },
      });
    }
  } else if (!selective || (!lumiverseModules?.expressions && !lumiverseModules?.expression_groups)) {
    const keptMappings = charForExprCheck?.extensions?.expressions?.mappings ?? {};
    const assets = merge ? expressionAssets.filter((asset) => !keptMappings[asset.label]) : expressionAssets;
    if (selective && !merge && assets.length) {
      await updateCharacter(userId, character.id, { extensions: {
        ...charForExprCheck?.extensions,
        expressions: { ...charForExprCheck?.extensions?.expressions, mappings: {} },
      } });
    }
    await importRisuExpressionAssets(userId, character.id, assets);
  }

  if (importWorldBooks) {
    autoImportEmbeddedWorldbook(userId, character.id);
  }

  return { lumiverseModulesSummary };
}

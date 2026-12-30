import { Hono } from "hono";
import { applyMessagePresetContext, getMessagePresetContext } from "../services/message-preset-context.service";
import { evaluate, buildEnv, resolveGroupCharacterNames, registry, initMacros, withPromptBlockContext } from "../macros";
import { getEffectiveCharacterName, makeAssistantCharacter } from "../types/character";
import { isTemporaryChatMetadata } from "../types/chat";
import type { Chat } from "../types/chat";
import type { MacroEnv } from "../macros";
import type { PromptBlock, PromptVariableValue } from "../types/preset";
import type { Preset } from "../types/preset";
import * as chatsSvc from "../services/chats.service";
import * as charactersSvc from "../services/characters.service";
import * as personasSvc from "../services/personas.service";
import { resolvePersonaForChatMacros } from "../services/persona-addon-states";
import * as connectionsSvc from "../services/connections.service";
import * as embeddingsSvc from "../services/embeddings.service";
import * as presetsSvc from "../services/presets.service";
import {
  OwnedMacroResultError,
  PresetPromptOwnerError,
  resolvePresetSourceOwner,
} from "../spindle/macro-interceptor";
import type { EvaluateOptions } from "../macros/MacroEvaluator";
import { uuidv4 } from "../utils/uuid";
import {
  assemblePrompt,
  normalizePromptBlockText,
  resolvePromptBlockPlacements,
  populateLumiaLoomContext,
  populateMemoryMacroContext,
  resolvePromptVariables,
  resolveStoredPromptVariableValues,
} from "../services/prompt-assembly.service";

// Ensure macros are initialized
initMacros();

const app = new Hono();

/**
 * POST /resolve
 * Resolve macro template text using the provided context.
 */
app.post("/resolve", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{
    template: string;
    preset_id?: string;
    chat_id?: string;
    character_id?: string;
    persona_id?: string;
    connection_id?: string;
    user_input?: string;
    dynamic_macros?: Record<string, string>;
    prompt_blocks?: PromptBlock[];
    /** The prompt block whose content is being previewed. */
    prompt_block_id?: string;
    prompt_variables?: Record<string, Record<string, PromptVariableValue>>;
    // When true, leading/trailing whitespace is stripped from the resolved
    // text. This mirrors the per-block trim the assembly applies to a prompt
    // block (see prompt-assembly.service.ts), so a block-editor preview
    // matches what a dry run produces. Off by default — callers that resolve
    // free-form text (e.g. the chat input "resolve macros" action) must keep
    // the user's exact whitespace.
    trim?: boolean;
  }>();

  if (!body.template && !body.preset_id) {
    return c.json({ text: "", diagnostics: [] });
  }

  // Build environment from context IDs
  const env = await buildEnvFromIds(userId, body);
  seedPromptVariablesForPreview(env, body);

  try {
    const ownedOptions = await prepareOwnedPreview(userId, env, body);
    if (!body.template && !ownedOptions) {
      return c.json({ text: "", diagnostics: [] });
    }
    const result = await evaluateWithPromptBlockContext(
      body.template ?? "",
      env,
      body,
      ownedOptions,
    );
    let text = result.text;
    if (body.trim) {
      text = ownedOptions ? (text.trim() ? text : "") : normalizePromptBlockText(text);
    }
    return c.json({
      text,
      diagnostics: result.diagnostics,
      touched_vars: Array.from(result.touchedVars),
      cacheable: result.cacheable,
    });
  } catch (err) {
    if (err instanceof PresetPromptOwnerError) {
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof OwnedMacroResultError) {
      return c.json({ error: err.message }, 500);
    }
    throw err;
  }
});

/**
 * POST /resolve-batch
 * Resolve multiple macro templates in a single call with a shared environment.
 * Accepts { templates: Record<string, string>, ...context }.
 * Returns { resolved: Record<string, string> }.
 */
app.post("/resolve-batch", async (c) => {
  const userId = c.get("userId");
  const body = await c.req.json<{
    templates: Record<string, string>;
    preset_id?: string;
    message_id?: string;
    swipe_index?: number;
    use_message_preset?: boolean;
    chat_id?: string;
    character_id?: string;
    persona_id?: string;
    connection_id?: string;
    user_input?: string;
    dynamic_macros?: Record<string, string>;
    prompt_blocks?: PromptBlock[];
    /** Block id for each template key when batch-previewing prompt blocks. */
    prompt_block_ids?: Record<string, string>;
    prompt_variables?: Record<string, Record<string, PromptVariableValue>>;
  }>();

  if (!body.templates || typeof body.templates !== "object") {
    return c.json({ resolved: {} });
  }

  const entries = Object.entries(body.templates);
  if (entries.length === 0) {
    return c.json({ resolved: {} });
  }

  // Cap at 100 templates per request
  if (entries.length > 100) {
    return c.json({ error: "Too many templates (max 100)" }, 400);
  }

  // Build environment once and reuse for all templates
  const env = await buildEnvFromIds(userId, body);
  seedPromptVariablesForPreview(env, body);
  if (body.use_message_preset === true) {
    if (body.preset_id !== undefined) {
      return c.json({ error: "preset_id cannot be combined with use_message_preset" }, 400);
    }
    if (typeof body.chat_id !== "string" || typeof body.message_id !== "string") {
      return c.json({ error: "chat_id and message_id are required for a message preset" }, 400);
    }
    const context = getMessagePresetContext(userId, body.chat_id, body.message_id, body.swipe_index);
    if (!context || !applyMessagePresetContext(env, userId, context)) return c.json({ error: "Message preset context is no longer available" }, 404);
  }

  try {
    const ownedOptions = await prepareOwnedPreview(userId, env, body);

    const resolved: Record<string, string> = {};
    const touchedVars: Record<string, string[]> = {};
    const cacheable: Record<string, boolean> = {};

    for (const [key, template] of entries) {
      if (!template && !ownedOptions) {
        resolved[key] = "";
        touchedVars[key] = [];
        cacheable[key] = true;
        continue;
      }
      const result = await evaluateWithPromptBlockContext(
        template ?? "",
        env,
        {
          prompt_blocks: body.prompt_blocks,
          prompt_block_id: body.prompt_block_ids?.[key],
          prompt_variables: body.prompt_variables,
        },
        ownedOptions,
      );
      resolved[key] = result.text;
      touchedVars[key] = Array.from(result.touchedVars);
      cacheable[key] = result.cacheable;
    }

    return c.json({ resolved, touched_vars: touchedVars, cacheable });
  } catch (err) {
    if (err instanceof PresetPromptOwnerError) {
      return c.json({ error: err.message }, 400);
    }
    if (err instanceof OwnedMacroResultError) {
      return c.json({ error: err.message }, 500);
    }
    throw err;
  }
});

/**
 * GET /
 * Return the full macro catalog grouped by category.
 */
app.get("/", (c) => {
  const categories = registry.getCategories().map((cat) => ({
    category: cat.category,
    macros: cat.macros.map((m) => ({
      name: m.name,
      syntax: formatSyntax(m),
      description: m.description,
      args: m.args?.map((a) => ({ name: a.name, optional: a.optional ?? false })),
      returns: m.returns || m.returnType,
      category: m.category,
    })),
  }));

  return c.json({ categories });
});

function formatSyntax(m: { name: string; args?: { name: string; optional?: boolean }[] }): string {
  let syntax = `{{${m.name}`;
  if (m.args?.length) {
    for (const arg of m.args) {
      syntax += `::${arg.optional ? `[${arg.name}]` : arg.name}`;
    }
  }
  syntax += "}}";
  return syntax;
}

async function buildEnvFromIds(userId: string, body: {
  chat_id?: string;
  character_id?: string;
  persona_id?: string;
  connection_id?: string;
  user_input?: string;
  dynamic_macros?: Record<string, string>;
}): Promise<MacroEnv> {
  // Try to load from chat context first
  if (body.chat_id) {
    const chat = await chatsSvc.getChatAsync(userId, body.chat_id);
    if (chat) {
      const messages = chatsSvc.getMessages(userId, body.chat_id);
      const isGroup = !!chat.metadata?.group;
      const groupCharacterIds =
        isGroup && Array.isArray(chat.metadata?.character_ids)
          ? (chat.metadata.character_ids as string[])
          : [];
      const targetCharacterId =
        isGroup &&
        typeof body.character_id === "string" &&
        groupCharacterIds.includes(body.character_id)
          ? body.character_id
          : undefined;
      const defaultCharacter = chat.character_id
        ? (await charactersSvc.getCharacterAsync(userId, chat.character_id))
        : makeAssistantCharacter();
      const focusedCharacter = targetCharacterId
        ? (await charactersSvc.getCharacterAsync(userId, targetCharacterId)) ?? defaultCharacter
        : defaultCharacter;
      const character = focusedCharacter;
      if (character) {
        const persona = isTemporaryChatMetadata(chat.metadata)
          ? null
          : resolvePersonaForChatMacros(
              userId,
              (await personasSvc.resolvePersonaOrDefaultAsync(userId, body.persona_id)),
              chat.metadata,
            );

        const connection = connectionsSvc.resolveConnection(userId, body.connection_id);

        const groupCharacterNames = resolveGroupCharacterNames(chat, (cid) => {
          const c = charactersSvc.getCharacter(userId, cid);
          return c ? getEffectiveCharacterName(c) : undefined;
        });
        const env = buildEnv({
          userId,
          character,
          focusedCharacter,
          persona,
          chat,
          messages,
          generationType: "normal",
          connection,
          dynamicMacros: body.dynamic_macros,
          userInput: body.user_input,
          groupCharacterNames,
          targetCharacterId,
          targetCharacterName: isGroup ? getEffectiveCharacterName(character) : undefined,
        });
        populateLumiaLoomContext(env, userId, chat);
        await populateMemoryMacroContext({
          userId,
          chat,
          character,
          messages,
          macroEnv: env,
          chatMemorySettings: embeddingsSvc.loadChatMemorySettings(userId),
        });
        return env;
      }
    }
  }

  // Try character-only context
  if (body.character_id) {
    const character = await charactersSvc.getCharacterAsync(userId, body.character_id);
    if (character) {
      // No chat context here, so there are no per-chat add-on bindings to apply.
      const persona = resolvePersonaForChatMacros(
        userId,
        (await personasSvc.resolvePersonaOrDefaultAsync(userId, body.persona_id)),
        null,
      );

      const connection = connectionsSvc.resolveConnection(userId, body.connection_id);

      const chat: Chat = {
        id: "",
        character_id: character.id,
        name: "",
        metadata: {},
        created_at: 0,
        updated_at: 0,
      };
      const env = buildEnv({
        userId,
        character,
        persona,
        chat,
        messages: [],
        generationType: "normal",
        connection,
        dynamicMacros: body.dynamic_macros,
        userInput: body.user_input,
      });
      populateLumiaLoomContext(env, userId, chat);
      return env;
    }
  }

  const persona = resolvePersonaForChatMacros(
    userId,
    (await personasSvc.resolvePersonaOrDefaultAsync(userId, body.persona_id)),
    null,
  );
  const connection = connectionsSvc.resolveConnection(userId, body.connection_id);
  const chat: Chat = {
    id: "",
    character_id: null,
    name: "",
    metadata: {},
    created_at: 0,
    updated_at: 0,
  };
  return buildEnv({
    userId,
    character: makeAssistantCharacter(),
    persona,
    chat,
    messages: [],
    generationType: "normal",
    connection,
    dynamicMacros: body.dynamic_macros,
    userInput: body.user_input,
  });
}

function seedPromptVariablesForPreview(env: MacroEnv, body: {
  prompt_blocks?: PromptBlock[];
  prompt_variables?: Record<string, Record<string, PromptVariableValue>>;
}): void {
  if (!Array.isArray(body.prompt_blocks) || body.prompt_blocks.length === 0) return;
  const preset = {
    id: "preview",
    name: "Preview",
    provider: "preview",
    engine: "preview",
    parameters: {},
    prompt_order: body.prompt_blocks,
    prompts: {},
    metadata: { promptVariables: body.prompt_variables ?? {} },
    created_at: 0,
    updated_at: 0,
  } satisfies Preset;
  resolvePromptVariables(env, body.prompt_blocks, preset);
}

async function prepareOwnedPreview(
  userId: string,
  env: MacroEnv,
  body: {
    preset_id?: string; connection_id?: string; persona_id?: string;
    prompt_blocks?: PromptBlock[];
    prompt_variables?: Record<string, Record<string, PromptVariableValue>>;
  },
): Promise<EvaluateOptions | undefined> {
  const presetId = body.preset_id;
  if (presetId === undefined) return;
  if (typeof presetId !== "string" || !presetId) {
    throw new PresetPromptOwnerError("Invalid preset_id");
  }
  const preset = await presetsSvc.getPresetAsync(userId, presetId);
  if (!preset) throw new PresetPromptOwnerError("Preset is no longer available");
  const owner = resolvePresetSourceOwner(preset, userId);
  if (!owner) return;

  env.commit = false;
  env.extra.userId = userId;
  env.extra.presetId = preset.id;
  const previewPreset = {
    ...preset,
    prompt_order: Array.isArray(body.prompt_blocks) ? body.prompt_blocks : preset.prompt_order,
    metadata: {
      ...preset.metadata,
      promptVariables: resolveStoredPromptVariableValues(preset.metadata?.promptVariables ?? {}, body.prompt_variables),
    },
  };
  env.extra.presetMetadata = previewPreset.metadata;
  resolvePromptVariables(env, previewPreset.prompt_order, previewPreset);
  if (env.chat.id) {
    const snapshot = await assemblePrompt({
      userId,
      chatId: env.chat.id,
      generationType: "normal",
      connectionId: body.connection_id,
      personaId: body.persona_id,
      targetCharacterId: env.names.isGroupChat === "yes" ? env.extra.characterId : undefined,
      presetOverride: previewPreset,
      macroCommit: false,
      worldInfoQuery: { ownedPresetSnapshot: true },
    });
    env.ownedPresetWorldInfoEntries = snapshot.ownedPresetWorldInfoEntries;
    env.ownedPresetFrame = snapshot.ownedPresetFrame;
  } else {
    env.ownedPresetWorldInfoEntries = [];
    env.ownedPresetFrame = undefined;
  }
  return {
    phase: "prompt",
    sourceHint: "prompt_source:preset_block",
    sourceOwner: owner,
    alwaysDispatchOwned: true,
    assemblyId: uuidv4(),
  };
}

async function evaluateWithPromptBlockContext(
  template: string,
  env: MacroEnv,
  body: {
    prompt_blocks?: PromptBlock[];
    prompt_block_id?: string;
    prompt_variables?: Record<string, Record<string, PromptVariableValue>>;
  },
  options?: EvaluateOptions,
) {
  if (!body.prompt_blocks?.length) return evaluate(template, env, registry, options);
  const effectiveBlocks = resolvePromptBlockPlacements(body.prompt_blocks, {
    metadata: { promptVariables: body.prompt_variables ?? {} },
  });
  const block = effectiveBlocks.find((candidate) => candidate.id === body.prompt_block_id);
  if (!block) return evaluate(template, env, registry, options);
  return withPromptBlockContext(env, block, () => evaluate(template, env, registry, options));
}

export { app as macrosRoutes };

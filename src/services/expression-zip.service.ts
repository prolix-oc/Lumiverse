import { join } from "node:path";
import { unlink } from "node:fs/promises";
import { ArchiveUploadError, MAX_PORTABLE_ARCHIVE_BYTES, stageMultipartFiles, withArchiveUpload } from "./archive-upload.service";
import { validateImageMagicBytes } from "../utils/image-signature";
import sharp from "../utils/sharp-config";
import { deleteImagesBulk, uploadImages, type UploadImagesItem } from "./images.service";
import { ArchiveValidationError, extractSelectedZipEntries } from "./user-data/import.service";

const MIB = 1024 * 1024;
export const MAX_EXPRESSION_ZIP_BYTES = MAX_PORTABLE_ARCHIVE_BYTES;
const MAX_EXPANDED_BYTES = MAX_PORTABLE_ARCHIVE_BYTES;
const MAX_IMAGE_BYTES = 50 * MIB;
const MAX_IMAGE_PIXELS = 32 * MIB;
const MAX_ANIMATED_PIXELS = 128 * MIB;
// Bound directory scanning independently of the compressed and expanded image bytes.
const MAX_CENTRAL_DIRECTORY_BYTES = 2 * MIB;

export class ExpressionZipError extends Error {
  constructor(
    public readonly status: 400 | 404 | 408 | 413 | 429 | 507,
    message: string,
    public readonly maxBytes?: number,
  ) {
    super(message);
  }
}

interface StagedExpressionZip {
  directory: string;
  path: string;
  signal: AbortSignal;
}

export async function withExpressionZipUpload<T>(
  userId: string,
  request: Request,
  run: (archive: StagedExpressionZip) => Promise<T>,
): Promise<T> {
  try {
    return await withArchiveUpload(userId, request.signal, "expression-imports", async (directory, signal) => {
      const { files } = await stageMultipartFiles(request, directory, signal, {
        fileField: "file", maxFiles: 1, maxFileBytes: MAX_EXPRESSION_ZIP_BYTES,
      });
      if (!files[0]) throw new ExpressionZipError(400, "file is required");
      return run({ directory, path: files[0].path, signal });
    });
  } catch (error) {
    if (!(error instanceof ArchiveUploadError)) throw error;
    if (error.status === 413) {
      throw new ExpressionZipError(413, "Expression ZIP too large", MAX_EXPRESSION_ZIP_BYTES);
    }
    throw new ExpressionZipError(error.status, error.message);
  }
}

const MIME_TYPES = new Map([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".gif", "image/gif"],
  [".webp", "image/webp"],
]);

interface ExpressionImage {
  path: string;
  filename: string;
  mimeType: string;
  byteLength: number;
}

async function validateImage(image: ExpressionImage): Promise<{ width: number; height: number }> {
  const prefix = new Uint8Array(await Bun.file(image.path).slice(0, 16).arrayBuffer());
  if (!validateImageMagicBytes(prefix, image.mimeType)) {
    throw new ExpressionZipError(400, "Expression ZIP contains a file that does not match its image extension");
  }
  const metadata = await sharp(image.path).metadata().catch(() => null);
  if (!metadata?.width || !metadata.height) {
    throw new ExpressionZipError(400, "Expression ZIP contains an invalid image");
  }
  const framePixels = metadata.width * (metadata.pageHeight ?? metadata.height);
  if (framePixels > MAX_IMAGE_PIXELS || framePixels * (metadata.pages ?? 1) > MAX_ANIMATED_PIXELS) {
    throw new ExpressionZipError(413, "Expression image dimensions are too large");
  }
  return { width: metadata.width, height: metadata.height };
}

export async function importZipImages<T>(
  userId: string,
  characterId: string,
  archive: StagedExpressionZip,
  commit: (mappings: Record<string, string>) => T,
): Promise<T> {
  const destinationDir = join(archive.directory, "images");
  const images = new Map<string, ExpressionImage>();
  let nextFile = 0;
  try {
    await extractSelectedZipEntries({
      archivePath: archive.path,
      destinationDir,
      maxCentralDirectoryBytes: MAX_CENTRAL_DIRECTORY_BYTES,
      maxCompressedBytes: Bun.file(archive.path).size,
      maxDecompressedBytes: MAX_EXPANDED_BYTES,
      signal: archive.signal,
      selectEntry(name, size) {
        if (name.length > 1024 || /[\x00-\x1f]/.test(name)) {
          throw new ExpressionZipError(400, "Expression ZIP contains an invalid filename");
        }
        const parts = name.split(/[\\/]/);
        const filename = parts.pop()!;
        if (size === 0 || filename.startsWith("._") || parts.includes("__MACOSX")) return null;
        const dot = filename.lastIndexOf(".");
        const mimeType = MIME_TYPES.get(filename.slice(dot).toLowerCase());
        if (dot <= 0 || !mimeType) return null;
        const label = filename.slice(0, dot).toLowerCase().replace(/[^a-z0-9_ -]/g, "").trim();
        if (!label || label === "__proto__") return null;
        if (size > MAX_IMAGE_BYTES) {
          throw new ExpressionZipError(413, "Expression image too large", MAX_IMAGE_BYTES);
        }
        // Use generated filenames so archive paths never become disk paths.
        const stagedName = String(nextFile++);
        images.set(label, { path: join(destinationDir, stagedName), filename, mimeType, byteLength: size });
        return stagedName;
      },
    });
  } catch (error) {
    if (!(error instanceof ArchiveValidationError)) throw error;
    if (error.code === "size") throw new ExpressionZipError(413, error.message);
    throw new ExpressionZipError(400, "Invalid expression ZIP archive");
  }
  await unlink(archive.path);

  const labels: string[] = [];
  const items: UploadImagesItem[] = [];
  for (const [label, image] of images) {
    archive.signal.throwIfAborted();
    const dimensions = await validateImage(image);
    labels.push(label);
    items.push({
      data: { stagedPath: image.path, byteLength: image.byteLength },
      filename: image.filename,
      mime_type: image.mimeType,
      dimensions,
      owner_character_id: characterId,
    });
  }

  const uploaded = new Map<string, string>();
  try {
    // The dimensions are already known. Generate thumbnails through the lazy read path.
    const results = await uploadImages(userId, items, { signal: archive.signal, deferProcessing: false });
    for (const [index, label] of labels.entries()) {
      const id = results[index]?.id;
      if (id) uploaded.set(label, id);
    }
    if (uploaded.size !== labels.length) {
      throw new Error("Could not save all expression images", { cause: results.find(result => result.error)?.error });
    }
    archive.signal.throwIfAborted();
    return commit(Object.fromEntries(uploaded));
  } catch (error) {
    if (uploaded.size) {
      await deleteImagesBulk(userId, uploaded.values(), { onlyUnreferenced: true, emitEvents: true })
        .catch((cleanupError) => console.warn("[expressions] could not remove unreferenced images:", cleanupError));
    }
    throw error;
  }
}

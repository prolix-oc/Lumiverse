import { basename, join } from "node:path";
import { safeFetch } from "../utils/safe-fetch";
import { MAX_PORTABLE_ARCHIVE_BYTES, streamUploadToDisk, withArchiveUpload } from "./archive-upload.service";
import type { CharacterCardSource } from "./character-card.service";

export function withDownloadedCharacterCard<T>(
  userId: string,
  url: string,
  clientSignal: AbortSignal | undefined,
  run: (file: File, source: CharacterCardSource) => Promise<T>,
): Promise<T> {
  return withArchiveUpload(userId, clientSignal, "character-downloads", async (directory, signal) => {
    const response = await safeFetch(url, {
      timeoutMs: 60 * 60_000, maxBytes: MAX_PORTABLE_ARCHIVE_BYTES, signal,
    });
    if (!response.ok || !response.body) {
      void response.body?.cancel().catch(() => {});
      throw new Error(`Failed to fetch URL: ${response.status}`);
    }
    const sourcePath = join(directory, "card");
    await streamUploadToDisk(response.body, sourcePath, signal);
    const file = new File([Bun.file(sourcePath)], basename(new URL(url).pathname) || "card", {
      type: response.headers.get("content-type")?.split(";", 1)[0]?.trim() || "application/octet-stream",
    });
    return run(file, { sourcePath, signal });
  });
}

import { WorkerHost } from "./worker-host";
import * as managerSvc from "./manager.service";
import * as settingsSvc from "../services/settings.service";
import { eventBus } from "../ws/bus";
import { EventType } from "../ws/events";

const runningExtensions = new Map<string, WorkerHost>();
const startingExtensions = new Map<string, WorkerHost>();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function maybeGc(): void {
  try {
    (globalThis as any).Bun?.gc?.(true);
  } catch {
    // ignore
  }
}

/**
 * Bun 1.3.x has shown native cleanup crashes when extension runtime teardown
 * is immediately interleaved with git/bun subprocess work, especially on
 * Windows. Keep update paths separated into runtime and subprocess phases.
 */
export async function settleRuntimeBoundary(ms = 500): Promise<void> {
  await sleep(ms);
  maybeGc();
}

export async function startAllExtensions(): Promise<void> {
  const extensions = await managerSvc.getEnabledExtensions();
  console.log(`[Spindle] Starting ${extensions.length} extension(s)...`);

  for (const ext of extensions) {
    try {
      await startExtension(ext.id);
    } catch (err: any) {
      console.error(
        `[Spindle] Failed to start extension ${ext.identifier}:`,
        err.message
      );
    }
  }
}

export async function stopAllExtensions(): Promise<void> {
  console.log(`[Spindle] Stopping ${runningExtensions.size} extension(s)...`);

  const stopPromises: Promise<void>[] = [];
  for (const [id, host] of runningExtensions) {
    stopPromises.push(
      host.stop().catch((err) => {
        console.error(
          `[Spindle] Error stopping extension ${host.manifest.identifier}:`,
          err
        );
      })
    );
  }

  await Promise.all(stopPromises);
  runningExtensions.clear();
}

export async function startExtension(id: string): Promise<void> {
  if (runningExtensions.has(id) || startingExtensions.has(id)) {
    console.warn(`[Spindle] Extension ${id} is already running or starting`);
    return;
  }

  const ext = await managerSvc.getExtension(id);
  if (!ext) throw new Error(`Extension not found: ${id}`);

  // Sync manifest from disk → DB before starting (picks up spindle.json edits)
  await managerSvc.syncManifestToDb(ext.identifier);

  try {
    // Re-fetch after sync in case permissions/metadata changed
    const freshExt = (await managerSvc.getExtension(id)) ?? ext;
    const manifest = await managerSvc.getManifest(freshExt.identifier);
    await managerSvc.assertSafeFrontendBundles(freshExt.identifier, manifest);
    if (runningExtensions.has(id) || startingExtensions.has(id)) return;
    const host = new WorkerHost(freshExt.id, manifest, freshExt);
    startingExtensions.set(id, host);
    try {
      await host.start();
      runningExtensions.set(id, host);
    } finally {
      startingExtensions.delete(id);
    }

    // CHAT_SWITCHED is one-shot, so an extension started while a chat is open
    // (enable, restart) never learns about it until refresh. Replay each
    // user's active chat to this worker once it subscribes.
    try {
      for (const row of settingsSvc.getSettingAcrossUsers("activeChatId")) {
        const chatId = typeof row.value === "string" && row.value.length > 0 ? row.value : null;
        if (chatId) host.queueEventReplay("CHAT_SWITCHED", { chatId }, row.user_id);
      }
    } catch (err: any) {
      console.warn(
        `[Spindle] Active-chat replay skipped for ${ext.identifier}:`,
        err?.message ?? err
      );
    }

    eventBus.emit(EventType.SPINDLE_EXTENSION_LOADED, {
      extensionId: ext.id,
      identifier: ext.identifier,
      name: ext.name,
    });

    console.log(`[Spindle] Started extension: ${ext.identifier}`);
  } catch (err: any) {
    eventBus.emit(EventType.SPINDLE_EXTENSION_ERROR, {
      extensionId: ext.id,
      identifier: ext.identifier,
      error: err.message,
    });
    throw err;
  }
}

export async function stopExtension(id: string): Promise<void> {
  const host = runningExtensions.get(id);
  if (!host) return;

  await host.stop();
  runningExtensions.delete(id);

  eventBus.emit(EventType.SPINDLE_EXTENSION_UNLOADED, {
    extensionId: id,
    identifier: host.manifest.identifier,
    name: host.manifest.name,
  });

  console.log(`[Spindle] Stopped extension: ${host.manifest.identifier}`);
}

export async function restartExtension(id: string): Promise<void> {
  await stopExtension(id);
  await startExtension(id);
}

/**
 * Notify a running extension that a permission was granted or revoked.
 * The worker updates its internal cache and fires onChanged handlers —
 * no restart needed.
 */
export function notifyPermissionChanged(
  id: string,
  permission: string,
  granted: boolean,
  allGranted: string[]
): void {
  // Workers can register capabilities during module initialization, before they report ready.
  const host = runningExtensions.get(id) ?? startingExtensions.get(id);
  if (!host) return;
  host.notifyPermissionChanged(permission, granted, allGranted);

  // Broadcast on the EventBus so frontend modules can react in real-time.
  // The extensionId lets each frontend scope the event to itself.
  eventBus.emit(EventType.SPINDLE_PERMISSION_CHANGED, {
    extensionId: id,
    permission,
    granted,
    allGranted,
  });
}

export function getRunningExtensions(): Map<string, WorkerHost> {
  return runningExtensions;
}

export function isRunning(id: string): boolean {
  return runningExtensions.has(id);
}

export function getWorkerHost(id: string): WorkerHost | undefined {
  return runningExtensions.get(id);
}

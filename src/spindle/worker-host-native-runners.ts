import { PERMISSION_DENIED_PREFIX } from "lumiverse-spindle-types";
import { uuidv4 } from "../utils/uuid";
import { NATIVE_RUNNER_PERMISSION } from "../shared/spindle-native-runners";
import { NATIVE_RUNNER_ID } from "./native-runner-entry";
import { NativeRunnerSession } from "./native-runner-session";
import type { NativeRunnerWorkerMessage } from "./native-runner-contract";

const MAX_PER_EXTENSION = 2;
const MAX_PER_HOST = 8;
const activeSessions = new Map<NativeRunnerSession, string>();

/** Includes sessions opened during activation, before the worker is registered as running. */
export async function stopNativeRunnersForInstallation(installationId: string, reason: string): Promise<void> {
  const sessions = [...activeSessions].filter(([, owner]) => owner === installationId);
  await Promise.all(sessions.map(([session]) => session.stop(reason)));
}

interface NativeRunnerHostContext {
  installationId: string;
  resolveUser: (userId?: string) => string;
  canUse: () => boolean;
  resolveEntry: (runnerId: string) => { entryPath: string; workdir: string };
}

/** Every worker host owns its own handles, including handles still starting. */
export class WorkerHostNativeRunners {
  private readonly sessions = new Map<string, { userId: string; session: NativeRunnerSession }>();

  constructor(private readonly context: NativeRunnerHostContext) {}

  async handle(message: NativeRunnerWorkerMessage): Promise<unknown> {
    if (message.type === "native_runner_stop") {
      const record = this.sessions.get(message.sessionId);
      if (record && record.userId === this.context.resolveUser(message.userId)) await record.session.stop();
      return;
    }

    this.assertAuthorized();
    if (message.type === "native_runner_call") {
      const record = this.sessions.get(message.sessionId);
      if (!record || record.userId !== this.context.resolveUser(message.userId)) throw new Error("Native runner session is closed or unavailable");
      return record.session.call(message.payload);
    }

    const { runnerId, userId: requestedUserId } = message.options ?? {};
    if (typeof runnerId !== "string" || !NATIVE_RUNNER_ID.test(runnerId)) throw new Error("Invalid native runner ID");
    const userId = this.context.resolveUser(requestedUserId);
    const installationSessions = [...activeSessions.values()].filter(owner => owner === this.context.installationId).length;
    if (installationSessions >= MAX_PER_EXTENSION || activeSessions.size >= MAX_PER_HOST) throw new Error("Native runner session limit reached");

    const sessionId = uuidv4();
    const entry = this.context.resolveEntry(runnerId);
    const session = new NativeRunnerSession({ ...entry, installationId: this.context.installationId, userId, sessionId });
    this.sessions.set(sessionId, { userId, session });
    activeSessions.set(session, this.context.installationId);
    void session.closed.then(() => {
      this.sessions.delete(sessionId);
      activeSessions.delete(session);
    }).catch(error => console.error("[Spindle native runners] Could not observe runner exit", error));

    try {
      await session.start();
      this.assertAuthorized();
      return sessionId;
    } catch (error) {
      await session.stop().catch(stopError => console.error("[Spindle native runners] Could not stop runner", stopError));
      throw error;
    }
  }

  async stopAll(reason: string): Promise<void> {
    await Promise.all([...this.sessions.values()].map(({ session }) => session.stop(reason)));
  }

  private assertAuthorized(): void {
    if (!this.context.canUse()) {
      throw new Error(`${PERMISSION_DENIED_PREFIX} ${NATIVE_RUNNER_PERMISSION} — Native runner permission is required`);
    }
  }
}

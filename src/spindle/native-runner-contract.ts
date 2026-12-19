export const NATIVE_RUNNER_CAPABILITY = "native-runners-v1";

export type NativeRunnerValue = null | boolean | number | string | NativeRunnerValue[] | { [key: string]: NativeRunnerValue };

export interface NativeRunnerOptions {
  runnerId: string;
  userId?: string;
}

export interface NativeRunnerContext {
  readonly sessionId: string;
  readonly userId: string;
  readonly signal: AbortSignal;
}

export interface NativeRunnerHandler {
  call(payload: NativeRunnerValue): NativeRunnerValue | Promise<NativeRunnerValue>;
  stop?(): void | Promise<void>;
}

export interface NativeRunnerHandle {
  readonly sessionId: string;
  call(payload: NativeRunnerValue): Promise<NativeRunnerValue>;
  stop(): Promise<void>;
}

export interface NativeRunnersApi {
  start(options: NativeRunnerOptions): Promise<NativeRunnerHandle>;
}

export type NativeRunnerWorkerMessage = { requestId: string } & (
  | { type: "native_runner_start"; options: NativeRunnerOptions }
  | { type: "native_runner_call"; sessionId: string; userId?: string; payload: NativeRunnerValue }
  | { type: "native_runner_stop"; sessionId: string; userId?: string }
);

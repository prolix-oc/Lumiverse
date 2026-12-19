export const NATIVE_RUNNER_PERMISSION = "native_execution";

export function acknowledgesNativeRunners(value: unknown): boolean {
  return Array.isArray(value) && value.includes(NATIVE_RUNNER_PERMISSION);
}

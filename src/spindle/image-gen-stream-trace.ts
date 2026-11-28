/** Opt-in Swarm timing milestone; never contains provider request payloads. */
export interface ImageGenStreamTraceDTO {
  type: "trace";
  traceId: string;
  action: string;
  atMs: number;
  hostElapsedMs?: number;
  providerElapsedMs?: number;
  details?: Record<string, string | number | boolean>;
}

export type CortexCacheWorkerMessage = {
  type: "memories_get_cached" | "memories_get_cached_linked" | "memories_invalidate_cache" | "memories_invalidate_linked_cache";
  requestId: string;
  chatId: string;
  userId?: string;
};

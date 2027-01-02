import { get } from './client'

/** Mirrors GET /api/v1/health/storage (src/routes/health.routes.ts). */
export interface StorageHealth {
  driver: 'local' | 's3'
  /** True when the driver keeps bytes outside this machine's disk. */
  durable: boolean
  ok: boolean
  /** Epoch ms of the probe that produced this answer (server clock). */
  checkedAt: number
  lastError: string | null
  lastWriteAt: number | null
  counters: {
    materialised: number
    persisted: number
  }
}

export const storageHealthApi = {
  get() {
    return get<StorageHealth>('/health/storage', undefined, { timeout: 20_000 })
  },
}

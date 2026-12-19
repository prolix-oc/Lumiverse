import { get } from './client'

// Machine-identifying fields (os.release, os.hostname, cpu, memory, disk, git)
// are redacted server-side for non-admin sessions: strings arrive empty and
// counts arrive as 0. Treat "empty/zero" as "not available".
export interface SystemInfo {
  subprocesses?: {
    parentPid: number
    processes: { pid: number; parentPid: number; purpose: string; owner: string; startedAt: number; state: 'running' | 'stopping' }[]
  }
  os: {
    platform: string
    arch: string
    release: string
    hostname: string
  }
  cpu: {
    model: string
    cores: number
  }
  memory: {
    total: number
    free: number
  }
  disk: {
    total: number
    used: number
  } | null
  backend: {
    version: string
    runtime: string
  }
  git: {
    branch: string
    commit: string
  }
}

export const systemApi = {
  getInfo: () => get<SystemInfo>('/system/info'),
}

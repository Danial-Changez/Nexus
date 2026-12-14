import { fetchJson } from './http.ts'
import { logger } from './log.ts'

const log = logger('docker')

export interface Container {
  id: string
  name: string
  image: string
  running: boolean
  cpu: number | null
  mem: number | null
}

interface DockerSummary { Id: string; Names?: string[]; Image?: string; State?: string }

interface CpuStats {
  cpu_usage?: { total_usage?: number; percpu_usage?: number[] }
  system_cpu_usage?: number
  online_cpus?: number
}

export interface DockerStats {
  cpu_stats?: CpuStats
  precpu_stats?: CpuStats
  memory_stats?: { usage?: number; stats?: Record<string, number> }
}

export function cpuPercent({ cpu_stats: now, precpu_stats: before }: DockerStats): number | null {
  if (now?.system_cpu_usage == null || before?.system_cpu_usage == null) return null
  const used = (now.cpu_usage?.total_usage ?? 0) - (before.cpu_usage?.total_usage ?? 0)
  const system = now.system_cpu_usage - before.system_cpu_usage
  if (system <= 0) return null
  return Math.max(0, used / system) * (now.online_cpus || now.cpu_usage?.percpu_usage?.length || 1) * 100
}

export function memUsage({ memory_stats: m }: DockerStats): number | null {
  if (m?.usage == null) return null
  const inactive = m.stats?.total_inactive_file ?? m.stats?.inactive_file ?? 0
  return inactive < m.usage ? m.usage - inactive : m.usage
}

export function toContainer(c: DockerSummary, stats: DockerStats | null): Container {
  return {
    id: c.Id,
    name: (c.Names?.[0] ?? c.Id.slice(0, 12)).replace(/^\//, ''),
    image: c.Image ?? '',
    running: c.State === 'running',
    cpu: stats && cpuPercent(stats),
    mem: stats && memUsage(stats),
  }
}

async function stats(base: string, id: string): Promise<DockerStats | null> {
  try {
    return await fetchJson<DockerStats>(`${base}/containers/${id}/stats?stream=false`, { redirect: 'error' })
  } catch (err) {
    log.debug(`No stats for ${id.slice(0, 12)}: ${(err as Error).message}`)
    return null
  }
}

export async function listContainers(base: string): Promise<Container[]> {
  const list = await fetchJson<DockerSummary[]>(`${base}/containers/json?all=1`, { redirect: 'error' })
  return Promise.all(list.map(async c => toContainer(c, c.State === 'running' ? await stats(base, c.Id) : null)))
}

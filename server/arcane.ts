import { fetchJson } from './http.ts'

export interface Container {
  id: string
  name: string
  image: string
  running: boolean
  cpu: number | null
  mem: number | null
}

interface ArcaneContainer {
  id: string
  names?: string[] | null
  image: string
  state: string
  resourceSample?: { cpuPercent?: number; memoryUsageBytes: number }
}

export async function arcane<T>(path: string): Promise<T> {
  const { ARCANE_URL, ARCANE_API_KEY } = process.env
  if (!ARCANE_URL || !ARCANE_API_KEY) throw new Error('Arcane not configured')
  const body = await fetchJson<{ data: T }>(`${ARCANE_URL}/api${path}`, {
    headers: { 'X-API-Key': ARCANE_API_KEY },
    redirect: 'error',
  })
  return body.data
}

export const toContainer = (c: ArcaneContainer): Container => ({
  id: c.id,
  name: (c.names?.[0] ?? c.id.slice(0, 12)).replace(/^\//, ''),
  image: c.image,
  running: c.state === 'running',
  cpu: c.resourceSample?.cpuPercent ?? null,
  mem: c.resourceSample?.memoryUsageBytes ?? null,
})

export async function listContainers(env: string): Promise<Container[]> {
  const path = `/agents/${encodeURIComponent(env)}/containers?sort=cpuUsage&limit=-1`
  const list = await arcane<ArcaneContainer[] | null>(path)
  return (list ?? []).map(toContainer)
}

import type { Container, Host } from './types.js'

export async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return res.json()
}

export type HostContainer = Container & { host: string; hostKey: string }

export async function containers(hosts: Host[]): Promise<HostContainer[]> {
  const byHost = await getJson<Record<string, Container[] | { error: string }>>('/api/containers')
  return hosts.flatMap(h => {
    const list = byHost[h.key]
    return Array.isArray(list) ? list.map(c => ({ ...c, host: h.name, hostKey: h.key })) : []
  })
}

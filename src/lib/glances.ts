// Glances REST API v5, reached through the server's /api/glances/:key proxy.
// Every Glances field is read here; the rest of the app sees these shapes only.

import type { HostData } from './types.js'

export interface NetIface {
  name: string
  rx: number        // bytes per second
  tx: number
  rxTotal: number   // bytes since boot
  txTotal: number
  up?: boolean
}

export interface Container {
  id: string
  name: string
  image: string
  running: boolean
  cpu: number | null
  mem: number | null
}

async function get<T>(hostKey: string, endpoint: string): Promise<T> {
  const res = await fetch(`/api/glances/${hostKey}/api/5/${endpoint}`)
  // A 502 from the proxy still has a JSON body; treat it as a failure, not as zeros
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const body = await res.json()
  // Glances answers null until a plugin's first update after it starts
  if (body == null) throw new Error('no data yet')
  // List plugins (fs, network, containers) wrap their items in { data }
  return (body.data ?? body) as T
}

export const cpu = (key: string) => get<NonNullable<HostData['cpu']>>(key, 'cpu')
export const mem = (key: string) => get<NonNullable<HostData['mem']>>(key, 'mem')
export const fs = (key: string) => get<NonNullable<HostData['fs']>[]>(key, 'fs')
export const uptime = (key: string) => get<{ seconds: number }>(key, 'uptime').then(u => u.seconds)

export async function network(key: string): Promise<NetIface[]> {
  const list = await get<{ interface_name: string; bytes_recv?: number; bytes_sent?: number; bytes_recv_cumul?: number; bytes_sent_cumul?: number; is_up?: boolean }[]>(key, 'network')
  return list.map(i => ({
    name: i.interface_name,
    rx: i.bytes_recv ?? 0,
    tx: i.bytes_sent ?? 0,
    rxTotal: i.bytes_recv_cumul ?? 0,
    txTotal: i.bytes_sent_cumul ?? 0,
    up: i.is_up,
  }))
}

export async function containers(key: string): Promise<Container[]> {
  const list = await get<{ id?: string; name?: string; image?: string | string[]; status?: string; cpu_percent?: number; memory_usage?: number }[]>(key, 'containers')
  return list.map(c => ({
    id: c.id || c.name || '',
    name: c.name || 'unknown',
    image: String([c.image ?? ''].flat()[0] ?? '').split(',')[0], // ["repo:tag,repo@sha"]
    running: /^(running|healthy|up)/i.test(c.status ?? ''),
    cpu: c.cpu_percent ?? null,
    mem: c.memory_usage ?? null,
  }))
}

/** Samples oldest first, with ISO timestamps. */
async function history<S>(key: string, plugin: string): Promise<{ ts: string[]; series: S }> {
  const h = await get<{ timestamps: number[]; series: S }>(key, `${plugin}/history`)
  return { ts: h.timestamps.map(t => new Date(t * 1000).toISOString()), series: h.series }
}

export const cpuHistory = (key: string) => history<{ user?: number[]; system?: number[] }>(key, 'cpu')

/** Per-interface rates, keyed by interface name. */
export const networkHistory = (key: string) =>
  history<{ bytes_recv?: Record<string, number[]>; bytes_sent?: Record<string, number[]> }>(key, 'network')

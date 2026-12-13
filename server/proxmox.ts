import { fetchJson } from './http.ts'

export interface PveResource {
  id: string
  type: string
  node?: string
  status?: string
  cpu?: number
  maxcpu?: number
  mem?: number
  maxmem?: number
  disk?: number
  maxdisk?: number
  netin?: number
  netout?: number
  uptime?: number
}

export interface Usage { percent: number; used: number; size: number }

export interface HostMetrics {
  cpu: { total: number; cpucore: number }
  mem: { percent: number; used: number; total: number }
  fs?: Usage
  uptime: number
  netTotal?: { rx: number; tx: number }
}

/** RRD averages, oldest first: Unix seconds, CPU percent, bytes per second in and out. */
export interface HostHistory { ts: number[]; cpu: number[]; rx: number[]; tx: number[] }

interface RrdRow { time: number; cpu?: number; netin?: number; netout?: number }

export async function pve<T>(path: string): Promise<T> {
  const { PROXMOX_URL, PROXMOX_TOKEN_ID, PROXMOX_TOKEN_SECRET } = process.env
  if (!PROXMOX_URL || !PROXMOX_TOKEN_ID || !PROXMOX_TOKEN_SECRET) throw new Error('Proxmox not configured')
  if (!PROXMOX_URL.startsWith('https://')) throw new Error('PROXMOX_URL must start with https://')
  const body = await fetchJson<{ data: T }>(`${PROXMOX_URL}/api2/json${path}`, {
    headers: { Authorization: `PVEAPIToken=${PROXMOX_TOKEN_ID}=${PROXMOX_TOKEN_SECRET}` },
    redirect: 'error',
  })
  return body.data
}

export const usage = (used: number, size: number): Usage => ({ percent: size > 0 ? used / size * 100 : 0, used, size })

export function hostMetrics(r: PveResource): HostMetrics {
  if (r.status !== 'running' && r.status !== 'online') throw new Error(`${r.id} is ${r.status ?? 'not running'}`)
  const mem = usage(r.mem ?? 0, r.maxmem ?? 0)
  return {
    cpu: { total: (r.cpu ?? 0) * 100, cpucore: r.maxcpu ?? 0 },
    mem: { percent: mem.percent, used: mem.used, total: mem.size },
    fs: r.disk && r.maxdisk ? usage(r.disk, r.maxdisk) : undefined,
    uptime: r.uptime ?? 0,
    netTotal: r.netin != null && r.netout != null ? { rx: r.netin, tx: r.netout } : undefined,
  }
}

export const rrdPath = (r: PveResource): string =>
  `/nodes/${r.node}${r.type === 'node' ? '' : `/${r.id}`}/rrddata?timeframe=day&cf=AVERAGE`

export function parseRrd(rows: RrdRow[]): HostHistory {
  const full = rows.filter(r => Number.isFinite(r.cpu) && Number.isFinite(r.netin) && Number.isFinite(r.netout))
  return {
    ts: full.map(r => r.time),
    cpu: full.map(r => Math.round(r.cpu! * 10_000) / 100),
    rx: full.map(r => Math.round(r.netin!)),
    tx: full.map(r => Math.round(r.netout!)),
  }
}

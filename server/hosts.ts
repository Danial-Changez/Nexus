import { cached, jsonEndpoint } from './http.ts'
import { logger } from './log.ts'
import { hostMetrics, parseRrd, pve, rrdPath, type PveResource } from './proxmox.ts'
import { truenasDisk } from './truenas.ts'
import { listContainers, listSyncs, updateCount, type Sync } from './arcane.ts'
import { fmtTime, observe } from './alerts.ts'

const log = logger('hosts')

export interface HostConfig {
  key: string
  name: string
  proxmox?: string
  arcane?: string
  truenas?: boolean
}

let hosts: HostConfig[] = []

export function initHosts(list: HostConfig[]): void {
  hosts = list
  log.info(`Monitoring ${hosts.length} host(s)`, hosts.map(h => h.key))
}

type PerHost<T> = Record<string, T | { error: string }>

async function perHost<T>(list: HostConfig[], fn: (h: HostConfig) => Promise<T>): Promise<PerHost<T>> {
  const entries = await Promise.all(list.map(async h => [h.key, await fn(h).catch((err: Error) => {
    log.debug(`${h.key}: ${err.message}`)
    return { error: err.message }
  })]))
  return Object.fromEntries(entries)
}

const resources = cached(() => pve<PveResource[]>('/cluster/resources'), 5_000)

async function resourceFor(h: HostConfig): Promise<PveResource> {
  if (!h.proxmox) throw new Error('No proxmox resource set for this host in config.json')
  const r = (await resources()).find(x => x.id === h.proxmox)
  if (!r) throw new Error(`Proxmox has no resource ${h.proxmox}`)
  return r
}

const pools = cached(async () => {
  try {
    return await truenasDisk()
  } catch (err) {
    log.warn(`TrueNAS pool usage failed: ${(err as Error).message}`)
    return undefined
  }
}, 60_000)

const snapshot = () => perHost(hosts, async h => {
  const metrics = hostMetrics(await resourceFor(h))
  return h.truenas ? { ...metrics, fs: await pools() } : metrics
})

const history = cached(() => perHost(hosts, async h => parseRrd(await pve(rrdPath(await resourceFor(h))))), 60_000)

const containers = cached(() => perHost(hosts.filter(h => h.arcane), h => listContainers(h.arcane!)), 10_000)

const updates = cached(() => perHost(hosts.filter(h => h.arcane), h => updateCount(h.arcane!)), 60_000)

let syncs: Sync[] = []

/** Reads every environment's Git Syncs and alerts on a failed one; called from the service check loop. */
export async function checkSyncs(): Promise<void> {
  const byHost = await perHost(hosts.filter(h => h.arcane), h => listSyncs(h.arcane!, h.name))
  syncs = Object.values(byHost).flatMap(list => Array.isArray(list) ? list : [])
  for (const s of syncs) {
    observe(`sync:${s.host}:${s.name}`, `${s.name} Git Sync on ${s.host}`, s.ok, s.ok
      ? `The ${s.name} Git Sync on ${s.host} recovered: ${s.status}${s.at ? ` at ${fmtTime(Date.parse(s.at))}` : ''}.`
      : `The ${s.name} Git Sync on ${s.host} is ${s.status}: ${s.error ?? 'no error message'}.`)
  }
}

export const hostsMiddleware = [
  jsonEndpoint('/api/hosts', snapshot, log),
  jsonEndpoint('/api/hosts/history', history, log),
  jsonEndpoint('/api/containers', containers, log),
  jsonEndpoint('/api/updates', updates, log),
  jsonEndpoint('/api/syncs', async () => syncs, log),
]

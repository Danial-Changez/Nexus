import { cached, jsonEndpoint } from './http.ts'
import { logger } from './log.ts'
import { hostMetrics, parseRrd, pve, rrdPath, type PveResource } from './proxmox.ts'
import { truenasDisk } from './truenas.ts'
import { listContainers, listSyncs, updateCount, type Container, type Sync } from './arcane.ts'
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

export function notRunningAnywhere(lists: Container[][]): Set<string> {
  const running = new Set(lists.flat().filter(c => c.running).map(c => c.name))
  return new Set(lists.flat().filter(c => !c.running && !running.has(c.name)).map(c => c.name))
}

export const stoppedContainers = async (): Promise<Set<string>> =>
  notRunningAnywhere(Object.values(await containers()).filter(l => Array.isArray(l)))

const updates = cached(() => perHost(hosts.filter(h => h.arcane), h => updateCount(h.arcane!)), 60_000)

let syncs: Sync[] = []
const failedRuns = new Map<string, Map<string, Set<string>>>()

const describe = (s: Sync) =>
  `${s.name}: ${s.status}${s.error ? `, ${s.error}` : ''}${s.at ? ` (run at ${fmtTime(Date.parse(s.at))})` : ''}`

export async function checkSyncs(): Promise<void> {
  const arcaneHosts = hosts.filter(h => h.arcane)
  const byHost = await perHost(arcaneHosts, h => listSyncs(h.arcane!, h.name))
  syncs = []
  for (const h of arcaneHosts) {
    const list = byHost[h.key]
    if (!Array.isArray(list)) continue
    syncs.push(...list)
    const before = failedRuns.get(h.key) ?? new Map<string, Set<string>>()
    const runs = new Map(list.filter(s => !s.ok).map(s => [s.name, (before.get(s.name) ?? new Set()).add(s.at ?? '')]))
    failedRuns.set(h.key, runs)
    const confirmed = list.filter(s => (runs.get(s.name)?.size ?? 0) >= 2)
    const label = `Git Sync on ${h.name}`
    if (!runs.size) observe(`sync:${h.key}`, label, true, `Every Git Sync on ${h.name} is healthy again.`)
    else if (confirmed.length) {
      observe(`sync:${h.key}`, label, false, `Failed or drifted Git Syncs on ${h.name}:\n${confirmed.map(describe).join('\n')}`)
    }
  }
}

export const hostsMiddleware = [
  jsonEndpoint('/api/hosts', snapshot, log),
  jsonEndpoint('/api/hosts/history', history, log),
  jsonEndpoint('/api/containers', containers, log),
  jsonEndpoint('/api/updates', updates, log),
  jsonEndpoint('/api/syncs', async () => syncs, log),
]

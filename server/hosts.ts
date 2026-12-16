import { cached, jsonEndpoint } from './http.ts'
import { logger } from './log.ts'
import { hostMetrics, parseRrd, pve, rrdPath, type PveResource } from './proxmox.ts'
import { truenasDisk } from './truenas.ts'
import { listContainers } from './arcane.ts'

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

export const hostsMiddleware = [
  jsonEndpoint('/api/hosts', snapshot, log),
  jsonEndpoint('/api/hosts/history', history, log),
  jsonEndpoint('/api/containers', containers, log),
]

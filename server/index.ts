import './secrets.ts'
import express from 'express'
import { readFileSync } from 'fs'
import { dirname, resolve } from 'path'
import { fileURLToPath } from 'url'
import { logger } from './log.ts'
import { piholeMiddleware } from './pihole-proxy.ts'
import { mediaMiddleware } from './media-proxy.ts'
import { hostsMiddleware, initHosts, type HostConfig } from './hosts.ts'
import { wolMiddleware, initWol, type WolConfig } from './wol.ts'
import { videoDlMiddleware } from './video-dl-proxy.ts'
import { initStatus, statusMiddleware } from './status.ts'
import { modelsMiddleware } from './models/index.ts'

const log = logger('server')
const __dirname = dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.PORT) || 3000

interface NexusConfig {
  hosts?: HostConfig[]
  services?: {
    section: string
    items: { name: string; icon: string; href: string; desc: string; check?: string; container?: string }[]
  }[]
  overview_services?: string[]
  wol?: WolConfig
}

// Load user config
const configPath = process.env.CONFIG_PATH || '/config/config.json'
let config: NexusConfig = {}
try {
  config = JSON.parse(readFileSync(configPath, 'utf-8'))
  log.info(`Loaded config from ${configPath}`, {
    hosts: (config.hosts || []).length,
    services: (config.services || []).flatMap(g => g.items).length,
  })
} catch (err) {
  const message = err instanceof Error ? err.message : 'Unknown error'
  log.warn(`Could not load config from ${configPath}: ${message}`)
}

initHosts(config.hosts || [])
const wolEnabled = initWol(config.wol)
// One check per href, so an href listed in two sections is checked once per run; an item with a check URL wins
const statusTargets = new Map<string, [url: string, name: string, container?: string]>()
for (const i of (config.services || []).flatMap(g => g.items)) {
  if (i.check || !statusTargets.has(i.href)) statusTargets.set(i.href, [i.check ?? i.href, i.name, i.container])
}
initStatus([...statusTargets].map(([href, [url, name, container]]) => [href, url, name, container]))

const app = express()

// Config endpoint — whitelist what the frontend needs; internal details
// (metric sources, MACs, ssh users, anything else in config.json) stay
// server-side.
const GUEST_KINDS: Record<string, string> = { qemu: 'VM', lxc: 'CT' }
const guestLabel = (id?: string) => {
  const [type, vmid] = id?.split('/') ?? []
  return GUEST_KINDS[type] ? `${GUEST_KINDS[type]} ${vmid}` : undefined
}

const clientConfig = {
  hosts: (config.hosts || []).map(h => ({ key: h.key, name: h.name, guest: guestLabel(h.proxmox) })),
  services: (config.services || []).map(g => ({
    section: g.section,
    items: g.items.map(({ name, icon, href, desc }) => ({ name, icon, href, desc })),
  })),
  overview_services: config.overview_services || [],
  wol: wolEnabled ? { name: config.wol!.name, hostname: config.wol!.hostname } : null,
}

app.get('/api/config', (_req, res) => {
  res.json(clientConfig)
})

// API middleware (before static files)
app.use(hostsMiddleware)
app.use(piholeMiddleware)
app.use(mediaMiddleware)
app.use(videoDlMiddleware)
app.use(wolMiddleware)
app.use(statusMiddleware)
app.use(modelsMiddleware)

// Serve static build
app.use(express.static(resolve(__dirname, '../dist')))

// SPA fallback
app.get('/{*splat}', (_req, res) => {
  res.sendFile(resolve(__dirname, '../dist/index.html'))
})

app.listen(PORT, '0.0.0.0', () => {
  log.info(`Nexus running on port ${PORT}`)
})

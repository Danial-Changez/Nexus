// ── Domain types shared across components ──────────────────────────

export const SVC_ICON = 'https://cdn.jsdelivr.net/gh/walkxcode/dashboard-icons/svg'

// Metric sources (Proxmox resource, Arcane environment) stay server-side
export interface Host {
  key: string
  name: string
  guest?: string          // "VM 100" or "CT 103" when the host is a guest of the Proxmox node
}

export interface NetData {
  rx: number
  tx: number
}

/** One entry of /api/hosts (see server/proxmox.ts). */
export interface HostMetrics {
  cpu: { total: number; cpucore: number }
  mem: { percent: number; used: number; total: number }
  fs?: { percent: number; used: number; size: number }
  uptime: number          // seconds
  netTotal?: NetData      // bytes since the guest started
}

/** One entry of /api/hosts/history, oldest first: CPU percent and bytes per second. */
export interface HostHistory {
  ts: string[]
  cpu: number[]
  rx: number[]
  tx: number[]
}

export interface HostData extends Partial<HostMetrics> {
  error?: string          // why the latest fetch failed, e.g. "HTTP 401"
  history?: HostHistory
  updatedAt?: number      // last successful fetch
  stale?: boolean         // latest fetch failed; values are from updatedAt
}

/** One container of /api/containers (see server/arcane.ts). */
export interface Container {
  id: string
  name: string
  image: string
  running: boolean
  cpu: number | null      // percent of one CPU
  mem: number | null      // bytes
}

export interface ServiceItem {
  name: string
  icon: string
  href: string
  desc: string
}

export interface ServiceGroup {
  section: string
  items: ServiceItem[]
}

export interface Check {
  up: boolean
  latency: number | null
  at: number
  code?: number
}

/** One entry of /api/status (see server/status.ts). */
export interface ServiceHistory {
  history: Check[]
  downSince?: number
}

/** One entry of /api/syncs (see server/arcane.ts): an Arcane Git Sync. */
export interface Sync {
  host: string
  name: string
  ok: boolean
  status: string
  at?: string
  error?: string
}

export interface ServiceStatus {
  status: 'up' | 'down' | 'checking'
  latency: number | null
  history: Check[]
  downSince?: number
}

// Only the display fields are sent to the client; MAC, ssh user, and
// broadcast address stay server-side.
export interface WolConfig {
  name?: string
  hostname: string
}

export interface WolStatus {
  name: string
  online: boolean
}

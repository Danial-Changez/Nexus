import type { HostData } from '../types.js'

const HOST_ICONS: Record<string, string> = { networking: 'container', proxmox: 'server', truenas: 'hardDrive' }

/** Icon for a host key; unknown hosts get the generic server icon. */
export const hostIcon = (key: string): string => HOST_ICONS[key] ?? 'server'

export type HostStatus = 'loading' | 'offline' | 'stale' | 'online'

export const hostStatus = (data?: HostData | null): HostStatus =>
  !data ? 'loading' : data.error ? 'offline' : data.stale ? 'stale' : 'online'

export const STATUS_LABEL: Record<HostStatus, string> = {
  online: 'Online', stale: 'Not responding', offline: 'Unreachable', loading: 'Connecting…',
}

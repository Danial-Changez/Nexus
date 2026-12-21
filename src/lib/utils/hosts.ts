const HOST_ICONS: Record<string, string> = { networking: 'container', proxmox: 'server', truenas: 'hardDrive' }

/** Icon for a host key; unknown hosts get the generic server icon. */
export const hostIcon = (key: string): string => HOST_ICONS[key] ?? 'server'

import { readFileSync } from 'fs'

export const SECRET_NAMES = [
  'NEXUS_API_TOKEN', 'PIHOLE_PASSWORD', 'THINGPORT_TOKEN', 'MYMINIFACTORY_KEY', 'CULTS3D_KEY',
  'HOMEPAGE_VAR_QBIT_PASS', 'HOMEPAGE_VAR_NZBGET_PASS', 'HOMEPAGE_VAR_SONARR_KEY', 'HOMEPAGE_VAR_RADARR_KEY',
  'HOMEPAGE_VAR_PROWLARR_KEY', 'ARCANE_API_KEY', 'PROXMOX_TOKEN_SECRET', 'TRUENAS_API_KEY', 'SMTP_PASS', 'HC_PING_KEY',
]

export function loadSecretFiles(env: NodeJS.ProcessEnv = process.env): void {
  for (const name of SECRET_NAMES) {
    const path = env[`${name}_FILE`]
    if (path) env[name] = readFileSync(path, 'utf-8').replace(/\r?\n$/, '')
  }
}

loadSecretFiles()

import { readFileSync } from 'fs'

/** Moves each NAME_FILE (a Compose secret under /run/secrets) into NAME, so no secret sits in the container env. */
export function loadSecretFiles(env: NodeJS.ProcessEnv = process.env): void {
  for (const [name, path] of Object.entries(env)) {
    if (name.endsWith('_FILE') && path) env[name.slice(0, -5)] = readFileSync(path, 'utf-8').trim()
  }
}

loadSecretFiles()

import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadSecretFiles } from './secrets.ts'

test('a listed NAME_FILE secret fills NAME minus one trailing newline, other _FILE vars are left alone', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nexus-'))
  const path = join(dir, 'PROXMOX_NEXUS_TOKEN_SECRET')
  writeFileSync(path, ' token-secret \n')
  const env: NodeJS.ProcessEnv = { PROXMOX_TOKEN_SECRET_FILE: path, CONFIG_FILE: path, TZ: 'UTC' }
  loadSecretFiles(env)
  assert.equal(env.PROXMOX_TOKEN_SECRET, ' token-secret ')
  assert.equal(env.CONFIG, undefined)
  assert.equal(env.TZ, 'UTC')
  assert.throws(() => loadSecretFiles({ SMTP_PASS_FILE: `${path}-missing` }), /ENOENT/)
})

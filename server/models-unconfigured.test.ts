import { test } from 'node:test'
import assert from 'node:assert/strict'

// A server with no model-site settings at all (its own file: sites read their
// credentials when the module loads, once per process)
for (const key of ['THINGPORT_URL', 'THINGPORT_TOKEN', 'MYMINIFACTORY_KEY', 'CULTS3D_USER', 'CULTS3D_KEY']) delete process.env[key]
const { SITES } = await import('./models/index.ts')
const { importBase } = await import('./models/thingport.ts')

test('with no settings, only the sites that need no account search, and there is no Import button', () => {
  assert.deepEqual(SITES.map(s => s.key), ['printables', 'makerworld'])
  assert.equal(importBase, null)
})

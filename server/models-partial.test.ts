import { test } from 'node:test'
import assert from 'node:assert/strict'

// A half-configured server: Thingport's URL but a token pasted with a space, a
// Cults3D nickname without its key, and no MyMiniFactory key. Only the sites
// that need no account should switch on. (Its own file: sites read their
// credentials when the module loads, once per process.)
Object.assign(process.env, {
  THINGPORT_URL: 'https://thingport.test/',
  THINGPORT_TOKEN: 'tp_bad token',
  CULTS3D_USER: 'nick',
})
delete process.env.MYMINIFACTORY_KEY
delete process.env.CULTS3D_KEY
const { parseParams, SITES } = await import('./models/index.ts')
const { moreSites, importBase } = await import('./models/thingport.ts')

test('a site without all its credentials stays off', () => {
  assert.deepEqual(SITES.map(s => s.key), ['printables', 'makerworld'])
  assert.deepEqual(parseParams(new URLSearchParams('src=cults3d,more,myminifactory')).src, ['printables', 'makerworld'],
    'switched-off sites are not searchable, so the request falls back to every configured site')
  assert.equal(importBase, 'https://thingport.test/import?url=', 'Import needs only the URL')
})

test('More sites covers every site Nexus is not searching itself', () => {
  const more = moreSites(['printables', 'makerworld'])
  const sites = more.requests(parseParams(new URLSearchParams(''))).map(r => r.site)
  assert.equal(sites.length, 20)
  assert.ok(sites.includes('myminifactory') && sites.includes('cults3d'), 'sites without keys here come through Thingport')
})

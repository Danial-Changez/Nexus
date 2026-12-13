import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { Duplex } from 'node:stream'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

process.env.TRUENAS_URL = 'http://truenas.test'
process.env.TRUENAS_API_USER = 'nexus'
process.env.TRUENAS_API_KEY = 'not-a-key'
const { connect, largestPool, poolUsage, truenasDisk } = await import('./truenas.ts')

const datasets = JSON.parse(readFileSync(new URL('./fixtures/truenas-pool-datasets.json', import.meta.url), 'utf8'))

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'

type Reply = (msg: { id: number; method: string; params: any[] }) => unknown

/** A WebSocket server for text frames under 64 KiB, enough to play TrueNAS's /api/current. */
async function fakeTrueNas(reply: Reply) {
  const calls: { method: string; params: any[] }[] = []
  const server = createServer().listen(0, '127.0.0.1')
  const sockets = new Set<Duplex>()
  server.on('upgrade', (req, socket) => {
    sockets.add(socket)
    const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}${WS_GUID}`).digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n'
                 + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`)
    let buf = Buffer.alloc(0)
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      while (buf.length >= 2) {
        let len = buf[1] & 0x7f, off = 2
        if (len === 126) [len, off] = [buf.readUInt16BE(2), 4]
        if (buf.length < off + 4 + len) return
        const mask = buf.subarray(off, off + 4)
        const text = Buffer.from(buf.subarray(off + 4, off + 4 + len).map((b, i) => b ^ mask[i % 4])).toString()
        const opcode = buf[0] & 0x0f
        buf = buf.subarray(off + 4 + len)
        if (opcode === 8) return void socket.end()
        if (opcode !== 1) continue
        const msg = JSON.parse(text)
        calls.push({ method: msg.method, params: msg.params })
        const answer = reply(msg)
        if (answer === undefined) continue
        const out = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...answer as object }))
        const head = Buffer.from(out.length < 126 ? [0x81, out.length] : [0x81, 126, out.length >> 8, out.length & 255])
        socket.write(Buffer.concat([head, out]))
      }
    })
  })
  await once(server, 'listening')
  const drop = async () => {
    for (const s of sockets) s.destroy()
    sockets.clear()
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  const close = () => {
    for (const s of sockets) s.destroy()
    server.close()
  }
  const logins = () => calls.filter(c => c.method === 'auth.login_ex').length
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, calls, logins, drop, close }
}

test('logs in with the API key, then queries the pool root datasets over JSON-RPC', async () => {
  const nas = await fakeTrueNas(({ method }) => method === 'auth.login_ex'
    ? { result: { response_type: 'SUCCESS' } }
    : { result: datasets })
  try {
    const call = await connect(nas.url, 'nexus', 'not-a-key')
    assert.deepEqual(nas.calls[0], {
      method: 'auth.login_ex',
      params: [{ mechanism: 'API_KEY_PLAIN', username: 'nexus', api_key: 'not-a-key' }],
    })
    const pools = await call('pool.dataset.query', [[], { extra: { flat: false, retrieve_children: false } }])
    assert.equal(largestPool(pools).used, datasets[0].used.parsed)
  } finally {
    nas.close()
  }
})

test('a rejected login and a failed call are errors with TrueNAS reason', async () => {
  const refused = await fakeTrueNas(() => ({ result: { response_type: 'AUTH_ERR' } }))
  try {
    await assert.rejects(connect(refused.url, 'nexus', 'wrong'), /TrueNAS login: AUTH_ERR/)
  } finally {
    refused.close()
  }

  const nas = await fakeTrueNas(({ method }) => method === 'auth.login_ex'
    ? { result: { response_type: 'SUCCESS' } }
    : { error: { code: -32001, message: 'Method call error', data: { reason: '[EPERM] Not authorized' } } })
  try {
    const call = await connect(nas.url, 'nexus', 'not-a-key')
    await assert.rejects(call('pool.dataset.query'), /\[EPERM\] Not authorized/)
  } finally {
    nas.close()
  }
})

test('the API key is never sent without TLS, since TrueNAS revokes a key that was', async () => {
  await assert.rejects(truenasDisk(), /must start with https:\/\//)
})

test('one session serves every poll, and a failed call or a closed socket starts a new one', async () => {
  let refuse = false
  const nas = await fakeTrueNas(({ method }) => method === 'auth.login_ex'
    ? { result: { response_type: 'SUCCESS' } }
    : refuse ? { error: { code: -32001, message: 'Not authenticated' } } : { result: datasets })
  try {
    await poolUsage(nas.url, 'nexus', 'not-a-key')
    await poolUsage(nas.url, 'nexus', 'not-a-key')
    assert.equal(nas.logins(), 1)

    refuse = true
    await assert.rejects(poolUsage(nas.url, 'nexus', 'not-a-key'), /Not authenticated/)
    refuse = false
    await poolUsage(nas.url, 'nexus', 'not-a-key')
    assert.equal(nas.logins(), 2, 'a call TrueNAS refused drops the session')

    await nas.drop()
    await poolUsage(nas.url, 'nexus', 'not-a-key')
    assert.equal(nas.logins(), 3, 'a socket TrueNAS closed drops the session')
  } finally {
    nas.close()
    await new Promise(resolve => setTimeout(resolve, 100))
  }
})

test('a call TrueNAS never answers times out and drops the session', { timeout: 5_000 }, async () => {
  let silent = true
  const nas = await fakeTrueNas(({ method }) => method === 'auth.login_ex'
    ? { result: { response_type: 'SUCCESS' } }
    : silent ? undefined : { result: datasets })
  try {
    await assert.rejects(poolUsage(nas.url, 'nexus', 'not-a-key', 200), /pool\.dataset\.query timed out/)
    silent = false
    await poolUsage(nas.url, 'nexus', 'not-a-key', 200)
    assert.equal(nas.logins(), 2)
  } finally {
    nas.close()
  }
})

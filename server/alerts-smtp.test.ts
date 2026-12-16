import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer as createHttpServer } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { after, test } from 'node:test'

const messages: string[] = []
const smtp = createServer(socket => {
  let data: string | null = null
  socket.write('220 smtp.test ESMTP\r\n')
  socket.on('data', chunk => {
    for (const line of chunk.toString().split('\r\n').slice(0, -1)) {
      if (data !== null) {
        if (line === '.') {
          messages.push(data)
          data = null
          socket.write('250 queued\r\n')
        } else {
          data += `${line}\n`
        }
      } else if (/^DATA/i.test(line)) {
        data = ''
        socket.write('354 go on\r\n')
      } else {
        socket.write(/^QUIT/i.test(line) ? '221 bye\r\n' : '250 ok\r\n')
      }
    }
  })
}).listen(0, '127.0.0.1')
await once(smtp, 'listening')
after(() => smtp.close())

process.env.SMTP_HOST = '127.0.0.1'
process.env.SMTP_PORT = String((smtp.address() as AddressInfo).port)
process.env.ALERT_FROM = 'nexus@example.com'
process.env.ALERT_TO = 'me@example.com'
let syncStatus = 'failed'
const arcane = createHttpServer((req, res) => {
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(req.url === '/api/agents/0/gitops/syncs?limit=-1' && req.headers['x-api-key'] === 'arc-key'
    ? { success: true, data: [{ name: 'nexus', lastSyncStatus: syncStatus, lastSyncError: 'merge conflict' }] }
    : { success: false }))
}).listen(0, '127.0.0.1')
await once(arcane, 'listening')
after(() => arcane.close())
process.env.ARCANE_URL = `http://127.0.0.1:${(arcane.address() as AddressInfo).port}`
process.env.ARCANE_API_KEY = 'arc-key'
const { observe } = await import('./alerts.ts')
const { initHosts } = await import('./hosts.ts')
const { pingHealthchecks, runAll } = await import('./status.ts')

const listen = async (server: ReturnType<typeof createHttpServer>) => {
  await once(server.listen(0, '127.0.0.1'), 'listening')
  after(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}
const live = await listen(createHttpServer((_req, res) => res.end('ok')))

async function mailCount(n: number) {
  for (let i = 0; i < 100 && messages.length < n; i++) await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(messages.length, n)
}

test('with SMTP set, the second failed check mails the alert through it', async () => {
  observe('https://a.test', 'Sonarr', false, 'first')
  observe('https://a.test', 'Sonarr', false, 'https://a.test has been failing')
  await mailCount(1)
  assert.match(messages[0], /^Subject: Nexus: Sonarr is down$/m)
  assert.match(messages[0], /^To: me@example\.com$/m)
  assert.match(messages[0], /https:\/\/a\.test has been failing/)
})

test('service checks feed the alerts and gate the Healthchecks.io ping', async () => {
  const targets: [string, string, string][] = [['https://dead.test', 'http://127.0.0.1:9', 'Dead'],
                                               ['https://live.test', live, 'Live']]
  assert.equal(await pingHealthchecks(live), false, 'no ping before the first check loop finishes')
  await runAll(targets)
  assert.equal(await pingHealthchecks(live), true)
  await runAll(targets)
  await mailCount(2)
  assert.match(messages[1], /^Subject: Nexus: Dead is down$/m)
  assert.match(messages[1], /https:\/\/dead\.test has been failing since/)
})

test('a failed Git Sync takes the same path: two loops alert, a success recovers', async () => {
  initHosts([{ key: 'docker', name: 'Docker VM', arcane: '0' }])
  await runAll([])
  await runAll([])
  await mailCount(3)
  assert.match(messages[2], /^Subject: Nexus: nexus Git Sync on Docker VM is down$/m)
  assert.match(messages[2], /is failed: merge conflict/)
  syncStatus = 'success'
  await runAll([])
  await mailCount(4)
  assert.match(messages[3], /^Subject: Nexus: nexus Git Sync on Docker VM is back up$/m)
})

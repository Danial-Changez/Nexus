import assert from 'node:assert/strict'
import { once } from 'node:events'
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
const { observe } = await import('./alerts.ts')
const { checkHeartbeats, initHeartbeats } = await import('./heartbeat.ts')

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

test('a missed heartbeat takes the same path: two late checks alert, the next on-time check recovers', async () => {
  initHeartbeats([{ job: 'backup', name: 'Backup', interval: 60 }], 0)
  checkHeartbeats(61_000)
  checkHeartbeats(91_000)
  await mailCount(2)
  assert.match(messages[1], /^Subject: Nexus: Backup is down$/m)
  checkHeartbeats(30_000)
  await mailCount(3)
  assert.match(messages[2], /^Subject: Nexus: Backup is back up$/m)
})

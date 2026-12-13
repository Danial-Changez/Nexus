import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, type AddressInfo } from 'node:net'
import { test } from 'node:test'

const received: string[] = []
const closed: Promise<unknown>[] = []
const smtp = createServer(socket => {
  closed.push(once(socket, 'close'))
  socket.write('220 smtp.test ESMTP\r\n')
  socket.on('data', chunk => {
    for (const line of chunk.toString().split('\r\n').slice(0, -1)) {
      received.push(line)
      socket.write(/^EHLO/i.test(line) ? '250-smtp.test\r\n250 AUTH PLAIN LOGIN\r\n' : '502 no\r\n')
    }
  })
  socket.on('error', () => {})
}).listen(0, '127.0.0.1')
await once(smtp, 'listening')

process.env.SMTP_HOST = '127.0.0.1'
process.env.SMTP_PORT = String((smtp.address() as AddressInfo).port)
process.env.SMTP_USER = 'alerts@example.com'
process.env.SMTP_PASS = 'not-a-password'
process.env.ALERT_FROM = 'nexus@example.com'
process.env.ALERT_TO = 'me@example.com'
const { observe } = await import('./alerts.ts')

test('with a login set, a server that offers no STARTTLS never receives the login or the mail', async () => {
  observe('https://a.test', 'Sonarr', false, '')
  observe('https://a.test', 'Sonarr', false, '')
  for (let i = 0; i < 100 && !closed.length; i++) await new Promise(resolve => setTimeout(resolve, 20))
  await closed[0]
  smtp.close()
  assert.ok(received.some(l => /^EHLO/i.test(l)), 'the client did connect')
  assert.deepEqual(received.filter(l => /^(AUTH|MAIL|DATA)/i.test(l)), [])
})

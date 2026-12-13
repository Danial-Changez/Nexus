import assert from 'node:assert/strict'
import { test } from 'node:test'
import { alerter } from './alerts.ts'

function mailbox() {
  const sent: string[] = []
  return { sent, observe: alerter(async subject => sent.push(subject)) }
}

test('one failed check sends nothing; the second in a row sends one alert, and more failures send no more', () => {
  const { sent, observe } = mailbox()
  observe('https://a.test', 'Sonarr', false, '')
  assert.deepEqual(sent, [])
  observe('https://a.test', 'Sonarr', false, '')
  assert.deepEqual(sent, ['Nexus: Sonarr is down'])
  for (let i = 0; i < 5; i++) observe('https://a.test', 'Sonarr', false, '')
  assert.equal(sent.length, 1)
})

test('recovery mails once, and only after an alert went out', () => {
  const { sent, observe } = mailbox()
  observe('https://a.test', 'Sonarr', false, '')
  observe('https://a.test', 'Sonarr', true, '')
  observe('https://a.test', 'Sonarr', false, '')
  assert.deepEqual(sent, [], 'failures separated by a pass are not consecutive')

  observe('https://a.test', 'Sonarr', false, '')
  observe('https://a.test', 'Sonarr', true, 'back')
  observe('https://a.test', 'Sonarr', true, 'back')
  assert.deepEqual(sent, ['Nexus: Sonarr is down', 'Nexus: Sonarr is back up'])

  observe('https://a.test', 'Sonarr', false, '')
  observe('https://a.test', 'Sonarr', false, '')
  assert.equal(sent.at(-1), 'Nexus: Sonarr is down', 'a new outage alerts again')
})

test('each check keeps its own count', () => {
  const { sent, observe } = mailbox()
  observe('https://a.test', 'Sonarr', false, '')
  observe('https://b.test', 'Radarr', false, '')
  assert.deepEqual(sent, [])
})

test('a mail that fails to send is logged, not thrown into the check loop', async () => {
  const observe = alerter(async () => { throw new Error('connection refused') })
  observe('x', 'X', false, '')
  assert.doesNotThrow(() => observe('x', 'X', false, ''))
  await new Promise(resolve => setImmediate(resolve))
})

test('a down alert that fails to send is sent again on the next failed check', async () => {
  const sent: string[] = []
  let smtpUp = false
  const observe = alerter(async subject => {
    if (!smtpUp) throw new Error('SMTP unreachable')
    sent.push(subject)
  })
  observe('https://a.test', 'Sonarr', false, '')
  observe('https://a.test', 'Sonarr', false, '')
  await new Promise(setImmediate)
  smtpUp = true
  observe('https://a.test', 'Sonarr', false, '')
  observe('https://a.test', 'Sonarr', true, '')
  assert.deepEqual(sent, ['Nexus: Sonarr is down', 'Nexus: Sonarr is back up'])
})

function controlled() {
  const mails: { subject: string; text: string; settle: (ok: boolean) => void }[] = []
  const observe = alerter((subject, text) => new Promise((resolve, reject) => {
    mails.push({ subject, text, settle: ok => ok ? resolve(undefined) : reject(new Error('SMTP timed out')) })
  }))
  return { mails, observe, subjects: () => mails.map(m => m.subject.replace('Nexus: Sonarr is ', '')) }
}
const tick = () => new Promise(setImmediate)

test('a recovery mail that fails is sent again, with its own text, on the next passing check', async () => {
  const { mails, observe } = controlled()
  observe('https://a.test', 'Sonarr', false, '')
  observe('https://a.test', 'Sonarr', false, 'failing')
  observe('https://a.test', 'Sonarr', true, 'answered at 10:00')
  mails[1].settle(false)
  await tick()
  observe('https://a.test', 'Sonarr', false, '')
  observe('https://a.test', 'Sonarr', true, 'answered at 10:01')
  observe('https://a.test', 'Sonarr', true, 'answered at 10:02')
  assert.deepEqual(mails.map(m => m.text), ['failing', 'answered at 10:00', 'answered at 10:00'])
})

test('a down mail that fails late does not reopen a newer outage', async () => {
  const { mails, observe, subjects } = controlled()
  for (const ok of [false, false, true, false, false]) observe('https://a.test', 'Sonarr', ok, '')
  mails[0].settle(false)
  await tick()
  observe('https://a.test', 'Sonarr', false, '')
  assert.deepEqual(subjects(), ['down', 'back up', 'down'])
})

test('a recovery mail that fails late is dropped once a newer outage has alerted', async () => {
  const { mails, observe, subjects } = controlled()
  for (const ok of [false, false, true, false, false]) observe('https://a.test', 'Sonarr', ok, '')
  mails[2].settle(false)
  await tick()
  mails[1].settle(false)
  await tick()
  observe('https://a.test', 'Sonarr', true, '')
  assert.deepEqual(subjects(), ['down', 'back up', 'down'])
})

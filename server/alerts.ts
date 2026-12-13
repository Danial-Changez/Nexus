import nodemailer from 'nodemailer'
import { logger } from './log.ts'

const log = logger('alerts')
const FAILS_BEFORE_ALERT = 2

export type Send = (subject: string, text: string) => Promise<unknown>
export type Observe = (key: string, label: string, ok: boolean, detail: string) => void

interface AlertState { fails: number; alerted: boolean; outage: number; owed?: string }

export function alerter(send: Send): Observe {
  const state = new Map<string, AlertState>()
  const mail = (subject: string, text: string, onError: () => void) => {
    send(subject, text).catch((err: Error) => {
      log.error(`Could not send "${subject}": ${err.message}`)
      onError()
    })
  }
  return (key, label, ok, detail) => {
    const s = state.get(key) ?? { fails: 0, alerted: false, outage: 0 }
    state.set(key, s)
    const outage = s.outage
    if (ok) {
      const text = s.alerted ? detail : s.owed
      s.fails = 0
      s.alerted = false
      s.owed = undefined
      if (text !== undefined) mail(`Nexus: ${label} is back up`, text, () => { if (s.outage === outage) s.owed = text })
    } else if (++s.fails >= FAILS_BEFORE_ALERT && !s.alerted) {
      s.alerted = true
      s.owed = undefined
      const id = ++s.outage
      mail(`Nexus: ${label} is down`, detail, () => { if (s.outage === id) s.alerted = false })
    }
  }
}

export const fmtTime = (ms: number): string =>
  new Date(ms).toLocaleString('en-US', { timeZone: process.env.TZ || 'UTC', dateStyle: 'medium', timeStyle: 'short' })

function mailer(): Send | null {
  const { SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, ALERT_FROM, ALERT_TO } = process.env
  if (!SMTP_HOST || !ALERT_FROM || !ALERT_TO) {
    log.info('Email alerts are off: set SMTP_HOST, ALERT_FROM and ALERT_TO to turn them on')
    return null
  }
  const secure = /^(1|true|yes)$/i.test(SMTP_SECURE ?? '')
  const transport = nodemailer.createTransport({
    host: SMTP_HOST,
    port: Number(SMTP_PORT) || (secure ? 465 : 587),
    secure,
    auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined,
    requireTLS: Boolean(SMTP_USER),
  })
  log.info(`Email alerts go to ${ALERT_TO} through ${SMTP_HOST}`)
  return (subject, text) => transport.sendMail({ from: ALERT_FROM, to: ALERT_TO, subject, text })
}

const send = mailer()
export const observe: Observe = send ? alerter(send) : () => {}

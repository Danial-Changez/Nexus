import { Router, type Request, type Response } from 'express'
import { fmtTime, observe } from './alerts.ts'
import { hasToken } from './http.ts'
import { logger } from './log.ts'

const log = logger('heartbeat')

/** A config.json heartbeats entry; interval and grace are in seconds. */
export interface HeartbeatJob { job: string; name?: string; interval: number; grace?: number }
interface JobState { name: string; interval: number; grace: number; since: number; lastBeat?: number }

const jobs = new Map<string, JobState>()

const seconds = (v: unknown, min: number) => typeof v === 'number' && Number.isFinite(v) && v >= min

export function initHeartbeats(list: HeartbeatJob[], now = Date.now()): void {
  if (!Array.isArray(list)) return log.warn('Ignoring heartbeats in config.json: it must be a list')
  for (const j of list) {
    const valid = typeof j?.job === 'string' && /^[\w.-]+$/.test(j.job)
      && seconds(j.interval, Number.MIN_VALUE) && (j.grace === undefined || seconds(j.grace, 0))
    if (!valid) {
      log.warn(`Skipping heartbeat ${JSON.stringify(j?.job)}: it needs a job id of letters, digits, ".", "_" or "-", `
               + 'an interval in seconds and an optional grace in seconds')
      continue
    }
    jobs.set(j.job, { name: j.name ?? j.job, interval: j.interval, grace: j.grace ?? 0, since: now })
  }
  if (jobs.size) log.info(`Expecting heartbeats from ${jobs.size} job(s)`, [...jobs.keys()])
  if (jobs.size && !process.env.NEXUS_HEARTBEAT_TOKEN) log.warn('NEXUS_HEARTBEAT_TOKEN is unset: every beat is refused')
}

const deadline = (s: JobState) => (s.lastBeat ?? s.since) + (s.interval + s.grace) * 1000
const dur = (secs: number) =>
  secs % 3600 === 0 ? `${secs / 3600} h` : secs % 60 === 0 ? `${secs / 60} min` : `${secs} s`

export function heartbeats(now = Date.now()) {
  return [...jobs].map(([job, s]) => ({
    job,
    name: s.name,
    interval: s.interval,
    lastBeat: s.lastBeat,
    late: now > deadline(s),
  }))
}

function report(job: string, s: JobState, now: number): void {
  const onTime = now <= deadline(s)
  const last = s.lastBeat ? fmtTime(s.lastBeat) : `${fmtTime(s.since)}, when Nexus started`
  observe(`heartbeat:${job}`, s.name, onTime, onTime
    ? `${s.name} sent a heartbeat at ${last}.`
    : `No heartbeat from ${s.name} since ${last}. `
      + `It should send one every ${dur(s.interval)}, plus ${dur(s.grace)} grace.`)
}

export function checkHeartbeats(now = Date.now()): void {
  for (const [job, s] of jobs) report(job, s, now)
}

function beat(req: Request, res: Response): void {
  const disabled = 'Heartbeats are disabled until NEXUS_HEARTBEAT_TOKEN is set'
  if (!hasToken(req, res, process.env.NEXUS_HEARTBEAT_TOKEN, log, disabled)) return
  const job = String(req.params.job)
  const s = jobs.get(job)
  if (!s) {
    res.status(404).json({ error: `No heartbeat job "${job}" in config.json` })
    return
  }
  s.lastBeat = Date.now()
  report(job, s, s.lastBeat)
  res.json({ ok: true })
}

const router = Router()
router.route('/api/heartbeat/:job').get(beat).post(beat)
router.get('/api/heartbeats', (_req, res) => {
  res.json(heartbeats())
})

export const heartbeatMiddleware = router

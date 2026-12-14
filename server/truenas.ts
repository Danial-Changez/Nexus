import { usage, type Usage } from './proxmox.ts'

const CALL_TIMEOUT_MS = 10_000

type Call = ((method: string, params?: unknown[]) => Promise<any>) & { close: () => void }
interface Pending { resolve: (value: unknown) => void; reject: (err: Error) => void }
interface Dataset { id: string; used?: { parsed?: number }; available?: { parsed?: number } }

export function largestPool(datasets: Dataset[]): Usage {
  const roots = datasets
    .filter(d => !d.id.includes('/'))
    .map(d => ({ used: d.used?.parsed ?? 0, free: d.available?.parsed ?? 0 }))
    .sort((a, b) => b.used - a.used)
  if (!roots.length) throw new Error('TrueNAS reported no pools')
  return usage(roots[0].used, roots[0].used + roots[0].free)
}

export function connect(url: string, username: string, apiKey: string, onClose = () => {},
                        timeoutMs = CALL_TIMEOUT_MS): Promise<Call> {
  const ws = new WebSocket(`${url.replace(/^http/, 'ws')}/api/current`)
  const pending = new Map<number, Pending>()
  let nextId = 0
  return new Promise((resolve, reject) => {
    const fail = (err: Error) => {
      clearTimeout(connectTimer)
      ws.close()
      onClose()
      for (const p of pending.values()) p.reject(err)
      pending.clear()
      reject(err)
    }
    const send = (method: string, params: unknown[] = []) => new Promise((res, rej) => {
      if (ws.readyState !== WebSocket.OPEN) return rej(new Error('TrueNAS connection closed'))
      const id = ++nextId
      const timer = setTimeout(() => fail(new Error(`TrueNAS ${method} timed out`)), timeoutMs)
      const settle = <A>(fn: (a: A) => void) => (a: A) => { clearTimeout(timer); fn(a) }
      pending.set(id, { resolve: settle(res), reject: settle(rej) })
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
    const call: Call = Object.assign(send, { close: () => fail(new Error('TrueNAS session closed')) })
    const connectTimer = setTimeout(() => fail(new Error('TrueNAS did not answer')), timeoutMs)
    ws.onmessage = e => {
      let msg
      try {
        msg = JSON.parse(String(e.data))
      } catch {
        return fail(new Error('TrueNAS sent a message that is not JSON'))
      }
      const p = pending.get(msg?.id)
      if (!p) return
      pending.delete(msg.id)
      if (msg.error) p.reject(new Error(msg.error.data?.reason || msg.error.message))
      else p.resolve(msg.result)
    }
    ws.onerror = () => fail(new Error('TrueNAS connection failed: check TRUENAS_URL and its certificate'))
    ws.onclose = () => fail(new Error('TrueNAS closed the connection'))
    ws.onopen = () => {
      clearTimeout(connectTimer)
      call('auth.login_ex', [{ mechanism: 'API_KEY_PLAIN', username, api_key: apiKey }])
        .then(login => {
          if (login?.response_type !== 'SUCCESS') throw new Error(`TrueNAS login: ${login?.response_type}`)
          resolve(call)
        })
        .catch(fail)
    }
  })
}

const { TRUENAS_URL, TRUENAS_API_USER, TRUENAS_API_KEY } = process.env
let session: Promise<Call> | null = null

export async function truenasDisk(): Promise<Usage> {
  if (!TRUENAS_URL || !TRUENAS_API_USER || !TRUENAS_API_KEY) throw new Error('TrueNAS not configured')
  if (!TRUENAS_URL.startsWith('https://')) throw new Error('TRUENAS_URL must start with https://')
  return poolUsage(TRUENAS_URL, TRUENAS_API_USER, TRUENAS_API_KEY)
}

export async function poolUsage(url: string, username: string, apiKey: string, timeoutMs?: number): Promise<Usage> {
  const current = session ??= connect(url, username, apiKey, () => {
    if (session === current) session = null
  }, timeoutMs)
  const call = await current
  const datasets = await call('pool.dataset.query', [[], { extra: { flat: false, retrieve_children: false } }])
    .catch((err: Error) => {
      call.close()
      throw err
    })
  return largestPool(datasets)
}

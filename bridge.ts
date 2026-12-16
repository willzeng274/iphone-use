import type { CommandParams } from './lib/control.ts'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, chmodSync, writeFileSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { Device, Problem, check } from './lib/device.ts'
import { Preview } from './lib/preview.ts'
import { Control } from './lib/control.ts'
import { Session } from './lib/session.ts'
import { model, serviceTier, closePlanner, warmPlanner, timing } from './lib/codex.ts'

interface BridgeRequest {
  id: number
  method: string
  params?: CommandParams
}
interface PanelRequest {
  id?: number
  method: string
  params?: Omit<CommandParams, 'wav'> & { wav?: string }
}

process.umask(0o077)
const runtime = homedir() + '/Library/Application Support/iPhone Use'
mkdirSync(runtime + '/.local', { recursive: true, mode: 0o700 })
chmodSync(runtime, 0o700)
process.chdir(runtime)
const device = new Device(),
  control = new Control(device, new Session(runtime + '/session.json'))
const token = randomBytes(32).toString('hex')
const send = (obj: object) => {
  if (!closing && !process.stdout.destroyed) process.stdout.write(JSON.stringify(obj) + '\n')
}
let closing = false,
  owned = false,
  lastStatus = '',
  monitoring = false
const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  const reply = (obj: object, status = 200) => {
    response.writeHead(status, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify(obj))
  }
  const incoming = Buffer.from(request.headers.authorization || ''),
    expected = Buffer.from('Bearer ' + token)
  if (
    request.method !== 'POST' ||
    request.url !== '/rpc' ||
    request.headers.host !== '127.0.0.1:4387' ||
    request.headers.origin ||
    incoming.length !== expected.length ||
    !timingSafeEqual(incoming, expected)
  )
    return reply({ error: { message: 'Forbidden' } }, 403)
  let id = null
  try {
    const chunks = []
    let n = 0
    for await (const part of request) {
      n += part.length
      check(n < 12288, 'Too large.')
      chunks.push(part)
    }
    const body: BridgeRequest = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    check(
      Number.isSafeInteger(body.id) &&
        typeof body.method === 'string' &&
        body.method !== 'Agent.voice',
      'Bad method or id.',
    )
    id = body.id
    // A disconnected request can stop only the command it started.
    const previous = control.abort
    const work = control.run(body.method, body.params)
    const owner = control.abort
    if (owner && owner !== previous)
      response.once('close', () => {
        if (!response.writableEnded && control.abort === owner) control.stop()
      })
    const result = await work
    if (body.method === 'Device.status') {
      const planner = { model, requestedTier: serviceTier, ...timing, lastRun: control.lastRun }
      return reply({ id, result: { ...result, planner, preview: preview.status() } })
    }
    reply({ id, result })
  } catch (error) {
    reply(
      { id, error: { message: error instanceof Problem ? error.message : 'Invalid request.' } },
      400,
    )
  }
})
server.on('error', () => {
  send({ fatal: 'Port 4387 in use. Quit other controllers.' })
  shutdown()
})
server.listen(4387, '127.0.0.1', () => {
  owned = true
  writeFileSync('token', token, { mode: 0o600 })
  send({ model, serviceTier })
  warmPlanner(control.memory)
  heartbeat()
})
const preview = new Preview(control, (bytes, source) => {
  if (
    closing ||
    !bytes ||
    device.locked ||
    !device.sid ||
    (source === 'stream' && process.stdout.writableLength > 300000)
  )
    return false
  send({ frame: bytes.toString('base64'), source })
  return true
})
control.afterAction = (kind) => preview.afterAction(kind)
setInterval(() => {
  if (owned && !closing) preview.tick()
}, 250)
async function heartbeat() {
  if (!owned || closing || monitoring || control.waiting || Date.now() < control.retry) return
  monitoring = true
  try {
    await control.serial(async () => {
      await control.ready()
      if (!closing) preview.tick()
    })
  } catch {
    preview.reset()
  } finally {
    monitoring = false
  }
}
setInterval(heartbeat, 1150)
setInterval(() => {
  if (!owned || closing) return
  const status = control.status(true),
    key = JSON.stringify(status)
  if (key !== lastStatus) {
    send({ status })
    lastStatus = key
  }
}, 120)
const input = createInterface({ input: process.stdin })
input.on('line', async (line) => {
  let request: PanelRequest | undefined
  try {
    request = JSON.parse(line) as PanelRequest
    const { method, params = {}, id } = request
    if (method === 'Control.images') {
      control.imagesEnabled = params.allow === true
      return
    }
    if (method === 'Voice.discard') {
      control.discardPrefetch()
      control.drafts.discard()
      return
    }
    if (method === 'Voice.preview') {
      check(typeof params.ticket === 'number' && typeof params.wav === 'string', 'Invalid draft.')
      control.prime(params.ticket)
      if (!control.review && !device.locked && device.sid)
        control.drafts.start(params.ticket, Buffer.from(params.wav, 'base64'), (text) =>
          send({ preview: params.ticket, text }),
        )
      return
    }
    if (method === 'Control.steer') {
      control.steer()
      return
    }
    if (method === 'quit') return shutdown()
    if (method === 'Session.clear' && !control.busy) closePlanner()
    const { wav, ...fields } = params
    const payload: CommandParams = fields
    if (method === 'Agent.voice') {
      check(typeof wav === 'string', 'Missing audio.')
      payload.wav = Buffer.from(wav, 'base64')
    }
    const result = await control.run(method, payload, true)
    if (result && 'cleared' in result && result.cleared) {
      for (const key of Object.keys(timing) as (keyof typeof timing)[]) delete timing[key]
      warmPlanner(control.memory)
    }
    if (id) send({ id, result })
  } catch (error) {
    if (request?.id)
      send({
        id: request.id,
        error: error instanceof Problem ? error.message : 'Check the iPhone and try again.',
        partial: error instanceof Error && 'partial' in error ? error.partial : undefined,
        stopped: error instanceof Error && 'stopped' in error && error.stopped === true,
      })
  }
})
async function shutdown() {
  if (closing) return
  closing = true
  control.stop()
  closePlanner()
  preview.close()
  server.close()
  if (owned)
    try {
      unlinkSync('token')
    } catch {}
  const killer = setTimeout(() => {
    device.child?.kill('SIGKILL')
    process.exit()
  }, 3800)
  try {
    await Promise.race([control.tail, new Promise((resolve) => setTimeout(resolve, 450))])
    await device.shutdown()
  } finally {
    clearTimeout(killer)
    process.exit()
  }
}
input.on('close', shutdown)
process.stdout.on('error', shutdown)
for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(s, shutdown)

import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { Problem } from './device.js'

// The existing Appium install supplies ws on this Mac. An unavailable WebSocket
// falls back to the same authenticated HTTPS endpoint only before dispatch.
let WebSocket
try {
  WebSocket = createRequire(
    homedir() + '/.appium/node_modules/appium-xcuitest-driver/package.json',
  )('ws')
} catch {}
let channel
export function closePlanner() {
  const old = channel
  channel = null
  old?.socket.terminate()
}
export function connect(auth, id) {
  if (!WebSocket) return null
  const key = createHash('sha256').update(auth.headers.Authorization).update(id).digest('hex')
  if (
    channel &&
    channel.key === key &&
    channel.socket.readyState <= 1 &&
    Date.now() - channel.opened < 45 * 60 * 1000
  )
    return channel
  closePlanner()
  const socket = new WebSocket('wss://chatgpt.com/backend-api/codex/responses', {
    headers: {
      ...auth.headers,
      session_id: id,
      originator: 'iphone_use',
      'OpenAI-Beta': 'responses_websockets=2026-02-06',
    },
    followRedirects: false,
    handshakeTimeout: 3000,
    maxPayload: 1024 * 1024,
    perMessageDeflate: false,
  })
  const ready = new Promise((resolve) => {
    socket.once('open', () => resolve(true))
    socket.on('error', () => resolve(false))
    socket.once('close', () => {
      if (channel?.socket === socket) channel = null
      resolve(false)
    })
  })
  channel = { socket, ready, opened: Date.now(), key }
  return channel
}

export async function events(auth, id, request, signal) {
  signal.throwIfAborted()
  const c = connect(auth, id)
  if (!c) return null
  const abort = () => c.socket.terminate()
  signal.addEventListener('abort', abort, { once: true })
  if (!(await c.ready) || c.socket.readyState !== 1) {
    signal.removeEventListener('abort', abort)
    signal.throwIfAborted()
    return null
  }
  const { stream, ...body } = request
  const socket = c.socket
  return new ReadableStream({
    start(controller) {
      let done = false
      function cleanup() {
        done = true
        signal.removeEventListener('abort', abort)
        socket.off('message', message)
        socket.off('close', broken)
        socket.off('error', broken)
      }
      function broken() {
        if (done) return
        cleanup()
        socket.terminate()
        controller.error(new Problem('Codex disconnected. Please try again.'))
      }
      function message(bytes) {
        let event
        try {
          event = JSON.parse(bytes.toString())
        } catch {
          return broken()
        }
        if (
          ![
            'response.output_text.delta',
            'response.completed',
            'error',
            'response.failed',
            'response.incomplete',
            'response.refusal.done',
          ].includes(event.type)
        )
          return
        controller.enqueue(Buffer.from('data: ' + JSON.stringify(event) + '\n'))
        if (event.type !== 'response.output_text.delta') {
          cleanup()
          controller.close()
          if (event.type !== 'response.completed') socket.terminate()
        }
      }
      socket.on('message', message)
      socket.once('close', broken)
      socket.once('error', broken)
      socket.send(JSON.stringify({ ...body, type: 'response.create' }), (error) => {
        if (error) broken()
      })
    },
    cancel() {
      socket.terminate()
    },
  })
}

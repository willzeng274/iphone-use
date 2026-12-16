import assert from 'node:assert/strict'
import type { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import type { ActionInputs, CommandResult, DeviceStatus, ReviewDetails } from '../../lib/types.ts'

interface PanelEvent {
  id?: number
  status?: DeviceStatus & { review?: ReviewDetails & { id: string } }
  result?: CommandResult
  stopped?: boolean
  error?: string
  preview?: number
  fatal?: boolean
  // Isolated offline child diagnostics
  port?: number
  pressed?: string[]
  transcribe?: boolean
  plan?: boolean
  sharedImage?: boolean
}

// Exercise the native panel's actual newline-delimited protocol. Drop video
// immediately. Only count frames, never print or save one.
export function panel(child: ChildProcess) {
  assert.ok(child.stdin && child.stdout, 'The controller requires piped stdio')
  const { stdin, stdout } = child
  const lines = createInterface({ input: stdout })
  const events: PanelEvent[] = []
  let id = 0,
    frames = 0,
    status: PanelEvent['status'],
    closed = false
  child.on('exit', () => {
    closed = true
  })
  child.on('message', (obj) => {
    if (obj && typeof obj === 'object') events.push(obj as PanelEvent)
  })
  lines.on('line', (line) => {
    if (line.startsWith('{"frame"')) {
      frames++
      return
    }
    const obj: PanelEvent = JSON.parse(line)
    if (obj.status) status = obj.status
    if (obj.fatal) events.push({ fatal: true })
    else events.push(obj)
  })
  function send(method: string, params: object = {}, id = 0) {
    stdin.write(JSON.stringify({ method, params, id }) + '\n')
  }
  async function until(predicate: (event: PanelEvent) => unknown, ms = 5000) {
    const start = performance.now()
    for (;;) {
      const item = events.find(predicate)
      if (item) return item
      if (closed || events.some((e) => e.fatal))
        throw Error('Controller stopped before the expected event')
      if (performance.now() - start > ms) throw Error('Controller response timeout')
      await sleep(12)
    }
  }
  async function request(
    method: keyof ActionInputs | 'Agent.voice' | 'Device.status',
    params: object = {},
    ms?: number,
  ) {
    const ticket = ++id
    send(method, params, ticket)
    return until((m) => m.id === ticket, ms)
  }
  async function close() {
    if (closed) return
    const exit = once(child, 'exit')
    const timer = setTimeout(() => child.kill('SIGKILL'), 7000)
    try {
      send('quit')
      stdin.end()
      const [code] = await exit
      if (code !== 0) throw Error('Unclean controller shutdown')
    } finally {
      clearTimeout(timer)
    }
  }
  return {
    send,
    request,
    events,
    until,
    close,
    get status() {
      return status
    },
    get frames() {
      return frames
    },
  }
}

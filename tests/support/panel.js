import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { once } from 'node:events'

// Exercise the native panel's actual newline-delimited protocol. Drop video
// immediately. Only count frames, never print or save one.
export function panel(child) {
  const lines = createInterface({ input: child.stdout })
  const events = []
  let id = 0,
    frames = 0,
    status = {},
    closed = false
  child.on('exit', () => {
    closed = true
  })
  child.on('message', (obj) => events.push(obj))
  lines.on('line', (line) => {
    if (line.startsWith('{"frame"')) {
      frames++
      return
    }
    const obj = JSON.parse(line)
    if (obj.status) status = obj.status
    if (obj.fatal) events.push({ fatal: true })
    else events.push(obj)
  })
  function send(method, params = {}, id = 0) {
    child.stdin.write(JSON.stringify({ method, params, id }) + '\n')
  }
  async function until(predicate, ms = 5000) {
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
  async function request(method, params = {}, ms) {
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
      child.stdin.end()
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

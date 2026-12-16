import { createInterface } from 'node:readline'
import { call } from './client.ts'

const terminal = !!process.stdin.isTTY
const input = createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal,
  historySize: 0,
  prompt: 'iPhone › ',
})
let active = false
input.on('SIGINT', () => {
  if (active) call('Control.stop').catch(() => {})
  else input.close()
})
if (terminal) {
  console.log('Enter an iPhone instruction. Use .status, .quit or Ctrl-C to stop.')
  input.prompt()
}
for await (const line of input) {
  const text = line.trim()
  if (text === '.quit') break
  try {
    if (text === '.status') {
      const s = await call('Device.status')
      console.log(s.connection, s.locked ? 'locked' : s.phase || 'idle')
    } else if (text) {
      active = true
      const r = await call('Agent.run', { text })
      console.log(r.verified ? 'Verified' : 'Check the phone', r.results.length, 'step(s)')
    }
  } catch (e) {
    console.error(e instanceof Error ? e.message : 'Controller failed.')
  } finally {
    active = false
  }
  if (terminal) input.prompt()
}
input.close()

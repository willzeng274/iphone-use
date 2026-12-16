// Compile only. Never send real actions during type checking.
import { call } from '../../examples/client.ts'
import type { Action, Step } from '../../lib/types.ts'

export async function clientContract() {
  const status = await call('Device.status')
  const locked: boolean = status.locked
  const result = await call('Agent.run', { text: 'Open Clock' })
  const verified: boolean = result.verified
  await call('Input.tap', { label: 'Stopwatch' })
  await call('Input.tap', { x: 22, y: 10 })
  await call('Accessibility.snapshot', { region: 'bottom', limit: 10 })
  // @ts-expect-error a tap must name a target or give both coordinates
  await call('Input.tap', { x: 42 })
  // @ts-expect-error coordinates and labels are mutually exclusive
  await call('Input.tap', { x: 42, y: 11, label: 'button' })
  // @ts-expect-error instructions are required
  await call('Agent.run')
  // @ts-expect-error confirmation is available only to the native panel
  await call('Control.confirm', { allow: true })
  // @ts-expect-error a model observation cannot be dispatched as a phone action
  const action: Action = { kind: 'observe' }
  // @ts-expect-error invalid directions do not represent a phone gesture
  const invalid: Step = { kind: 'scroll', direction: 'diagonal' }
  return { locked, verified, action, invalid }
}

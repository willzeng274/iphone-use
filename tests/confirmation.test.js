import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { Control } from '../lib/control.js'
import { decodePlan } from '../lib/intent.js'

const ask = { action: 'confirm', target: 'Give the app full access to your account?' }
const tap = { action: 'tap', target: 'Allow' }
const request = { text: 'Click Allow.' }
function setup(steps) {
  const calls = []
  const d = {
    size: { width: 440, height: 956 },
    app: 'demo',
    label: 'Allow',
    connect: async () => {},
    cmd: async () => false,
    active: async () => d.app,
    tree: async () => ({
      type: 'Alert',
      label: 'Would like to access your location',
      rect: { x: 0, y: 0, width: 440, height: 800 },
      isVisible: true,
      isEnabled: true,
      children: [
        {
          type: 'Button',
          label: d.label,
          rect: { x: 30, y: 50, width: 120, height: 40 },
          isEnabled: true,
          isVisible: true,
        },
      ],
    }),
    mobile: async (name, p) => {
      calls.push([name, p])
      d.label = 'Done'
    },
  }
  const c = new Control(d)
  c.repl.model = async () => decodePlan({ steps }, request.text)
  return { c, d, calls }
}
test('planner confirmation is optional, even for a button that matched the old keywords', async () => {
  const { c, calls } = setup([tap])
  c.approve = () => assert.fail('No confirm tool requested')
  assert.equal((await c.run('Agent.run', request, true)).verified, true)
  assert.deepEqual(calls, [['tap', { x: 90, y: 70 }]])
})
test('same control with a confirm tool pauses, binds to one action, and resumes once', async () => {
  const { c, calls } = setup([ask, tap])
  const pending = c.run('Agent.run', request, true)
  await tick()
  assert.equal(c.review.reason, ask.target)
  assert.equal(c.review.action, 'Tap “Allow”')
  assert.equal(calls.length, 0)
  const id = c.review.id
  c.confirm({ id, allow: true })
  assert.equal((await pending).verified, true)
  assert.throws(() => c.confirm({ id, allow: true }))
  assert.equal(calls.length, 1)
})
test('denial or a changed screen cancels the rest of the plan', async () => {
  for (const changed of [false, true]) {
    const { c, d, calls } = setup([ask, tap, { action: 'home', target: '' }])
    const pending = c.run('Agent.run', request, true)
    await tick()
    if (changed) d.label = 'Delete'
    c.confirm({ id: c.review.id, allow: changed })
    await assert.rejects(pending, changed ? /changed/ : /Cancelled/)
    assert.deepEqual(calls, [])
  }
})
test('malformed requests for approval fail before execution', () => {
  for (const steps of [
    [ask],
    [ask, ask, tap],
    [ask, { action: 'observe', target: '' }],
    [{ ...ask, target: '' }, tap],
    [{ ...ask, target: 'fake\ninfo' }, tap],
  ])
    assert.throws(() => decodePlan({ steps }, request.text))
})

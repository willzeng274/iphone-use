import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as sleep, setImmediate as tick } from 'node:timers/promises'
import { Control } from '../lib/control.ts'
import { decodePlan, validate } from '../lib/intent.ts'
import type { TreeNode } from '../lib/types.ts'
import { waitForTarget } from '../lib/wait.ts'
import { stubDevice, type MobileCall } from './support/device.ts'

const size = { width: 440, height: 956 }
const button = (label: string, extra = {}) => ({
  type: 'Button',
  label,
  rect: { x: 50, y: 60, width: 100, height: 48 },
  isVisible: true,
  isEnabled: true,
  ...extra,
})
function fixture(frames: TreeNode[][]) {
  const calls: MobileCall[] = []
  const d = stubDevice({
    size,
    connect: async () => {},
    cmd: async () => false,
    active: async (): Promise<string> => d.app,
    app: 'app',
    tree: async () => {
      const children = frames.length > 1 ? frames.shift() : frames[0]
      return { type: 'Application', children }
    },
    mobile: async (name, p) => calls.push([name, p]),
  })
  const c = new Control(d)
  return { c, d, calls }
}

test('once visible plans one local operation and never auto repeats the tap', () => {
  const steps = decodePlan(
    { steps: ['waitFor', 'tap', 'tap'].map((action) => ({ action, target: 'Search' })) },
    'Tap Search once visible',
  )
  assert.deepEqual(steps, [{ kind: 'waitTap', label: 'Search' }])
  for (const label of ['@center', '34,79', 'Apple Account', ''])
    assert.throws(() => validate({ kind: 'waitTap', label }))
  for (const timeoutMs of [0, 10, -5, 60000, 1.1, '10'])
    assert.throws(() => validate({ kind: 'waitFor', label: 'Games', timeoutMs }))
})
test('one model turn waits through hidden and disabled controls, then acts exactly once', async () => {
  const { c, calls } = fixture([
    [button('Search', { isVisible: false })],
    [button('Search', { isEnabled: false })],
    [button('Search')],
    [button('Back')],
  ])
  let plans = 0
  c.repl.model = async () => {
    plans++
    return [{ kind: 'waitTap', label: 'Search' }]
  }
  const result = await c.run('Agent.run', { text: 'Tap Search once visible' })
  assert.equal(plans, 1)
  assert.equal(result.verified, true)
  assert.deepEqual(calls, [['tap', { x: 100, y: 84 }]])
})
test('passive waits never tap and do not mistake disabled for gone', async () => {
  const { c, calls } = fixture([
    [button('Search', { isEnabled: false })],
    [button('Search', { isEnabled: false })],
    [],
  ])
  assert.equal((await c.run('Accessibility.waitFor', { label: 'Search' })).verified, true)
  assert.equal((await c.run('Accessibility.waitGone', { label: 'Search' })).verified, true)
  assert.deepEqual(calls, [])
})
test('an ambiguous target, changed app, or credential screen cannot trigger a tap', async () => {
  for (const children of [
    [button('Games'), button('Games')],
    [button('Games'), button('Secret', { type: 'SecureTextField' })],
  ]) {
    const { c, calls } = fixture([children])
    await assert.rejects(c.run('Input.tapWhenVisible', { label: 'Games' }))
    assert.deepEqual(calls, [])
  }
  const { c, calls, d } = fixture([[button('Games')]])
  let active = 0
  d.active = async () => (++active === 1 ? 'app' : 'other')
  await assert.rejects(c.run('Input.tapWhenVisible', { label: 'Games' }), /App changed/)
  assert.deepEqual(calls, [])
})
test('sensitive targets still wait for native confirmation', async () => {
  const { c, calls } = fixture([[button('Send')]])
  const task = c.run('Input.tapWhenVisible', { label: 'Send' })
  await tick()
  assert.ok(c.review)
  c.stop()
  await assert.rejects(task, /Stopped/)
  assert.deepEqual(calls, [])
})
test('timeout stops the whole instruction even if an in-flight read later finds the target', async () => {
  const { c, d, calls } = fixture([[]])
  let release!: (value: TreeNode) => void,
    turns = 0
  d.tree = () =>
    new Promise((resolve) => {
      release = resolve
    })
  c.repl.model = async () => {
    turns++
    return [{ kind: 'waitTap', label: 'Search', timeoutMs: 250 }, { kind: 'home' }]
  }
  const t = c.run('Agent.run', { text: 'wait then go home' })
  await assert.rejects(t, /Timed out/)
  assert.equal(c.busy, false)
  release(button('Search'))
  await c.tail
  assert.equal(turns, 1)
  assert.deepEqual(calls, [])
})
test('stop or spoken interruption cancels a wait and subsequent actions', async () => {
  for (const steer of [false, true]) {
    const { c, calls } = fixture([[], [button('Search')]])
    c.repl.model = async () => [{ kind: 'waitTap', label: 'Search' }, { kind: 'home' }]
    const task = c.run('Agent.run', { text: 'Tap Search when ready and go home' }, true)
    await tick()
    assert.equal(c.phase, 'Waiting')
    if (steer) c.steer()
    else c.stop()
    await assert.rejects(task, (e) => e instanceof Error && 'stopped' in e && e.stopped === !steer)
    assert.deepEqual(calls, [])
    assert.equal((await c.run('Accessibility.waitFor', { label: 'Search' })).verified, true)
  }
})
test('local polling never overlaps reads or clicks a stale offscreen control', async () => {
  let n = 0,
    reading = false
  const result = await waitForTarget(
    { kind: 'waitTap', label: 'Search' },
    {
      signal: new AbortController().signal,
      size,
      interval: 5,
      read: async () => {
        assert.equal(reading, false)
        reading = true
        await sleep(15)
        reading = false
        return {
          app: 'app',
          fingerprint: 'wait',
          nodes: [
            {
              ...button('Search'),
              enabled: true,
              rect: { x: ++n === 1 ? -800 : 50, y: 60, width: 100, height: 48 },
            },
          ],
        }
      },
    },
  )
  assert.equal(n, 2)
  assert.deepEqual(result.waitPoint, { x: 100, y: 84 })
})

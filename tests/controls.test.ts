import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Control } from '../lib/control.ts'
import { decodePlan } from '../lib/intent.ts'
import { observation } from '../lib/repl.ts'
import type { Step, TreeNode } from '../lib/types.ts'
import { stubDevice, type MobileCall } from './support/device.ts'
import { voiceInput } from './support/voice.ts'

const key = (label: string, x: number, y: number, type = 'Key') => ({
  type,
  label,
  rect: { x, y, width: 44, height: 48 },
  isVisible: true,
  isEnabled: true,
})
function setup(children: TreeNode[], app = 'any.example') {
  const calls: MobileCall[] = []
  const d = stubDevice({
    size: { width: 956, height: 440 },
    connect: async () => {},
    active: async (): Promise<string> => d.app,
    app,
    cmd: async () => false,
    tree: async () => ({
      type: 'Application',
      children: [key('private display ' + calls.length, 20, 30, 'StaticText'), ...children],
    }),
    mobile: async (name, p) => calls.push([name, p]),
  })
  const c = new Control(d)
  return { d, c, calls }
}
const observe: Step = { kind: 'observe' },
  tap = (label: string): Step => ({ kind: 'tap', label })
test('the model can select any observed legend by ref with no app or symbol mapping', async () => {
  for (const label of ['Point', 'Decimal Separator', 'Virgule']) {
    const { c, calls } = setup([key('0', 200, 356), key(label, 456, 364), key('Equals', 600, 364)])
    c.drafts.finish = async () => 'Click the dot.'
    c.repl.model = async (_, _s, { progress }) => {
      if (!progress) return [observe]
      const { visible, viewport } = progress.observation!
      assert.deepEqual(viewport, { width: 956, height: 440 })
      assert.doesNotMatch(JSON.stringify(progress), /private display/)
      const item = visible.find((n) => n.label === label)
      assert.ok(item)
      assert.deepEqual([item.x, item.y], [478, 388])
      return decodePlan({ steps: [{ action: 'tap', target: item.ref }] }, 'Click the dot.')
    }
    assert.equal((await c.run('Agent.voice', voiceInput(), true)).verified, true)
    assert.deepEqual(calls, [['tap', { x: 478, y: 388 }]])
  }
})
test('ambiguous controls can be disambiguated by position and selected without sending coordinates as commands', async () => {
  const { c, calls } = setup([key('Play', 100, 200, 'Button'), key('Play', 200, 200, 'Button')])
  c.repl.model = async (_, _s, { progress }) => [
    tap(progress ? progress.observation!.visible.find((n) => n.x === 222)!.ref : 'Play'),
  ]
  assert.ok((await c.run('Agent.run', { text: 'Tap the right play button' })).verified)
  assert.deepEqual(calls, [['tap', { x: 222, y: 224 }]])
})
test('if a target moves before dispatch the model can inspect again, and no stale point is tapped', async () => {
  const button = key('Open', 100, 200, 'Button')
  const { c, calls } = setup([button])
  let n = 0
  c.repl.model = async (_, _s, { progress }) => {
    if (!progress) return [observe]
    const ref = progress.observation!.visible[0].ref
    if (++n === 1) button.rect.x = 300
    return [tap(ref)]
  }
  assert.ok((await c.run('Agent.run', { text: 'Tap Open' })).verified)
  assert.equal(n, 2)
  assert.deepEqual(calls, [['tap', { x: 322, y: 224 }]])
})
test('unavailable refs and changed apps never dispatch', async () => {
  for (const change of ['unknown', 'switch']) {
    const { c, d, calls } = setup([key('Play', 100, 200, 'Button')])
    c.repl.model = async (_, _s, { progress }) => {
      if (!progress) return [observe]
      if (change === 'switch') d.app = 'different'
      return [tap(change === 'switch' ? progress.observation!.visible[0].ref : '@c1_999')]
    }
    await assert.rejects(c.run('Agent.run', { text: 'Play' }), /reference|App changed/)
    assert.deepEqual(calls, [])
  }
})
test('private fields, suggestions, disabled controls and offscreen items stay out of observations', () => {
  const viewport = { width: 440, height: 956 }
  const nodes = [
    key('Sensitive', 10, 20),
    key('Name', 20, 80, 'TextField'),
    key('keyboard', 20, 400, 'Keyboard'),
    key('Home', 600, 300, 'Button'),
    { ...key('Delete', 20, 110, 'Button'), isEnabled: false },
  ].map((n) => ({ ...n, enabled: n.isEnabled, value: 'secret' }))
  assert.deepEqual(
    observation({ app: 'fixture', fingerprint: 'controls', nodes, viewport }, 'inspect').visible,
    [],
  )
})

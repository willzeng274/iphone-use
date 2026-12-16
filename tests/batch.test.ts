import assert from 'node:assert/strict'
import test from 'node:test'
import { dispatchKeys, keyPaths } from '../lib/batch.ts'
import { Control } from '../lib/control.ts'
import { decodePlan } from '../lib/intent.ts'
import { replaceDeviceMethods, stubDevice, type KeyPaths } from './support/device.ts'
import { voiceInput } from './support/voice.ts'

const key = (label: string, x: number, type = 'Key') => ({
  type,
  label,
  isEnabled: true,
  isVisible: true,
  rect: { x, y: 200, width: 60, height: 60 },
})
function rig() {
  const actions: KeyPaths[] = [],
    keys = [key('1', 10), key('Point', 90), key('5', 170)]
  const d = stubDevice({
    sid: 'test',
    size: { width: 440, height: 956 },
    connect: async () => {},
    active: async () => 'app',
    tree: async () => ({
      children: [...keys, key(actions.length ? '1.5' : '0', 10, 'StaticText')],
    }),
    cmd: async (name, p) => {
      if (name === '/actions') {
        assert.ok(p?.actions)
        actions.push(p.actions)
        return
      }
      return false
    },
  })
  const c = new Control(d)
  c.drafts.finish = async () => 'One point five'
  c.repl.model = async (text, _s, { progress }) => {
    assert.doesNotMatch(JSON.stringify(progress), /StaticText/)
    return decodePlan(
      {
        steps: [
          {
            action: 'tapSequence',
            target: progress!
              .observation!.visible.slice(0, 3)
              .map((n) => n.ref)
              .join(' '),
          },
        ],
      },
      text,
    )
  }
  return { c, d, keys, actions }
}
test('dictation supplies screen refs in the first turn and one ordered device call for a group', async () => {
  const { c, actions } = rig()
  const result = await c.run('Agent.voice', voiceInput(), true)
  assert.equal(result.verified, true)
  assert.equal(actions.length, 1)
  assert.deepEqual(
    actions[0].map((p) => p.actions[1].x),
    [40, 120, 200],
  )
  assert.equal(new Set(actions[0].map((p) => p.id)).size, 3)
  assert.deepEqual(
    actions[0].map((p) => p.actions[0].duration),
    [0, 160, 320],
  )
})
test('repeated presses get independent, non-overlapping touch paths', () => {
  const p = keyPaths([
    { x: 15, y: 50 },
    { x: 15, y: 50 },
  ])
  assert.notEqual(p[0].id, p[1].id)
  assert.ok(p[1].actions[0].duration! > p[0].actions[3].duration!)
})
test('no mixed-screen, unbound, raw-coordinate or confirmation batches', async () => {
  for (const target of ['@c0_1', '7,9', '@c0_2 @center', Array(13).fill('@c0_4').join(' ')]) {
    assert.throws(() => decodePlan({ steps: [{ action: 'tapSequence', target }] }, 'test'))
  }
  for (const type of ['Button', 'SecureTextField', 'Keyboard', 'Alert', 'TextField']) {
    const { c, keys, actions } = rig()
    if (type === 'Button') keys[1].type = type
    else keys.push(key('Other', 250, type))
    await assert.rejects(c.run('Agent.voice', voiceInput(), true))
    assert.equal(actions.length, 0)
  }
  assert.throws(() =>
    decodePlan(
      {
        steps: [
          { action: 'confirm', target: 'Check?' },
          { action: 'tapSequence', target: '@c1_1 @c1_2' },
        ],
      },
      'test',
    ),
  )
})
test('do not repeat a batch when a driver fails after dispatch', async () => {
  const { c, d, actions } = rig()
  const cmd = d.cmd.bind(d)
  replaceDeviceMethods(d, {
    cmd: async (n, p) => {
      const v = await cmd(n, p)
      if (n === '/actions') throw Error('disconnected')
      return v
    },
  })
  await assert.rejects(c.run('Agent.voice', voiceInput(), true), /disconnected/)
  assert.equal(actions.length, 1)
})

test('restore the driver setting after a failed batch and after a stop before dispatch', async () => {
  for (const stop of [false, true]) {
    const controller = new AbortController(),
      changes: number[] = []
    let attempts = 0
    const d = stubDevice({
      sid: 'test',
      cmd: async (path, p) => {
        if (path === '/actions') {
          attempts++
          throw Error('Driver failure')
        }
        if (!p) return { animationCoolOffTimeout: 2 }
        assert.ok(p.settings)
        changes.push(p.settings.animationCoolOffTimeout)
        if (stop) controller.abort()
      },
    })
    await assert.rejects(
      dispatchKeys(
        d,
        [
          { x: 10, y: 20 },
          { x: 50, y: 20 },
        ],
        controller.signal,
      ),
    )
    assert.deepEqual(changes, [0.12, 2])
    assert.equal(attempts, stop ? 0 : 1)
  }
})
test('a fresh expression can use two reset presses followed by ten keys', () => {
  const refs = Array(12).fill('@c0_1')
  const [step] = decodePlan(
    { steps: [{ action: 'tapSequence', target: refs.join(' ') + ' | 11.25+2.5 | 13.75' }] },
    'test',
  )
  assert.equal(step.kind, 'tapSequence')
  assert.equal(step.refs.length, 12)
  assert.deepEqual(step.expected, ['11.25+2.5', '13.75'])
})

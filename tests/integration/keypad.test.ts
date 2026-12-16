import assert from 'node:assert/strict'
import test from 'node:test'
import { Control } from '../../lib/control.ts'
import { decodePlan } from '../../lib/intent.ts'
import { Drafts } from '../../lib/speech.ts'
import { stubDevice, type KeyPaths } from '../support/device.ts'
import { voiceInput } from '../support/voice.ts'

const math = 'Clear > Clear > 2 > 9 > Multiply > 1 > Point > 1 > 5 > Equals | 29×1.15 | 33.35'
const names = ['1', '2', '5', '9', 'Multiply', 'Point', 'Equals', 'Clear']
const label = (v: string, y: number) => ({
  type: 'StaticText',
  value: v,
  isVisible: true,
  rect: { x: 20, y, width: 180, height: 30 },
})
function fixture({ landscape = false, shift = 0, drop = -1, settle = 0 } = {}) {
  const size = landscape ? { width: 956, height: 440 } : { width: 440, height: 956 }
  const keys = names.map((name, i) => ({
    type: 'Key',
    isVisible: true,
    isEnabled: true,
    label: name,
    rect: {
      x: 20 + ((i + shift) % names.length) * (landscape ? 110 : 50),
      y: landscape ? 300 : 700,
      width: 44,
      height: 46,
    },
  }))
  const calls: KeyPaths[] = []
  let content = ['28×1×1'],
    waiting = 0
  const d = stubDevice({
    sid: 'fixture',
    size,
    connect: async () => {},
    active: async () => 'app',
    tree: async () => ({
      children: [
        ...keys,
        ...(waiting-- > 0 ? ['29×1.15'] : content).map((v, i) => label(v, 50 + i * 48)),
      ],
    }),
    cmd: async (path, p) => {
      if (path === '/appium/device/is_locked') return false
      if (path === '/appium/settings') return { animationCoolOffTimeout: 2 }
      assert.equal(path, '/actions')
      assert.ok(p?.actions)
      calls.push(p.actions)
      // Independently hit-test the emitted coordinates against the simulated device.
      const input = p.actions.map((path) => {
        const { x, y } = path.actions.find((a) => a.type === 'pointerMove')!
        assert.ok(x !== undefined && y !== undefined)
        return keys.find(
          (k) => Math.abs(x - k.rect.x - 22) < 22 && Math.abs(y - k.rect.y - 23) < 23,
        )?.label
      })
      const sequence = ['Clear', 'Clear', '2', '9', 'Multiply', '1', 'Point', '1', '5', 'Equals']
      assert.deepEqual(input, sequence)
      // Simulate a driver acknowledging every touch, but losing one in transit.
      let expression = content[0]
      for (const [i, k] of input.entries()) {
        if (i === drop) continue
        if (k === 'Clear') expression = ''
        else if (k === 'Equals') {
          const [a, b] = expression.split('×').map(Number)
          content = [expression, String(Number((a * b).toFixed(8)))]
        } else expression += k === 'Point' ? '.' : k === 'Multiply' ? '×' : k
      }
      waiting = settle
    },
  })
  const c = new Control(d)
  c.drafts = new Drafts(async () => 'Calculate 29 times 1.15')
  c.repl.model = async (text, _signal, { progress }) => {
    const screen = progress?.observation
    assert.ok(screen)
    assert.equal(screen.readout, 'existing input')
    assert.doesNotMatch(JSON.stringify(screen), /28×1×1/)
    return decodePlan({ steps: [{ action: 'tapSequence', target: math }] }, text, screen.visible)
  }
  return { c, d, calls }
}
for (const landscape of [false, true]) {
  test(
    'resolve each key against a changing ' + (landscape ? 'landscape' : 'portrait') + ' layout',
    async () => {
      for (let shift = 0; shift < names.length; shift++) {
        const { c, calls } = fixture({ landscape, shift })
        const reply = await c.run('Agent.voice', voiceInput(), true)
        assert.equal(reply.results[0].answer, '33.35')
        assert.equal(calls.length, 1)
      }
    },
  )
}
test('a late display update triggers reads without another touch', async () => {
  const { c, calls } = fixture({ settle: 2 })
  assert.ok((await c.run('Agent.voice', voiceInput(), true)).verified)
  assert.equal(calls.length, 1)
})
test('a missing decimal fails even if the calculator responds to the wrong input', async () => {
  const { c, calls } = fixture({ drop: 6 })
  const r = await c.run('Agent.voice', voiceInput(), true)
  assert.equal(r.verified, false)
  assert.equal(r.results[0].answer, undefined)
  assert.equal(calls.length, 1)
})
test('stopping during the model turn prevents later device dispatch', async () => {
  const { c, calls } = fixture()
  const model = c.repl.model
  c.repl.model = async (...args) => {
    const answer = await model(...args)
    c.stop()
    return answer
  }
  await assert.rejects(c.run('Agent.voice', voiceInput(), true), /Stopped/)
  assert.equal(calls.length, 0)
})

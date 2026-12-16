import assert from 'node:assert/strict'
import test from 'node:test'
import { Control } from '../lib/control.ts'
import { displayState, matchesReadout } from '../lib/display.ts'
import { decodePlan } from '../lib/intent.ts'
import { observation } from '../lib/repl.ts'
import { stubDevice } from './support/device.ts'

const app = 'com.apple.calculator'
const rect = (x: number, y: number) => ({ x, y, width: 50, height: 44 })
const keys = ['Clear', '2', '9', 'Multiply', '1', 'Point', '5', 'Equals'].map((label, i) => ({
  type: 'Key',
  rect: rect(i * 52, 400),
  enabled: true,
  isEnabled: true,
  isVisible: true,
  label,
}))
const display = (...rows: string[]) => [
  ...keys,
  ...rows.map((value, i) => ({
    type: 'StaticText',
    value,
    label: value,
    rect: rect(10, 20 + i * 50),
    isVisible: true,
  })),
]
const expected = ['29×1.15', '33.35']
test('local full-display checks reject incorrect input, missing decimals, wrong answers and stale prefixes', () => {
  for (const rows of [
    ['28×1×129×1.15', '4,153.8'],
    ['29×115', '3335'],
    ['29×1.15', '33.34'],
    ['33.35'],
    ['30+3.35', '33.35'],
    ['29×1.15'],
  ]) {
    assert.equal(matchesReadout(display(...rows), expected), false)
  }
  assert.equal(matchesReadout(display('‎29‎×‎1.15', '33.35'), ['29*1.15', '33.35']), true)
  assert.equal(matchesReadout(display('1000+1', '1,001'), ['1000+1', '1001']), true)
})
test('planner gets the readout state without the original digits or result', () => {
  assert.equal(displayState(display('0')), 'zero')
  assert.equal(displayState(display('28×1×1')), 'existing input')
  const info = observation(
    { fingerprint: 'display', app, nodes: display('12345+1', '12346') },
    'Calculate something',
  )
  assert.equal(info.readout, 'expression and result')
  assert.doesNotMatch(JSON.stringify(info), /12345|12346/)
})
test('bulk tool resolves repeated observed labels and checks the answer before reporting success', async () => {
  for (const correct of [false, true]) {
    const input = display('28×1×1')
    let dispatches = 0
    const d = stubDevice({
      size: { width: 440, height: 956 },
      connect: async () => {},
      active: async () => app,
      tree: async () => ({
        children: dispatches
          ? correct
            ? display(...expected)
            : display('28×1×129×1.15', '4,153.8')
          : input,
      }),
      cmd: async (name, p) => {
        if (name === '/actions') {
          assert.ok(p?.actions)
          assert.equal(p.actions.length, 10)
          assert.equal(p.actions[0].actions[1].x, p.actions[1].actions[1].x)
          dispatches++
        }
        return false
      },
    })
    const c = new Control(d)
    c.repl.model = async (text, _s, { progress }) =>
      !progress
        ? [{ kind: 'observe' }]
        : decodePlan(
            {
              steps: [
                {
                  action: 'tapSequence',
                  target:
                    'Clear > Clear > 2 > 9 > Multiply > 1 > Point > 1 > 5 > Equals | 29×1.15 | 33.35',
                },
              ],
            },
            text,
            progress.observation!.visible,
          )
    const result = await c.run('Agent.run', { text: 'Calculate 29 times 1.15' })
    assert.equal(result.verified, correct)
    assert.equal(result.results[0].answer, correct ? '33.35' : undefined)
    assert.equal(dispatches, 1)
  }
})
test('unknown keys and malformed expectations cannot be sent', () => {
  const { visible } = observation({ fingerprint: 'display', app, nodes: display('0') }, 'calculate')
  for (const target of ['2 > Unknown', '2 > 9 | unsafe', '2 > 9 | 29 | 29 | 29']) {
    assert.throws(() =>
      decodePlan({ steps: [{ action: 'tapSequence', target }] }, 'calculate', visible),
    )
  }
})

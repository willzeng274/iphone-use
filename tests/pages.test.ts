import assert from 'node:assert/strict'
import test from 'node:test'
import { spring } from '../lib/device.ts'
import { decodePlan } from '../lib/intent.ts'
import { freeSlot, movePage, pageDrag } from '../lib/pages.ts'
import { observation } from '../lib/repl.ts'
import type { Screen, ScreenNode } from '../lib/types.ts'
import { stubDevice } from './support/device.ts'

const size = { width: 440, height: 956 }
const icon = (label: string, x: number, y: number, w = 86, h = 88) => ({
  type: 'Icon',
  label,
  enabled: true,
  rect: { x: x - w / 2, y: y - h / 2, width: w, height: h },
})
const scene = (index: number, ...icons: ScreenNode[]) => ({
  app: spring,
  fingerprint: String(index),
  nodes: [{ type: 'PageIndicator', value: 'Page ' + index + ' of 3' }, ...icons],
})
const first = scene(
  1,
  icon('Kap', 370, 574),
  icon('Other', 270, 574),
  icon('Private', 170, 574),
  icon('Dock', 76, 881),
)
const second = scene(2, icon('Widget', 320, 574, 190, 190), icon('Extra', 70, 574))
const landed = scene(2, ...second.nodes.slice(1), icon('Kap', 170, 574))
function fixture(states: Screen[]) {
  const calls: string[] = []
  const device = stubDevice({
    size,
    mobile: async (_name, p) => calls.push(String(p.direction)),
    cmd: async (path) => calls.push(path),
  })
  const run = (screen = first, dest = '@nextPage') =>
    movePage(device, screen, 'Kap', dest, {
      read: async () => {
        const state = states.shift()
        assert.ok(state)
        return state
      },
      phase() {},
      signal: new AbortController().signal,
      action: 'Move icon',
    })
  return { calls, run }
}
test('choose observed vacancy and exclude dock and widgets', () => {
  assert.deepEqual(freeSlot(first, second, size, { x: 370, y: 574 }), { x: 170, y: 574 })
  assert.equal(freeSlot(first, first, size, { x: 370, y: 574 }), undefined)
  const drag = pageDrag({ x: 370, y: 574 }, { x: 170, y: 574 }, 440, true).actions[0].actions
  assert.equal(drag.filter((a) => a.type === 'pointerDown').length, 1)
  assert.equal(drag.filter((a) => a.type === 'pointerUp').length, 1)
  const position = drag.at(-3)
  assert.ok(position && 'x' in position)
  assert.equal(position.x, 170)
  const [move] = decodePlan(
    { steps: [{ action: 'moveIcon', target: 'Kap -> @nextPage' }] },
    'Move Kap',
  )
  assert.equal(move.kind, 'moveIcon')
  assert.equal(move.to, '@nextPage')
})
test('check both pages, move once, verify the page and icon', async () => {
  const { calls, run } = fixture([second, first, landed])
  assert.equal((await run()).verified, true)
  assert.deepEqual(calls, ['left', 'right', '/actions'])
})
test('never drag after a failed page check or a stale source', async () => {
  const { calls, run } = fixture([second, scene(1, icon('Kap', 260, 574))])
  await assert.rejects(run(first, '@previousPage'), /No adjacent/)
  await assert.rejects(run(scene(1, ...first.nodes, { type: 'Alert' })), /unobstructed/)
  await assert.rejects(run(), /changed/)
  assert.deepEqual(calls, ['left', 'right'])
})
test('no retry or false success after a drag on the original page', async () => {
  const { calls, run } = fixture([second, first, first])
  assert.equal((await run()).verified, false)
  assert.equal(calls.filter((a) => a === '/actions').length, 1)
})
test('match a requested item inside a compound control without exposing secondary text', () => {
  const state = {
    fingerprint: 'app',
    app: 'example',
    viewport: size,
    nodes: ['Khan Academy, private subtitle', 'Today, 99', 'private title, more'].map(
      (label, i) => ({ ...icon(label, 150, 125 + i * 100), type: 'Button' }),
    ),
  }
  const { visible } = observation(state, 'Find Khan Academy today')
  assert.deepEqual(
    visible.map((n) => n.label),
    ['Khan Academy', 'today', undefined],
  )
  assert.doesNotMatch(JSON.stringify(visible), /private|99/)
})

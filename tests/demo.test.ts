import assert from 'node:assert/strict'
import test from 'node:test'
import { perform } from '../lib/actions.ts'
import { plannerPayload } from '../lib/codex.ts'
import { spring } from '../lib/device.ts'
import { decodePlan } from '../lib/intent.ts'
import { observation, PhoneREPL } from '../lib/repl.ts'
import { Session } from '../lib/session.ts'
import { iconMove } from '../lib/targets.ts'
import { stubDevice } from './support/device.ts'

const viewport = { width: 440, height: 956 },
  signal = new AbortController().signal
const icon = (label: string, x: number, y: number, w = 90) => ({
  type: 'Icon',
  label,
  enabled: true,
  rect: { x: x - w / 2, y: y - 44, width: w, height: 88 },
})
const home = {
  fingerprint: 'home',
  app: spring,
  viewport,
  nodes: [
    icon('Private', 70, 360),
    icon('Other', 170, 360),
    icon('Kap', 70, 470),
    icon('Dock', 76, 880),
  ],
}
test('only show empty grid slots, match a spoken icon without sharing a private title', () => {
  const screen = observation(home, 'Move cap right')
  assert.deepEqual(screen.emptySlots, [{ slot: '@row2col2', x: 170, y: 470 }])
  assert.ok(screen.visible.some((n) => n.label === 'Kap'))
  assert.doesNotMatch(JSON.stringify(screen), /Private|Other|Dock/)
  const state = { ...home, nodes: [...home.nodes, icon('Widget', 190, 470, 180)] }
  assert.deepEqual(observation(state, 'Move Kap').emptySlots, [])
  assert.deepEqual(iconMove(home, viewport, { from: 'Kap', to: '@row2col2' }).to, {
    x: 170,
    y: 470,
  })
  const old = { ...home, nodes: [icon('WebDriverAgentRunner-Runner', 70, 470)] }
  assert.equal(observation(old, 'Move Web Driver Agent').visible[0].label, 'Web Driver Agent')
})
test('agent uses an observed icon ref, holds and drags, then checks the new location', async () => {
  let touches = 0
  const d = stubDevice({
    size: viewport,
    active: async () => spring,
    tree: async () => ({
      children: home.nodes.map((n) => ({
        ...n,
        rect: n.label === 'Kap' && touches ? { ...n.rect, x: 125 } : n.rect,
        isEnabled: true,
        isVisible: true,
      })),
    }),
    mobile: async (name, p) => {
      assert.equal(name, 'dragFromToWithVelocity')
      assert.deepEqual([p.fromX, p.fromY, p.toX, p.toY], [70, 470, 170, 470])
      touches++
    },
  })
  const repl = new PhoneREPL(new Session(), async (_, _s, { progress }) => {
    const o = progress?.observation
    assert.ok(o?.emptySlots)
    return [
      {
        kind: 'moveIcon',
        from: o.visible.find((n) => n.label === 'Kap')!.ref,
        to: o.emptySlots[0].slot,
      },
    ]
  })
  await repl.evaluate('Move Kap right', {
    source: 'dictation',
    initial: home,
    read: () => home,
    phase() {},
    signal,
    execute: async (a, _confirmation, bindings) => {
      const r = await perform(d, a, {
        bindings,
        signal,
        phase() {},
        approve: () => assert.fail('Unexpected confirmation'),
      })
      assert.ok(r.verified)
      return r
    },
  })
  assert.equal(touches, 1)
})
test('verified calculator memory stays off disk and out of external prompts and expires', () => {
  const m = new Session()
  m.open('a')
  const a = { kind: 'tapSequence', expected: ['28×1.13', '31.64'] },
    result = {
      action: 'tapSequence',
      detail: '',
      app: 'com.apple.calculator',
      answer: '31.64',
      verified: true,
    }
  m.remember(a, { ...result, verified: false })
  assert.equal(m.open('a').context.lastAnswer, undefined)
  m.remember(a, result)
  m.remember({ kind: 'launch', app: 'Notes' })
  assert.equal(m.open('a').context.lastAnswer, '31.64')
  assert.doesNotMatch(JSON.stringify(m.state), /31.64|1.13/)
  assert.doesNotMatch(
    JSON.stringify(
      plannerPayload(
        { source: 'agent', instruction: 'fixture', canLook: false },
        'test',
        {},
        m.open('a'),
      ),
    ),
    /31.64/,
  )
  assert.ok(m.lastAnswer)
  m.lastAnswer.expires = 0
  assert.equal(m.open('a').context.lastAnswer, undefined)
  m.remember(a, result)
  m.clear()
  assert.equal(m.open('a').context.lastAnswer, undefined)
})
test('writeNote supports new lines exclusively in a focused Notes text view', async () => {
  const text = '\nThis bill is in mint condition.'
  const [draft] = decodePlan(
    { steps: [{ action: 'writeNote', target: text }] },
    'Write a joke on a new line',
  )
  let app = 'com.apple.MobileSMS',
    field = 'XCUIElementTypeTextView',
    count = 0
  const d = stubDevice({
    active: async () => app,
    tree: async () => ({
      children: [
        { isVisible: true, type: 'Keyboard', rect: { x: 0, y: 0, width: 10, height: 10 } },
      ],
    }),
    cmd: async (path, p) => {
      if (path === '/element/active') return { 'element-6066-11e4-a52e-4f735466cecf': 'A1' }
      if (path.endsWith('/name')) return field
      if (path.endsWith('/attribute/value')) return '31.64' + text
      assert.equal(p?.text, text)
      count++
    },
  })
  assert.equal(draft.kind, 'writeNote')
  const run = () =>
    perform(d, draft, { signal, phase() {}, approve: () => assert.fail('Unexpected confirmation') })
  await assert.rejects(run(), /Open a note/)
  app = 'com.apple.mobilenotes'
  field = 'XCUIElementTypeSearchField'
  await assert.rejects(run(), /note body/)
  field = 'XCUIElementTypeTextView'
  assert.equal((await run()).verified, true)
  assert.equal(count, 1)
})
test('geometry reads only use unlocked, unobstructed Home grids and discard off-screen icons', async () => {
  const { observe } = await import('../lib/actions.ts')
  const queries: boolean[] = []
  let overlay = false
  const d = stubDevice({
    size: viewport,
    active: async () => spring,
    tree: async (visible) => {
      queries.push(visible)
      return {
        children: [
          ...home.nodes,
          icon('Hidden', -400, 190),
          {
            type: 'PageIndicator',
            label: 'Page 1',
            rect: { x: 130, y: 800, width: 50, height: 15 },
          },
          ...(overlay
            ? [
                {
                  type: 'Alert',
                  isVisible: true,
                  label: 'Alert',
                  rect: { x: 0, y: 0, width: 440, height: 956 },
                },
              ]
            : []),
        ],
      }
    },
  })
  const grid = await observe(d, false, true)
  assert.equal(grid.nodes.filter((n) => n.type === 'Icon').length, 4)
  assert.deepEqual(queries, [false])
  overlay = true
  const blocked = await observe(d, false, true)
  assert.deepEqual(queries, [false, false, true])
  assert.equal(blocked.nodes[0].type, 'Alert')
})

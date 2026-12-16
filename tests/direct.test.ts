import test from 'node:test'
import assert from 'node:assert/strict'
import { Control } from '../lib/control.ts'
import { bindDirect, screenPage } from '../lib/direct.ts'
import { touchActions } from '../lib/touch.ts'
import { validate } from '../lib/intent.ts'
import { stubDevice } from './support/device.ts'
import type { Screen, ScreenNode, Touch } from '../lib/types.ts'
import { setImmediate as tick } from 'node:timers/promises'

const size = { width: 440, height: 956 }
const button: ScreenNode = {
  type: 'Button',
  label: 'Search',
  value: 'private',
  enabled: true,
  rect: { x: 30, y: 500, width: 100, height: 44 },
}
const screen: Screen = { app: 'demo', fingerprint: 'demo', nodes: [button] }
test('compact observations support filtered paging, optional values and redacted credentials', () => {
  const d = stubDevice({ size, sid: 'usb' })
  const state = {
    ...screen,
    nodes: [{ ...button, type: 'SecureTextField' }, button, { ...button, label: 'Search again' }],
  }
  const normal = screenPage(d, state)
  assert.deepEqual(normal.nodes[0], { type: 'SecureTextField' })
  assert.doesNotMatch(JSON.stringify(normal), /private/)
  const page = screenPage(d, state, {
    query: 'search',
    types: ['button'],
    region: 'bottom',
    values: true,
    limit: 1,
  })
  assert.equal(page.total, 2)
  assert.equal(page.nextOffset, 1)
  assert.equal(page.nodes[0].value, 'private')
  assert.equal(page.nodes[0].ref, normal.nodes[1].ref)
})
test('direct references reject ambiguity, drift, rotation, reconnects, and app changes', () => {
  const d = stubDevice({ size, sid: 'usb' })
  const { ref } = screenPage(d, screen).nodes[0]
  assert.ok(ref)
  assert.equal(bindDirect(d, screen, [ref]).size, 1)
  for (const state of [
    { ...screen, app: 'other' },
    { ...screen, nodes: [button, { type: 'Alert' }] },
    { ...screen, nodes: [button, button] },
    { ...screen, nodes: [{ ...button, value: 'changed' }] },
    { ...screen, nodes: [{ ...button, enabled: false }] },
    { ...screen, nodes: [{ ...button, rect: { ...button.rect!, x: 39 } }] },
  ]) {
    assert.throws(() => bindDirect(d, state, [ref]), /Stale|Ambiguous/)
  }
  d.size = { width: 956, height: 440 }
  assert.throws(() => bindDirect(d, screen, [ref]), /Stale/)
  d.size = size
  d.sid = 'other'
  assert.throws(() => bindDirect(d, screen, [ref]), /Stale/)
})
test('direct batch owns the queue through review, cannot self-confirm and stops without tapping', async () => {
  let touches = 0
  const c = new Control(
    stubDevice({
      size,
      sid: 'usb',
      connect: async () => {},
      cmd: async () => false,
      active: async () => 'demo',
      tree: async () => ({
        children: [{ ...button, label: 'Delete', isVisible: true, isEnabled: true }],
      }),
      mobile: async () => {
        touches++
      },
    }),
  )
  const pending = c.run('Input.batch', {
    steps: [{ kind: 'tap', label: 'Delete' }, { kind: 'home' }],
  })
  await tick()
  assert.ok(c.review)
  await assert.rejects(c.run('Control.confirm', { id: c.review.id, allow: true }), /running/)
  await assert.rejects(c.run('Input.batch', { steps: [{ kind: 'home' }] }), /running/)
  c.stop()
  await assert.rejects(pending, /Stopped/)
  assert.equal(touches, 0)
})
test('two fingers move in sync and bad paths never reach WDA', () => {
  const touch: Touch = {
    kind: 'touch',
    paths: [
      [
        { x: 20, y: 40 },
        { x: 30, y: 40 },
        { x: 50, y: 40 },
      ],
      [
        { x: 80, y: 40 },
        { x: 65, y: 40 },
        { x: 60, y: 40 },
      ],
    ],
    durationMs: 501,
    holdMs: 150,
  }
  assert.deepEqual(validate(touch, true), touch)
  const paths = touchActions(touch, size)
  assert.equal(paths.length, 2)
  assert.notEqual(paths[0].id, paths[1].id)
  for (const path of paths) {
    assert.deepEqual(
      path.actions.map((a) => a.type),
      ['pointerMove', 'pointerDown', 'pause', 'pointerMove', 'pointerMove', 'pointerUp'],
    )
    assert.deepEqual(
      path.actions.filter((a) => 'duration' in a).map((a) => a.duration),
      [0, 150, 251, 250],
    )
  }
  assert.throws(() => validate(touch))
  for (const paths of [
    [],
    [[]],
    [touch.paths[0], [{ x: 1, y: 2 }]],
    [[{ x: 0, y: -1 }]],
    [[{ x: 0, y: 1, script: 'bad' }]],
  ]) {
    assert.throws(() => validate({ ...touch, paths }, true))
  }
  assert.throws(() => touchActions({ ...touch, paths: [[{ x: 440, y: 1 }]] }, size))
})
test('direct text allows newlines only in a focused multiline view', async () => {
  let type = 'XCUIElementTypeSearchField'
  let count = 0
  const text = 'One\nTwo'
  const c = new Control(
    stubDevice({
      size,
      connect: async () => {},
      active: async () => 'demo',
      tree: async () => ({ children: [{ type: 'Keyboard', isVisible: true, rect: button.rect }] }),
      cmd: async (path, p) => {
        if (path === '/appium/device/is_locked') return false
        if (path === '/element/active') return { 'element-6066-11e4-a52e-4f735466cecf': 'text' }
        if (path.endsWith('/name')) return type
        if (path.endsWith('/attribute/value')) return text
        if (path.endsWith('/value')) {
          assert.equal(p?.text, text)
          count++
        }
      },
    }),
  )
  const write = () => c.run('Input.batch', { steps: [{ kind: 'type', text }] })
  assert.equal((await write()).verified, false)
  assert.equal(count, 0)
  type = 'XCUIElementTypeTextView'
  const reply = await write()
  assert.equal(reply.verified, true)
  assert.equal(count, 1)
  assert.ok(!JSON.stringify(reply).includes('One'))
})

test('observation strips iOS direction marks and does not search hidden values', () => {
  const d = stubDevice({ size, sid: 'usb' })
  const state = {
    ...screen,
    nodes: [
      { ...button, label: '\u200e29\u200e×\u200e1.15' },
      { ...button, label: '\u200e33.35' },
    ],
  }
  assert.equal(screenPage(d, state, { query: '29×1.15' }).nodes[0].label, '29×1.15')
  assert.equal(screenPage(d, state).nodes[1].label, '33.35')
  assert.equal(screenPage(d, state, { query: 'private' }).total, 0)
  assert.equal(screenPage(d, state, { query: 'private', values: true }).total, 2)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { plannerPayload } from '../lib/codex.ts'
import { Control } from '../lib/control.ts'
import { decodeInspection, pageSnapshot } from '../lib/inspection.ts'
import { decodePlan } from '../lib/intent.ts'
import { PhoneREPL, observation } from '../lib/repl.ts'
import { Session } from '../lib/session.ts'
import { captureForLook } from '../lib/vision.ts'
import { replaceDeviceMethods, stubDevice } from './support/device.ts'

const viewport = { width: 440, height: 956 },
  signal = new AbortController().signal
const fixture = {
  fingerprint: 'inspection',
  app: 'test',
  viewport,
  nodes: Array.from({ length: 80 }, (_, i) => ({
    type: i % 2 ? 'Button' : 'Switch',
    enabled: true,
    isEnabled: true,
    isVisible: true,
    label: 'private title',
    rect: { x: 50, y: 10 * i, width: 30, height: 10 },
  })),
}
test('compact default, filtered paging and private control refs', () => {
  const page = observation(fixture, 'select', new Map(), 0)
  assert.equal(page.visible.length, 48)
  assert.equal(page.nextOffset, 48)
  assert.doesNotMatch(JSON.stringify(page), /private/)
  const [step] = decodePlan(
    { steps: [{ action: 'observe', target: 'region=bottom types=Button limit=5 offset=2' }] },
    'select',
  )
  assert.equal(step.kind, 'observe')
  const bindings = new Map()
  const results = observation(fixture, 'select', bindings, 3, step.options)
  assert.equal(results.nextOffset, 7)
  assert.equal(results.visible.length, 5)
  assert.equal(bindings.size, 5)
  assert.ok(results.visible.every((n) => n.type === 'Button' && n.y >= 478))
  assert.equal(results.visible[0].y, 535)
  assert.equal(decodeInspection('').limit, 48)
  for (const target of [
    'types=*',
    'limit=0',
    'offset=-1',
    'region=near',
    'showValues=1',
    'limit=97',
    'limit=3 limit=5',
  ])
    assert.throws(() => decodeInspection(target))
})
test('raw snapshot backward compatible with optional local filters', () => {
  assert.deepEqual(pageSnapshot(fixture, viewport, {}), { app: 'test', nodes: fixture.nodes })
  const page = pageSnapshot(fixture, viewport, {
    types: ['button'],
    region: 'bottom',
    offset: 2,
    limit: 5,
  })
  assert.equal(page.nodes[0].rect?.y, 530)
  assert.equal(page.total, 16)
  assert.equal(page.nextOffset, 7)
})
const options = {
  source: 'typed' as const,
  signal,
  phase() {},
  read: async () => fixture,
  initial: fixture,
  execute: async () => assert.fail('Unexpected touch'),
}
const image = 'data:image/jpeg;base64,/9j/2Q=='
test('visual answer requires a single fresh native image and sends no frame in history', async () => {
  let calls = 0
  const r = new PhoneREPL(new Session(), async (_t, _s, p) => {
    assert.doesNotMatch(JSON.stringify(p.progress), /base64|private title/)
    if (calls++ === 0) {
      assert.equal(p.image, undefined)
      return [{ kind: 'look' }]
    }
    assert.equal(p.image, image)
    return [{ kind: 'answer', text: 'Green' }]
  })
  assert.equal(
    await r.evaluate('Which color?', { ...options, look: async () => ({ ...fixture, image }) }),
    'Green',
  )
  assert.equal(calls, 2)
  const answer = new PhoneREPL(new Session(), async () => [{ kind: 'answer', text: 'Guess' }])
  await assert.rejects(answer.evaluate('Color?', options), /fresh image/)
})
test('images expire after a turn, repeated look and remote image requests fail closed', async () => {
  let frames = 0
  const look = async () => {
    frames++
    return { ...fixture, image }
  }
  const r = new PhoneREPL(new Session(), async () => [{ kind: 'look' }])
  await assert.rejects(r.evaluate('Check', options), /unavailable/)
  await assert.rejects(r.evaluate('Check', { ...options, source: 'agent', look }), /unavailable/)
  assert.equal(frames, 0)
  await assert.rejects(r.evaluate('Check', { ...options, look }), /unavailable/)
  assert.equal(frames, 1)
  const seq: boolean[] = []
  const m = new PhoneREPL(new Session(), async (_t, _s, p) => {
    seq.push(!!p.image)
    return seq.length === 1 ? [{ kind: 'look' }] : seq.length === 2 ? [{ kind: 'observe' }] : []
  })
  await m.evaluate('Check', { ...options, look })
  assert.deepEqual(seq, [false, true, false])
  assert.throws(() =>
    plannerPayload(
      { source: 'agent', canLook: true, instruction: 'fixture' },
      '',
      {},
      new Session().open('fixture'),
      image,
    ),
  )
  const body = plannerPayload(
    { source: 'typed', canLook: true, instruction: 'fixture' },
    '',
    {},
    new Session().open('fixture'),
    image,
  )
  assert.equal(body.input[1].content[1].type, 'input_image')
  assert.doesNotMatch(body.input[1].content[0].text, /base64/)
})
test('no screenshot for secure fields, no sharing after lock, app change or cancellation', async () => {
  let frames = 0
  const d = stubDevice({
    size: viewport,
    sid: 'live',
    active: async () => 'demo',
    cmd: async () => false,
    refreshSize: async () => {},
    connect: async () => {},
    frame: async () => {
      frames++
      return Buffer.from([255, 216, 255, 217])
    },
    tree: async () => ({ children: [{ type: 'SecureTextField', isVisible: true }] }),
  })
  await assert.rejects(captureForLook(d, signal), /secure/)
  assert.equal(frames, 0)
  d.tree = async () => ({ type: 'Application', children: [] })
  assert.equal((await captureForLook(d, signal)).image, image)
  const abort = new AbortController()
  abort.abort()
  await assert.rejects(captureForLook(d, abort.signal), /abort/i)
  assert.equal(frames, 1)
  replaceDeviceMethods(d, { cmd: async () => true })
  await assert.rejects(captureForLook(d, signal), /Unlock/)
  replaceDeviceMethods(d, { cmd: async () => false })
  let i = 0
  d.active = async () => String(++i)
  await assert.rejects(captureForLook(d, signal), /changed/)
})
test('dictation prefetch queues behind heartbeat, drops superseded tickets and survives cancellation', async () => {
  let reads = 0
  const d = stubDevice({
    sid: 'local',
    size: viewport,
    connect: async () => {},
    cmd: async () => false,
    active: async () => 'demo',
    tree: async () => {
      reads++
      return { children: fixture.nodes }
    },
  })
  const c = new Control(d)
  c.serial(async () => {})
  c.prime(1)
  c.prime(2)
  const second = c.prefetch
  assert.ok(second)
  await second.reading
  assert.equal(reads, 1)
  assert.equal(second.ticket, 2)
  c.prime(3)
  const third = c.prefetch
  assert.ok(third)
  c.discardPrefetch()
  assert.equal(await third.reading, undefined)
  assert.equal(reads, 1)
})
test('immediate observe reuses verification, a subsequent tap still checks fresh refs', async () => {
  let reads = 0,
    taps = 0
  const d = stubDevice({
    sid: 'test',
    size: viewport,
    connect: async () => {},
    active: async () => 'test',
    cmd: async () => false,
    tree: async () => {
      reads++
      return {
        children: [
          {
            type: 'Button',
            isEnabled: true,
            isVisible: true,
            label: ['Search', 'Next', 'Done'][taps],
            rect: { x: 15, y: 30, width: 80, height: 30 },
          },
        ],
      }
    },
    mobile: async () => {
      taps++
    },
  })
  const c = new Control(d)
  c.repl.model = async (_t, _s, { progress }) => {
    if (!progress) return [{ kind: 'tap', label: 'Search' }, { kind: 'observe' }]
    assert.equal(progress.observation!.visible[0].label, 'next')
    assert.equal(reads, 2)
    return [{ kind: 'tap', label: progress.observation!.visible[0].ref }]
  }
  assert.ok((await c.run('Agent.run', { text: 'Tap search then next' }, true)).verified)
  assert.equal(reads, 4)
  assert.equal(taps, 2)
})

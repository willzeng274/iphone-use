import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { PhoneAPI } from '../../lib/types.ts'
import { panel } from '../support/panel.ts'

const wav = readFileSync(new URL('../sample.wav', import.meta.url)).toString('base64')
async function fixture(t: import('node:test').TestContext, scenario = 'normal') {
  const home = mkdtempSync(join(tmpdir(), 'iphone-use-offline-'))
  const base = join(home, 'Library/Application Support/iPhone Use')
  const child = fork(new URL('../support/offline-bridge.ts', import.meta.url), [scenario], {
    execArgv: [],
    silent: true,
    env: { HOME: home, FIXTURE_HOME: home, PATH: '/usr/bin:/bin' },
  })
  const bridge = panel(child)
  t.after(async () => {
    try {
      await bridge.close()
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
  const { port } = await bridge.until((m) => m.port)
  await bridge.until((m) => m.status?.connection === 'Connected')
  const token = readFileSync(join(base, 'token'), 'utf8')
  function rpc<M extends string>(
    method: M,
    headers: import('node:http').OutgoingHttpHeaders = {},
    params: object = {},
  ) {
    type Result = M extends 'Device.status'
      ? PhoneAPI[M]['result'] & { review?: never }
      : M extends keyof PhoneAPI
        ? PhoneAPI[M]['result']
        : never
    return new Promise<{ code: number; result?: Result; error?: { message: string } }>(
      (resolve, reject) => {
        const req = request(
          {
            host: '127.0.0.1',
            port,
            path: '/rpc',
            method: 'POST',
            headers: { Host: '127.0.0.1:4387', authorization: 'Bearer ' + token, ...headers },
          },
          (res) => {
            let data = ''
            res.on('data', (b) => (data += b))
            res.on('end', () => resolve({ code: res.statusCode, ...JSON.parse(data) }))
          },
        )
        req.on('error', reject)
        req.end(JSON.stringify({ method, id: 1, params }))
      },
    )
  }
  return Object.assign(bridge, {
    rpc,
    base,
    dispatches: () => bridge.events.filter((e) => e.pressed),
  })
}
test('audio draft → Sol payload → real observation → ordered touches → verified result → private shutdown', async (t) => {
  const b = await fixture(t)
  b.send('Voice.preview', { ticket: 5, wav })
  await b.until((e) => e.preview === 5)
  assert.equal(b.dispatches().length, 0)
  const { result } = await b.request('Agent.voice', { ticket: 5, wav })
  assert.ok(result)
  assert.equal(result.verified, true)
  assert.equal(result.results.at(-1)?.answer, '33.35')
  assert.equal(b.events.filter((e) => e.transcribe).length, 1)
  assert.deepEqual(
    b.events.find((e) => e.plan),
    {
      plan: true,
      model: 'gpt-6.2-sol',
      effort: 'low',
      store: false,
      source: 'dictation',
      readout: 'existing input',
      leaked: false,
    },
  )
  assert.equal(b.dispatches().length, 1)
  assert.deepEqual((await b.rpc('Device.status')).result!.planner.cache, {
    inputTokens: 2500,
    cachedTokens: 2176,
    writeTokens: null,
  })
  const session = join(b.base, 'session.json')
  assert.equal(statSync(session).mode & 511, 384)
  assert.doesNotMatch(readFileSync(session, 'utf8'), /Calculate|33.35|1.15|fixture title|1×1|Point/)
  await b.close()
  assert.equal(existsSync(join(b.base, 'token')), false)
})
test('wrong expression and answer are never reported as success or automatically repeated', async (t) => {
  const b = await fixture(t, 'wrong')
  const { result } = await b.request('Agent.voice', { wav })
  assert.ok(result)
  assert.equal(result.verified, false)
  assert.match(result.results[0].detail, /mismatch/)
  assert.equal(b.dispatches().length, 1)
})
test('bearer, host, origin, voice and consent boundaries hold on the loopback HTTP server', async (t) => {
  const b = await fixture(t)
  assert.equal((await b.rpc('Device.status')).code, 200)
  for (const headers of [
    { authorization: 'Bearer invalid' },
    { origin: 'https://example.org' },
    { Host: 'localhost' },
  ])
    assert.equal((await b.rpc('Device.status', headers)).code, 403)
  for (const name of ['Agent.voice', 'Control.confirm']) assert.equal((await b.rpc(name)).code, 400)
  assert.equal(b.dispatches().length, 0)
})
for (const scenario of ['locked', 'incomplete', 'disconnect']) {
  test(scenario + ' fails without false success or duplicate execution', async (t) => {
    const b = await fixture(t, scenario)
    const reply =
      scenario === 'locked'
        ? await b.request('Device.home')
        : await b.request('Agent.voice', { wav })
    assert.ok(reply.error)
    assert.equal(reply.result, undefined)
    assert.equal(b.dispatches().length, scenario === 'disconnect' ? 1 : 0)
  })
}
test('a cancelled draft is never reused', async (t) => {
  const b = await fixture(t)
  b.send('Voice.preview', { ticket: 12, wav })
  await b.until((e) => e.preview === 12)
  b.send('Voice.discard')
  assert.ok((await b.request('Agent.voice', { ticket: 12, wav })).result?.verified)
  assert.equal(b.events.filter((e) => e.transcribe).length, 2)
  assert.equal(b.dispatches().length, 1)
})
test('steer cancels a slow response and leaves the next turn runnable', async (t) => {
  const b = await fixture(t, 'slow')
  const pending = b.request('Agent.voice', { wav })
  await b.until((e) => e.plan)
  assert.match((await b.request('Device.home')).error ?? '', /running/)
  b.send('Control.steer')
  const prior = await pending
  assert.equal(prior.stopped, false)
  assert.equal(b.dispatches().length, 0)
  assert.ok((await b.request('Agent.voice', { wav })).result?.verified)
  assert.equal(b.dispatches().length, 1)
})
test('the native panel can decline without any phone action', async (t) => {
  const b = await fixture(t, 'confirm')
  const pending = b.request('Agent.run', { text: 'Test review' })
  const { status } = await b.until((e) => e.status?.review)
  assert.equal((await b.rpc('Device.status')).result!.review, undefined)
  assert.ok(status?.review)
  b.send('Control.confirm', { id: status.review.id, allow: false })
  assert.match((await pending).error ?? '', /Cancelled/)
  assert.equal(b.dispatches().length, 0)
})
test('wait for a visible button and tap exactly once', async (t) => {
  const b = await fixture(t, 'wait')
  const reply = await b.request('Agent.run', { text: 'When visible tap Continue' })
  assert.equal(reply.result?.verified, true)
  assert.deepEqual(b.dispatches(), [{ pressed: ['Continue'] }])
})
test('only a native enabled request may use one screen image and return a visual answer', async (t) => {
  const b = await fixture(t, 'vision')
  const params = { text: 'Which color?', allowVision: true }
  const external = await b.rpc('Agent.run', {}, params)
  assert.match(external.error?.message ?? '', /unavailable/)
  const off = await b.request('Agent.run', { ...params, allowVision: false })
  assert.match(off.error ?? '', /unavailable/)
  assert.equal(b.events.filter((e) => e.sharedImage).length, 0)
  const { result } = await b.request('Agent.run', params)
  assert.ok(result)
  assert.equal(result.screenAnswer, 'Green')
  assert.equal(b.events.filter((e) => e.sharedImage).length, 1)
  assert.equal(b.dispatches().length, 0)
  const { lastRun } = (await b.rpc('Device.status')).result!.planner
  assert.ok(lastRun)
  assert.equal(lastRun.images, 1)
  assert.equal(lastRun.turns, 2)
  assert.doesNotMatch(JSON.stringify(lastRun), /base64|Green|color/)
  assert.doesNotMatch(readFileSync(join(b.base, 'session.json'), 'utf8'), /base64|Green|color/)
})
test('local accessibility can return a filtered page without changing the default full snapshot', async (t) => {
  const b = await fixture(t)
  const full = (await b.rpc('Accessibility.snapshot')).result
  const page = (await b.rpc('Accessibility.snapshot', {}, { types: ['Key'], offset: 1, limit: 3 }))
    .result
  assert.ok(full && page)
  assert.ok(full.nodes.length > page.nodes.length)
  assert.equal(page.nodes.length, 3)
  assert.equal(page.nextOffset, 4)
  assert.ok(page.nodes.every((n) => n.type === 'Key'))
})

test('direct keypad uses real observed refs in order without a model or audio request', async (t) => {
  const b = await fixture(t)
  const screen = (await b.rpc('Accessibility.observe', {}, { types: ['Key'] })).result
  assert.ok(screen)
  const refs = ['Clear', 'Clear', '2', '9', 'Multiply', '1', 'Point', '1', '5', 'Equals'].map(
    (label) => screen.nodes.find((n) => n.label === label)?.ref,
  )
  const r = await b.rpc(
    'Input.batch',
    {},
    { steps: [{ kind: 'tapSequence', refs, expected: ['29×1.15', '33.35'] }], after: true },
  )
  assert.equal(r.result?.verified, true, JSON.stringify(r.error ?? r.result?.error))
  assert.equal(r.result.results[0].answer, '33.35')
  assert.ok(r.result.screen?.nodes.some((n) => n.label === '33.35'))
  assert.equal(b.dispatches().length, 1)
  assert.ok(!b.events.some((e) => e.plan || e.transcribe || e.sharedImage))
})
test('direct batch validates every step before dispatch, stops at a stale reference and returns progress', async (t) => {
  const b = await fixture(t)
  const first = { kind: 'tap', label: 'Continue' }
  for (const invalid of [
    { kind: 'confirm' },
    { kind: 'inspect' },
    { kind: 'waitFor', label: 'Test', timeoutMs: 0 },
    { kind: 'type', text: 'bad\0' },
  ]) {
    assert.equal((await b.rpc('Input.batch', {}, { steps: [first, invalid] })).code, 400)
  }
  assert.equal(b.dispatches().length, 0)
  const r = await b.rpc(
    'Input.batch',
    {},
    { steps: [first, { kind: 'tap', label: '@m1234567890123456' }, first] },
  )
  assert.equal(r.result?.failedStep, 2)
  assert.equal(r.result?.verified, false)
  assert.equal(r.result?.results.length, 1)
  assert.match(r.result?.error ?? '', /Stale reference/)
  assert.equal(b.dispatches().length, 1)
  assert.ok(!b.events.some((e) => e.plan))
})
test('only the native image toggle can enable screenshot requests', async (t) => {
  const b = await fixture(t, 'vision')
  assert.equal((await b.rpc('Screen.capture')).code, 400)
  assert.equal((await b.rpc('Control.images', {}, { allow: true })).code, 400)
  b.send('Control.images', { allow: true })
  await b.request('Device.status')
  const r = await b.rpc('Screen.capture')
  assert.equal(r.result?.mimeType, 'image/jpeg')
  assert.equal(r.result?.data, '/9j/2Q==')
  assert.ok(!b.events.some((e) => e.plan || e.sharedImage))
})

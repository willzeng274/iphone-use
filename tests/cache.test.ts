import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { model, plannerPayload, readPlan, timing } from '../lib/codex.ts'
import { instructions } from '../lib/intent.ts'
import { PhoneREPL } from '../lib/repl.ts'
import type { PlannerMemory } from '../lib/session.ts'
import { Session } from '../lib/session.ts'
import type { Source } from '../lib/types.ts'

function fixture(t: import('node:test').TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'iphone-use-history-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'session.json')
}
function advance(m: Session, n: number) {
  for (let i = 0; i < n; i++) {
    const tap = { kind: 'tap', label: 'private control', x: i }
    m.remember(tap)
  }
}
test('migrate rolling history in place, preserve last named event beyond 64 and sanitize reload', (t) => {
  const file = fixture(t),
    id = randomUUID(),
    owner = 'fixture'
  const launch = { kind: 'launch', app: 'Maps' },
    close = { kind: 'close', app: 'Maps' }
  const actions = [launch, close, ...Array(16).fill({ kind: 'type', text: 'private' })]
  writeFileSync(file, JSON.stringify({ version: 1, id, owner, actions }))
  const m = new Session(file),
    first = m.open(owner)
  assert.equal(first.id, id)
  assert.deepEqual(first.context.earlierApps, [close])
  m.remember(launch)
  advance(m, 100)
  const current = m.open(owner)
  assert.deepEqual(current.context.earlierApps, [launch])
  const raw = readFileSync(file, 'utf8')
  assert.doesNotMatch(raw, /private/)
  const saved = JSON.parse(raw)
  saved.earlierApps.push({ kind: 'type', app: 'private text' }, { ...launch, extra: 'private' })
  writeFileSync(file, JSON.stringify(saved))
  assert.deepEqual(new Session(file).open(owner), current)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private/)
  const other = new Session(file).open('other')
  assert.notEqual(other.id, id)
  assert.deepEqual(other.context, { earlierApps: [], verified: [], recentApps: [] })
})
test('compact exactly on eviction, bounded by eight distinct earlier app events', () => {
  const m = new Session()
  m.open('fixture')
  m.remember({ kind: 'launch', app: 'First' })
  advance(m, 15)
  assert.deepEqual(m.open('fixture').context.earlierApps, [])
  advance(m, 1)
  assert.equal(m.open('fixture').context.earlierApps[0].app, 'First')
  for (let i = 0; i < 1000; i++) m.remember({ kind: 'launch', app: 'Demo ' + i })
  const { context } = m.open('fixture')
  assert.equal(context.earlierApps.length, 8)
  assert.equal(context.earlierApps.at(-1)?.app, 'Demo 983')
  assert.equal(context.verified.length, 16)
  assert.equal(context.recentApps[0], 'Demo 999')
})
test('REPL history stays stable through observe, next instruction sees new actions and reset rotates key', async () => {
  const m = new Session(),
    start = m.open('owner'),
    launch = { kind: 'launch', app: 'Maps' } as const
  let snapshot: PlannerMemory | undefined,
    calls = 0
  const repl = new PhoneREPL(m, async (_, _signal, { memory, progress }) => {
    calls++
    assert.ok(memory)
    snapshot = memory
    assert.deepEqual(memory.open('owner'), start)
    if (!progress) return [launch, { kind: 'observe' }]
    assert.deepEqual(progress.done, [launch])
    return []
  })
  await repl.evaluate('Open Maps', {
    phase() {},
    signal: new AbortController().signal,
    source: 'typed',
    read: async () => ({ nodes: [], app: 'Maps', fingerprint: 'maps' }),
    execute: async (a) => {
      m.remember(a)
      return { verified: true }
    },
  })
  assert.equal(calls, 2)
  assert.deepEqual(m.forCommand().open('owner').context.verified, [launch])
  m.clear()
  assert.ok(snapshot)
  assert.notEqual(snapshot.open('owner').id, start.id)
  assert.deepEqual(snapshot.open('owner').context.verified, [])
})
test('static developer boundary, schema and key survive churn and no native history enters external requests', () => {
  const m = new Session()
  const build = (source: Source, instruction: string) =>
    plannerPayload(
      { source, instruction, canLook: false },
      instructions,
      { type: 'object' },
      m.open('fixture'),
    )
  const first = build('typed', 'first command')
  m.remember({ kind: 'launch', app: 'FixtureApp' })
  advance(m, 80)
  const second = build('dictation', 'second command')
  assert.equal(first.input[0].role, 'developer')
  assert.equal(first.input[0].content[0].text, instructions)
  assert.equal(second.input[1].role, 'user')
  assert.deepEqual(
    { ...first, input: first.input.slice(0, 1) },
    { ...second, input: second.input.slice(0, 1) },
  )
  assert.match(second.input[1].content[0].text, /FixtureApp/)
  assert.doesNotMatch(JSON.stringify(build('agent', 'third command')), /FixtureApp|private control/)
})
test('cache usage tracks only completed plans and distinguishes zeros from missing data', async () => {
  const parse = (usage?: object, text = '{}') => {
    const response = {
      status: 'completed',
      model,
      usage,
      output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    }
    return readPlan(
      Readable.from([
        Buffer.from('data: ' + JSON.stringify({ type: 'response.completed', response })),
      ]),
      new AbortController().signal,
    )
  }
  await parse({
    input_tokens: 2400,
    input_tokens_details: { cached_tokens: 2176, cache_write_tokens: 0 },
  })
  assert.deepEqual(timing.cache, { inputTokens: 2400, cachedTokens: 2176, writeTokens: 0 })
  await assert.rejects(parse({}, '{'))
  assert.equal(timing.cache.cachedTokens, 2176)
  await parse({ input_tokens_details: { cached_tokens: 0, cache_write_tokens: -1 } })
  assert.deepEqual(timing.cache, { inputTokens: null, cachedTokens: 0, writeTokens: null })
  await parse()
  assert.deepEqual(timing.cache, { inputTokens: null, cachedTokens: null, writeTokens: null })
})

import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import { model, readPlan } from '../lib/codex.ts'
import { Control } from '../lib/control.ts'
import { identity, match } from '../lib/identity.ts'
import { Session } from '../lib/session.ts'
import { stubDevice } from './support/device.ts'

function login(id: string, plan = 'pro', claim = id) {
  const body = Buffer.from(
    JSON.stringify({
      'https://api.openai.com/auth': { chatgpt_plan_type: plan, chatgpt_account_id: claim },
    }),
  ).toString('base64url')
  return {
    auth_mode: 'chatgpt',
    tokens: { account_id: id, access_token: 'test.' + body + '.fixture' },
  }
}
test('reject workspace plans, mismatched claims and other personal accounts', () => {
  const pinned = identity(login('a')).owner
  match(identity(login('a')).owner, pinned)
  for (const tier of ['team', 'enterprise', 'business', 'edu', 'unknown'])
    assert.throws(() => identity(login('a', tier)))
  assert.throws(() => identity(login('a', 'pro', 'b')))
  assert.throws(() => match(identity(login('b')).owner, pinned))
  // @ts-expect-error Deliberately exercise missing OAuth tokens at the runtime boundary.
  assert.throws(() => identity({ auth_mode: 'apiKey' }))
})
test('one persistent owner-scoped file, bounded memory and reset', () => {
  const dir = mkdtempSync(tmpdir() + '/iphone-use-check-'),
    file = dir + '/session.json'
  const s = new Session(file),
    first = s.open('a')
  try {
    for (let i = 0; i < 70; i++) s.remember({ kind: 'scroll', direction: 'down' })
    s.remember({ kind: 'launch', app: 'App Store' })
    s.remember({ kind: 'tap', label: '7' })
    s.remember({ kind: 'tap', label: 'private destination' })
    const typing = { kind: 'type', text: 'private text' }
    s.remember(typing)
    s.remember({ kind: 'tap', label: 'Search' })
    s.remember({ kind: 'home' })
    const data = readFileSync(file, 'utf8')
    assert.equal(JSON.parse(data).actions.length, 64)
    assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.doesNotMatch(data, /private/)
    const reopened = new Session(file).open('a')
    assert.equal(first.id, reopened.id)
    assert.equal(reopened.context.verified.length, 16)
    assert.equal(reopened.context.verified.at(-2)?.label, 'Search')
    assert.equal(reopened.context.verified.at(-5)?.label, undefined)
    assert.deepEqual(reopened.context.recentApps, ['App Store'])
    assert.notEqual(new Session(file).open('b').id, first.id)
    s.clear()
    assert.equal(existsSync(file), false)
    assert.notEqual(s.open('a').id, first.id)
  } finally {
    s.clear()
    rmdirSync(dir)
  }
})
test('only the native client can forget context', async () => {
  const s = new Session(),
    first = s.open('a')
  const c = new Control(stubDevice({}), s)
  await assert.rejects(c.run('Session.clear'), /Unknown method/)
  assert.equal(s.open('a').id, first.id)
  assert.equal((await c.run('Session.clear', {}, true)).cleared, true)
  assert.notEqual(s.open('a').id, first.id)
})
function stream(...events: unknown[]) {
  const lines = events.map((e) => 'data: ' + JSON.stringify(e) + '\r\n').join('\r\n')
  return new ReadableStream({
    start(c) {
      for (let i = 0; i < lines.length; i += 11) c.enqueue(Buffer.from(lines.slice(i, i + 11)))
      c.close()
    },
  })
}
const delta = { type: 'response.output_text.delta', delta: '{"steps":[]}' }
const completed = {
  type: 'response.completed',
  response: { model, status: 'completed', service_tier: 'default' },
}
test('only accept completed, matching Sol responses, including chunked events', async () => {
  const { signal } = new AbortController()
  assert.deepEqual(await readPlan(stream(delta, completed), signal), { steps: [] })
  await assert.rejects(readPlan(stream(delta), signal))
  await assert.rejects(readPlan(stream(delta, { type: 'error' }), signal))
  await assert.rejects(
    readPlan(
      stream(delta, { ...completed, response: { ...completed.response, model: 'wrong' } }),
      signal,
    ),
  )
})

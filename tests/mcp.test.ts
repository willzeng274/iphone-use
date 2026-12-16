import assert from 'node:assert/strict'
import test from 'node:test'
import type { CommandResult, PhoneAPI } from '../lib/types.ts'
import type { call } from '../skills/iphone-use/scripts/client.ts'
import { handleMessage } from '../skills/iphone-use/scripts/mcp.ts'

const message = (method: string, params?: Parameters<typeof handleMessage>[0]['params']) => ({
  jsonrpc: '2.0',
  id: 1,
  method,
  params,
})
type Methods = {
  iphone_run: 'Agent.run'
  iphone_status: 'Device.status'
  iphone_stop: 'Control.stop'
}

async function tool<T extends keyof Methods>(
  name: T,
  args: object,
  rpc?: (
    method: Methods[T],
    params: PhoneAPI[Methods[T]]['params'],
  ) => Promise<PhoneAPI[Methods[T]]['result']>,
) {
  // A single-tool fixture implements just its corresponding RPC.
  const response = await handleMessage(
    message('tools/call', { name, arguments: args }),
    rpc as typeof call | undefined,
  )
  assert.ok(response && 'result' in response && 'content' in response.result)
  return response.result
}

test('MCP exposes only the three phone tools and no arbitrary RPC access', async () => {
  const init = await handleMessage(message('initialize'))
  assert.ok(
    init && 'result' in init && 'capabilities' in init.result && init.result.capabilities?.tools,
  )
  assert.equal(
    await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    undefined,
  )
  const list = await handleMessage(message('tools/list'))
  assert.ok(list && 'result' in list && 'tools' in list.result && list.result.tools)
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['iphone_status', 'iphone_run', 'iphone_stop'],
  )
  const invalid = await handleMessage(
    message('tools/call', { name: 'Control.confirm', arguments: { allow: true } }),
  )
  assert.ok(invalid && 'error' in invalid)
  assert.equal(invalid.error.code, -32602)
  assert.equal(
    (await tool('iphone_run', { instruction: 'Go home', allowVision: true })).isError,
    true,
  )
})

test('MCP forwards one instruction and suppresses private text and errors', async () => {
  const reply = await tool('iphone_run', { instruction: 'Open Clock' }, async (method, params) => {
    assert.equal(method, 'Agent.run')
    assert.deepEqual(params, { text: 'Open Clock' })
    return {
      verified: true,
      transcript: 'private',
      results: [{ action: 'private', verified: true, detail: 'private' }],
    }
  })
  assert.deepEqual(JSON.parse(reply.content[0].text), { verified: true, steps: 1 })
  const status = await tool('iphone_status', {}, async () => ({
    connection: 'Connected',
    locked: false,
    busy: false,
    phase: 'Ready',
    awaiting: false,
    error: '',
    size: { width: 440, height: 956 },
    planner: { model: 'fixture', requestedTier: 'priority' },
    transcript: 'private',
  }))
  const failure = await tool('iphone_run', { instruction: 'Go home' }, async () => {
    throw Error('private')
  })
  assert.equal(failure.isError, true)
  assert.doesNotMatch(JSON.stringify([reply, status, failure]), /private/)
})

test('MCP can stop while a phone request is pending', async () => {
  let finish!: (result: CommandResult) => void
  const run = tool(
    'iphone_run',
    { instruction: 'Open Clock' },
    () =>
      new Promise((resolve) => {
        finish = resolve
      }),
  )
  const stopped = await tool('iphone_stop', {}, async (method) => {
    assert.equal(method, 'Control.stop')
    finish({ verified: false, results: [] })
    return { stopped: true }
  })
  assert.equal(stopped.isError, false)
  assert.equal((await run).isError, true)
})

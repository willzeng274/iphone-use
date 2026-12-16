import test from 'node:test'
import assert from 'node:assert/strict'
import { handleMessage } from '../skills/iphone-use/scripts/mcp.ts'

const message = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params })
const tool = (name, args, rpc) =>
  handleMessage(message('tools/call', { name, arguments: args }), rpc)

test('MCP exposes only the three phone tools and no arbitrary RPC access', async () => {
  const init = await handleMessage(message('initialize'))
  assert.ok(init.result.capabilities.tools)
  assert.equal(
    await handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    undefined,
  )
  const list = await handleMessage(message('tools/list'))
  assert.deepEqual(
    list.result.tools.map((t) => t.name),
    ['iphone_status', 'iphone_run', 'iphone_stop'],
  )
  assert.equal((await tool('Control.confirm', { allow: true })).error.code, -32602)
  assert.equal(
    (await tool('iphone_run', { instruction: 'Go home', allowVision: true })).result.isError,
    true,
  )
})

test('MCP forwards one instruction and suppresses private text and errors', async () => {
  const reply = await tool('iphone_run', { instruction: 'Open Clock' }, async (method, params) => {
    assert.equal(method, 'Agent.run')
    assert.deepEqual(params, { text: 'Open Clock' })
    return { verified: true, transcript: 'private', results: [{ action: 'private' }] }
  })
  assert.deepEqual(JSON.parse(reply.result.content[0].text), { verified: true, steps: 1 })
  const status = await tool('iphone_status', {}, async () => ({
    connection: 'Connected',
    transcript: 'private',
  }))
  const failure = await tool('iphone_run', { instruction: 'Go home' }, async () => {
    throw Error('private')
  })
  assert.equal(failure.result.isError, true)
  assert.doesNotMatch(JSON.stringify([reply, status, failure]), /private/)
})

test('MCP can stop while a phone request is pending', async () => {
  let finish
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
  assert.equal(stopped.result.isError, false)
  assert.equal((await run).result.isError, true)
})

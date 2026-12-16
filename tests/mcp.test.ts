import assert from 'node:assert/strict'
import test from 'node:test'
import { call, cancellation } from '../skills/iphone-use/scripts/client.ts'
import { handleMessage } from '../skills/iphone-use/scripts/mcp.ts'

let seq = 0
const message = (method: string, params?: Parameters<typeof handleMessage>[0]['params']) => ({
  jsonrpc: '2.0',
  id: ++seq,
  method,
  params,
})
type Stub = (method: string, params?: unknown) => Promise<unknown>
const rejectRPC = async () => {
  throw Error('unexpected controller call')
}
const invoke = (name: string, args: unknown = {}, rpc: Stub = rejectRPC) =>
  handleMessage(message('tools/call', { name, arguments: args }), rpc as typeof call)
async function tool(name: string, args: unknown = {}, rpc?: Stub) {
  const response = await invoke(name, args, rpc)
  assert.ok(response && 'result' in response && 'content' in response.result)
  const first = response.result.content[0]
  assert.equal(first.type, 'text')
  return { ...response.result, data: JSON.parse(first.text) }
}

test('MCP advertises direct tools only, no delegation, confirmation or arbitrary RPC', async () => {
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
  const names = list.result.tools.map((t) => t.name)
  assert.deepEqual(
    names,
    ['status', 'apps', 'observe', 'screenshot', 'safari', 'batch', 'stop'].map(
      (s) => 'iphone_' + s,
    ),
  )
  // Measure serialized discovery metadata without a dependency on a particular tokenizer.
  assert.ok(
    Buffer.byteLength(JSON.stringify(list.result.tools)) <= 6000,
    'Check the MCP schema budget',
  )
  for (const name of ['iphone_tap', 'iphone_run', 'Control.confirm', 'Agent.run', 'constructor']) {
    const denied = await invoke(name)
    assert.ok(denied && 'error' in denied)
    assert.equal(denied.error.code, -32602)
  }
})
test('every action goes through a single ordered request with native arguments', async () => {
  const examples = [
    [
      'touch',
      { paths: [[{ x: 1, y: 2 }]], holdMs: 200 },
      { kind: 'touch', paths: [[{ x: 1, y: 2 }]], holdMs: 200 },
    ],
    ['launch', { app: 'Clock' }, { kind: 'launch', app: 'Clock' }],
    ['close', { app: 'Clock' }, { kind: 'close', app: 'Clock' }],
    ['home', {}, { kind: 'home' }],
    ['switcher', {}, { kind: 'switcher' }],
    ['tap', { ref: '@m1234567890123456' }, { kind: 'tap', label: '@m1234567890123456' }],
    ['tap', { mode: 'doubleTap', x: 25, y: 16 }, { kind: 'doubleTap', x: 25, y: 16 }],
    ['tap', { mode: 'longPress', label: 'Play' }, { kind: 'longPress', label: 'Play' }],
    ['type', { text: 'hello' }, { kind: 'type', text: 'hello' }],
    ['scroll', { direction: 'down' }, { kind: 'scroll', direction: 'down' }],
    ['gesture', { name: 'back' }, { kind: 'gesture', name: 'back' }],
    ['drag', { from: 'A', to: 'B' }, { kind: 'move', from: 'A', to: 'B' }],
    [
      'drag',
      { fromX: 1, fromY: 2, toX: 3, toY: 4, hold: true },
      { kind: 'holdDrag', fromX: 1, fromY: 2, toX: 3, toY: 4 },
    ],
    ['move_icon', { from: 'A', to: '@nextPage' }, { kind: 'moveIcon', from: 'A', to: '@nextPage' }],
    ['find', { label: 'Games' }, { kind: 'find', label: 'Games' }],
    [
      'wait',
      { label: 'Games', condition: 'tap', timeoutMs: 700 },
      { kind: 'waitTap', label: 'Games', timeoutMs: 700 },
    ],
    [
      'keys',
      { refs: ['@m1234567890123456', '@m1234567890123456'] },
      { kind: 'tapSequence', refs: ['@m1234567890123456', '@m1234567890123456'] },
    ],
  ] as const
  for (const [name, args, expected] of examples) {
    const sent: unknown[] = []
    const r = await tool(
      'iphone_batch',
      { steps: [{ kind: name, ...args }], after: true },
      async (...request) => {
        sent.push(request)
        return { verified: true, results: [] }
      },
    )
    assert.deepEqual(sent, [['Input.batch', { steps: [expected], after: true }]])
    assert.equal(r.isError, false)
  }
})
test('malformed calls never reach the phone, even late in a batch', async () => {
  let sent = 0
  for (const [name, args] of [
    ['tap', { label: 'Open', x: 1, y: 2 }],
    ['tap', { x: 2 }],
    ['tap', { mode: 'send', label: 'Open' }],
    ['home', { allow: true }],
    ['drag', { fromX: 1, toY: 2 }],
    ['type', { text: 'secret', allowVision: true }],
    ['batch', { steps: [{ kind: 'home' }, { kind: 'tap', x: 1 }] }],
    ['batch', { steps: [{ kind: 'Control.confirm' }] }],
    ['batch', { steps: [{ kind: 'home', app: 'x' }] }],
    ['batch', { steps: [{ kind: 'batch' }] }],
    ['batch', { steps: Array(17).fill({ kind: 'home' }) }],
    ['safari', { mode: 'snapshot', origin: 'https://example.org/path' }],
    ['observe', { limit: 99 }],
    ['screenshot', { allow: true }],
    ['batch', null],
    ['type', JSON.parse('{"__proto__":{},"text":"test"}')],
  ] as const) {
    const single = !['batch', 'safari', 'observe', 'screenshot'].includes(name)
    const response = await tool(
      single ? 'iphone_batch' : 'iphone_' + name,
      single ? { steps: [{ kind: name, ...args }] } : args,
      async () => {
        sent++
      },
    )
    assert.equal(response.isError, true)
  }
  assert.equal(sent, 0)
})
test('status and failure output omit private fields, image uses MCP image content', async () => {
  const status = await tool('iphone_status', {}, async () => ({
    connection: 'Connected',
    transcript: 'private',
  }))
  const failure = await tool(
    'iphone_batch',
    { steps: [{ kind: 'type', text: 'private' }] },
    async () => {
      throw Error('private')
    },
  )
  assert.equal(failure.isError, true)
  assert.doesNotMatch(JSON.stringify([status, failure]), /private/)
  const image = await tool('iphone_screenshot', {}, async () => ({
    mimeType: 'image/jpeg',
    size: { width: 440, height: 956 },
    data: 'abcd',
  }))
  assert.deepEqual(image.content[1], { type: 'image', data: 'abcd', mimeType: 'image/jpeg' })
  assert.equal(image.data.size.width, 440)
})
test('MCP stop and cancellation can interrupt a pending request', async () => {
  const id = seq + 1
  const run = invoke(
    'iphone_batch',
    { steps: [{ kind: 'home' }, { kind: 'wait', label: 'Search' }] },
    async () =>
      new Promise((_, reject) => {
        cancellation.getStore()!.addEventListener('abort', () => reject(Error('aborted')))
      }),
  )
  const stopped = await tool('iphone_stop', {}, async (method) => ({
    stopped: method === 'Control.stop',
  }))
  assert.equal(stopped.data.stopped, true)
  await handleMessage({
    jsonrpc: '2.0',
    method: 'notifications/cancelled',
    params: { requestId: id },
  })
  assert.equal(await run, undefined)
})

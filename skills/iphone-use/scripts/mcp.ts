interface McpRequest {
  jsonrpc: string
  id?: number | string | null
  method: string
  params?: { name?: string; arguments?: unknown }
}
// Codex and other MCP clients use stdio. Only the existing local controller
// talks to the phone. Keep screenshots, user text and credentials out of replies.
import { createInterface } from 'node:readline'
import { pathToFileURL } from 'node:url'
import { call } from './client.ts'

const noInput = { type: 'object', properties: {}, additionalProperties: false }
const tools = [
  {
    name: 'iphone_status',
    description: 'Check whether iphone-use is connected, unlocked, busy or waiting for a review.',
    inputSchema: noInput,
    annotations: { readOnlyHint: true },
  },
  {
    name: 'iphone_run',
    description:
      'Give the connected iPhone one user-authorized instruction. Verify the result before continuing. Never retry a possibly completed action automatically. Review prompts appear on the Mac.',
    inputSchema: {
      type: 'object',
      properties: { instruction: { type: 'string', minLength: 1, maxLength: 500 } },
      required: ['instruction'],
      additionalProperties: false,
    },
  },
  {
    name: 'iphone_stop',
    description: 'Stop the current iPhone instruction. Completed actions remain in effect.',
    inputSchema: noInput,
  },
]

function result(data: unknown, isError = false) {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], isError }
}

async function runTool(name: string, args: unknown, rpc: typeof call) {
  if (!args || Array.isArray(args) || typeof args !== 'object')
    return result('Invalid arguments.', true)
  if (name === 'iphone_run') {
    const instruction = 'instruction' in args ? args.instruction : undefined
    if (
      Object.keys(args).length !== 1 ||
      typeof instruction !== 'string' ||
      !instruction.trim() ||
      instruction.length > 500
    )
      return result('Provide one instruction of up to 500 characters.', true)
    const { verified, results } = await rpc('Agent.run', { text: instruction })
    const answer = results.at(-1)?.answer
    return result(
      { verified, steps: results.length, answer: verified ? answer : undefined },
      !verified,
    )
  }
  if (Object.keys(args).length) return result('No arguments expected.', true)
  if (name === 'iphone_stop') return result(await rpc('Control.stop'))
  const { connection, locked, busy, awaiting } = await rpc('Device.status')
  return result({ connection, locked, busy, awaitingReview: awaiting })
}

export async function handleMessage(message: McpRequest, rpc = call) {
  const { id, method, params = {} } = message ?? {}
  const reply = { jsonrpc: '2.0', id: id ?? null }
  const error = (code: number, message: string) => ({ ...reply, error: { code, message } })
  if (message?.jsonrpc !== '2.0' || typeof method !== 'string')
    return error(-32600, 'Invalid request')
  if (id === undefined) return
  switch (method) {
    case 'initialize':
      return {
        ...reply,
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'iphone-use', version: '1.0.0' },
        },
      }
    case 'ping':
      return { ...reply, result: {} }
    case 'tools/list':
      return { ...reply, result: { tools } }
    case 'tools/call':
      if (typeof params?.name !== 'string' || !tools.some((tool) => tool.name === params.name))
        return error(-32602, 'Unknown tool')
      try {
        return { ...reply, result: await runTool(params.name, params.arguments ?? {}, rpc) }
      } catch {
        return {
          ...reply,
          result: result(
            'Check the iphone-use panel and the unlocked phone before continuing. An action may have run.',
            true,
          ),
        }
      }
    default:
      return error(-32601, 'Unknown method')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const input = createInterface({ input: process.stdin })
  // Stop and status must remain available while the phone processes a command.
  input.on('line', async (line) => {
    let request
    try {
      request = JSON.parse(line)
    } catch {
      process.stdout.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error' },
        }) + '\n',
      )
      return
    }
    const response = await handleMessage(request)
    if (response) process.stdout.write(JSON.stringify(response) + '\n')
  })
}

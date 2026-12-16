import type { PlanOutput, PlannerRequest } from './types.ts'
import type { PlannerMemory } from './session.ts'
import { Problem, check } from './device.ts'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { authorization } from './identity.ts'
import { events, connect, closePlanner } from './connection.ts'
import { Session } from './session.ts'

export type Auth = Awaited<ReturnType<typeof authorization>>
interface Usage {
  input_tokens?: number
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number }
}
interface ModelResponse {
  status: string
  model: string
  service_tier?: string
  usage?: Usage
  output?: { type: string; content?: { type: string; text?: string }[] }[]
}

export { closePlanner }
export const timing: {
  transport?: string
  dictationMs?: number
  planMs?: number
  reportedTier?: string
  cache?: ReturnType<typeof cacheUsage>
} = {}
const volatile = new Session()
export async function warmPlanner(memory: PlannerMemory) {
  try {
    const auth = await authorization()
    connect(auth, memory.open(auth.owner).id)
  } catch {} // Direct local controls still work if personal OAuth is unavailable.
}

export const model = 'gpt-6.2-sol'
export const serviceTier = 'priority'
const endpoint = 'https://chatgpt.com/backend-api/'
const loginMessage = 'Sign in to Codex with ChatGPT, then try again.'

function refresh(signal: AbortSignal) {
  signal.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const cli = spawn('codex', ['app-server', '--stdio'], { stdio: ['pipe', 'pipe', 'ignore'] })
    cli.stdin.on('error', () => {})
    const lines = createInterface({ input: cli.stdout })
    let done = false
    function finish(ok: boolean) {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      lines.close()
      cli.stdin.end()
      cli.kill()
      if (ok) resolve()
      else reject(new Problem(loginMessage))
    }
    const cancel = () => finish(false)
    const timer = setTimeout(cancel, 9000)
    signal.addEventListener('abort', cancel, { once: true })
    cli.once('error', cancel)
    cli.once('exit', cancel)
    const send = (o: object) => cli.stdin.write(JSON.stringify(o) + '\n')
    lines.on('line', (line) => {
      let msg
      try {
        msg = JSON.parse(line)
      } catch {
        return
      }
      if (msg.method) return
      if (msg.id === 1 && msg.result) {
        send({ method: 'initialized' })
        send({ id: 2, method: 'account/read', params: { refreshToken: true } })
      } else if (msg.id === 2) finish(msg.result?.account?.type === 'chatgpt')
      else if (msg.error) finish(false)
    })
    send({
      id: 1,
      method: 'initialize',
      params: { clientInfo: { name: 'iphone_use', title: 'iphone-use', version: '1.12.0' } },
    })
  })
}

async function post(
  route: string,
  make: (owner: string) => { body: FormData | string; headers?: Record<string, string> },
  signal: AbortSignal,
  identity?: Auth,
) {
  const auth = identity || (await authorization())
  for (let i = 0; i < 2; i++) {
    signal.throwIfAborted()
    const { body, headers } = make(auth.owner)
    const response = await fetch(endpoint + route, {
      method: 'POST',
      body,
      headers: { ...auth.headers, ...headers },
      redirect: 'error',
      signal,
    }).catch(() => null)
    signal.throwIfAborted()
    check(response, 'Codex is offline. Check the connection.')
    if (response.ok) return response
    await response.body?.cancel().catch(() => {})
    if (response.status === 401 && !i) {
      await authorization()
      await refresh(signal)
      const updated = await authorization()
      check(updated.owner === auth.owner, 'Codex account changed. Try again.')
      auth.headers = updated.headers
      continue
    }
    if (response.status === 401 || response.status === 403) throw new Problem(loginMessage)
    if (response.status === 429) throw new Problem('Codex usage limit reached. Try again later.')
    throw new Problem(
      'Codex ' +
        (route === 'transcribe' ? 'dictation' : 'planning') +
        ' failed (' +
        response.status +
        ').',
    )
  }
  throw new Problem(loginMessage)
}
export async function codexSpeech(wav: Buffer, signal: AbortSignal) {
  const started = performance.now()
  const audio = new FormData()
  audio.append('file', new Blob([new Uint8Array(wav)], { type: 'audio/wav' }), 'audio.wav')
  const r = await post(
    'transcribe',
    () => ({ body: audio }),
    AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  )
  const data: { text?: unknown } = await r.json()
  check(typeof data.text === 'string' && data.text.trim(), 'No speech detected.')
  timing.dictationMs = Math.round(performance.now() - started)
  return data.text.trim()
}

function cacheUsage(usage?: Usage) {
  const count = (n?: number) =>
    typeof n === 'number' && Number.isSafeInteger(n) && n >= 0 ? n : null
  const details = usage?.input_tokens_details
  return {
    inputTokens: count(usage?.input_tokens),
    cachedTokens: count(details?.cached_tokens),
    writeTokens: count(details?.cache_write_tokens),
  }
}

export async function readPlan(
  stream: AsyncIterable<Uint8Array>,
  signal: AbortSignal,
): Promise<PlanOutput> {
  let metrics
  let pending = '',
    text = '',
    completed = false
  const decoder = new TextDecoder()
  const invalid = 'Incomplete plan. Nothing was sent to the phone.'
  function line(s: string) {
    if (!s.startsWith('data:')) return
    const data = s.slice(5).trim()
    if (!data || data === '[DONE]') return
    const event = JSON.parse(data)
    if (event.type === 'response.output_text.delta') text += event.delta
    if (
      ['response.failed', 'response.incomplete', 'error', 'response.refusal.done'].includes(
        event.type,
      )
    )
      throw new Problem(invalid)
    if (event.type === 'response.completed') {
      const response: ModelResponse = event.response
      check(
        response?.status === 'completed' &&
          (response.model === model || /^gpt-6\.2-sol-\d{4}-\d{2}-\d{2}$/.test(response.model)),
        invalid,
      )
      metrics = {
        reportedTier: response.service_tier ?? 'unknown',
        cache: cacheUsage(response.usage),
      }
      const final = response.output
        ?.filter((x) => x.type === 'message')
        .flatMap((x) => x.content || [])
        .filter((x) => x.type === 'output_text')
        .map((x) => x.text)
        .join('')
      if (final) {
        check(!text || final === text, invalid)
        text = final
      }
      completed = true
    }
    check(text.length <= 8192, invalid)
  }
  try {
    for await (const chunk of stream) {
      signal.throwIfAborted()
      pending += decoder.decode(chunk, { stream: true })
      check(pending.length < 1024 * 1024, invalid)
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const value of lines) line(value)
    }
    line(pending + decoder.decode())
    signal.throwIfAborted()
    check(completed && text, invalid)
    const result = JSON.parse(text)
    Object.assign(timing, metrics)
    return result
  } catch (e) {
    if (e instanceof Problem) throw e
    throw new Problem(invalid)
  }
}

// Keep the entire skill in the initial developer message. The Codex endpoint
// can reuse this boundary even when every byte of the user message changes.
export function plannerPayload(
  request: PlannerRequest,
  instructions: string,
  schema: object,
  { id, context }: ReturnType<Session['open']>,
  image?: string,
) {
  const history = request.source === 'agent' ? {} : context
  const content: [
    { type: 'input_text'; text: string },
    ...{ type: 'input_image'; image_url: string }[],
  ] = [{ type: 'input_text', text: JSON.stringify({ context: history, ...request }) }]
  if (image) {
    check(
      request.canLook && ['typed', 'dictation'].includes(request.source),
      'Screen sharing unavailable.',
    )
    content.push({ type: 'input_image', image_url: image })
  }
  return {
    model,
    service_tier: serviceTier,
    reasoning: { effort: 'low' },
    stream: true,
    store: false,
    prompt_cache_key: id,
    instructions: 'You control the iPhone using the following developer instructions.',
    input: [
      { role: 'developer', content: [{ type: 'input_text', text: instructions }] },
      { role: 'user', content },
    ] as const,
    text: { format: { type: 'json_schema', name: 'iphone_plan', strict: true, schema } },
  }
}

// Reuse the authenticated connection and a stable cache key. Only the latest instruction and
// bounded, sanitized action context go upstream. No remote Codex thread is created.
export async function sol(
  request: PlannerRequest,
  instructions: string,
  schema: object,
  signal: AbortSignal,
  memory: PlannerMemory = volatile,
  image?: string,
) {
  const started = performance.now()
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(24000)])
  try {
    const auth = await authorization()
    const session = memory.open(auth.owner)
    const { id } = session
    const payload = plannerPayload(request, instructions, schema, session, image)
    let stream = await events(auth, id, payload, timeout)
    timing.transport = stream ? 'websocket' : 'https'
    if (!stream) {
      const r = await post(
        'codex/responses',
        () => ({
          body: JSON.stringify(payload),
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            originator: 'iphone_use',
            session_id: id,
          },
        }),
        timeout,
        auth,
      )
      stream = r.body
    }
    check(stream, 'Missing Codex response stream.')
    const result = await readPlan(stream, timeout)
    timing.planMs = Math.round(performance.now() - started)
    return result
  } catch (e) {
    closePlanner()
    signal.throwIfAborted()
    if (timeout.aborted) throw new Problem('Codex timed out. Please try again.')
    throw e
  }
}

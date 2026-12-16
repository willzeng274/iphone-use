// No device, microphone or production session access. Only --live uses OAuth.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Session } from '../lib/session.ts'
import { plan } from '../lib/intent.ts'
import { closePlanner, timing } from '../lib/codex.ts'

const dir = mkdtempSync(join(tmpdir(), 'iphone-use-cache-'))
function compactBench(file?: string) {
  const m = new Session(file),
    times: number[] = []
  m.open('fixture')
  for (let i = 0; i < 1100; i++) {
    const item = { kind: i % 2 ? 'launch' : 'close', app: 'Demo ' + (i % 11) }
    const start = performance.now()
    m.remember(item)
    if (i >= 100) times.push(performance.now() - start)
  }
  assert.equal(m.open('fixture').context.earlierApps.length, 8)
  times.sort((a, b) => a - b)
  const ms = (p: number) => Number(times[Math.ceil(p * times.length) - 1].toFixed(4))
  console.log({ disk: Boolean(file), samples: times.length, medianMs: ms(0.5), p95Ms: ms(0.95) })
}

async function live() {
  const file = join(dir, 'live.json')
  let memory = new Session(file),
    id: string | undefined
  const samples: {
    stage: string
    planMs?: number
    transport?: string
    reportedTier?: string
    inputTokens?: number | null
    cachedTokens?: number | null
  }[] = []
  const signal = new AbortController().signal
  async function probe(stage: string, text: string) {
    const steps = await plan(text, signal, { source: 'dictation', memory })
    assert.ok(steps.length)
    assert.ok(memory.state)
    id ??= memory.state.id
    assert.equal(memory.state.id, id)
    const { planMs, transport, reportedTier, cache } = timing
    samples.push({ stage, planMs, transport, reportedTier, ...cache })
    console.log(samples.at(-1))
  }
  await probe('first', 'Open Maps')
  memory.remember({ kind: 'launch', app: 'Maps' })
  await probe('follow-up', 'Open Notes')
  memory.remember({ kind: 'launch', app: 'Notes' })
  await probe('follow-up', 'Go home')
  memory.remember({ kind: 'home' })
  await probe('follow-up', 'Open Calculator')
  for (let i = 0; i < 100; i++) memory.remember({ kind: 'scroll', direction: 'down' })
  assert.equal(memory.state?.earlierApps.length, 2)
  await probe('compacted', 'Open Settings')
  closePlanner()
  memory = new Session(file)
  await probe('reloaded and reconnected', 'Open Safari')
  const warm = samples.slice(1)
  if (warm.every((s) => s.inputTokens && s.cachedTokens !== null)) {
    const total = (key: 'cachedTokens' | 'inputTokens') =>
      warm.reduce((sum, s) => sum + (s[key] ?? 0), 0)
    console.log({
      hits: warm.filter((s) => (s.cachedTokens ?? 0) > 0).length,
      followUps: warm.length,
      cachedPercent: Number(((100 * total('cachedTokens')) / total('inputTokens')).toFixed(1)),
    })
  } else console.log('Incomplete service telemetry')
}
try {
  compactBench()
  compactBench(join(dir, 'bench.json'))
  if (process.argv.includes('--live')) await live()
} finally {
  closePlanner()
  rmSync(dir, { recursive: true, force: true })
}

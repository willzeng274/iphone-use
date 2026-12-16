import assert from 'node:assert/strict'
import test from 'node:test'
import { Control } from '../lib/control.ts'
import { Problem } from '../lib/device.ts'
import { Drafts, prepareSpeech } from '../lib/speech.ts'
import { stubDevice } from './support/device.ts'
import { voiceInput } from './support/voice.ts'

function hasPartial(e: unknown): e is Error & { partial: { phase: string; transcript?: string } } {
  return (
    e instanceof Error &&
    'partial' in e &&
    !!e.partial &&
    typeof e.partial === 'object' &&
    'phase' in e.partial &&
    typeof e.partial.phase === 'string'
  )
}

test('reject silence and normalize soft speech in memory without changing the source', () => {
  const { wav } = voiceInput()
  assert.equal(prepareSpeech(wav), wav)
  wav.fill(0, 44)
  assert.throws(() => prepareSpeech(wav), /No voice/)
  wav.writeInt16LE(-150, 50)
  const lifted = prepareSpeech(wav)
  assert.equal(lifted.readInt16LE(50), -2400)
  assert.equal(wav.readInt16LE(50), -150)
  assert.deepEqual(wav.subarray(0, 44), lifted.subarray(0, 44))
})
test('distinguish dictation and planning errors and recover on the next phrase', async () => {
  const c = new Control(stubDevice({}))
  c.drafts = new Drafts(async () => {
    throw new Problem('No speech detected.')
  })
  await assert.rejects(
    c.run('Agent.voice', voiceInput(), true),
    (e) => hasPartial(e) && e.partial.phase === 'Transcribing' && !e.partial.transcript,
  )
  c.drafts = new Drafts(async () => 'Scroll\ndown.')
  c.repl.model = async () => {
    throw new Problem('Incomplete plan.')
  }
  await assert.rejects(
    c.run('Agent.voice', voiceInput(), true),
    (e) =>
      hasPartial(e) && e.partial.phase === 'Planning' && e.partial.transcript === 'Scroll down.',
  )
  assert.equal(c.status().busy, false)
  assert.equal(c.status().transcript, undefined)
})

test('missing panel audio fails before transcription and releases the command queue', async () => {
  const c = new Control(stubDevice({}))
  await assert.rejects(c.run('Agent.voice', {}, true), /Missing audio/)
  assert.equal(c.status().busy, false)
})

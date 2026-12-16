import test from 'node:test'
import assert from 'node:assert/strict'
import { prepareSpeech, Drafts } from '../lib/speech.ts'
import { Control } from '../lib/control.ts'
import { Problem } from '../lib/device.ts'
import { voiceInput } from './support/voice.js'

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
  const c = new Control({})
  c.drafts = new Drafts(async () => {
    throw new Problem('No speech detected.')
  })
  await assert.rejects(
    c.run('Agent.voice', voiceInput(), true),
    (e) => e.partial.phase === 'Transcribing' && !e.partial.transcript,
  )
  c.drafts = new Drafts(async () => 'Scroll\ndown.')
  c.repl.model = async () => {
    throw new Problem('Incomplete plan.')
  }
  await assert.rejects(
    c.run('Agent.voice', voiceInput(), true),
    (e) => e.partial.phase === 'Planning' && e.partial.transcript === 'Scroll down.',
  )
  assert.equal(c.status().busy, false)
  assert.equal(c.status().transcript, undefined)
})

test('missing panel audio fails before transcription and releases the command queue', async () => {
  const c = new Control({})
  await assert.rejects(c.run('Agent.voice', {}, true), /Missing audio/)
  assert.equal(c.status().busy, false)
})

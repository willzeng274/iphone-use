import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { Drafts, prepareSpeech } from '../../lib/speech.ts'

test('Swift audio windows produce valid mono WAV drafts and one final Node transcription', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'iphone-voice-fixture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const base = join(dir, 'voice')
  copyFileSync('tests/sample.wav', base + '.wav')
  const binary = join(dir, 'fixture')
  execFileSync('swiftc', [
    '-swift-version',
    '5',
    'native/Voice.swift',
    'tests/support/Fixture.swift',
    '-o',
    binary,
  ])
  execFileSync(binary, [base])
  const draft = readFileSync(base + '-draft.wav'),
    full = readFileSync(base + '-full.wav')
  for (const wav of [draft, full]) {
    const normalized = prepareSpeech(wav)
    assert.equal(normalized.readUInt32LE(40), wav.length - 44)
    assert.equal(normalized.readUInt32LE(24), 16000)
  }
  assert.ok(full.length > draft.length)
  let decodes = 0
  const drafts = new Drafts(async (wav) => {
    decodes++
    assert.equal(wav, draft)
    return 'caption'
  })
  drafts.start(1, draft, () => {})
  assert.equal(await drafts.finish(1, full, new AbortController().signal), 'caption')
  assert.equal(decodes, 1)
})

import { codexSpeech } from './codex.ts'
import { check } from './device.ts'

export function prepareSpeech(wav: Buffer) {
  check(
    wav.length > 9600 &&
      wav.length < 1000000 &&
      wav.toString('ascii', 0, 4) === 'RIFF' &&
      wav.toString('ascii', 8, 12) === 'WAVE' &&
      wav.readUInt32LE(24) === 16000 &&
      wav.readUInt16LE(22) === 1 &&
      wav.readUInt16LE(34) === 16 &&
      wav.readUInt16LE(20) === 1,
    'Hold to talk for up to 30 seconds. Use 16 kHz mono PCM.',
  )
  let peak = 0
  for (let i = 44; i + 1 < wav.length; i += 2) peak = Math.max(peak, Math.abs(wav.readInt16LE(i)))
  check(peak > 90, 'No voice detected. Check the microphone input level.')
  // Lift quiet dictation without mutating the source or clipping loud samples.
  if (peak >= 8192) return wav
  const normalized = Buffer.from(wav),
    gain = Math.min(16, 8192 / peak)
  for (let i = 44; i + 1 < wav.length; i += 2)
    normalized.writeInt16LE(Math.round(wav.readInt16LE(i) * gain), i)
  return normalized
}
export function transcribe(wav: Buffer, signal: AbortSignal) {
  return codexSpeech(prepareSpeech(wav), signal)
}

// At most one speculative transcription, never a phone command. The Swift audio
// capture invalidates a pause candidate on the first subsequent speech block.
interface Draft {
  ticket: number
  abort: AbortController
  text?: Promise<string | null>
}
export class Drafts {
  private decode: typeof transcribe
  private current?: Draft
  constructor(decode = transcribe) {
    this.decode = decode
  }
  discard() {
    this.current?.abort.abort()
    this.current = undefined
  }
  start(ticket: number, wav: Buffer, report: (text: string) => void) {
    this.discard()
    check(Number.isSafeInteger(ticket) && ticket > 0, 'Invalid draft.')
    const abort = new AbortController()
    const item: Draft = (this.current = { ticket, abort })
    item.text = Promise.resolve()
      .then(() => this.decode(wav, abort.signal))
      .then((text) => {
        if (this.current === item && !abort.signal.aborted) report(text)
        return text
      })
      .catch(() => null)
  }
  async finish(ticket: number | undefined, wav: Buffer, signal: AbortSignal) {
    const item = this.current
    if (!ticket || item?.ticket !== ticket) {
      this.discard()
      return this.decode(wav, signal)
    }
    this.current = undefined
    const cancel = () => item.abort.abort()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      const text = await item.text
      signal.throwIfAborted()
      return text || this.decode(wav, signal)
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  }
}

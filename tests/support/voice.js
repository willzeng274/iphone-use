import { readFileSync } from 'node:fs'

const sample = readFileSync(new URL('../sample.wav', import.meta.url))

export function voiceInput() {
  return { wav: Buffer.from(sample) }
}

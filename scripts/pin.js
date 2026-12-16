import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { pinPersonal } from '../lib/identity.js'
await mkdir(homedir() + '/Library/Application Support/iPhone Use', { recursive: true, mode: 0o700 })
await pinPersonal()
console.log('Personal Codex OAuth identity verified.')

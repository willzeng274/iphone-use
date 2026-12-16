// Opt-in only. Uses the installed bridge, Codex and the real USB phone.
// Changes Calculator input and history. No other app is an intended target.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { call } from '../../examples/client.ts'
import { panel } from '../support/panel.ts'

const cases = [
  [
    'fresh',
    'landscape',
    'blank',
    'Calculate twenty nine times one point one five.',
    '29×1.15',
    '33.35',
  ],
  [
    'another result',
    'portrait',
    'previous',
    'Calculate forty two times one point one five.',
    '42×1.15',
    '48.3',
  ],
  [
    'bare dictation',
    'portrait',
    'previous',
    'Twenty nine times one point one five.',
    '29×1.15',
    '33.35',
  ],
  [
    'long entry',
    'portrait',
    'partial',
    'Calculate eleven point two five plus two point five.',
    '11.25+2.5',
    '13.75',
  ],
  [
    'prior expression',
    'landscape',
    'old',
    'What is twenty nine multiplied by one point one five?',
    '29×1.15',
    '33.35',
  ],
] as const
const bundle = '/Applications/iphone-use.app/Contents/Resources'
const now = () => Math.round(performance.now())
const clean = (s: string) => s.replace(/[\s\u200e\u200f\u2066-\u2069]/gu, '')
function requireTrue(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
async function read() {
  const { app, nodes } = await call('Accessibility.snapshot')
  requireTrue(app === 'com.apple.calculator', 'Calculator is no longer active')
  const screen = nodes
    .filter((n) => n.type === 'StaticText')
    .sort((a, b) => (a.rect?.y ?? 0) - (b.rect?.y ?? 0))
  const rows = screen.map((n) => clean(n.value || n.label || ''))
  requireTrue(rows.length && rows.every((s) => /^[0-9.,×÷+−=()%-]+$/.test(s)), 'Unexpected display')
  return { rows, keys: nodes.filter((n) => n.type === 'Key' && n.enabled).map((n) => n.label) }
}
async function setup(orientation: 'landscape' | 'portrait', mode: (typeof cases)[number][2]) {
  const s = await call('Device.status')
  requireTrue(!s.busy && !s.locked, 'Device unavailable')
  await read()
  if (s.size.width > s.size.height !== (orientation === 'landscape'))
    await call('Input.gesture', { name: orientation })
  const { size } = await call('Device.status')
  requireTrue(size.width > size.height === (orientation === 'landscape'), 'Rotation failed')
  if (mode === 'previous') return
  for (let n = 0; n < 2; n++) {
    const { rows, keys } = await read()
    if (rows.join('') === '0') break
    const label = keys.includes('All Clear') ? 'All Clear' : 'Clear'
    requireTrue(keys.includes(label), 'Missing clear key')
    await call('Input.tap', { label })
  }
  requireTrue((await read()).rows.join('') === '0', 'Could not reset current entry')
  const seed =
    mode === 'old'
      ? ['2', '8', 'Multiply', '1', 'Multiply', '1']
      : mode === 'partial'
        ? ['2', 'Multiply', '1']
        : []
  for (const label of seed) {
    requireTrue((await read()).keys.includes(label), 'Fixture key missing')
    await call('Input.tap', { label })
  }
  const expected = { blank: '0', partial: '2×1', old: '28×1×1' }[mode]
  requireTrue((await read()).rows.join('') === expected, 'Fixture setup failed')
}
async function main() {
  requireTrue(
    process.argv.includes('--run-on-phone'),
    'Use npm run test:phone to run the physical suite',
  )
  requireTrue(
    spawnSync('/usr/bin/pgrep', ['-x', 'iPhoneUse']).status === 1,
    'Quit the panel before the physical suite',
  )
  for (const name of [
    'bridge.ts',
    'lib/intent.ts',
    'lib/actions.ts',
    'lib/batch.ts',
    'lib/repl.ts',
    'lib/display.ts',
    'lib/control.ts',
    'skills/iphone-use/SKILL.md',
  ]) {
    requireTrue(
      readFileSync(name).equals(readFileSync(join(bundle, name))),
      'Install this build first',
    )
  }
  const dir = mkdtempSync(join(tmpdir(), 'iphone-use-synthetic-'))
  let b
  try {
    const names = cases.map((_, i) => join(dir, String(i)))
    for (const [i, test] of cases.entries()) {
      execFileSync('/usr/bin/say', ['-o', names[i] + '.aiff', test[3]])
      execFileSync('/usr/bin/afconvert', [
        '-f',
        'WAVE',
        '-d',
        'LEI16@16000',
        '-c',
        '1',
        names[i] + '.aiff',
        names[i] + '.wav',
      ])
    }
    const fixture = join(dir, 'generate')
    execFileSync('swiftc', [
      '-swift-version',
      '5',
      'native/Voice.swift',
      'tests/support/Fixture.swift',
      '-o',
      fixture,
    ])
    execFileSync(fixture, names)
    const child = spawn(process.execPath, [join(bundle, 'bridge.ts')], {
      env: { ...process.env, NODE_OPTIONS: '', NODE_DEBUG: '' },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    b = panel(child)
    await b.until((m) => m.status?.connection === 'Connected' && !m.status.locked, 30000)
    await call('App.launch', { app: 'Calculator' })
    const times = []
    for (const [i, [name, orientation, mode, , expression, answer]] of cases.entries()) {
      await setup(orientation, mode)
      const ticket = i + 1,
        frames = b.frames,
        base = b.events.length
      const audio = (kind: 'draft' | 'full') =>
        readFileSync(names[i] + '-' + kind + '.wav').toString('base64')
      const start = now()
      await sleep(240)
      b.send('Voice.preview', { ticket, wav: audio('draft') })
      await sleep(580)
      const reply = await b.request('Agent.voice', { ticket, wav: audio('full') }, 45000)
      const ms = now() - start
      const { rows } = await read()
      // This oracle does not import or call the app's display checker.
      const exact = rows.length === 2 && rows[0] === expression && rows[1] === answer
      const verified =
        reply.result?.verified === true && reply.result.results.at(-1)?.answer === answer
      const video = b.frames - frames
      const planned = b.events.slice(base).some((m) => m.status?.phase === 'Planning')
      const pass = exact && verified && video > 0 && planned
      console.log(JSON.stringify({ name, orientation, ms, exact, verified, video, planned, pass }))
      if (pass) times.push(ms)
      if (reply.error || !exact) throw Error('Unexpected reply or display. No automatic retry.')
    }
    requireTrue(times.length === cases.length, 'At least one check failed')
    console.log(
      'Passed',
      times.length,
      'median ms',
      times.sort((a, b) => a - b)[Math.floor(times.length / 2)],
    )
  } finally {
    try {
      if (b) await b.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})

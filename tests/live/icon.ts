import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { call } from '../../examples/client.ts'
import type { Rect, ScreenNode } from '../../lib/types.ts'
import { panel } from '../support/panel.ts'

// Run explicitly on an unlocked phone. Only test a horizontal move into
// an adjacent empty slot. Never print the other icons, user data or audio.

const bundle = '/Applications/iphone-use.app/Contents/Resources'
const now = () => Math.round(performance.now())

function requireTrue(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
async function layout() {
  const { app, nodes } = await call('Accessibility.snapshot')
  requireTrue(app === 'com.apple.springboard', 'Open the Home Screen first')
  const icons = nodes
    .filter((n): n is ScreenNode & { rect: Rect } => n.type === 'Icon' && !!n.rect)
    .map(({ label, rect: r }) => ({
      label,
      x: Math.round(r.x + r.width / 2),
      y: Math.round(r.y + r.height / 2),
      w: r.width,
      h: r.height,
    }))
  const runner = icons.filter((n) => /^Kap$/i.test(n.label ?? ''))
  requireTrue(runner.length === 1, 'Show the page with the single Kap icon')
  return {
    runner: runner[0],
    others: icons.filter((n) => n !== runner[0]),
    editing: nodes.some((n) => n.type === 'Button' && n.label === 'Done'),
  }
}
type Layout = Awaited<ReturnType<typeof layout>>
function unchanged(a: Layout, b: Layout) {
  return (
    a.others.length === b.others.length &&
    a.others.every((i) =>
      b.others.some((j) => i.label === j.label && Math.hypot(i.x - j.x, i.y - j.y) < 6),
    )
  )
}
async function main() {
  const dirName = process.argv[2]
  requireTrue(
    ['left', 'right'].includes(dirName) && process.argv.includes('--run-on-phone'),
    'Specify left or right and --run-on-phone',
  )
  requireTrue(spawnSync('/usr/bin/pgrep', ['-x', 'iPhoneUse']).status === 1, 'Quit the panel first')
  const dir = mkdtempSync(join(tmpdir(), 'iphone-use-icon-'))
  let b
  try {
    const name = join(dir, 'icon')
    execFileSync('/usr/bin/say', [
      '-o',
      name + '.aiff',
      'Move the Kap app one spot to the ' + dirName + ' into the empty space.',
    ])
    execFileSync('/usr/bin/afconvert', [
      '-f',
      'WAVE',
      '-d',
      'LEI16@16000',
      '-c',
      '1',
      name + '.aiff',
      name + '.wav',
    ])
    const fixture = join(dir, 'generate')
    execFileSync('swiftc', [
      '-swift-version',
      '5',
      'native/Voice.swift',
      'tests/support/Fixture.swift',
      '-o',
      fixture,
    ])
    execFileSync(fixture, [name])
    const child = spawn(process.execPath, [join(bundle, 'bridge.ts')], {
      env: { ...process.env, NODE_OPTIONS: '', NODE_DEBUG: '' },
      stdio: ['pipe', 'pipe', 'ignore'],
    })
    b = panel(child)
    await b.until((m) => m.status?.connection === 'Connected' && !m.status.locked, 30000)

    const before = await layout(),
      { x, y } = before.runner
    const columns = [
      ...new Set(before.others.filter((i) => i.w < 140 && i.y < y - 30).map((i) => i.x)),
    ].sort((a, b) => a - b)
    const next =
      dirName === 'right' ? columns.find((v) => v > x + 60) : columns.findLast((v) => v < x - 60)
    requireTrue(
      !before.editing &&
        next &&
        Math.abs(x - next) < 135 &&
        !before.others.some((i) => Math.abs(i.x - next) <= i.w / 2 && Math.abs(i.y - y) <= i.h / 2),
      'No adjacent empty slot or already editing',
    )
    const audio = (kind: 'draft' | 'full') =>
      readFileSync(name + '-' + kind + '.wav').toString('base64')
    const start = now(),
      frames = b.frames
    await sleep(240)
    b.send('Voice.preview', { ticket: 1, wav: audio('draft') })
    await sleep(580)
    const reply = await b.request('Agent.voice', { ticket: 1, wav: audio('full') }, 90000)
    const ms = now() - start,
      video = b.frames - frames
    const { planner } = await call('Device.status')
    let after = await layout()
    if (after.editing) {
      await call('Device.home')
      await sleep(550)
      after = await layout()
    }
    const end = after.runner
    const exact = Math.abs(end.x - next) < 8 && Math.abs(end.y - y) < 8
    const verified = !!reply.result?.verified
    const othersUnchanged = unchanged(before, after)
    const pass = exact && verified && othersUnchanged && !after.editing && video > 0
    console.log({
      dirName,
      from: [x, y],
      to: [end.x, end.y],
      verified,
      exact,
      othersUnchanged,
      pass,
      ms,
      video,
      dictationMs: planner.dictationMs,
      planMs: planner.planMs,
      lastRun: planner.lastRun,
      phases: b.events.flatMap((e) => (e.status?.phase ? [e.status.phase] : [])),
    })
    if (reply.error) console.log('Stopped', reply.error)
    if (!pass) process.exitCode = 1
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

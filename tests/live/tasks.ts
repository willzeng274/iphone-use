import { setTimeout as sleep } from 'node:timers/promises'
import { call } from '../../examples/client.ts'
import type { DeviceStatus, Snapshot } from '../../lib/types.ts'

// Explicit groups only. Uses the running Mac app's agent, then reads the
// phone independently. Do not print the screen, transcript or typed text.

const snapshot = () => call('Accessibility.snapshot')
const status = () => call('Device.status')
const inApp = (s: Snapshot, id: string) => s.app.toLowerCase() === 'com.apple.' + id.toLowerCase()
const has = (s: Snapshot, re: RegExp, type?: string) =>
  s.nodes.some((n) => (!type || type === n.type) && re.test(n.label ?? ''))
const tab = (s: Snapshot, name: string) =>
  s.nodes.some((n) => n.label === name && (n.value === '1' || /selected/i.test(n.value ?? '')))
const page = (s: Snapshot) =>
  Number(s.nodes.find((n) => n.type === 'PageIndicator')?.value?.match(/\d+/)?.[0])
const kap = (s: Snapshot) => inApp(s, 'springboard') && has(s, /^Kap$/, 'Icon')

async function trial(
  name: string,
  text: string,
  verify: (screen: Snapshot, device: DeviceStatus) => boolean,
) {
  const before = await status()
  if (before.busy || before.locked || before.connection !== 'Connected')
    throw Error('Phone unavailable')
  const start = performance.now()
  let result
  try {
    result = await call('Agent.run', { text })
  } catch {}
  const ms = Math.round(performance.now() - start)
  const state = await status()
  if (state.busy || state.locked || state.connection !== 'Connected')
    throw Error('Phone unavailable')
  let match = false
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await sleep(500)
    if (verify(await snapshot(), state)) {
      match = true
      break
    }
  }
  const verified = result?.verified === true
  console.log(JSON.stringify({ name, ms, verified, match, turns: state.planner.lastRun?.turns }))
  if (!match || !verified) throw Error('Unverified task. Check the phone before continuing.')
}
const groups = {
  async store() {
    await trial('store', 'Open the App Store.', (s) => inApp(s, 'AppStore'))
    await trial(
      'search tab',
      'Tap the Search tab once visible.',
      (s) => inApp(s, 'AppStore') && s.nodes.some((n) => n.type === 'SearchField'),
    )
    await trial(
      'find item',
      'Search the App Store for Khan Academy. Submit the search but do not open or download anything.',
      (s) =>
        inApp(s, 'AppStore') &&
        has(s, /^Khan Academy[,\s]/i, 'Button') &&
        s.nodes.some((n) => n.type === 'SearchField'),
    )
    await trial(
      'product',
      'Open the product page for Khan Academy by tapping its title. Do not download, get or install anything.',
      (s) =>
        inApp(s, 'AppStore') &&
        has(s, /^Khan Academy$/i, 'StaticText') &&
        !s.nodes.some((n) => n.type === 'SearchField') &&
        has(s, /^Share$|version history|app privacy|^developer$/i),
    )
  },
  async clock() {
    await trial(
      'stopwatch',
      'Open Clock and tap Stopwatch when visible. Do not start or reset it.',
      (s) => inApp(s, 'mobiletimer') && (tab(s, 'Stopwatch') || has(s, /^(Lap|Reset)$/)),
    )
    await trial(
      'world clock',
      'In Clock, tap World Clock.',
      (s) => inApp(s, 'mobiletimer') && (tab(s, 'World Clock') || has(s, /^Add City|Add Clock/i)),
    )
  },
  async calculator() {
    await trial(
      'landscape',
      'Open Calculator and rotate to landscape.',
      (s, d) => inApp(s, 'calculator') && d.size.width > d.size.height,
    )
    await trial('decimal', 'Calculate 72 divided by 8 plus 2.5 and press equals.', (s) => {
      const rows = s.nodes
        .filter((n) => n.type === 'StaticText')
        .map((n) => String(n.value || n.label).replace(/[\s\u200e\u200f\u2066-\u2069]/g, ''))
      return inApp(s, 'calculator') && rows.includes('72÷8+2.5') && rows.includes('11.5')
    })
    await trial(
      'portrait',
      'Rotate back to portrait.',
      (s, d) => inApp(s, 'calculator') && d.size.width < d.size.height,
    )
  },
  async notes() {
    await trial('notes', 'Open Notes.', (s) => inApp(s, 'mobilenotes'))
    await trial(
      'blank note',
      'Tap the New Note or Compose button to open a blank note. Leave it empty. Do not modify existing notes.',
      (s) =>
        inApp(s, 'mobilenotes') &&
        s.nodes.some((n) => n.type === 'TextView' && !n.value?.trim()) &&
        s.nodes.some((n) => n.type === 'Keyboard'),
    )
  },
  async reminders() {
    await trial(
      'today',
      'Open Reminders and show the Today list. Do not change or complete any reminders.',
      (s) =>
        inApp(s, 'reminders') &&
        has(s, /^Today/i, 'NavigationBar') &&
        !s.nodes.some((n) => n.type === 'Alert'),
    )
  },
  async safari() {
    await trial('safari', 'Open Safari.', (s) => inApp(s, 'mobilesafari'))
    await trial(
      'new tab',
      'Open a New Tab in Safari. Leave existing tabs alone.',
      (s) =>
        inApp(s, 'mobilesafari') &&
        has(s, /start page|^favorites$|search or enter|^frequently visited$/i),
    )
    await trial(
      'web page',
      'Type example.org into the address field and tap Go.',
      (s) =>
        inApp(s, 'mobilesafari') &&
        has(s, /^Example Domain$/i) &&
        s.nodes.some((n) => n.type === 'TextField' && /\bexample\.org\b/i.test(n.value ?? '')) &&
        !s.nodes.some((n) => n.type === 'Keyboard'),
    )
  },
  async dom() {
    const origin = 'https://example.org'
    const t = performance.now()
    const page = await call('Safari.snapshot', { origin })
    const ms = Math.round(performance.now() - t)
    const match =
      page.origin === origin &&
      page.title === 'Example Domain' &&
      page.controls.some((e) => e.tag === 'a')
    const native = inApp(await snapshot(), 'mobilesafari')
    console.log(JSON.stringify({ name: 'Safari DOM', ms, match, native }))
    if (!match || !native) throw Error('Show example.org in Safari and check Web Inspector.')
  },
  async pages() {
    const initial = await snapshot()
    if (!kap(initial) || page(initial) !== 1) throw Error('Show Kap on page one first')
    await trial(
      'next page',
      'Move the Kap app to a free spot on the next Home Screen page.',
      (s) => kap(s) && page(s) === 2,
    )
    await trial(
      'previous page',
      'Move the Kap app to a free spot on the previous Home Screen page.',
      (s) => kap(s) && page(s) === 1,
    )
  },
}
function isGroup(name: string): name is keyof typeof groups {
  return Object.hasOwn(groups, name)
}
const [flag, ...names] = process.argv.slice(2)
if (flag !== '--run-on-phone' || !names.length || !names.every(isGroup)) {
  console.error('Use --run-on-phone followed by one or more of', Object.keys(groups).join(', '))
  process.exitCode = 1
} else {
  for (const name of names) await groups[name]()
}

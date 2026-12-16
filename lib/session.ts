import type { ActionResult } from './types.ts'
import { readFileSync, writeFileSync, renameSync, chmodSync, unlinkSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { Problem } from './device.ts'

interface HistoryEntry {
  kind: string
  app?: string
  direction?: string
  label?: string
  expected?: string[]
}
interface StoredSession {
  version: number
  owner: string
  id: string
  actions: HistoryEntry[]
  earlierApps: HistoryEntry[]
}
interface HistoryContext {
  earlierApps: HistoryEntry[]
  verified: HistoryEntry[]
  recentApps: string[]
  lastAnswer?: string
}
export type PlannerMemory = Pick<Session, 'open'>

// History is a list of verified operations, never a recording, transcript, keyboard
// payload or accessibility dump. Only allow generic control names, never page text.
const navigation =
  /^(today|apps|games|arcade|search|search field|back|close|cancel|next|previous|home|settings|general|library|play|pause|browse|directions|favorites|tabs|bookmarks|history|recents|photos|maps|explore)$/i
const kinds = new Set([
  'launch',
  'home',
  'switcher',
  'inspect',
  'scroll',
  'drag',
  'tap',
  'tapSequence',
  'type',
  'close',
  'longPress',
  'doubleTap',
  'find',
  'move',
  'moveIcon',
  'holdDrag',
  'gesture',
])
function summary(a: HistoryEntry) {
  if (!a || !kinds.has(a.kind)) return
  const row: HistoryEntry = { kind: a.kind }
  if (
    ['launch', 'close'].includes(a.kind) &&
    typeof a.app === 'string' &&
    /^[\p{L}\p{N} .&+_-]{1,50}$/u.test(a.app)
  )
    row.app = a.app
  if (a.kind === 'scroll' && a.direction && ['up', 'down', 'left', 'right'].includes(a.direction))
    row.direction = a.direction
  if (a.kind === 'tap' && typeof a.label === 'string' && navigation.test(a.label))
    row.label = a.label
  return row
}
// Keep only the last named launch/close for each of eight older apps.
// No screen state or inferred app association is carried across operations.
const recentLimit = 16,
  appLimit = 8
function compact(earlier: HistoryEntry[], item?: HistoryEntry) {
  if (!item?.app) return earlier
  return [...earlier.filter((a) => a.app !== item.app), item].slice(-appLimit)
}
export class Session {
  private file: string | null
  state?: StoredSession
  lastAnswer?: { value: string; expires: number }
  unsaved = false
  constructor(file: string | null = null) {
    this.file = file
  }
  open(owner: string) {
    if (this.state?.owner !== owner) {
      this.lastAnswer = undefined
      let loaded: StoredSession | undefined
      if (this.file) {
        try {
          loaded = JSON.parse(readFileSync(this.file, 'utf8'))
        } catch (e) {
          if (
            !(e instanceof Error && 'code' in e && e.code === 'ENOENT') &&
            !(e instanceof SyntaxError)
          )
            throw new Problem('Cannot open iphone-use session.')
        }
      }
      const saved = loaded
      const valid =
        saved != null &&
        saved.owner === owner &&
        [1, 2].includes(saved.version) &&
        /^[0-9a-f-]{36}$/.test(saved.id) &&
        Array.isArray(saved.actions)
      const actions = valid
        ? saved.actions
            .slice(-64)
            .map(summary)
            .filter((item) => item !== undefined)
        : []
      const older =
        valid && saved.version === 2 && Array.isArray(saved.earlierApps)
          ? saved.earlierApps.slice(-appLimit).map(summary)
          : actions.slice(0, -recentLimit)
      this.state = {
        version: 2,
        owner,
        id: valid ? saved.id : randomUUID(),
        actions,
        earlierApps: older.reduce(compact, []),
      }
      this.save()
    }
    const { id, actions, earlierApps } = this.state
    const verified = actions.slice(-recentLimit)
    const recentApps = [
      ...new Set(
        [...earlierApps, ...verified]
          .reverse()
          .map((a) => a.app)
          .filter((app) => app !== undefined),
      ),
    ].slice(0, appLimit)
    const context: HistoryContext = { earlierApps, verified, recentApps }
    if (this.lastAnswer && performance.now() < this.lastAnswer.expires)
      context.lastAnswer = this.lastAnswer.value
    else this.lastAnswer = undefined
    return { id, context }
  }
  // Freeze pre-command history lazily after OAuth validation. New steps in the
  // same command are already represented by progress.done.
  forCommand() {
    let snapshot: ReturnType<Session['open']> | undefined
    return {
      open: (owner: string) => {
        if (!snapshot || this.state?.owner !== owner || snapshot.id !== this.state.id)
          snapshot = this.open(owner)
        return snapshot
      },
    }
  }
  // Only a model-supplied numeric result independently matched on the phone.
  // Keep it out of the saved history and external agent requests.
  remember(a: HistoryEntry, result?: ActionResult) {
    if (a.kind === 'tapSequence') {
      this.lastAnswer = undefined
      if (
        this.state &&
        result?.verified &&
        result.app === 'com.apple.calculator' &&
        a.expected?.length === 2 &&
        result.answer === a.expected[1] &&
        /^[−-]?\d{1,24}(?:[.]\d{1,16})?$/.test(result.answer)
      )
        this.lastAnswer = { value: result.answer, expires: performance.now() + 300000 }
    }
    const item = summary(a)
    if (!item || !this.state) return
    const { actions, earlierApps } = this.state
    this.state.earlierApps = compact(earlierApps, actions.at(-recentLimit))
    this.state.actions = [...actions.slice(-63), item]
    try {
      this.save()
    } catch {
      this.unsaved = true
    }
  }
  save() {
    if (!this.file) return
    const temp = this.file + '.new'
    try {
      writeFileSync(temp, JSON.stringify(this.state) + '\n', { mode: 0o600 })
      chmodSync(temp, 0o600)
      renameSync(temp, this.file)
      this.unsaved = false
    } catch {
      throw new Problem('Cannot save iphone-use session.')
    }
  }
  clear() {
    this.lastAnswer = undefined
    this.state = undefined
    if (!this.file) return
    for (const path of [this.file, this.file + '.new']) {
      try {
        unlinkSync(path)
      } catch (e) {
        if (!(e instanceof Error && 'code' in e && e.code === 'ENOENT'))
          throw new Problem('Could not clear saved context.')
      }
    }
  }
}

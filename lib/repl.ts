import type {
  Screen,
  Bindings,
  VisibleControl,
  Action,
  ActionResult,
  AppAction,
  Progress,
  Source,
  Phase,
} from './types.ts'
import type { Session } from './session.ts'
import { Problem, check, norm, spring, safari } from './device.ts'
import { Missing, Ambiguous, center, iconGrid } from './targets.ts'
import { displayState } from './display.ts'
import { inspectionOptions, matchesNode } from './inspection.ts'
import { plan } from './intent.ts'

interface LoopOptions {
  source: Source
  signal: AbortSignal
  phase: Phase
  read: () => Screen | Promise<Screen>
  execute: (
    action: Action,
    confirmation?: string,
    bindings?: Bindings,
  ) => Promise<Pick<ActionResult, 'verified'>>
  interrupted?: AppAction
  initial?: Screen
  look?: () => Promise<Screen>
}

// Only share navigation terms, user word matches, keypad legends and control geometry.
// Images use a separate, native-only path. Never copy a frame into progress.
const safeLabels =
  'Not Now|Dismiss|Later|Search|Search Field|Back|Cancel|Close|Done|Next|Previous|Home|Today|Games|Apps|Arcade|Library|Browse|Tabs|Bookmarks|History|Favorites|Recents|General|Settings|Explore|Maps|Photos|Play|Pause|Return|Go|Clear|More|Edit|Menu|Directions|New Tab|New Note|Compose|Address|Show All Tabs|All Tabs|Continue|Add|Share|Send|Save|Delete|Remove|Buy|Install|Get|OK'.split(
    '|',
  )
const appNames = new Map([
  [spring, 'Home'],
  [safari, 'Safari'],
  ['com.apple.AppStore', 'App Store'],
  ['com.apple.Preferences', 'Settings'],
  ['com.apple.calculator', 'Calculator'],
  ['com.apple.mobilenotes', 'Notes'],
])
const controls = new Set([
  'Button',
  'Icon',
  'Tab',
  'SearchField',
  'TextField',
  'TextView',
  'Slider',
  'Switch',
  'Link',
  'Cell',
  'Key',
  'Keyboard',
  'Alert',
  'Sheet',
  'SecureTextField',
])
export function observation(
  { app, nodes, viewport }: Screen,
  instruction: string,
  bindings: Bindings = new Map(),
  generation = 1,
  options = inspectionOptions(),
  visual = false,
) {
  const names = new Map(safeLabels.map((s) => [norm(s), s]))
  if (app === spring) names.set('kap', 'Kap')
  const words = instruction.match(/[\p{L}\p{N}]+/gu) || []
  for (let i = 0; i < words.length; i++)
    for (let j = 1; j <= 4 && j <= words.length - i; j++) {
      const phrase = words.slice(i, i + j).join(' ')
      if (phrase.length > 1 && phrase.length <= 50) names.set(norm(phrase), phrase)
    }
  // iOS may combine a title and subtitle into one accessibility label.
  // Match only the title. Never return the remainder of the label.
  const requested = new Map(
    [...names].filter(([s]) => s.length >= 3 && norm(instruction).includes(s)),
  )
  const emptySlots =
    app === spring && viewport ? iconGrid({ app, nodes }, viewport).empty : undefined
  const visible: VisibleControl[] = [],
    types: Record<string, number> = {}
  let count = 0
  const secure = nodes.some((node) => node.type === 'SecureTextField')
  const keyboard = nodes.some((node) => node.type === 'Keyboard')
  for (const node of nodes) {
    if (!controls.has(node.type)) continue
    types[node.type] = (types[node.type] || 0) + 1
    if (
      !matchesNode(node, viewport, options) ||
      !node.enabled ||
      !node.rect ||
      ['TextView', 'TextField', 'SecureTextField', 'Keyboard', 'Alert', 'Sheet'].includes(node.type)
    )
      continue
    const { x, y } = center(node)
    if (x < 0 || y < 0 || (viewport && (x >= viewport.width || y >= viewport.height))) continue
    // Keypad legends are controls. Never include the display value, typed
    // content, keyboard predictions or a secure keypad.
    const key =
      node.type === 'Key' &&
      !keyboard &&
      !secure &&
      node.label !== undefined &&
      node.label.length <= 36 &&
      !/[\r\n@]|\d{5}/.test(node.label)
    let label = key ? node.label : names.get(norm(node.label))
    if (!label && ['Button', 'Link', 'Cell', 'Tab'].includes(node.type) && !secure) {
      const title = norm(node.label?.split(/[,;:|•\n]| [–—-] /u, 1)[0])
      label = requested.get(title)
    }
    if (node.type === 'Cell' && !label) continue
    // Some Home icons have build suffixes. Only return words the user said.
    if (!label && app === spring && node.type === 'Icon') {
      const title = norm(node.label)
      const match = [...names]
        .filter(
          ([s]) =>
            s.length >= 5 &&
            title.startsWith(s) &&
            nodes.filter((k) => k.type === 'Icon' && norm(k.label).startsWith(s)).length === 1,
        )
        .sort(([left], [right]) => right.length - left.length)[0]
      if (match && words.length && norm(instruction).includes(match[0])) label = match[1]
    }
    if (
      !label &&
      (secure || (!visual && !['Button', 'Switch', 'Slider', 'Tab'].includes(node.type)))
    )
      continue
    if (count++ < options.offset) continue
    if (visible.length >= options.limit) continue
    const ref = '@c' + generation + '_' + (visible.length + 1)
    visible.push({ ref, type: node.type, ...(label ? { label } : {}), x, y })
    bindings.set(ref, {
      app,
      emptySlots,
      node: { type: node.type, label: node.label, rect: { ...node.rect } },
      viewport: viewport && { ...viewport },
      display: label || node.type + ' at ' + x + ', ' + y,
    })
  }
  const editor =
    app === 'com.apple.mobilenotes' && nodes.some((node) => node.type === 'TextView')
      ? keyboard || nodes.some((node) => node.type === 'TextView' && node.focused)
        ? 'focused'
        : 'visible'
      : undefined
  const nextOffset =
    count > options.offset + options.limit ? options.offset + options.limit : undefined
  return {
    nextOffset,
    editor,
    emptySlots,
    readout: displayState(nodes),
    screen: appNames.get(app) || 'app',
    viewport,
    types,
    visible,
  }
}
function selectBindings(action: Action, available: Bindings) {
  const result: Bindings = new Map()
  const references =
    'refs' in action
      ? action.refs
      : 'from' in action
        ? [action.from, action.to]
        : 'label' in action && action.label
          ? [action.label]
          : []
  for (const value of references) {
    if (!/^@c\d+_/.test(value)) continue
    check(
      available.has(value) &&
        ['tap', 'doubleTap', 'longPress', 'move', 'moveIcon', 'tapSequence'].includes(action.kind),
      'Unknown screen reference. Inspect again.',
    )
    result.set(value, available.get(value)!)
  }
  return result
}
const fingerprint = (value: unknown) => JSON.stringify(value)
const canRecover = (action: Action) =>
  ['tapSequence', 'tap', 'longPress', 'doubleTap', 'move', 'moveIcon'].includes(action.kind)
export class PhoneREPL {
  memory: Session
  model: (
    instruction: string,
    signal: AbortSignal,
    options: NonNullable<Parameters<typeof plan>[2]>,
  ) => ReturnType<typeof plan>
  constructor(memory: Session, model: PhoneREPL['model'] = plan) {
    this.memory = memory
    this.model = model
  }
  async evaluate(
    instruction: string,
    { source, signal, phase, read, execute, interrupted, initial, look }: LoopOptions,
  ) {
    let progress: Progress | undefined = interrupted ? { interrupted } : undefined
    const done: Action[] = [],
      seen = new Set()
    let bindings: Bindings = new Map()
    if (initial)
      progress = {
        ...progress,
        done: [],
        observation: observation(initial, instruction, bindings, 0),
      }
    const memory = this.memory?.forCommand?.() ?? this.memory
    const canLook = !!look && ['typed', 'dictation'].includes(source)
    let operations = 0,
      image,
      lookedAt = -1
    for (let turn = 0; turn < 8; turn++) {
      signal.throwIfAborted()
      phase(image ? 'Using image' : turn ? 'Thinking' : 'Planning')
      const steps = await this.model(instruction, signal, {
        source,
        memory,
        progress,
        canLook,
        image,
      })
      const hadImage = !!image
      image = undefined
      signal.throwIfAborted()
      let again = false,
        missing,
        confirmation,
        inspection
      for (const action of steps) {
        signal.throwIfAborted()
        if (action.kind === 'confirm') {
          confirmation = action.reason
          continue
        }
        if (action.kind === 'answer') {
          check(hadImage && steps.length === 1, 'No fresh image for this answer.')
          return action.text
        }
        if (action.kind === 'observe' || action.kind === 'look') {
          inspection = action
          again = true
          break
        }
        check(
          operations + ('refs' in action ? action.refs.length : 1) <= 20,
          'Reached the action limit. Check the screen.',
        )
        if (
          progress?.done?.some((v) => fingerprint(v) === fingerprint(action)) &&
          !['inspect', 'scroll', 'home'].includes(action.kind)
        )
          throw new Problem('That step already ran. Check the screen.')
        try {
          const selected = selectBindings(action, bindings)
          const row = await execute(action, confirmation, selected)
          confirmation = undefined
          if (!row.verified) return
          operations += 'refs' in action ? action.refs.length : 1
          const display = (ref: string) => selected.get(ref)?.display ?? ref
          if ('refs' in action) done.push({ ...action, refs: action.refs.map(display) })
          else if ('from' in action)
            done.push({ ...action, from: display(action.from), to: display(action.to) })
          else if ('label' in action && action.label)
            done.push({ ...action, label: display(action.label) })
          else done.push(action)
        } catch (error) {
          // A lookup failed BEFORE dispatch. Never auto-retry an action that may have run.
          if (
            confirmation ||
            !(error instanceof Missing || error instanceof Ambiguous) ||
            !canRecover(action)
          )
            throw error
          missing = action
          again = true
          break
        }
      }
      if (!again) return
      signal.throwIfAborted()
      const visual = inspection?.kind === 'look'
      if (visual)
        check(
          canLook && lookedAt !== operations && turn < 7,
          'Screen image unavailable. Check the panel settings.',
        )
      phase(visual ? 'Capturing' : 'Observing')
      bindings = new Map()
      const state = visual && look ? await look() : await read()
      signal.throwIfAborted()
      if (visual) {
        image = state.image
        lookedAt = operations
      }
      const screen = observation(
        state,
        instruction,
        bindings,
        turn + 1,
        inspection?.kind === 'observe' ? inspection.options : undefined,
        visual,
      )
      const key = fingerprint([
        visual,
        inspection?.kind === 'observe' ? inspection.options : undefined,
        screen.screen,
        screen.viewport,
        screen.visible.map(({ ref, ...item }) => item),
        done.length,
      ])
      check(!seen.has(key), 'No new controls appeared. Try naming a visible item.')
      seen.add(key)
      // A completed reference retains only its already-filtered description.
      progress = { done: [...done], missing, observation: screen }
    }
    throw new Problem('Reached the observation limit. Check the screen.')
  }
}

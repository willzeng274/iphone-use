import { touchActions } from './touch.ts'
import type {
  Action,
  ActionResult,
  Bindings,
  Confirm,
  DragAction,
  KeySequence,
  Movement,
  Phase,
  Point,
  ReviewDetails,
  Screen,
  ScreenNode,
  TapAction,
  TextAction,
} from './types.ts'
import type { Device } from './device.ts'
import { bindDirect, directRef } from './direct.ts'
import { verifyAction } from './verification.ts'
import { displayState, matchesReadout } from './display.ts'
import { dispatchKeys, withShortAnimationWait } from './batch.ts'
import { needsReview as reviewRPC, hits } from './review.ts'
import { flatten, observe, unlocked } from './observation.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { check, spring } from './device.ts'
import {
  isDismissButton,
  resolveControl,
  Missing,
  target,
  pointFor,
  iconMove,
  iconGrid,
} from './targets.ts'
import { movePage, pageTargets } from './pages.ts'
import { swipe, gesture, rotate, closeApp, restricted } from './gestures.ts'
import { validate, describe, forbidden, opposite } from './intent.ts'

interface PerformOptions {
  signal: AbortSignal
  approve: (details: ReviewDetails) => Promise<void>
  phase: Phase
  rawRPC?: boolean
  confirmation?: string
  snapshot?: Screen
  bindings?: Bindings
  observed?: (state: Screen) => void
}
interface TargetContext {
  app: string
  nodes: ScreenNode[]
  resolve: (label: string, from?: Point) => Point
  rawRPC: boolean
  confirmation?: string
  bindings?: Bindings
  guard: () => void
  phase: Phase
  signal: AbortSignal
  text: string
}
interface Preparation extends TargetContext {
  before: Screen
  review: boolean
  confirm: Confirm
  snapshot?: Screen
  destination: string | null
  canSkipInspection: boolean
}
interface Prepared {
  execute: () => Promise<unknown>
  review: boolean
  expected?: string
  point?: Point
  move?: Movement
  field?: string
}
interface PageDrag {
  acrossPages: () => Promise<ActionResult>
}

export { flatten, observe, unlocked, target }

// Check the destination of a gesture, not text in surrounding containers
// or an unrelated Settings row elsewhere in the accessibility tree.
const controlsAt = (nodes: ScreenNode[]) =>
  nodes.filter((node) =>
    [
      'Button',
      'Link',
      'Key',
      'Switch',
      'Slider',
      'TextField',
      'TextView',
      'SearchField',
      'Icon',
      'Cell',
      'Tab',
    ].includes(node.type),
  )
function accountTarget(nodes: ScreenNode[]) {
  const controls = controlsAt(nodes)
  return (controls.length ? controls : nodes.filter((node) => node.type === 'StaticText')).some(
    (node) => forbidden.test(node.label || ''),
  )
}
function inBounds(device: Device, x: number, y: number) {
  check(
    x >= 0 && y >= 0 && x < device.size.width && y < device.size.height,
    'Point outside the iPhone screen.',
  )
}
async function tapSequence(
  device: Device,
  action: KeySequence,
  {
    rawRPC,
    confirmation,
    bindings,
    nodes,
    app,
    resolve,
    guard,
    phase,
    signal,
    text,
  }: TargetContext,
) {
  check(
    (!rawRPC || action.refs.every((ref) => directRef.test(ref))) &&
      !confirmation &&
      bindings &&
      !nodes.some((node) =>
        [
          'Alert',
          'Sheet',
          'SecureTextField',
          'Keyboard',
          'TextField',
          'TextView',
          'SearchField',
        ].includes(node.type),
      ),
    'Use individual taps on this screen.',
  )
  const points = action.refs.map((ref) => {
    const bound = bindings.get(ref)
    check(
      bound?.node.type === 'Key' && bound.node.label && bound.display === bound.node.label,
      'Only visible keypad keys can be grouped.',
    )
    const point = resolve(ref)
    inBounds(device, point.x, point.y)
    const local = controlsAt(hits(nodes, point)).filter((node) => node.type !== 'Cell')
    check(
      local.length === 1 && local[0].type === 'Key' && !accountTarget(local),
      'Keypad changed. Check the phone.',
    )
    check(
      !rawRPC || !reviewRPC({ a: { kind: 'tap', label: bound.node.label }, nodes, app, point }),
      'Use an individual tap for a key needing review.',
    )
    return point
  })
  guard()
  phase('Tapping keys')
  await dispatchKeys(device, points, signal)
  guard()
  phase('Verifying')
  let after = await observe(device)
  if (action.expected) {
    for (
      let i = 0;
      i < 2 && after.app === app && !matchesReadout(after.nodes, action.expected);
      i++
    ) {
      await sleep(110, undefined, { signal })
      guard()
      after = await observe(device)
    }
    const verified = after.app === app && matchesReadout(after.nodes, action.expected)
    return {
      action: verified ? action.expected.join(' = ') : text,
      app: after.app,
      verified,
      answer: verified ? action.expected.at(-1) : undefined,
      detail: verified
        ? 'Matched the complete readout'
        : 'Display mismatch. Check the phone. No keys were repeated.',
    }
  }
  const content = (items: ScreenNode[]) =>
    JSON.stringify(
      items
        .filter((node) => !['Key', 'Button', 'Application'].includes(node.type))
        .map((node) => [node.type, node.label, node.value])
        .sort(),
    )
  const changed = after.app === app && content(nodes) !== content(after.nodes)
  const verified = changed && displayState(after.nodes) !== 'expression and result'
  return {
    action: text,
    app: after.app,
    verified,
    detail: verified ? 'Input changed' : 'No confirmed answer. Check the display.',
  }
}

async function findControl(
  device: Device,
  action: Extract<Action, { kind: 'find' }>,
  {
    before,
    guard,
    rawRPC,
    app,
    phase,
    signal,
    text,
  }: Pick<Preparation, 'before' | 'guard' | 'rawRPC' | 'app' | 'phase' | 'signal' | 'text'>,
) {
  let current = before
  for (let i = 0; i <= 4; i++) {
    guard()
    try {
      target(current.nodes, action.label)
      return { action: text, verified: true, detail: 'Found visible control', app }
    } catch (error) {
      if (!(error instanceof Missing)) throw error
    }
    if (
      i === 4 ||
      (rawRPC && reviewRPC({ a: { kind: 'scroll', direction: 'down' }, nodes: current.nodes, app }))
    )
      break
    phase('Searching')
    await swipe(device, 'up')
    await sleep(400, undefined, { signal })
    const next = await observe(device)
    if (next.app !== app || next.fingerprint === current.fingerprint) break
    current = next
  }
  return { action: text, verified: false, detail: 'Could not find a unique control' }
}

async function prepareTyping(
  device: Device,
  action: TextAction,
  { app, nodes, rawRPC, review, guard }: Preparation,
): Promise<Prepared> {
  let execute, field
  const note = action.kind === 'writeNote'
  if (note) check(!rawRPC && app === 'com.apple.mobilenotes', 'Open a note first.')
  check(
    nodes.some(
      (node) => node.type === 'Keyboard' || (node.focused && /Field|TextView/.test(node.type)),
    ),
    'Tap a text field first.',
  )
  const active = await device.cmd('/element/active')
  const id = active?.['element-6066-11e4-a52e-4f735466cecf']
  check(typeof id === 'string' && /^[a-z0-9-]+$/i.test(id), 'Tap a text field first.')
  field = '/element/' + id
  const type = await device.cmd(field + '/name')
  check(typeof type === 'string', 'Choose a regular text or search field.')
  check(
    /^XCUIElementType(TextField|SearchField|TextView)$/.test(type),
    'Choose a regular text or search field.',
  )
  if (note) check(type === 'XCUIElementTypeTextView', 'Tap the note body first.')
  if (action.text.includes('\n'))
    check(type === 'XCUIElementTypeTextView', 'Multiline input requires an editor.')
  const fieldLabel = rawRPC ? await device.cmd(field + '/attribute/label') : ''
  review ||=
    rawRPC &&
    reviewRPC({
      a: action,
      nodes,
      app,
      fieldLabel: typeof fieldLabel === 'string' ? fieldLabel : '',
    })
  execute = async () => {
    const current = await device.cmd('/element/active')
    if (note) check((await device.active()) === app, 'Notes is no longer open.')
    check(
      current?.['element-6066-11e4-a52e-4f735466cecf'] === id,
      'The focused field changed. Try again.',
    )
    guard()
    await device.cmd(field + '/value', { text: action.text })
  }
  return { execute, field, review }
}

async function prepareDrag(
  device: Device,
  action: DragAction,
  {
    before,
    app,
    nodes,
    rawRPC,
    bindings,
    resolve,
    review,
    guard,
    confirmation,
    confirm,
    signal,
    phase,
    text,
  }: Preparation,
): Promise<Prepared | PageDrag> {
  let move: Movement, execute
  if (action.kind === 'moveIcon') {
    const bound = bindings?.get(action.from)
    if (bound) {
      check(bound.node.type === 'Icon', 'Select a Home Screen icon.')
      resolve(action.from)
      const slot = bound.emptySlots?.find((point) => point.slot === action.to)
      if (
        slot &&
        !iconGrid(before, device.size).empty.some(
          (p) => p.slot === slot.slot && Math.hypot(p.x - slot.x, p.y - slot.y) < 6,
        )
      )
        throw new Missing('The empty slot changed. Inspect the Home Screen again.')
    }
    if (pageTargets.has(action.to)) {
      if (confirmation) await confirm()
      return {
        acrossPages: () =>
          movePage(device, before, bound?.node.label ?? action.from, action.to, {
            signal,
            phase,
            action: text,
            read: async () => {
              guard()
              await unlocked(device)
              guard()
              return observe(device, false, true)
            },
          }),
      }
    }
    const destination = bindings?.get(action.to)
    if (destination) resolve(action.to)
    move = iconMove(before, device.size, {
      from: bound?.node.label ?? action.from,
      to: destination?.node.label ?? action.to,
    })
  } else if ('from' in action) {
    const from = resolve(action.from)
    move = { from, to: resolve(action.to, from) }
  } else move = { from: { x: action.fromX, y: action.fromY }, to: { x: action.toX, y: action.toY } }
  const { from, to, group } = move
  const coords = { fromX: from.x, fromY: from.y, toX: to.x, toY: to.y }
  inBounds(device, from.x, from.y)
  inBounds(device, to.x, to.y)
  const icon = app === spring && hits(nodes, from).some((node) => node.type === 'Icon')
  const held = icon || action.kind !== 'drag'
  for (const point of [from, to]) {
    const local = hits(nodes, point)
    check(!accountTarget(local), 'Account actions are disabled.')
    if (local.some((node) => ['Button', 'Switch', 'Slider', 'Link'].includes(node.type)))
      review ||= rawRPC && reviewRPC({ a: { kind: 'tap' }, nodes, app, point })
  }
  review ||= rawRPC && reviewRPC({ a: { kind: 'drag', ...coords }, nodes, app })
  execute = () =>
    held
      ? device.mobile('dragFromToWithVelocity', {
          ...coords,
          pressDuration: icon ? 1.25 : 0.75,
          holdDuration: group ? 0.95 : 0.06,
          velocity: 400,
        })
      : device.mobile('dragFromToForDuration', { duration: 0.35, ...coords })
  return { execute, move, review }
}

function prepareTap(
  device: Device,
  action: TapAction,
  context: Preparation,
  accountScreen: boolean,
  accountMessage: string,
): Prepared {
  const { nodes, app, rawRPC, resolve, snapshot } = context
  let review = context.review
  const point =
    snapshot?.waitPoint ??
    (action.label !== undefined ? resolve(action.label) : { x: action.x, y: action.y })
  inBounds(device, point.x, point.y)
  const actual = hits(nodes, point)
  const controls = controlsAt(actual).filter((node) => node.type !== 'Cell')
  const dismiss =
    action.kind === 'tap' &&
    controls.length === 1 &&
    isDismissButton(controls[0]) &&
    (!action.label ||
      action.label.startsWith('@') ||
      /^\d+\s*,\s*\d+$/.test(action.label) ||
      target(nodes, action.label) === controls[0])
  check(!accountScreen || dismiss, accountMessage)
  check(dismiss || !accountTarget(actual), 'Account actions are disabled.')
  const hit = {
    kind: 'tap' as const,
    label: action.label?.startsWith('@')
      ? context.bindings?.get(action.label)?.node.label
      : action.label,
  }
  review ||= rawRPC && reviewRPC({ a: hit, nodes, app, point })
  const execute = () =>
    action.kind === 'longPress'
      ? device.mobile('touchAndHold', { ...point, duration: 0.95 })
      : device.mobile(action.kind, point)

  return { execute, point, review }
}

// Preparation resolves coordinates and checks the live target. It returns a
// deferred operation so the same review and cancellation path applies to all inputs.
function prepareAction(
  device: Device,
  action: Action,
  context: Preparation,
): Prepared | Promise<Prepared | PageDrag> {
  const { nodes, app, rawRPC, review, destination, canSkipInspection } = context
  switch (action.kind) {
    case 'launch':
      check(destination && !restricted(destination), 'That app is restricted.')
      return {
        expected: destination,
        review: !canSkipInspection,
        execute: () => device.mobile('activateApp', { bundleId: destination }),
      }
    case 'home':
      return {
        expected: spring,
        review,
        execute: () => device.mobile('pressButton', { name: 'home' }),
      }
    case 'switcher':
      return { review, execute: () => device.appSwitcher() }
    case 'scroll':
      return {
        review: review || (rawRPC && reviewRPC({ a: action, nodes, app })),
        execute: () => swipe(device, opposite(action.direction)),
      }
  }
  const accountScreen = nodes.some(
    (node) =>
      node.type === 'SecureTextField' ||
      (['Alert', 'Sheet'].includes(node.type) &&
        /^(Apple Account|Apple ID|Manage Apple Account|Sign in to your iPhone)$/i.test(
          node.label || '',
        )),
  )
  const accountMessage = 'Account or credential screen detected. Continue on the phone.'
  if (action.kind !== 'tap') check(!accountScreen, accountMessage)

  switch (action.kind) {
    case 'touch': {
      const actions = touchActions(action, device.size)
      let needsReview = review
      for (const path of action.paths) {
        for (const [i, point] of path.entries()) {
          const local = hits(nodes, point)
          check(!accountTarget(local), 'Account actions are disabled.')
          if (
            i === 0 ||
            i === path.length - 1 ||
            local.some((n) => ['Button', 'Link', 'Switch', 'Slider'].includes(n.type))
          ) {
            needsReview ||= reviewRPC({ a: { kind: 'tap' }, nodes, app, point })
          }
          if (i) {
            const prior = path[i - 1]
            needsReview ||= reviewRPC({
              a: { kind: 'drag', fromX: prior.x, fromY: prior.y, toX: point.x, toY: point.y },
              nodes,
              app,
            })
          }
        }
      }
      return {
        review: needsReview,
        point: action.paths[0][0],
        execute: () => device.cmd('/actions', { actions }),
      }
    }
    case 'gesture':
      if (action.name === 'spotlight') check(app === spring, 'Open Home before Spotlight.')
      return {
        review:
          review || (rawRPC && reviewRPC({ a: { kind: 'scroll', direction: 'down' }, nodes, app })),
        execute: () => gesture(device, action.name),
      }
    case 'tap':
    case 'longPress':
    case 'doubleTap':
      return prepareTap(device, action, context, accountScreen, accountMessage)
    case 'type':
    case 'writeNote':
      return prepareTyping(device, action, context)
    case 'drag':
    case 'holdDrag':
    case 'move':
    case 'moveIcon':
      return prepareDrag(device, action, context)
    default:
      throw new Error('Missing action handler')
  }
}

// Resolve targets against a fresh screen, obtain any required confirmation,
// dispatch exactly once and verify the result against the phone.
export async function perform(
  device: Device,
  action: Action,
  {
    signal,
    approve,
    phase,
    rawRPC = false,
    confirmation,
    snapshot,
    bindings,
    observed,
  }: PerformOptions,
): Promise<ActionResult> {
  validate(action, rawRPC)
  const guard = () => signal.throwIfAborted()
  guard()
  if (snapshot) {
    if (action.kind === 'waitFor' || action.kind === 'waitGone')
      return {
        action: describe(action),
        verified: true,
        detail: action.kind === 'waitFor' ? 'Visible' : 'No longer visible',
        app: snapshot.app,
      }
    check(action.kind === 'waitTap', 'Unexpected wait state.')
    action = { kind: 'tap', label: action.label }
  }
  if (action.kind === 'launch') phase('Finding app')
  const destination = action.kind === 'launch' ? await device.resolve(action.app) : null
  guard()
  const rotation = action.kind === 'gesture' && ['portrait', 'landscape'].includes(action.name)
  const canSkipInspection =
    !confirmation &&
    (rotation ||
      ['home', 'switcher'].includes(action.kind) ||
      (!!destination && (!rawRPC || !reviewRPC({ a: action, app: destination, nodes: [] }))))
  phase('Checking screen')
  // Vertical scrolling needs geometry changes, not an expensive visibility
  // query for every element. Review still uses the normal visible-only tree.
  const compareGeometry =
    action.kind === 'scroll' && !confirmation && ['up', 'down'].includes(action.direction)
  const preferGrid = action.kind === 'moveIcon' && !rawRPC && !confirmation
  let before =
    snapshot ??
    (canSkipInspection
      ? { app: '', nodes: [], fingerprint: '' }
      : await observe(device, action.kind === 'close' || compareGeometry, preferGrid))
  if (rawRPC) {
    const targets =
      'refs' in action
        ? action.refs
        : 'from' in action
          ? [action.from, action.to]
          : 'label' in action && action.label
            ? [action.label]
            : []
    const refs = targets.filter((t) => directRef.test(t))
    if (refs.length) {
      bindings = bindDirect(device, before, refs)
      check(before.app === (await device.active()), 'App changed. Observe again before acting.')
      guard()
    }
  }
  if (action.kind === 'moveIcon' && before.app !== spring) {
    guard()
    await device.mobile('pressButton', { name: 'home' })
    await sleep(650, undefined, { signal })
    before = await observe(device, false, preferGrid)
    check(before.app === spring, 'Go to the Home Screen first.')
  }
  const { nodes, app } = before
  const resolve = (label: string, from?: Point) =>
    bindings?.has(label)
      ? resolveControl(bindings.get(label)!, app, nodes, device.size)
      : pointFor(nodes, device.size, label, from)
  const display = (label: string) => bindings?.get(label)?.display ?? label
  const text = describe(
    'from' in action
      ? { ...action, from: display(action.from), to: display(action.to) }
      : 'label' in action && action.label
        ? { ...action, label: display(action.label) }
        : action,
  )
  if (action.kind === 'tapSequence') {
    return tapSequence(device, action, {
      rawRPC,
      confirmation,
      bindings,
      nodes,
      app,
      resolve,
      guard,
      phase,
      signal,
      text,
    })
  }
  if (action.kind === 'inspect')
    return {
      action: text,
      verified: true,
      detail:
        (nodes.find((node) => node.type === 'Application')?.label || app) +
        ' · ' +
        nodes.length +
        ' visible elements',
    }
  async function confirm(extra: Partial<ReviewDetails> = {}) {
    guard()
    await approve({ action: text, app, reason: confirmation, ...extra })
    guard()
    await unlocked(device)
    phase('Rechecking')
    check(
      (await observe(device, action.kind === 'close' || compareGeometry)).fingerprint ===
        before.fingerprint,
      'Screen changed. Review and try again.',
    )
    guard()
  }
  if (rotation && action.kind === 'gesture') {
    if (confirmation) await confirm()
    phase('Rotating')
    return rotate(device, action.name, signal)
  }
  if (action.kind === 'close')
    return closeApp(device, action, {
      before,
      signal,
      phase,
      rawRPC,
      confirmation,
      review: confirm,
    })
  if (action.kind === 'find') {
    return findControl(device, action, { before, guard, rawRPC, app, phase, signal, text })
  }
  const prepared = await prepareAction(device, action, {
    before,
    app,
    nodes,
    rawRPC,
    bindings,
    resolve,
    review: !!confirmation,
    guard,
    confirmation,
    confirm,
    signal,
    phase,
    text,
    snapshot,
    destination,
    canSkipInspection,
  })
  if ('acrossPages' in prepared) return prepared.acrossPages()
  const { execute, expected, review, point, field, move } = prepared
  guard()
  if (review) {
    const nearby = point ? hits(nodes, point).find((node) => node.label)?.label : null
    await confirm({ point, nearby, destination: expected })
  }
  guard()
  phase(
    action.kind === 'writeNote' || text.startsWith('Type ')
      ? 'Typing'
      : action.kind === 'launch'
        ? 'Opening app'
        : 'Acting',
  )
  const fastMove = preferGrid && !!move && !move.group && !!device.cmd
  if (fastMove) await withShortAnimationWait(device, signal, execute)
  else await execute()
  phase('Verifying')
  await sleep(fastMove ? 120 : expected ? 140 : 400, undefined, { signal })
  guard()
  return verifyAction(device, action, {
    signal,
    text,
    before,
    expected,
    field,
    move,
    compareGeometry,
    preferGrid,
    fastMove,
    observed,
  })
}

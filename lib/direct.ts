import { createHmac, randomBytes } from 'node:crypto'
import type {
  Bindings,
  Observation,
  ObserveOptions,
  Screen,
  ScreenNode,
  Size,
  DirectStep,
  BatchResult,
} from './types.ts'
import type { Device } from './device.ts'
import type { Command } from './command.ts'
import { check, Problem, spring } from './device.ts'
import { inspectionOptions, matchesNode } from './inspection.ts'
import { iconGrid } from './targets.ts'
import { restricted } from './gestures.ts'
import { validate } from './intent.ts'

// References are local to this bridge, device session and control. Recompute
// them on a fresh tree instead of caching private labels or stale coordinates.
const secret = randomBytes(32)
export const directRef = /^@m[a-f0-9]{16}$/
// A sheet can obscure an otherwise unchanged button.
function overlayKey({ nodes }: Screen) {
  return JSON.stringify(
    nodes
      .filter((n) => ['Alert', 'Sheet', 'Menu', 'SecureTextField'].includes(n.type))
      .map((n) => [n.type, n.label, n.rect]),
  )
}
function refFor(device: Device, app: string, node: ScreenNode, overlay: string) {
  const { width, height } = device.size
  const r = node.rect
  if (!node.enabled || !r || node.type === 'SecureTextField') return
  const x = r.x + r.width / 2,
    y = r.y + r.height / 2
  if (x < 0 || y < 0 || x >= width || y >= height) return
  const identity = [
    device.sid,
    app,
    width,
    height,
    node.type,
    node.label,
    node.value,
    node.selected,
    overlay,
    r.x,
    r.y,
    r.width,
    r.height,
  ]
  return (
    '@m' + createHmac('sha256', secret).update(JSON.stringify(identity)).digest('hex').slice(0, 16)
  )
}

// iOS inserts direction markers between calculator operands. Keep raw
// labels for identity checks, but let agents search and read visible text.
const visibleText = (s?: string) => s?.replace(/[\u200e\u200f\u2066-\u2069]/gu, '')

function searchOptions({ query = '', values = false, ...rest }: ObserveOptions) {
  check(
    typeof query === 'string' && query.length <= 120 && typeof values === 'boolean',
    'Invalid search options.',
  )
  return {
    query: visibleText(query.trim())?.toLowerCase() ?? '',
    values,
    options: inspectionOptions(rest),
  }
}
function page<T>(items: T[], { offset, limit }: { offset: number; limit: number }) {
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    nextOffset: offset + limit < items.length ? offset + limit : null,
  }
}
export function screenPage(
  device: Device,
  state: Screen,
  params: ObserveOptions = {},
): Observation {
  const { query, values, options } = searchOptions(params)
  const { app, nodes } = state
  const { width, height } = device.size
  const size: Size = { width, height }
  const overlay = overlayKey(state)
  const filtered = nodes.filter(
    (node) =>
      matchesNode(node, size, options) &&
      (!query ||
        (node.type !== 'SecureTextField' &&
          [node.label, values || !node.label ? node.value : undefined].some((s) =>
            visibleText(s)?.toLowerCase().includes(query),
          ))),
  )
  const { items, ...paging } = page(filtered, options)
  return {
    app,
    size,
    ...paging,
    emptySlots: app === spring ? iconGrid(state, size).empty : undefined,
    nodes: items.map((node) => {
      const { type, rect: r } = node
      const label = visibleText(node.label),
        value = visibleText(node.value)
      if (type === 'SecureTextField') return { type }
      return {
        type,
        ref: refFor(device, app, node, overlay),
        label: label || undefined,
        value: (values || !label) && value !== label ? value || undefined : undefined,
        disabled: node.enabled === false || undefined,
        focused: node.focused || undefined,
        selected: node.selected || undefined,
        bounds: r ? [r.x, r.y, r.width, r.height] : undefined,
      }
    }),
  }
}

export async function listApps(device: Device, params: ObserveOptions) {
  check(
    Object.keys(params).every((k) => ['query', 'limit', 'offset'].includes(k)),
    'Invalid app list options.',
  )
  const { query, options } = searchOptions(params)
  const apps = Object.entries(await device.installedApps())
    .map(([bundleId, info]) => ({
      name: info.CFBundleDisplayName || info.CFBundleName || bundleId,
      bundleId,
    }))
    .filter(
      (a) =>
        !restricted(a.bundleId) &&
        [a.name, a.bundleId].some((s) => s.toLowerCase().includes(query)),
    )
    .sort((a, b) => a.name.localeCompare(b.name) || a.bundleId.localeCompare(b.bundleId))
  const { items, ...paging } = page(apps, options)
  return { apps: items, ...paging }
}

export function bindDirect(device: Device, screen: Screen, refs: string[]): Bindings {
  const wanted = new Set(refs),
    found: Bindings = new Map()
  const overlay = overlayKey(screen)
  for (const node of screen.nodes) {
    const ref = refFor(device, screen.app, node, overlay)
    if (!ref || !wanted.has(ref)) continue
    check(!found.has(ref), 'Ambiguous reference. Observe again.')
    found.set(ref, {
      app: screen.app,
      viewport: device.size,
      node,
      display: node.label || node.type,
    })
  }
  check(found.size === wanted.size, 'Stale reference. Observe again before acting.')
  return found
}

const permitted = {
  touch: true,
  launch: true,
  close: true,
  home: true,
  switcher: true,
  tap: true,
  longPress: true,
  doubleTap: true,
  drag: true,
  holdDrag: true,
  move: true,
  moveIcon: true,
  scroll: true,
  gesture: true,
  type: true,
  waitFor: true,
  waitTap: true,
  waitGone: true,
  find: true,
  tapSequence: true,
} satisfies Record<DirectStep['kind'], true>

export async function runBatch(
  command: Command,
  params: { steps?: DirectStep[]; after?: boolean },
): Promise<BatchResult> {
  const { steps, after = false } = params
  check(
    Object.keys(params).every((k) => k === 'steps' || k === 'after') &&
      typeof after === 'boolean' &&
      Array.isArray(steps) &&
      steps.length >= 1 &&
      steps.length <= 16,
    'Provide 1–16 direct steps.',
  )
  // Validate the entire batch before the first side effect. Never nest calls
  // to Control.run: one command owns the queue and abort signal throughout.
  for (const step of steps) {
    const action = validate(step, true)
    check(Object.hasOwn(permitted, action.kind), 'Unsupported direct step.')
    if (action.kind === 'tapSequence')
      check(
        action.refs.every((r) => directRef.test(r)),
        'Use current keypad refs.',
      )
  }
  const response: BatchResult = { verified: true, results: [] }
  for (const [index, step] of steps.entries()) {
    try {
      const { verified, app, detail, answer } = await command.execute(step)
      response.results.push({ kind: step.kind, verified, app, detail, answer })
      if (verified) continue
    } catch (error) {
      command.signal.throwIfAborted()
      response.error =
        error instanceof Problem ? error.message : 'Device action failed. Inspect before retrying.'
    }
    response.verified = false
    response.failedStep = index + 1
    break
  }
  if (after && !response.error) {
    try {
      response.screen = screenPage(command.device, await command.readForPlan())
    } catch {
      response.error = 'Observation unavailable. Check the phone before continuing.'
    }
  }
  command.signal.throwIfAborted()
  return response
}

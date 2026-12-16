import type { ScreenNode, Point, Size, Move, Binding, Snapshot } from './types.ts'
import { Problem, check, norm, spring } from './device.ts'

export class Missing extends Problem {}
export class Ambiguous extends Problem {}

// References are local to a voice turn or bridge session. Verify the observed element on
// the current phone before deriving a tap point. Never replay old coordinates.
export function resolveControl(
  binding: Binding,
  app: string | undefined,
  nodes: ScreenNode[],
  size: Size,
) {
  check(binding.app === app, 'App changed. Nothing was tapped.')
  const { node, viewport } = binding
  const original = node.rect
  check(original, 'Control has no bounds.')
  if (viewport && (viewport.width !== size.width || viewport.height !== size.height))
    throw new Missing('The screen rotated. Inspect it again.')
  const matches = nodes.filter(
    (n) =>
      n.enabled &&
      n.type === node.type &&
      n.label === node.label &&
      n.rect &&
      (['x', 'y', 'width', 'height'] as const).every(
        (k) => Math.abs(n.rect![k] - original[k]) <= 1,
      ),
  )
  if (matches.length !== 1) throw new Missing('The control changed. Inspect the current screen.')
  return center(matches[0])
}
export function center({ rect }: ScreenNode) {
  check(rect, 'Control has no bounds.')
  const { x, y, width, height } = rect
  return { x: Math.round(x + width / 2), y: Math.round(y + height / 2) }
}
// Declining an account prompt is safe even when its parent alert mentions
// credentials. Only the actual enabled button can establish a dismissal.
export function isDismissButton(node?: ScreenNode) {
  return (
    node?.type === 'Button' &&
    node.enabled &&
    /^(not now|cancel|dismiss|later|maybe later|remind me later|no thanks|no|go back|back|close|skip|don['’]t allow|deny|annuler|plus tard)$/i.test(
      (node.label ?? '').trim(),
    )
  )
}
const groups: Record<string, string[]> = {
  searchfield: ['SearchField'],
  textfield: ['TextField', 'TextView', 'SearchField'],
  slider: ['Slider'],
  switch: ['Switch'],
}
export function target(nodes: ScreenNode[], label: string, includeDisabled = false) {
  let matches = nodes.filter(
    (n) =>
      (includeDisabled || n.enabled) &&
      n.rect &&
      n.label &&
      (norm(label) ? norm(n.label) === norm(label) : n.label === label),
  )
  const types = groups[norm(label)]
  if (!matches.length && Array.isArray(types))
    matches = nodes.filter((n) => (includeDisabled || n.enabled) && types.includes(n.type))
  if (!matches.length) throw new Missing('No exact match on screen. Check the label and try again.')
  const buttons = matches.filter((n) =>
    [
      'Button',
      'Key',
      'TextField',
      'SearchField',
      'Link',
      'Tab',
      'Icon',
      'Switch',
      'Slider',
    ].includes(n.type),
  )
  const list = buttons.length ? buttons : matches
  if (list.length !== 1)
    throw new Ambiguous('Several items match. Name a unique control or give coordinates.')
  return list[0]
}
const regions: Record<string, number[]> = {
  topLeft: [0.12, 0.14],
  top: [0.5, 0.14],
  topRight: [0.88, 0.14],
  left: [0.12, 0.5],
  center: [0.5, 0.5],
  right: [0.88, 0.5],
  bottomLeft: [0.12, 0.86],
  bottom: [0.5, 0.86],
  bottomRight: [0.88, 0.86],
}
const directions: Record<string, number[]> = {
  upward: [0, -1],
  downward: [0, 1],
  leftward: [-1, 0],
  rightward: [1, 0],
}
export function pointFor(nodes: ScreenNode[], size: Size, label: string, from?: Point) {
  const { width: w, height: h } = size
  if (/^\d+\s*,\s*\d+$/.test(label)) {
    const [x, y] = label.split(',').map(Number)
    return { x, y }
  }
  if (label.startsWith('@')) {
    const region = regions[label.slice(1)]
    if (Array.isArray(region)) return { x: Math.round(w * region[0]), y: Math.round(h * region[1]) }
    const dir = directions[label.slice(1)]
    if (from && Array.isArray(dir))
      return {
        x: Math.max(12, Math.min(w - 12, Math.round(from.x + w * 0.42 * dir[0]))),
        y: Math.max(32, Math.min(h - 32, Math.round(from.y + h * 0.42 * dir[1]))),
      }
  }
  return center(target(nodes, label))
}
export function iconsOnPage({ nodes, app }: Snapshot, { width, height }: Size) {
  if (app !== spring) return []
  return nodes.filter((n) => {
    // SpringBoard also reports large widgets as Icon, sometimes sharing the app label.
    if (
      n.type !== 'Icon' ||
      !n.rect ||
      !n.label ||
      n.rect.width > width * 0.33 ||
      n.rect.height > height * 0.15
    )
      return false
    const { x, y } = center(n)
    return x >= 0 && x < width && y >= 0 && y < height
  })
}
function icon(icons: ScreenNode[], name: string) {
  const matches = icons.filter((n) => norm(n.label) === norm(name))
  if (!matches.length)
    throw new Missing('Icon not on this Home Screen page. Swipe to its page and try again.')
  check(matches.length === 1, 'Multiple icons match. Drag the one you want manually.')
  return center(matches[0])
}
// Derive slots from the centers of actual icons. Exclude the Dock, widgets
// and occupied cells when offering destinations for a single-icon move.
export function iconGrid(state: Snapshot, size: Size) {
  const icons = iconsOnPage(state, size)
    .map(center)
    .filter((p) => p.y < size.height * 0.86)
  const xs: number[] = [],
    ys: number[] = []
  for (const p of icons) {
    if (!xs.some((x) => Math.abs(x - p.x) < 12)) xs.push(p.x)
    if (!ys.some((y) => Math.abs(y - p.y) < 12)) ys.push(p.y)
  }
  xs.sort((a, b) => a - b)
  ys.sort((a, b) => a - b)
  const empty = []
  for (const [row, y] of ys.entries())
    for (const [col, x] of xs.entries()) {
      if (
        state.nodes.some(
          ({ type, rect: r }) =>
            type === 'Icon' && r && x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height,
        )
      )
        continue
      empty.push({ slot: '@row' + (row + 1) + 'col' + (col + 1), x, y })
    }
  return { xs, ys, empty }
}
export function iconMove(state: Snapshot, size: Size, a: Move) {
  const icons = iconsOnPage(state, size)
  const from = icon(icons, a.from)
  const { width: w, height: h } = size
  let to,
    group = false
  const adjacent = /^@(before|after) (.+)$/.exec(a.to)
  const slot = /^@row([1-9])col([1-9])$/i.exec(a.to)
  if (adjacent) {
    const anchor = icon(icons, adjacent[2])
    to = { x: anchor.x + (adjacent[1] === 'before' ? -1 : 1) * Math.round(w * 0.09), y: anchor.y }
  } else if (a.to === '@dock') {
    const dock = icons.map(center).filter((p) => p.y > h * 0.87)
    check(dock.length < 4, 'The Dock is full. Move an icon out first.')
    to = { x: Math.round(w * 0.87), y: dock[0]?.y ?? Math.round(h * 0.925) }
  } else if (slot || a.to.startsWith('@')) {
    const { xs, ys, empty } = iconGrid(state, size)
    check(xs.length && ys.length, 'No visible Home Screen grid.')
    const region = regions[a.to.slice(1)]
    check(slot || Array.isArray(region), 'Name a visible slot, icon or folder.')
    const x = xs[slot ? Number(slot[2]) - 1 : Math.round(region[0] * (xs.length - 1))]
    const y = ys[slot ? Number(slot[1]) - 1 : Math.round(region[1] * (ys.length - 1))]
    check(x !== undefined && y !== undefined, 'That row or column is outside the visible grid.')
    to = { x, y }
    // Release near the slot edge to reorder instead of hovering over the center to group.
    if (
      !empty.some((pt) => pt.x === x && pt.y === y) &&
      (Math.abs(from.x - x) > 10 || Math.abs(from.y - y) > 10)
    )
      to.x += Math.round((x > w / 2 ? 1 : -1) * w * 0.081)
  } else if (/^\d+\s*,\s*\d+$/.test(a.to)) {
    to = pointFor([], size, a.to)
  } else {
    to = icon(icons, a.to)
    group = true
  }
  check(Math.hypot(from.x - to.x, from.y - to.y) > 10, 'The icon is already there.')
  return { from, to, group }
}

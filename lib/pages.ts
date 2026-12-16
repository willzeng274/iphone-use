import type { Screen, Size, Point, ReadScreen, Phase } from './types.ts'
import type { Device } from './device.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { spring, check, norm } from './device.ts'
import { iconsOnPage, center } from './targets.ts'

export const pageTargets = new Set(['@nextPage', '@previousPage'])

function page(state: Screen) {
  check(
    state.app === spring &&
      !state.nodes.some((node) =>
        ['Alert', 'Sheet', 'Menu', 'Keyboard', 'AppSwitcher'].includes(node.type),
      ),
    'Open an unobstructed Home Screen first.',
  )
  const indicator = state.nodes.find((node) => node.type === 'PageIndicator')
  const numbers = String(indicator?.value || indicator?.label || '').match(/\d+/g)
  check(numbers?.length === 2, 'Cannot identify this Home Screen page.')
  return numbers.map(Number)
}
function find(state: Screen, size: Size, label: string) {
  return iconsOnPage(state, size).filter((node) => norm(node.label) === norm(label))
}
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
const editing = (state: Screen) =>
  state.nodes.some((node) => node.type === 'Button' && node.label === 'Done')
const inGrid = (p: Point, size: Size) => p.y > size.height * 0.08 && p.y < size.height * 0.8
function clear(state: Screen, { x, y }: Point) {
  return !state.nodes.some(
    ({ rect: r, type }) =>
      type === 'Icon' &&
      r &&
      x >= r.x - 5 &&
      x <= r.x + r.width + 5 &&
      y >= r.y - 5 &&
      y <= r.y + r.height + 5,
  )
}

// Borrow only coordinates actually seen on either page. Avoid the Dock,
// widgets and occupied cells, even if the requested icon would fit a folder.
export function freeSlot(source: Screen, target: Screen, size: Size, from: Point) {
  const points = [source, target]
    .flatMap((s) => iconsOnPage(s, size).map(center))
    .filter((p) => inGrid(p, size))
  const positions = points.flatMap(({ x }) => points.map(({ y }) => ({ x, y })))
  return positions
    .filter((p) => clear(target, p))
    .sort((a, b) => distance(a, from) - distance(b, from))[0]
}
export function pageDrag(from: Point, to: Point, width: number, right: boolean) {
  const move = (x: number, y: number, duration: number) => ({
    type: 'pointerMove',
    origin: 'viewport',
    duration,
    x: Math.round(x),
    y: Math.round(y),
  })
  const edge = right ? width - 2 : 2
  const pause = (duration: number) => ({ type: 'pause', duration })
  return {
    actions: [
      {
        type: 'pointer',
        id: 'icon',
        parameters: { pointerType: 'touch' },
        actions: [
          move(from.x, from.y, 0),
          { type: 'pointerDown', button: 0 },
          pause(1250),
          // Explicit stationary points keep XCTest from interpolating a pause
          // across the whole drag, both on pickup and at the screen edge.
          move(from.x, from.y, 0),
          move(from.x, from.y - 35, 135),
          move(edge, from.y, 330),
          pause(1000),
          move(edge, from.y, 0),
          move(to.x, to.y, 320),
          pause(80),
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  }
}

export async function movePage(
  device: Device,
  before: Screen,
  label: string,
  destination: string,
  {
    read,
    signal,
    phase,
    action,
  }: { read: ReadScreen; signal: AbortSignal; phase: Phase; action: string },
) {
  const [start, total] = page(before)
  const right = destination === '@nextPage',
    next = start + (right ? 1 : -1)
  check(
    pageTargets.has(destination) && next >= 1 && next <= total,
    'No adjacent Home Screen page in that direction.',
  )
  const source = find(before, device.size, label)
  check(source.length === 1 && !editing(before), 'Show one matching icon outside edit mode.')
  const from = center(source[0])
  check(inGrid(from, device.size), 'Choose a regular Home Screen icon.')
  const slide = async (forward: boolean) => {
    signal.throwIfAborted()
    await device.mobile('swipe', { direction: forward === right ? 'left' : 'right' })
    await sleep(450, undefined, { signal })
    return read()
  }
  phase('Checking page')
  const target = await slide(true)
  check(page(target)[0] === next, 'Could not reach the adjacent page. No drag sent.')
  const back = await slide(false)
  const current = find(back, device.size, label)
  check(
    page(back)[0] === start &&
      current.length === 1 &&
      distance(center(current[0]), from) < 6 &&
      !editing(back),
    'Home Screen changed. No drag sent.',
  )
  const to = freeSlot(back, target, device.size, from)
  check(
    to && !editing(target) && !find(target, device.size, label).length,
    'No unambiguous free slot on that page.',
  )
  signal.throwIfAborted()
  phase('Moving icon')
  await device.cmd('/actions', pageDrag(from, to, device.size.width, right))
  phase('Verifying')
  await sleep(420, undefined, { signal })
  let after = await read()
  if (after.app === spring && editing(after)) {
    signal.throwIfAborted()
    await device.mobile('pressButton', { name: 'home' })
    await sleep(500, undefined, { signal })
    after = await read()
  }
  const moved = find(after, device.size, label)
  const verified =
    page(after)[0] === next &&
    moved.length === 1 &&
    !editing(after) &&
    distance(center(moved[0]), to) < 28
  return {
    action,
    verified,
    detail: verified
      ? 'Icon verified on adjacent page'
      : 'Check the Home Screen. Drag was not repeated.',
    app: after.app,
  }
}

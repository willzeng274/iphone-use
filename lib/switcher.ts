import type { TreeNode, Size, Rect, Phase } from './types.ts'
import type { Device } from './device.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { check, spring } from './device.ts'

// Read the SpringBoard switcher scene identifiers locally. A label from an app
// or title text alone is never authority to dismiss a card.
export function stack(tree: TreeNode, { width, height }: Size) {
  let open = false,
    blocked = false
  const cards: { bundle: string; rect: Rect }[] = []
  function walk(n: TreeNode) {
    const visible = [true, 1, 'true', '1'].some((value) => value === n.isVisible)
    const r = n.rect
    const type = n.type?.replace(/^XCUIElementType/, '')
    const id = n.rawIdentifier || n.name || ''
    if (visible) {
      if (['Alert', 'Sheet'].includes(type)) blocked = true
      if (/appswitcher/i.test(id) || type === 'AppSwitcher') open = true
      if (
        type === 'Other' &&
        id.includes(':') &&
        r &&
        r.width > width * 0.45 &&
        r.width < width * 0.98 &&
        r.height > height * 0.4 &&
        r.height < height * 0.95 &&
        r.x < width &&
        r.x + r.width > 0
      ) {
        const bundle = id.split(':').find((part) => /^[a-z0-9_-]+(?:\.[a-z0-9_-]+)+$/i.test(part))
        if (bundle) cards.push({ bundle, rect: r })
      }
    }
    for (const child of n.children || []) walk(child)
  }
  walk(tree)
  return { open: open && !blocked, cards: cards.sort((a, b) => a.rect.x - b.rect.x) }
}
export function cardPoint(
  view: ReturnType<typeof stack>,
  bundleId: string,
  { width, height }: Size,
) {
  check(view.open, 'Open App Switcher first.')
  const matches = view.cards.filter((n) => n.bundle.toLowerCase() === bundleId.toLowerCase())
  check(matches.length <= 1, 'Multiple cards match. Swipe the one you want manually.')
  if (!matches.length) return null
  const card = matches[0],
    r = card.rect
  // Adjacent cards overlap. Use the exposed strip before the next card starts.
  const next = view.cards[view.cards.indexOf(card) + 1]
  const left = Math.max(0, r.x),
    right = Math.min(width, r.x + r.width, next?.rect.x ?? width)
  if (right - left < 42) return { occluded: true as const }
  return {
    x: Math.round((left + right) / 2),
    y: Math.round(Math.min(height * 0.72, r.y + r.height * 0.68)),
  }
}
function swipe(d: Device, x: number, y: number, X: number, Y: number, duration: number) {
  const move = (x: number, y: number, ms: number) => ({
    type: 'pointerMove',
    origin: 'viewport',
    duration: ms,
    x: Math.round(x),
    y: Math.round(y),
  })
  return d.cmd('/actions', {
    actions: [
      {
        type: 'pointer',
        id: 'card',
        parameters: { pointerType: 'touch' },
        actions: [
          move(x, y, 0),
          { type: 'pointerDown', button: 0 },
          move(X, Y, duration),
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  })
}
export async function dismissCard(
  d: Device,
  bundleId: string,
  { signal, phase, alreadyOpen }: { signal: AbortSignal; phase: Phase; alreadyOpen: boolean },
) {
  const guard = () => signal.throwIfAborted()
  const read = async () => {
    guard()
    if ((await d.active()) !== spring) return { open: false, cards: [] }
    await d.refreshSize?.()
    const tree = await d.tree()
    guard()
    return stack(tree, d.size)
  }
  phase('Finding card')
  if (!alreadyOpen) {
    guard()
    await d.appSwitcher()
    await sleep(400, undefined, { signal })
  }
  let view = await read()
  const { width: w, height: h } = d.size
  const visited = new Set()
  let direction = 1
  for (let i = 0; i < 14; i++) {
    guard()
    check(view.open, 'App Switcher unavailable. Check the phone.')
    const point = cardPoint(view, bundleId, d.size)
    if (point && !point.occluded) {
      // Read again after any animation and refuse to swipe if the target moved.
      const fresh = await read()
      const p = cardPoint(fresh, bundleId, d.size)
      check(
        p && !p.occluded && Math.abs(p.x - point.x) < 12 && Math.abs(p.y - point.y) < 12,
        'Card moved. Try again.',
      )
      phase('Closing')
      guard()
      await swipe(d, p.x, p.y, p.x, Math.max(4, h * 0.025), 180)
      phase('Verifying')
      await sleep(520, undefined, { signal })
      const after = await read()
      const gone = after.open
        ? !cardPoint(after, bundleId, d.size)
        : (await d.active()) === spring && fresh.cards.length === 1
      const stopped = (await d.mobile('queryAppState', { bundleId })) === 1
      return {
        verified: gone && stopped,
        detail:
          gone && stopped
            ? 'Card dismissed and app stopped'
            : 'Could not verify the card was dismissed',
      }
    }
    if (!view.cards.length) break
    const key =
      direction + JSON.stringify(view.cards.map((n) => [n.bundle, Math.round(n.rect.x / 10)]))
    if (visited.has(key)) {
      if (direction < 0) break
      direction = -1
    }
    visited.add(key)
    guard()
    const x = direction > 0 ? 0.28 : 0.72
    await swipe(d, w * x, h * 0.5, w * (1 - x), h * 0.5, 415)
    await sleep(450, undefined, { signal })
    view = await read()
  }
  return { verified: false, detail: 'No matching card found. Nothing was dismissed.' }
}

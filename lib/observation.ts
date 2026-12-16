import type { ScreenNode, Screen, TreeNode } from './types.ts'
import type { Device } from './device.ts'
import { createHash } from 'node:crypto'
import { check, spring } from './device.ts'
import { iconsOnPage, center } from './targets.ts'

const flag = (v: unknown) => v === true || v === 1 || v === '1' || v === 'true'
export function flatten(tree: TreeNode, all = false) {
  const result: ScreenNode[] = []
  function walk(node: TreeNode, tab = false) {
    if (!node || result.length > 3500) return
    const type = node.type?.replace(/^XCUIElementType/, '')
    if (/SecureTextField|Password/i.test(type)) {
      if (all || flag(node.isVisible)) result.push({ type: 'SecureTextField' })
      return
    }
    const rect = node.rect
    if ((all || flag(node.isVisible)) && rect && rect.width > 0 && rect.height > 0) {
      const label = String(node.label || node.name || '').slice(0, 300),
        value = String(node.value ?? '').slice(0, 300)
      if (label || value || /Field|Button|Keyboard|Alert|Sheet|TextView|Switch/.test(type)) {
        result.push({
          type,
          label,
          value,
          rect,
          tab,
          enabled: flag(node.isEnabled),
          focused: flag(node.isFocused),
          ...(flag(node.isSelected) ? { selected: true } : {}),
        })
      }
    }
    for (const child of node.children || []) walk(child, tab || type === 'TabBar')
  }
  walk(tree)
  return result
}
export async function unlocked(device: Device) {
  await device.connect()
  device.locked = await device.cmd('/appium/device/is_locked', {})
  check(device.locked === false, 'Unlock your iPhone to continue.')
}
// The initial close scan only checks for data-loss warnings. Dismissal uses
// fresh visible SpringBoard scene identifiers and geometry in switcher.ts.
export async function observe(device: Device, all = false, preferGrid = false): Promise<Screen> {
  const app = await device.active()
  // Per-element visibility queries on SpringBoard are slow. For icon layout
  // use on-screen rectangles only. Full snapshots and review stay unchanged.
  let nodes
  if (preferGrid && app === spring && !all) {
    const layout = flatten(await device.tree(false), true)
    const blocked = layout.some((node) =>
      ['Alert', 'Sheet', 'Keyboard', 'SecureTextField', 'AppSwitcher', 'Menu'].includes(node.type),
    )
    if (
      !blocked &&
      layout.some((node) => node.type === 'PageIndicator') &&
      iconsOnPage({ app, nodes: layout }, device.size).length
    ) {
      nodes = layout.filter((node) => {
        if (!node.rect || !['Icon', 'PageIndicator', 'Button'].includes(node.type)) return false
        const { x, y } = center(node)
        return x >= 0 && x < device.size.width && y >= 0 && y < device.size.height
      })
    }
  }
  nodes ??= flatten(await device.tree(!all), all)
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([app, nodes]))
    .digest('hex')
  return { app, nodes, fingerprint }
}

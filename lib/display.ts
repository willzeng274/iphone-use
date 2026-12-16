import type { ScreenNode } from './types.ts'

// Keep the readout local. Expose only its state for planning. A completed
// calculation must match both visible rows, including all digits and operators.
export function normalizeDisplay(value: unknown) {
  return String(value ?? '')
    .replace(/[\s\u200e\u200f\u2066-\u2069]/gu, '')
    .replace(/[✕✖×x]/gu, '*')
    .replace(/÷/gu, '/')
    .replace(/−/gu, '-')
    .replace(/(\d),(?=\d{3}(?:[,.)+*/%=-]|$))/g, '$1')
}
export function displayRows(nodes: ScreenNode[]) {
  return nodes
    .filter((n) => n.type === 'StaticText' && n.rect)
    .sort((a, b) => a.rect!.y - b.rect!.y || a.rect!.x - b.rect!.x)
    .map((n) => normalizeDisplay(n.value || n.label))
    .filter((s) => s.length && /^[0-9.,+*/%()^=\-]+$/.test(s))
}
export function displayState(nodes: ScreenNode[]) {
  if (
    !nodes.some((n) => n.type === 'Key') ||
    nodes.some((n) => ['Keyboard', 'SecureTextField', 'TextField', 'TextView'].includes(n.type))
  )
    return
  const rows = displayRows(nodes)
  if (rows.length === 2) return 'expression and result'
  if (rows.length !== 1) return
  return rows[0] === '0' ? 'zero' : 'existing input'
}
export function matchesReadout(nodes: ScreenNode[], expected: string[]) {
  const rows = displayRows(nodes)
  return (
    expected.length === rows.length && expected.every((s, i) => normalizeDisplay(s) === rows[i])
  )
}

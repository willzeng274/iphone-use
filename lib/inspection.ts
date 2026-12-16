import type { ScreenNode, Size, Inspection, Snapshot } from './types.ts'
import { check } from './device.ts'
import { center } from './targets.ts'

// Same selection order for the planner and loopback snapshot API. Filter
// before pagination so offsets always count matches, not raw tree entries.
export function inspectionOptions(input: Inspection = {}, max = 96) {
  check(
    input &&
      typeof input === 'object' &&
      !Array.isArray(input) &&
      Object.keys(input).every((k) => ['types', 'region', 'limit', 'offset'].includes(k)),
    'Invalid inspection options.',
  )
  const { types = [], region = 'all', limit = 48, offset = 0 } = input
  check(
    Array.isArray(types) &&
      types.length <= 20 &&
      types.every((t) => typeof t === 'string' && /^[a-z]{1,45}$/i.test(t)),
    'Use accessibility type names.',
  )
  check(['all', 'top', 'bottom', 'left', 'right'].includes(region), 'Choose a screen half or all.')
  check(
    Number.isInteger(limit) &&
      limit >= 1 &&
      limit <= max &&
      Number.isInteger(offset) &&
      offset >= 0 &&
      offset <= 3500,
    'Invalid inspection page.',
  )
  return { types: types.map((t) => t.toLowerCase()), region, limit, offset }
}
export function decodeInspection(target: string) {
  const values = Object.create(null)
  for (const pair of target.trim().split(/\s+/).filter(Boolean)) {
    const [k, v, ...extra] = pair.split('=')
    check(v && !extra.length && !Object.hasOwn(values, k), 'Use key=value pairs.')
    values[k] =
      k === 'types' ? v.split(',') : k === 'region' ? v : /^\d+$/.test(v) ? Number(v) : NaN
  }
  return inspectionOptions(values)
}
export function matchesNode(
  node: ScreenNode,
  viewport: Size | undefined,
  options: Required<Inspection>,
) {
  const { types, region } = options
  if (types.length && !types.includes(node.type?.toLowerCase())) return false
  if (region === 'all') return true
  if (!node.rect || !viewport) return false
  const { x, y } = center(node)
  if (x < 0 || y < 0 || x >= viewport.width || y >= viewport.height) return false
  return region === 'top'
    ? y < viewport.height / 2
    : region === 'bottom'
      ? y >= viewport.height / 2
      : region === 'left'
        ? x < viewport.width / 2
        : x >= viewport.width / 2
}
export function pageSnapshot({ app, nodes }: Snapshot, viewport: Size, params?: Inspection) {
  if (!params || !Object.keys(params).length) return { app, nodes }
  const options = inspectionOptions(params, 3500)
  const matches = nodes.filter((n) => matchesNode(n, viewport, options))
  const { offset, limit } = options
  return {
    app,
    nodes: matches.slice(offset, offset + limit),
    total: matches.length,
    nextOffset: offset + limit < matches.length ? offset + limit : null,
  }
}

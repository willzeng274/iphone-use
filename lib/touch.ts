import type { Touch, Size, Point } from './types.ts'
import { check } from './device.ts'

// Each W3C tick advances every finger together. Equal-length paths prevent
// one finger lifting early during a pinch, rotation or two-finger swipe.
export function validateTouch(action: Record<string, unknown>) {
  const { paths, holdMs = 0, durationMs = 350 } = action
  check(
    Object.keys(action).every((k) => ['kind', 'paths', 'holdMs', 'durationMs'].includes(k)),
    'Unexpected touch parameter.',
  )
  check(
    typeof holdMs === 'number' &&
      Number.isInteger(holdMs) &&
      holdMs >= 0 &&
      holdMs <= 3000 &&
      typeof durationMs === 'number' &&
      Number.isInteger(durationMs) &&
      durationMs >= 50 &&
      durationMs <= 5000,
    'Invalid touch timing.',
  )
  check(
    Array.isArray(paths) && paths.length >= 1 && paths.length <= 2,
    'Provide one or two finger paths.',
  )
  for (const path of paths) {
    check(
      Array.isArray(path) &&
        path.length >= 1 &&
        path.length <= 32 &&
        path.length === paths[0].length,
      'Use 1–32 points per finger with equal path lengths.',
    )
    for (const p of path) {
      check(
        p &&
          typeof p === 'object' &&
          !Array.isArray(p) &&
          Object.keys(p).length === 2 &&
          [p.x, p.y].every((n) => Number.isInteger(n) && n >= 0 && n <= 4096),
        'Expected integer x and y coordinates.',
      )
    }
  }
}

export function touchActions(
  { paths, holdMs = 0, durationMs = 350 }: Touch,
  { width, height }: Size,
) {
  const move = ({ x, y }: Point, duration: number) => {
    check(x < width && y < height && x >= 0 && y >= 0, 'Touch outside the iPhone screen.')
    return { type: 'pointerMove', origin: 'viewport', x, y, duration }
  }
  return paths.map(([start, ...rest], index) => ({
    type: 'pointer',
    id: 'finger' + index,
    parameters: { pointerType: 'touch' },
    actions: [
      move(start, 0),
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: holdMs || (!rest.length ? 60 : 0) },
      ...rest.map((p, i) =>
        move(
          p,
          Math.round(((i + 1) * durationMs) / rest.length) -
            Math.round((i * durationMs) / rest.length),
        ),
      ),
      { type: 'pointerUp', button: 0 },
    ],
  }))
}

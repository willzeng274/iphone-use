import type { Direction, Gesture, AppAction, Screen, Size, Phase, Confirm } from './types.ts'
import type { Device } from './device.ts'
import { check, spring } from './device.ts'
import { dismissCard } from './switcher.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { describe } from './intent.ts'

// Use a bounded touch path instead of waiting for XCTest's element swipe
// to find a hittable element and settle on a page with continuous animation.
export function swipe(device: Device, direction: Direction) {
  const { width: w, height: h } = device.size
  const [dx, dy] = { up: [0, -1], down: [0, 1], left: [-1, 0], right: [1, 0] }[direction]
  const move = (distance: number, duration: number) => ({
    type: 'pointerMove',
    origin: 'viewport',
    duration,
    x: Math.round(w * (0.5 + distance * dx)),
    y: Math.round(h * (0.5 + distance * dy)),
  })
  return device.cmd('/actions', {
    actions: [
      {
        type: 'pointer',
        id: 'finger',
        parameters: { pointerType: 'touch' },
        actions: [
          move(-0.26, 0),
          { type: 'pointerDown', button: 0 },
          move(0.23, 255),
          move(0.26, 75),
          { type: 'pause', duration: 60 },
          { type: 'pointerUp', button: 0 },
        ],
      },
    ],
  })
}

export async function gesture(device: Device, name: Gesture) {
  const { width: w, height: h } = device.size
  const paths: Record<string, number[]> = {
    back: [0, 0.5, 0.83, 0.5],
    controlCenter: [0.91, 0, 0.91, 0.58],
    notifications: [0.21, 0, 0.21, 0.59],
    spotlight: [0.5, 0.31, 0.5, 0.74],
    previousApp: [0.17, 0.996, 0.89, 0.996],
    nextApp: [0.87, 0.996, 0.1, 0.996],
  }
  if (Object.hasOwn(paths, name)) {
    const [x, y, X, Y] = paths[name]
    const move = (x: number, y: number, duration: number) => ({
      type: 'pointerMove',
      origin: 'viewport',
      duration,
      x: Math.round(w * x),
      y: Math.round(h * y),
    })
    return device.cmd('/actions', {
      actions: [
        {
          type: 'pointer',
          id: 'finger',
          parameters: { pointerType: 'touch' },
          actions: [
            move(x, y, 0),
            { type: 'pointerDown', button: 0 },
            move(X, Y, 280),
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    })
  }
  if (name === 'hideKeyboard' || name === 'twoFingerTap') return device.mobile(name)
  const zoom = name === 'zoomIn'
  check(zoom || name === 'zoomOut', 'Unknown gesture.')
  return device.mobile('pinch', { scale: zoom ? 2 : 0.5, velocity: zoom ? 1.5 : -1.5 })
}

export function restricted(bundle: string) {
  return (
    !bundle ||
    bundle === spring ||
    /appleaccount|appleid|preferences\.accounts|setupassistant|webDriverAgent|\.xctrunner$|springboard|backboardd|lockscreen|inCallService/i.test(
      bundle,
    )
  )
}
export async function closeApp(
  device: Device,
  action: AppAction,
  {
    signal,
    phase,
    review,
    before,
    rawRPC,
    confirmation,
  }: {
    signal: AbortSignal
    phase: Phase
    review: Confirm
    before: Screen
    rawRPC: boolean
    confirmation?: string
  },
) {
  const bundleId = action.app === '@current' ? before.app : await device.resolve(action.app)
  check(!restricted(bundleId), 'Choose a regular iPhone app to close.')
  const alreadyOpen =
    before.app === spring &&
    before.nodes.some((n) => n.type === 'AppSwitcher' || /app ?switcher/i.test(n.label || ''))
  const dataLoss =
    rawRPC &&
    before.app === bundleId &&
    before.nodes.some((n) =>
      /\b(unsaved changes|discard (?:your )?(?:changes|draft)|stop recording|end call|cannot be recovered)\b/i.test(
        n.label || '',
      ),
    )
  if (confirmation || dataLoss)
    await review({
      destination: bundleId,
      nearby: dataLoss ? 'Possible loss of unsaved work or active call' : undefined,
    })
  signal.throwIfAborted()
  const outcome = await dismissCard(device, bundleId, { signal, phase, alreadyOpen })
  return { action: describe(action), app: bundleId, ...outcome }
}

export async function rotate(device: Device, name: Gesture, signal: AbortSignal) {
  const requested = name.toUpperCase()
  const aligned = ({ width, height }: Size) =>
    name === 'landscape' ? width > height : height > width
  signal.throwIfAborted()
  const prior = await device.cmd('/orientation')
  signal.throwIfAborted()
  if (prior !== requested) await device.cmd('/orientation', { orientation: requested })
  for (let i = 0; i < 6; i++) {
    await sleep(150, undefined, { signal })
    const rect = await device.refreshSize()
    if (aligned(rect) && (await device.cmd('/orientation')) === requested)
      return {
        action: name === 'landscape' ? 'Landscape' : 'Portrait',
        verified: true,
        detail: 'Orientation verified',
        app: await device.active(),
      }
  }
  return {
    action: 'Rotate',
    verified: false,
    detail: 'This screen did not rotate. Check orientation lock and app support.',
  }
}

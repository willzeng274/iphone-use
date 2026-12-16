import type { Action, Screen, Movement } from './types.ts'
import type { Device } from './device.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { check, spring } from './device.ts'
import { iconsOnPage, center } from './targets.ts'
import { observe } from './observation.ts'

// Verify each gesture against its specific postcondition. A foreground change,
// a field value and an icon move require different evidence.
export async function verifyAction(
  device: Device,
  action: Action,
  {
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
  }: {
    signal: AbortSignal
    text: string
    before: Screen
    expected?: string
    field?: string
    move?: Movement
    compareGeometry: boolean
    preferGrid: boolean
    fastMove: boolean
    observed?: (state: Screen) => void
  },
) {
  const { app } = before
  const guard = () => signal.throwIfAborted()
  if (action.kind === 'switcher') {
    const state = await observe(device)
    const verified = state.nodes.some(
      (node) =>
        /app ?switcher|app ?card|app ?layout|recent apps/i.test(node.label || '') ||
        node.type === 'AppSwitcher',
    )
    return {
      action: text,
      verified,
      detail: verified ? 'App Switcher detected' : 'Gesture sent. Check the screen.',
      app: state.app,
    }
  }
  if (expected) {
    let actual = await device.active()
    // From the switcher a Home press can return to the selected app first.
    if (action.kind === 'home' && actual !== spring) {
      guard()
      await device.mobile('pressButton', { name: 'home' })
      await sleep(550, undefined, { signal })
      actual = await device.active()
    }
    for (let i = 0; actual !== expected && i < 3; i++) {
      await sleep(350, undefined, { signal })
      actual = await device.active()
    }
    check(actual === expected, 'Couldn’t verify the foreground app. Check your iPhone.')
    await device.refreshSize?.()
    return {
      action: text,
      verified: true,
      detail: expected === spring ? 'Home screen confirmed' : 'Foreground app confirmed',
      app: actual,
    }
  }
  if (field && (action.kind === 'type' || action.kind === 'writeNote')) {
    const value = await device.cmd(field + '/attribute/value')
    const verified =
      typeof value === 'string' && value.includes(action.text) && (await device.active()) === app
    return {
      action: text,
      verified,
      detail: verified ? 'Text found in field' : 'Text mismatch. Check the phone.',
      app,
    }
  }
  let after = await observe(device, compareGeometry, preferGrid)
  if (action.kind === 'moveIcon' && move) {
    const editing = (s: Screen) =>
      s.app === spring && s.nodes.some((node) => node.type === 'Button' && node.label === 'Done')
    const name = iconsOnPage(before, device.size).find(
      (node) => center(node).x === move.from.x && center(node).y === move.from.y,
    )?.label
    const atDestination = () => {
      const matches = iconsOnPage(after, device.size).filter((node) => node.label === name)
      if (matches.length !== 1 || move.group) return false
      const { x, y } = center(matches[0])
      return (
        Math.hypot(x - move.to.x, y - move.to.y) < device.size.width * 0.14 &&
        Math.hypot(x - move.from.x, y - move.from.y) > 15
      )
    }
    // Only retry a read. A late animation must never cause a second drag.
    let exited = false
    for (let i = 0; i < 3 && !move.group && after.app === spring; i++) {
      guard()
      if (!editing(before) && editing(after) && !exited) {
        await device.mobile('pressButton', { name: 'home' })
        exited = true
      } else if (atDestination() && (editing(before) || !editing(after))) break
      await sleep(fastMove ? 165 : 420, undefined, { signal })
      after = await observe(device, false, preferGrid)
    }
    const verified = atDestination() && (editing(before) || !editing(after))
    return {
      action: text,
      verified,
      detail: verified ? 'Icon moved' : 'Check the Home Screen layout',
      app: after.app,
    }
  }
  if (!compareGeometry && before.app === after.app) observed?.(after)
  const verified = before.fingerprint !== after.fingerprint
  return {
    action: text,
    verified,
    detail: verified ? 'Screen change observed' : 'No verifiable change. Check the phone.',
    app: after.app,
  }
}

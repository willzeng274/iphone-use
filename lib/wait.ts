import type { WaitAction, ReadScreen, Size, Screen } from './types.ts'
import { setTimeout as sleep } from 'node:timers/promises'
import { Problem, check } from './device.ts'
import { center, target, Missing, isDismissButton } from './targets.ts'

export const waits = new Set(['waitFor', 'waitGone', 'waitTap'])
const timeoutMessage = 'Timed out waiting for the screen. No further steps ran.'

// Only read-only polls race the deadline. If XCTest is still reading when we
// time out, Control.serial retains its slot until that read drains.
export async function waitForTarget(
  a: WaitAction,
  {
    read,
    signal,
    size,
    expectedApp,
    interval = 250,
  }: { read: ReadScreen; signal: AbortSignal; size: Size; expectedApp?: string; interval?: number },
): Promise<Screen> {
  const deadline = performance.now() + (a.timeoutMs ?? 10000)
  const clock = new AbortController()
  const timer = setTimeout(() => clock.abort(new Problem(timeoutMessage)), a.timeoutMs ?? 10000)
  const cancel = AbortSignal.any([signal, clock.signal])
  let onAbort!: () => void
  const cancelled = new Promise<never>((_, reject) => {
    onAbort = () => reject(cancel.reason)
    cancel.addEventListener('abort', onAbort, { once: true })
  })
  const guard = () => {
    cancel.throwIfAborted()
    check(performance.now() < deadline, timeoutMessage)
  }
  let app = expectedApp
  try {
    for (;;) {
      guard()
      const started = performance.now()
      const snapshot = await Promise.race([read(cancel), cancelled])
      guard()
      app ??= snapshot.app
      check(app && snapshot.app === app, 'App changed while waiting. Nothing was tapped.')
      const secure = snapshot.nodes.some((n) => n.type === 'SecureTextField')
      const nodes = snapshot.nodes.filter((n) => {
        if (!n.rect) return false
        const { x, y } = center(n)
        return x >= 0 && x < size.width && y >= 0 && y < size.height
      })
      const label = a.label
      const absent = a.kind === 'waitGone'
      // A disabled control has not disappeared. A timed tap requires it to be enabled.
      let match
      try {
        match = target(nodes, label, true)
      } catch (e) {
        if (!(e instanceof Missing)) throw e
      }
      check(
        !secure || (a.kind === 'waitTap' && isDismissButton(match)),
        'Continue on the phone for secure fields.',
      )
      if (absent && !match) return snapshot
      if (match && !absent) {
        const node = match
        if (a.kind !== 'waitTap') return snapshot
        if (node.enabled) {
          check(
            !nodes.some(
              (n) =>
                ['Alert', 'Sheet'].includes(n.type) &&
                !['Button', 'Key', 'Link'].includes(node.type),
            ),
            'A dialog appeared. Check the phone.',
          )
          // Resolve with the same enabled-only selector used at dispatch.
          check(target(nodes, label) === node, 'Target changed while waiting.')
          return { ...snapshot, waitPoint: center(node) }
        }
      }
      const delay = interval - (performance.now() - started)
      if (delay > 0) await sleep(delay, undefined, { signal: cancel })
    }
  } catch (e) {
    if (cancel.aborted) throw cancel.reason
    throw e
  } finally {
    clearTimeout(timer)
    cancel.removeEventListener('abort', onAbort)
  }
}

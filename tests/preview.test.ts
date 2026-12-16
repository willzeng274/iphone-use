import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as tick } from 'node:timers/promises'
import { Control } from '../lib/control.ts'
import { swipe } from '../lib/gestures.ts'
import { Preview } from '../lib/preview.ts'
import { replaceDeviceMethods, stubDevice } from './support/device.ts'

function setup() {
  let now = 10000
  const writers: ReadableStreamDefaultController<Uint8Array>[] = [],
    frames: [string, number][] = []
  const d = stubDevice({
    sid: '1',
    state: 'Connected',
    locked: false,
    cmd: async () => false,
    connect: async () => {},
    frame: async () => Buffer.from([9]),
  })
  const c = new Control(d)
  const video = new Preview(
    c,
    (b, src) => {
      frames.push([src, b[0] === 255 ? b[2] : b[0]])
      return true
    },
    async () => {
      const body = new ReadableStream({
        start(w) {
          writers.push(w)
        },
      })
      return new Response(body, { headers: { 'content-type': 'multipart/x-mixed-replace' } })
    },
    () => now,
  )
  c.afterAction = (type) => video.afterAction(type)
  return { c, d, frames, video, writers, advance: (ms: number) => (now += ms) }
}
const jpeg = (n: number) =>
  Buffer.concat([
    Buffer.from('--BoundaryString\r\nContent-type: image/jpeg\r\nContent-Length: 5\r\n\r\n'),
    Buffer.from([255, 216, n, 255, 217]),
    Buffer.from('\r\n\r\n'),
  ])

test('fragmented MJPEG frames render newest, a scroll refresh fences late images and resumes video', async () => {
  const { c, d, video, writers, frames } = setup()
  video.tick()
  const b = Buffer.concat([jpeg(1), jpeg(2)])
  writers[0].enqueue(b.subarray(0, 48))
  writers[0].enqueue(b.subarray(48))
  await tick()
  assert.deepEqual(frames, [['stream', 2]])
  d.active = async () => 'com.apple.AppStore'
  d.tree = async () => ({
    type: 'Application',
    isVisible: true,
    rect: { x: 0, y: 0, width: 440, height: 956 },
    label: 'App Store',
  })
  let swipes = 0
  d.size = { width: 440, height: 956 }
  replaceDeviceMethods(d, {
    cmd: async (path, p) => {
      if (path === '/appium/device/is_locked') return false
      assert.equal(path, '/actions')
      assert.ok(p?.actions)
      const points = p.actions[0].actions
      assert.ok(points[0].y! > points[3].y!)
      assert.equal(points.at(-1)?.type, 'pointerUp')
      swipes++
    },
  })
  // Unchanged accessibility labels must not suppress the visual refresh.
  const result = await c.run('Input.scroll', { direction: 'down' }, true)
  assert.equal(result.verified, false)
  await tick()
  writers[0].enqueue(jpeg(3))
  writers[1].enqueue(jpeg(4))
  await tick()
  assert.equal(swipes, 1)
  assert.deepEqual(frames, [
    ['stream', 2],
    ['snapshot', 9],
    ['stream', 4],
  ])
  video.reset()
})
test('stalled stream reconnects without a second action, lock suppresses a delayed screenshot', async () => {
  const { video, writers, frames, d, advance } = setup()
  video.tick()
  advance(1300)
  video.tick()
  await tick()
  assert.equal(video.status().restarts, 1)
  assert.equal(writers.length, 2)
  assert.deepEqual(frames, [['snapshot', 9]])
  d.frame = async () => {
    d.locked = true
    return Buffer.from([8])
  }
  video.afterAction('drag')
  await tick()
  assert.equal(frames.length, 1)
  assert.equal(video.status().streaming, false)
})

test('touch scrolls stay within the screen, in both orientations and along both axes', async () => {
  for (const size of [
    { width: 440, height: 956 },
    { width: 956, height: 440 },
  ]) {
    for (const [dir, dx, dy] of [
      ['up', 0, -1],
      ['down', 0, 1],
      ['left', -1, 0],
      ['right', 1, 0],
    ] as const) {
      await swipe(
        stubDevice({
          size,
          cmd: async (_path, p) => {
            assert.ok(p?.actions)
            const moves = p.actions[0].actions
              .filter((a) => a.type === 'pointerMove')
              .map(({ x, y }) => {
                assert.ok(x !== undefined && y !== undefined)
                return { x, y }
              })
            assert.equal(Math.sign(moves.at(-1)!.x - moves[0].x), dx)
            assert.equal(Math.sign(moves.at(-1)!.y - moves[0].y), dy)
            assert.ok(
              moves.every(({ x, y }) => x > 0 && y > 0 && x < size.width && y < size.height),
            )
          },
        }),
        dir,
      )
    }
  }
})
test('idle frames keep the preview alive and changed frames are delivered immediately', async () => {
  const { video, writers, frames, advance } = setup()
  video.tick()
  for (const key of [1, 1, 1, 2, 2, 2, 2, 2, 2, 2]) {
    advance(100)
    writers[0].enqueue(jpeg(key))
    await tick()
    assert.equal(video.status().ageMs, 0)
  }
  assert.deepEqual(frames, [
    ['stream', 1],
    ['stream', 2],
    ['stream', 2],
  ])
  video.close()
})

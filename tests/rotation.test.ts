import assert from 'node:assert/strict'
import test from 'node:test'
import { Control } from '../lib/control.ts'
import { validate } from '../lib/intent.ts'
import type { Size } from '../lib/types.ts'
import { stubDevice } from './support/device.ts'

test('rotation changes the viewport and verifies both directions', async () => {
  let orientation = 'PORTRAIT'
  const d = stubDevice({
    size: { width: 440, height: 956 },
    connect: async () => {},
    active: async () => 'com.apple.calculator',
    cmd: async (path, p) => {
      if (path === '/orientation') {
        if (p) {
          assert.ok(p.orientation)
          orientation = p.orientation
        }
        return orientation
      }
      return false
    },
    refreshSize: async (): Promise<Size> =>
      (d.size =
        orientation === 'LANDSCAPE' ? { width: 956, height: 440 } : { width: 440, height: 956 }),
  })
  const c = new Control(d)
  for (const name of ['landscape', 'portrait'] as const) {
    assert.ok((await c.run('Input.gesture', { name })).verified)
    assert.equal(c.status().size.width, name === 'landscape' ? 956 : 440)
  }
  assert.throws(() => validate({ kind: 'gesture', name: 'rotateAnything' }))
})

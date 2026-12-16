import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Control } from '../lib/control.ts'
import { decodePlan } from '../lib/intent.ts'
import { stubDevice, type MobileCall } from './support/device.ts'
import { voiceInput } from './support/voice.ts'

function fixture(title: string, secure = false) {
  const calls: MobileCall[] = []
  const rect = { x: 0, y: 0, width: 440, height: 800 }
  const button = (label: string, y: number) => ({
    type: 'Button',
    label,
    isEnabled: true,
    isVisible: true,
    rect: { x: 10, y, width: 140, height: 40 },
  })
  const children = [button('Not Now', 100), button('Continue', 160)]
  if (secure) children.push({ ...button('Secret', 240), type: 'SecureTextField' })
  const d = stubDevice({
    size: rect,
    connect: async () => {},
    cmd: async () => false,
    active: async () => 'demo',
    tree: async () => ({
      type: 'Alert',
      label: title,
      rect,
      isEnabled: true,
      isVisible: true,
      children: calls.length ? [] : children,
    }),
    mobile: async (name, p) => calls.push([name, p]),
  })
  const c = new Control(d)
  c.approve = () => assert.fail('Unexpected confirmation')
  c.drafts.finish = async () => 'Not now.'
  c.repl.model = async (text) => decodePlan({ steps: [{ action: 'tap', target: 'Not Now' }] }, text)
  return { c, calls, children, button }
}
test('voice can decline an alert even if the enclosing alert mentions sign-in', async () => {
  const { c, calls } = fixture('Sign In to iCloud')
  assert.ok((await c.run('Agent.voice', voiceInput(), true)).verified)
  assert.deepEqual(calls, [['tap', { x: 80, y: 120 }]])
})
test('dismissal works on secure screens by name, wait and manual click', async () => {
  for (const [method, params] of [
    ['Input.tap', { label: 'Not Now' }],
    ['Input.tapWhenVisible', { label: 'Not Now' }],
    ['Input.tap', { x: 80, y: 120 }],
  ] as const) {
    const { c, calls } = fixture('Apple Account', true)
    assert.ok((await c.run(method, params, true)).verified)
    assert.deepEqual(calls, [['tap', { x: 80, y: 120 }]])
  }
})
test('cannot use non-buttons, long presses, overlaps or another button to change an account', async () => {
  for (const mode of ['overlap', 'text', 'disabled', 'ambiguous', 'positive', 'hold', 'type']) {
    const { c, calls, children, button } = fixture('Apple Account', true)
    if (mode === 'overlap') children.push(button('Sign In', 100))
    if (mode === 'text') children[0].type = 'StaticText'
    if (mode === 'disabled') children[0].isEnabled = false
    if (mode === 'ambiguous') children.push(button('Not Now', 340))
    const method =
      mode === 'hold' ? 'Input.longPress' : mode === 'type' ? 'Input.type' : 'Input.tap'
    await assert.rejects(
      c.run(
        method,
        mode === 'type'
          ? { text: 'test' }
          : { label: mode === 'positive' ? 'Continue' : 'Not Now' },
        true,
      ),
    )
    assert.deepEqual(calls, [])
  }
})
test('an unrelated Apple Account row and enclosing sign-in text do not disable navigation', async () => {
  const { c, calls, children, button } = fixture('Sign in for more options')
  children.push(button('Apple Account', 320), button('General', 400))
  await c.run('Input.tap', { label: 'General' }, true)
  assert.deepEqual(calls, [['tap', { x: 80, y: 420 }]])
})
test('a direct account target is protected even for a coordinate click', async () => {
  const { c, calls, children, button } = fixture('Settings')
  children.push(button('Sign In', 400))
  await assert.rejects(c.run('Input.tap', { x: 80, y: 420 }, true), /Account actions/)
  assert.deepEqual(calls, [])
})

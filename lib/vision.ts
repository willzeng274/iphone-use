import type { Device } from './device.ts'
import { check } from './device.ts'
import { observe, unlocked } from './observation.ts'

// Called only inside Control.serial. Never borrow an older preview frame.
// The image is passed to one model turn, outside all session/JSON history.
export async function captureForLook(d: Device, signal: AbortSignal) {
  signal.throwIfAborted()
  const sid = d.sid,
    { width, height } = d.size
  const state = await observe(d, false, true)
  signal.throwIfAborted()
  check(
    !state.nodes.some((n) => n.type === 'SecureTextField'),
    'Screen images are disabled for secure fields.',
  )
  const bytes = await d.frame()
  signal.throwIfAborted()
  await unlocked(d)
  await d.refreshSize()
  check(
    sid &&
      sid === d.sid &&
      width === d.size.width &&
      height === d.size.height &&
      state.app === (await d.active()),
    'Screen changed. No image shared.',
  )
  signal.throwIfAborted()
  check(Buffer.isBuffer(bytes) && bytes.length >= 4, 'No phone image available.')
  const mime =
    bytes[0] === 255 && bytes[1] === 216
      ? 'jpeg'
      : bytes.readUInt32BE(0) === 0x89504e47
        ? 'png'
        : null
  check(mime && bytes.length <= 8 * 1024 * 1024, 'Unsupported phone image.')
  return {
    ...state,
    viewport: { width, height },
    image: 'data:image/' + mime + ';base64,' + bytes.toString('base64'),
  }
}

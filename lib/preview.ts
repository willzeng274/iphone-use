import type { Control } from './control.ts'

type Publish = (bytes: Buffer, source: 'stream' | 'snapshot') => boolean
// Video runs independently of serialized WDA requests. Fence each connection
// so a delayed frame cannot overwrite a newer, post-gesture screenshot.
export class Preview {
  readonly control: Control
  readonly device: Control['device']
  readonly publish: Publish
  readonly open: typeof fetch
  readonly now: () => number
  closed = false
  constructor(control: Control, publish: Publish, open = fetch, clock = Date.now) {
    this.control = control
    this.device = control.device
    this.publish = publish
    this.open = open
    this.now = clock
  }
  last = 0
  started = 0
  stream: AbortController | null = null
  refreshing = false
  snapshots = 0
  restarts = 0
  close() {
    this.closed = true
    this.reset()
  }
  get connected() {
    return (
      !this.closed && this.device.sid && !this.device.locked && this.device.state === 'Connected'
    )
  }
  status() {
    return {
      streaming: !!this.stream,
      ageMs: this.last ? this.now() - this.last : null,
      snapshots: this.snapshots,
      restarts: this.restarts,
    }
  }
  reset() {
    this.stream?.abort()
    this.stream = null
    this.last = 0
  }
  async start() {
    if (!this.connected || this.stream || this.refreshing) return
    const controller = (this.stream = new AbortController()),
      sid = this.device.sid
    this.started = this.now()
    let pending = Buffer.alloc(0),
      previous,
      delivered = 0
    const separator = Buffer.from('\r\n\r\n')
    try {
      const response = await this.open('http://127.0.0.1:9100/', {
        signal: controller.signal,
        redirect: 'error',
      })
      if (
        !response.body ||
        !response.ok ||
        !response.headers.get('content-type')?.includes('multipart')
      )
        return
      for await (const chunk of response.body) {
        if (!this.connected || sid !== this.device.sid || this.stream !== controller) break
        pending = Buffer.concat([pending, chunk])
        let latest
        for (;;) {
          const end = pending.indexOf(separator)
          if (end < 0) break
          const header = pending.toString('ascii', 0, end)
          if (!header.trim()) {
            pending = pending.subarray(end + 4)
            continue
          }
          const length = Number(header.match(/content-length:\s*(\d+)/i)?.[1])
          if (!length || length > 5000000) return
          const from = end + 4,
            to = from + length
          if (pending.length < to) break
          const image = pending.subarray(from, to)
          if (image[0] === 255 && image[1] === 216 && image.at(-2) === 255 && image.at(-1) === 217)
            latest = image
          pending = pending.subarray(to)
        }
        if (latest) {
          // Keep the panel alive when still, but avoid encoding, decoding and
          // repainting the same JPEG twelve times a second. Never delay changes.
          const now = this.now()
          if (previous && now - delivered < 600 && latest.equals(previous)) this.last = now
          else if (this.publish(latest, 'stream')) {
            previous = latest
            delivered = this.last = now
          }
        }
        if (pending.length > 5010000) break
      }
    } catch {
    } finally {
      controller.abort()
      if (this.stream === controller) this.stream = null
    }
  }
  tick() {
    if (!this.connected) {
      this.reset()
      return
    }
    if (this.refreshing) return
    const now = this.now()
    if (this.stream && now - Math.max(this.started, this.last) > 1200) {
      this.restarts++
      this.reset()
      this.refresh()
    } else if (!this.stream && now - this.started >= 500) {
      if (this.started && now - this.last > 900) this.refresh()
      else this.start()
    }
  }
  afterAction(kind: string) {
    if (
      ['scroll', 'drag', 'holdDrag', 'move', 'moveIcon', 'find', 'gesture'].includes(kind) ||
      this.now() - this.last > 600
    )
      this.refresh()
  }
  refresh() {
    if (this.refreshing || !this.connected) return
    this.refreshing = true
    const sid = this.device.sid
    // Never repeat a gesture if fetching the updated image fails.
    this.control
      .serial(async () => {
        if (!this.connected || sid !== this.device.sid) return
        await this.control.ready()
        if (!this.connected || sid !== this.device.sid) return
        this.reset()
        const image = await this.device.frame()
        if (
          this.connected &&
          sid === this.device.sid &&
          image?.length &&
          this.publish(image, 'snapshot')
        ) {
          this.snapshots++
          this.last = this.now()
        }
      })
      .catch(() => {})
      .finally(() => {
        this.refreshing = false
        this.start()
      })
  }
}

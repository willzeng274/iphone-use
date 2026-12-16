import type {
  Action,
  ActionInputs,
  DirectStep,
  CommandResult,
  PhoneAPI,
  AppAction,
  Inspection,
  Prefetch,
  ReviewDetails,
  Timings,
} from './types.ts'
import type { Device } from './device.ts'
import { Session } from './session.ts'
import { randomUUID } from 'node:crypto'
import { check, Problem } from './device.ts'
import { pageSnapshot } from './inspection.ts'
import { Command } from './command.ts'
import { PhoneREPL } from './repl.ts'
import { validate } from './intent.ts'
import { unlocked, observe } from './observation.ts'
import { runBatch, listApps, screenPage } from './direct.ts'
import { captureForLook } from './vision.ts'
import { Drafts } from './speech.ts'

export interface CommandParams extends Inspection {
  steps?: DirectStep[]
  after?: boolean
  query?: string
  values?: boolean
  ticket?: number
  text?: string
  wav?: Buffer
  allowVision?: boolean
  id?: string
  origin?: string
  allow?: boolean
}

type DirectMethod = Exclude<keyof ActionInputs, 'Agent.run'>
const directActions: Record<DirectMethod, Action['kind']> = {
  'Accessibility.waitFor': 'waitFor',
  'Accessibility.waitGone': 'waitGone',
  'Input.tapWhenVisible': 'waitTap',
  'App.launch': 'launch',
  'App.close': 'close',
  'Home.moveIcon': 'moveIcon',
  'Input.move': 'move',
  'Input.gesture': 'gesture',
  'Input.find': 'find',
  'Input.longPress': 'longPress',
  'Input.doubleTap': 'doubleTap',
  'Input.holdDrag': 'holdDrag',
  'Device.home': 'home',
  'Device.appSwitcher': 'switcher',
  'Input.tap': 'tap',
  'Input.type': 'type',
  'Input.scroll': 'scroll',
  'Input.drag': 'drag',
}

function isDirectMethod(method: string): method is DirectMethod {
  return Object.hasOwn(directActions, method)
}

const inspections = new Set([
  'Accessibility.observe',
  'App.list',
  'Screen.capture',
  'Accessibility.snapshot',
  'Safari.contexts',
  'Safari.snapshot',
])

// One controller owns the device queue, session memory and microphone drafts.
// Each command has its own results, cancellation signal and screen cache.
export class Control {
  imagesEnabled = false
  readonly device: Device
  readonly memory: Session
  readonly repl: PhoneREPL
  transcript = ''
  fromUI = false
  steering = false
  activeStep: Action | null = null
  interrupted?: AppAction
  prefetch?: Prefetch | null
  abort?: AbortController | null
  review?: (ReviewDetails & { id: string }) | null
  answer?: ((allow: boolean) => void) | null
  lastRun?: Timings & { totalMs: number }
  afterAction?: (kind: Action['kind']) => void
  constructor(device: Device, memory = new Session()) {
    this.device = device
    this.memory = memory
    this.repl = new PhoneREPL(memory)
  }
  tail: Promise<unknown> = Promise.resolve()
  waiting = 0
  drafts = new Drafts()
  busy = false
  phase = ''
  error = ''
  retry = 0
  // All WDA traffic shares this FIFO. An operation owns the action slot until verified.
  serial<T>(fn: () => Promise<T>) {
    this.waiting++
    const next = this.tail.then(fn).finally(() => this.waiting--)
    this.tail = next.catch(() => {})
    return next
  }
  status(ui = false) {
    const device = this.device
    return {
      connection: device.state,
      locked: !!device.locked,
      os: device.os,
      size: device.size,
      phase: this.phase,
      busy: this.busy,
      awaiting: !!this.review,
      error: this.error,
      review: ui ? this.review : undefined,
      transcript: ui && this.fromUI ? this.transcript : undefined,
    }
  }
  async ready() {
    try {
      await unlocked(this.device)
      await this.device.refreshSize?.()
      this.error = ''
      this.retry = 0
    } catch (error) {
      this.error =
        error instanceof Problem ? error.message : 'Unable to connect. Check the USB cable.'
      this.retry = Date.now() + (this.device.locked ? 1600 : 6500)
      throw error
    }
  }
  // Queue behind a heartbeat instead of missing the dictation window. Drop
  // superseded reads before starting expensive accessibility work.
  discardPrefetch() {
    if (this.prefetch) this.prefetch.cancelled = true
    this.prefetch = null
  }
  prime(ticket?: number) {
    if (!this.device.sid || this.busy || this.review || this.device.locked) return
    this.discardPrefetch()
    const item: Prefetch = (this.prefetch = {
      ticket,
      started: performance.now(),
      sid: this.device.sid,
    })
    const stale = () =>
      item.cancelled || item.sid !== this.device.sid || performance.now() - item.started >= 2400
    item.reading = this.serial(async () => {
      if (stale()) return
      await this.ready()
      if (stale()) return
      const state = await observe(this.device, false, true)
      if (!stale())
        return {
          ...state,
          viewport: { width: this.device.size.width, height: this.device.size.height },
        }
    })
      .catch(() => undefined)
      .finally(() => {
        item.ms = Math.round(performance.now() - item.started)
      })
    const expire = setTimeout(() => {
      if (this.prefetch === item) this.discardPrefetch()
    }, 2500)
    expire.unref()
  }
  steer() {
    if (!this.busy || !this.fromUI || this.review) return false
    this.interrupted =
      this.activeStep && 'app' in this.activeStep && this.activeStep.app
        ? { app: this.activeStep.app, kind: this.activeStep.kind }
        : undefined
    this.steering = true
    this.stop()
    return true
  }
  stop() {
    if (!this.steering) this.interrupted = undefined
    this.discardPrefetch()
    this.drafts.discard()
    this.abort?.abort()
    this.answer?.(false)
    if (this.busy) this.phase = 'Stopping'
    return { stopped: true }
  }
  approve = (details: ReviewDetails) => {
    this.phase = 'Review on Mac'
    return new Promise<void>((resolve, reject) => {
      const id = randomUUID()
      this.review = { id, ...details }
      const timer = setTimeout(() => this.answer?.(false), 45000)
      this.answer = (ok) => {
        clearTimeout(timer)
        this.review = this.answer = null
        if (ok) resolve()
        else reject(new Problem('Cancelled. No further steps taken.'))
      }
    })
  }
  confirm({ id, allow }: CommandParams) {
    check(
      this.answer && this.review && id === this.review.id && typeof allow === 'boolean',
      'Review expired.',
    )
    this.answer(allow)
    return { accepted: true }
  }

  takePrefetch(method: string, ticket?: number) {
    if (method === 'Agent.voice' && (!this.prefetch || this.prefetch.ticket !== ticket))
      this.prime(ticket)
    if (method === 'Agent.voice' && this.prefetch?.ticket === ticket) {
      const cached = this.prefetch
      this.prefetch = null
      return cached
    }
    this.discardPrefetch()
    return null
  }

  inspect(method: string, params: CommandParams, signal: AbortSignal) {
    this.phase = 'Inspecting'
    const device = this.device
    return this.serial(async () => {
      await this.ready()
      signal.throwIfAborted()
      switch (method) {
        case 'Screen.capture': {
          check(this.imagesEnabled, 'Screen images are disabled in the Mac app.')
          const capture = await captureForLook(device, signal)
          check(this.imagesEnabled, 'Screen images disabled. No image shared.')
          const [header, data] = capture.image.split(',')
          return { data, mimeType: header.slice(5, -7), size: capture.viewport }
        }
        case 'Accessibility.observe': {
          const screen = await observe(device)
          signal.throwIfAborted()
          check(screen.app === (await device.active()), 'Foreground changed. Observe again.')
          return screenPage(device, screen, params)
        }
        case 'App.list':
          return listApps(device, params)
        case 'Accessibility.snapshot':
          return pageSnapshot(await observe(device), device.size, params)
        case 'Safari.contexts':
          return { contexts: await device.contexts(params.origin) }
        case 'Safari.snapshot':
          return device.dom(params.id, params.origin)
      }
    })
  }

  run(
    method: 'Session.clear',
    params: CommandParams,
    fromPanel: true,
  ): Promise<{ cleared: boolean }>
  run(method: 'Agent.voice', params: CommandParams, fromPanel: true): Promise<CommandResult>
  run(
    method: 'Device.status',
    params?: undefined,
    fromPanel?: boolean,
  ): Promise<ReturnType<Control['status']>>
  run<M extends Exclude<keyof PhoneAPI, 'Device.status'>>(
    method: M,
    params?: PhoneAPI[M]['params'],
    fromPanel?: boolean,
  ): Promise<PhoneAPI[M]['result']>
  run(method: string, params?: CommandParams, fromPanel?: boolean): Promise<object | undefined>
  async run(method: string, params: CommandParams = {}, fromPanel = false) {
    // These messages must remain available while a command owns the phone.
    if (method === 'Device.status') return this.status(fromPanel)
    if (method === 'Control.stop') return this.stop()
    if (method === 'Control.confirm' && fromPanel) return this.confirm(params)
    check(!this.busy, 'Another command is running. Wait or press Stop.')

    const agent = method === 'Agent.voice' || method === 'Agent.run'
    const cached = this.takePrefetch(method, params.ticket)
    this.busy = true
    this.steering = false
    this.activeStep = null
    this.fromUI = fromPanel
    this.transcript = ''
    this.abort = new AbortController()
    const { signal } = this.abort
    const command = new Command(this, signal, { fromPanel, agent })
    try {
      if (method === 'Session.clear' && fromPanel) {
        this.interrupted = undefined
        this.lastRun = undefined
        this.memory.clear()
        return { cleared: true }
      }
      if (inspections.has(method)) return await this.inspect(method, params, signal)
      if (method === 'Input.batch') return await runBatch(command, params)
      if (agent) return await command.runAgent(method, params, cached)

      check(isDirectMethod(method), 'Unknown method.')
      const action = validate({ ...params, kind: directActions[method] })
      await command.execute(action)
      return command.result()
    } catch (error) {
      const failure = signal.aborted
        ? new Problem('Stopped. Check the phone for any action already in progress.')
        : error
      if (failure instanceof Error)
        Object.assign(failure, {
          stopped: signal.aborted && !this.steering,
          partial: { transcript: this.transcript, results: command.results, phase: this.phase },
        })
      throw failure
    } finally {
      if (cached) cached.cancelled = true
      if (agent) this.lastRun = command.finishTiming()
      this.phase = ''
      this.transcript = ''
      this.busy = false
      this.abort = null
    }
  }
}

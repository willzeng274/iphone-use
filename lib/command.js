import { check } from './device.js'
import { observe } from './observation.js'
import { perform } from './actions.js'
import { validate } from './intent.js'
import { waits, waitForTarget } from './wait.js'
import { captureForLook } from './vision.js'

const planningPhases = new Set(['Planning', 'Thinking', 'Using image'])
const verificationLifetimeMs = 250
const prefetchGraceMs = 180

// Give a nearly finished dictation snapshot a short head start. A late read
// cannot be used after a reconnect, lock or expiration.
async function initialScreen(cached, device) {
  const fresh = () =>
    cached && cached.sid === device.sid && performance.now() - cached.started < 2400
  if (!fresh()) return
  let timer
  try {
    const timeout = new Promise((resolve) => {
      timer = setTimeout(resolve, prefetchGraceMs)
    })
    const screen = await Promise.race([cached.reading, timeout])
    if (fresh() && !device.locked) return screen
  } finally {
    clearTimeout(timer)
  }
}

function actionForHistory(action) {
  if (action.kind === 'waitTap') return { kind: 'tap', label: action.label }
  if (action.kind === 'writeNote') return { kind: 'type' }
  return action
}

// A command spans one user instruction, potentially several model turns,
// and all the phone actions needed to verify the result.
export class Command {
  results = []
  timings = { turns: 0, images: 0, phases: {} }
  started = performance.now()
  phaseStarted = this.started

  constructor(control, signal, { fromPanel, agent }) {
    this.control = control
    this.device = control.device
    this.signal = signal
    this.fromPanel = fromPanel
    // Only direct API primitives bypass both the panel and the agent.
    this.rawRPC = !fromPanel && !agent
  }

  phase = (next) => {
    const now = performance.now()
    const previous = this.control.phase
    const { phases } = this.timings
    if (previous) phases[previous] = (phases[previous] ?? 0) + Math.round(now - this.phaseStarted)
    if (planningPhases.has(next)) this.timings.turns++
    this.phaseStarted = now
    this.control.phase = next
  }

  finishTiming() {
    this.phase('')
    return { ...this.timings, totalMs: Math.round(performance.now() - this.started) }
  }

  result(screenAnswer) {
    this.signal.throwIfAborted()
    const { transcript } = this.control
    const { results } = this
    if (screenAnswer) return { transcript, results, screenAnswer, verified: false }
    return {
      transcript,
      results,
      verified: results.length > 0 && results.every((result) => result.verified),
    }
  }

  async runAgent(method, params, cached) {
    const { control, signal } = this
    const voice = method === 'Agent.voice'
    this.phase(voice ? 'Transcribing' : 'Preparing')
    if (voice) {
      const text = await control.drafts.finish(params.ticket, params.wav, signal)
      control.transcript = text.replace(/[\r\n\t]+/g, ' ').trim()
    } else {
      control.transcript = params.text
    }
    signal.throwIfAborted()
    const source = voice ? 'dictation' : this.fromPanel ? 'typed' : 'agent'
    const interrupted = voice ? control.interrupted : undefined
    control.interrupted = undefined

    this.phase('Preparing')
    const initial = await initialScreen(cached, this.device)
    this.timings.prefetched = !!initial
    this.timings.prefetchMs = cached?.ms ?? null
    signal.throwIfAborted()

    const look = this.fromPanel && params.allowVision === true ? this.look : undefined
    const answer = await control.repl.evaluate(control.transcript, {
      source,
      signal,
      phase: this.phase,
      read: this.readForPlan,
      execute: this.execute,
      interrupted,
      initial,
      look,
    })
    return this.result(look ? answer : undefined)
  }

  look = () =>
    this.control.serial(async () => {
      this.signal.throwIfAborted()
      await this.control.ready()
      const screen = await captureForLook(this.device, this.signal)
      this.timings.images++
      return screen
    })

  viewport() {
    const { width, height } = this.device.size
    return { width, height }
  }

  read = (signal = this.signal, preferGrid = false) =>
    this.control.serial(async () => {
      signal.throwIfAborted()
      await this.control.ready()
      signal.throwIfAborted()
      const state = await observe(this.device, false, preferGrid)
      return { ...state, viewport: this.viewport() }
    })

  // Only the next model observation can reuse the verification snapshot.
  // Waits and action dispatch always use fresh device state.
  readForPlan = () => {
    const recent = this.verifiedScreen
    this.verifiedScreen = undefined
    const { size, sid, locked } = this.device
    if (
      recent &&
      !locked &&
      recent.sid === sid &&
      performance.now() - recent.at < verificationLifetimeMs &&
      recent.viewport.width === size.width &&
      recent.viewport.height === size.height
    ) {
      return { ...recent.state, viewport: recent.viewport }
    }
    return this.read(this.signal, true)
  }

  execute = async (action, confirmation, bindings) => {
    const { control, device, signal } = this
    signal.throwIfAborted()
    this.verifiedScreen = undefined
    const expectedApp = control.activeStep?.kind === 'launch' ? this.results.at(-1)?.app : undefined
    control.activeStep = action
    if (this.fromPanel && action.kind === 'tapSequence') control.memory.lastAnswer = undefined

    let snapshot
    if (waits.has(action.kind)) {
      validate(action)
      this.phase('Waiting')
      snapshot = await waitForTarget(action, {
        read: this.read,
        signal,
        size: device.size,
        expectedApp,
      })
    }
    signal.throwIfAborted()
    if (!snapshot) this.phase('Connecting')

    const result = await control.serial(async () => {
      signal.throwIfAborted()
      await control.ready()
      signal.throwIfAborted()
      if (snapshot)
        check(
          (await device.active()) === snapshot.app,
          'App changed while waiting. Nothing was tapped.',
        )
      return perform(device, action, {
        signal,
        snapshot,
        bindings,
        rawRPC: this.rawRPC,
        confirmation,
        phase: this.phase,
        approve: control.approve,
        observed: (state) => {
          this.verifiedScreen = {
            state,
            sid: device.sid,
            at: performance.now(),
            viewport: this.viewport(),
          }
        },
      })
    })
    this.results.push(result)
    control.afterAction?.(action.kind)
    if (this.fromPanel && !signal.aborted && result.verified) {
      control.memory.remember(actionForHistory(action), result)
    }
    return result
  }
}

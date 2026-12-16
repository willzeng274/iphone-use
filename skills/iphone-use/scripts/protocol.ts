// Shared wire types. This directory can be copied without the Mac application source.
export interface Size {
  width: number
  height: number
}
export interface Point {
  x: number
  y: number
}
export type Rect = Point & Size
export interface ScreenNode {
  type: string
  label?: string
  value?: string
  rect?: Rect
  enabled?: boolean
  focused?: boolean
  selected?: boolean
  tab?: boolean
}
export type Direction = 'up' | 'down' | 'left' | 'right'
export type Gesture =
  | 'landscape'
  | 'portrait'
  | 'back'
  | 'controlCenter'
  | 'notifications'
  | 'spotlight'
  | 'zoomIn'
  | 'zoomOut'
  | 'twoFingerTap'
  | 'hideKeyboard'
  | 'nextApp'
  | 'previousApp'
export type TapTarget = { label: string; x?: never; y?: never } | (Point & { label?: never })
export interface Drag {
  fromX: number
  fromY: number
  toX: number
  toY: number
}
export interface Move {
  from: string
  to: string
}
export interface Wait {
  label: string
  timeoutMs?: number
}
export interface Inspection {
  types?: string[]
  region?: 'all' | 'top' | 'bottom' | 'left' | 'right'
  offset?: number
  limit?: number
}
export interface Snapshot {
  app: string
  nodes: ScreenNode[]
  total?: number
  nextOffset?: number | null
}
export interface WebPage {
  origin: string
  title: string
  text: string
  controls: { tag: string; label: string }[]
}
export interface ActionResult {
  action: string
  verified: boolean
  detail: string
  app?: string
  answer?: string
}
export interface CommandResult {
  verified: boolean
  results: ActionResult[]
  transcript?: string
  screenAnswer?: string
}
export interface PlannerStatus {
  model: string
  requestedTier: string
  dictationMs?: number
  planMs?: number
  cache?: { inputTokens: number | null; cachedTokens: number | null; writeTokens: number | null }
  lastRun?: { turns: number; images: number; phases: Record<string, number>; totalMs: number }
}
export interface DeviceStatus {
  connection: string
  locked: boolean
  busy: boolean
  phase: string
  awaiting: boolean
  error: string
  os?: string
  size: Size
}
export interface ActionInputs {
  'App.launch': { app: string }
  'App.close': { app: string }
  'Device.home': undefined
  'Device.appSwitcher': undefined
  'Input.tap': TapTarget
  'Input.doubleTap': TapTarget
  'Input.longPress': TapTarget
  'Input.type': { text: string }
  'Input.scroll': { direction: Direction }
  'Input.gesture': { name: Gesture }
  'Input.drag': Drag
  'Input.holdDrag': Drag
  'Input.move': Move
  'Home.moveIcon': Move
  'Input.find': { label: string }
  'Input.tapWhenVisible': Wait
  'Accessibility.waitFor': Wait
  'Accessibility.waitGone': Wait
  'Agent.run': { text: string }
}
export interface Touch {
  kind: 'touch'
  paths: Point[][]
  holdMs?: number
  durationMs?: number
}
export type DirectStep =
  | Touch
  | ({ kind: 'tap' | 'doubleTap' | 'longPress' } & TapTarget)
  | ({ kind: 'drag' | 'holdDrag' } & Drag)
  | ({ kind: 'move' | 'moveIcon' } & Move)
  | ({ kind: 'waitFor' | 'waitGone' | 'waitTap' } & Wait)
  | { kind: 'launch' | 'close'; app: string }
  | { kind: 'home' | 'switcher' }
  | { kind: 'gesture'; name: Gesture }
  | { kind: 'scroll'; direction: Direction }
  | { kind: 'type'; text: string }
  | { kind: 'find'; label: string }
  | { kind: 'tapSequence'; refs: string[]; expected?: string[] }
export interface ObserveOptions extends Inspection {
  query?: string
  values?: boolean
}
export interface Observation {
  app: string
  size: Size
  total: number
  nextOffset: number | null
  nodes: Array<{
    type: string
    ref?: string
    label?: string
    value?: string
    disabled?: boolean
    focused?: boolean
    selected?: boolean
    bounds?: [number, number, number, number]
  }>
  emptySlots?: Array<Point & { slot: string }>
}
export interface BatchResult {
  verified: boolean
  results: Array<
    Pick<ActionResult, 'verified' | 'app' | 'detail' | 'answer'> & { kind: DirectStep['kind'] }
  >
  failedStep?: number
  error?: string
  screen?: Observation
}
type Request<Params, Result> = { params: Params; result: Result }
export type PhoneAPI = { [K in keyof ActionInputs]: Request<ActionInputs[K], CommandResult> } & {
  'Device.status': Request<undefined, DeviceStatus & { planner: PlannerStatus }>
  'Control.stop': Request<undefined, { stopped: boolean }>
  'Accessibility.snapshot': Request<Inspection | undefined, Snapshot>
  'Accessibility.observe': Request<ObserveOptions | undefined, Observation>
  'App.list': Request<
    { query?: string; limit?: number; offset?: number } | undefined,
    { apps: Array<{ name: string; bundleId: string }>; total: number; nextOffset: number | null }
  >
  'Input.batch': Request<{ steps: DirectStep[]; after?: boolean }, BatchResult>
  'Screen.capture': Request<undefined, { data: string; size: Size; mimeType: string }>
  'Safari.contexts': Request<{ origin?: string } | undefined, { contexts: string[] }>
  'Safari.snapshot': Request<
    { id: string; origin?: string } | { origin: string; id?: string },
    WebPage
  >
}

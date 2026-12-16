import type {
  Touch,
  Direction,
  Drag,
  Gesture,
  Move,
  TapTarget,
  Wait,
  Inspection,
  Size,
  ScreenNode,
  Point,
  Rect,
  Snapshot,
} from '../skills/iphone-use/scripts/protocol.ts'

export type * from '../skills/iphone-use/scripts/protocol.ts'

export type TapAction = { kind: 'tap' | 'longPress' | 'doubleTap' } & TapTarget
export type WaitAction = { kind: 'waitFor' | 'waitTap' | 'waitGone' } & Wait
export type DragAction =
  ({ kind: 'drag' | 'holdDrag' } & Drag) | ({ kind: 'move' | 'moveIcon' } & Move)
export type KeySequence = { kind: 'tapSequence'; refs: string[]; expected?: string[] }
export type TextAction = { kind: 'type' | 'writeNote'; text: string }
export type AppAction = { kind: 'launch' | 'close'; app: string }
export type Action =
  | Touch
  | TapAction
  | WaitAction
  | DragAction
  | KeySequence
  | TextAction
  | AppAction
  | { kind: 'home' | 'switcher' | 'inspect' }
  | { kind: 'scroll'; direction: Direction }
  | { kind: 'gesture'; name: Gesture }
  | { kind: 'find'; label: string }

// Only executable steps can reach the device. Observation and review stay in the agent loop.
export type Step =
  | Action
  | { kind: 'observe'; options?: Required<Inspection> }
  | { kind: 'look' }
  | { kind: 'answer'; text: string }
  | { kind: 'confirm'; reason: string }
export interface PlanOutput {
  steps: { action: string; target: string }[]
}
export interface TreeNode {
  type: string
  label?: string
  name?: string
  rawIdentifier?: string
  rect?: Rect
  value?: unknown
  isEnabled?: unknown
  isFocused?: unknown
  isSelected?: unknown
  isVisible?: unknown
  children?: TreeNode[]
}
export interface Screen extends Snapshot {
  fingerprint: string
  waitPoint?: Point
  viewport?: Size
  image?: string
}
export interface Binding {
  app: string
  node: ScreenNode
  viewport?: Size
  display: string
  emptySlots?: (Point & { slot: string })[]
}
export type Bindings = Map<string, Binding>
export interface VisibleControl extends Point {
  type: string
  label?: string
  ref: string
}
export type Phase = (name: string) => void
export interface ReviewDetails {
  action: string
  app?: string
  reason?: string
  point?: Point
  nearby?: string | null
  destination?: string
}
export type Confirm = (extra?: Partial<ReviewDetails>) => Promise<void>
export interface Movement {
  from: Point
  to: Point
  group?: boolean
}
export type ReadScreen = (signal?: AbortSignal, preferGrid?: boolean) => Promise<Screen>
export interface Prefetch {
  ticket?: number
  started: number
  sid: string
  cancelled?: boolean
  ms?: number
  reading?: Promise<Screen | undefined>
}
export type Source = 'typed' | 'dictation' | 'agent'
export interface Progress {
  interrupted?: AppAction
  done?: Action[]
  missing?: Action
  observation?: ReturnType<typeof import('./repl.ts').observation>
}
export interface PlannerRequest {
  source: Source
  instruction: string
  canLook: boolean
  progress?: Progress
}
export interface Timings {
  turns: number
  images: number
  phases: Record<string, number>
  prefetched?: boolean
  prefetchMs?: number | null
}

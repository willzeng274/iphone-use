import type { DirectStep, Gesture } from './protocol.ts'

type Args = Record<string, unknown>
type Field =
  | {
      type: 'string'
      enum?: readonly string[]
      maxLength?: number
      minLength?: number
      pattern?: string
    }
  | { type: 'integer'; minimum: number; maximum: number }
  | { type: 'boolean' }
  | { type: 'array'; items: Field; minItems: number; maxItems: number }
  | { type: 'object'; properties: Fields; required: string[]; additionalProperties: false }
type Fields = Record<string, Field>
const str = (maxLength = 300): Field => ({ type: 'string', minLength: 1, maxLength })
const choice = (...values: string[]): Field => ({ type: 'string', enum: values })
const int = (minimum: number, maximum: number): Field => ({ type: 'integer', minimum, maximum })
const bool: Field = { type: 'boolean' }
const list = (items: Field, minItems: number, maxItems: number): Field => ({
  type: 'array',
  items,
  minItems,
  maxItems,
})
const object = (
  properties: Fields,
  required: string[] = [],
): Extract<Field, { type: 'object' }> => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const coordinate = int(0, 4096)
const ref: Field = { type: 'string', pattern: '^@m[a-f0-9]{16}$' }
const gestures: Gesture[] = [
  'back',
  'portrait',
  'landscape',
  'spotlight',
  'notifications',
  'controlCenter',
  'zoomIn',
  'zoomOut',
  'twoFingerTap',
  'hideKeyboard',
  'previousApp',
  'nextApp',
]
const paging = { limit: int(1, 96), offset: int(0, 3500), query: str(120) }
const tap = {
  ref,
  label: str(),
  x: coordinate,
  y: coordinate,
  mode: choice('tap', 'doubleTap', 'longPress'),
}
const drag = {
  from: str(),
  to: str(),
  fromX: coordinate,
  fromY: coordinate,
  toX: coordinate,
  toY: coordinate,
  hold: bool,
}
const wait = {
  label: str(),
  condition: choice('visible', 'gone', 'tap'),
  timeoutMs: int(250, 30000),
}
const keys = { refs: list(ref, 2, 12), expected: list(str(90), 1, 2) }
// Publish a single step schema. Validate the exact fields for each kind locally.
const actions = {
  launch: object({ app: str() }, ['app']),
  close: object({ app: str() }, ['app']),
  home: object({}),
  switcher: object({}),
  tap: object(tap),
  type: object({ text: str() }, ['text']),
  scroll: object({ direction: choice('up', 'down', 'left', 'right') }, ['direction']),
  gesture: object({ name: choice(...gestures) }, ['name']),
  drag: object(drag),
  move_icon: object({ from: str(), to: str() }, ['from', 'to']),
  find: object({ label: str() }, ['label']),
  wait: object(wait, ['label']),
  keys: object(keys, ['refs']),
  touch: object(
    {
      paths: list(list(object({ x: coordinate, y: coordinate }, ['x', 'y']), 1, 32), 1, 2),
      holdMs: int(0, 3000),
      durationMs: int(50, 5000),
    },
    ['paths'],
  ),
}
const stepFields: Fields = { kind: choice(...Object.keys(actions)) }
for (const spec of Object.values(actions)) Object.assign(stepFields, spec.properties)
const reads = {
  status: {
    description: 'Connection, lock, busy state, pending review and screen size in points.',
    fields: {},
  },
  apps: {
    description: 'Search launchable apps by name or bundle ID. Prefer a narrow query.',
    fields: paging,
  },
  observe: {
    description:
      'Visible controls with refs and [x,y,width,height] in points. Default 48. Page via nextOffset. Use values for additional field data.',
    fields: {
      ...paging,
      types: list(str(45), 1, 20),
      region: choice('all', 'top', 'bottom', 'left', 'right'),
      values: bool,
    },
  },
  screenshot: {
    description:
      'Full screen on demand. May include notifications. Scale pixels to returned point size.',
    fields: {},
  },
  safari: {
    description:
      'Read Safari contexts or visible DOM for an exact HTTP(S) origin without a path. Requires Web Inspector.',
    fields: { origin: str(512), id: str(120), mode: choice('contexts', 'snapshot') },
  },
}
function tool(
  name: string,
  description: string,
  fields: Fields,
  required: string[] = [],
  readOnlyHint = false,
) {
  return {
    name: 'iphone_' + name,
    description,
    inputSchema: object(fields, required),
    annotations: { readOnlyHint, openWorldHint: true },
  }
}
export const tools = [
  ...Object.entries(reads).map(([name, spec]) =>
    tool(name, spec.description, spec.fields, name === 'safari' ? ['origin', 'mode'] : [], true),
  ),
  tool(
    'batch',
    [
      'Run 1–16 ordered steps, e.g. [{"kind":"tap","label":"Search"}]. Stops at first uncertainty (failedStep counts from 1). Set after for a final observation.',
      'launch/close use app (name or bundle ID). home/switcher take no arguments.',
      'tap uses ref, label or x/y, optional mode. type inserts text in a focused field. scroll uses direction. gesture uses name.',
      'wait uses label and condition (visible by default, gone, or tap when enabled). find scrolls for label.',
      'drag uses from/to refs or labels, or fromX/fromY/toX/toY with optional hold. move_icon uses from/to, e.g. @row1col2 or @nextPage.',
      'touch uses equal-length finger paths in points. keys sends ordered Key refs with optional expected readout rows.',
    ].join(' '),
    { steps: list(object(stepFields, ['kind']), 1, 16), after: bool },
    ['steps'],
  ),
  tool('stop', 'Stop the current operation. Already dispatched actions cannot be undone.', {}),
]

export class InvalidInput extends Error {}
function expect(ok: unknown, message = 'Invalid arguments. Check the tool schema.'): asserts ok {
  if (!ok) throw new InvalidInput(message)
}
// Validate before crossing the local RPC boundary, even for clients that ignore schemas.
export function validateInput(field: Field, value: unknown): void {
  switch (field.type) {
    case 'string':
      expect(
        typeof value === 'string' &&
          value.length >= (field.minLength ?? 0) &&
          value.length <= (field.maxLength ?? 300),
      )
      if (field.enum) expect(field.enum.includes(value))
      if (field.pattern) expect(new RegExp(field.pattern).test(value))
      break
    case 'integer':
      expect(
        typeof value === 'number' &&
          Number.isInteger(value) &&
          value >= field.minimum &&
          value <= field.maximum,
      )
      break
    case 'boolean':
      expect(typeof value === 'boolean')
      break
    case 'array':
      expect(
        Array.isArray(value) && value.length >= field.minItems && value.length <= field.maxItems,
      )
      for (const item of value) validateInput(field.items, item)
      break
    case 'object':
      expect(value && typeof value === 'object' && !Array.isArray(value))
      for (const key of field.required) expect(Object.hasOwn(value, key))
      for (const [key, item] of Object.entries(value)) {
        expect(Object.hasOwn(field.properties, key))
        validateInput(field.properties[key], item)
      }
  }
}
function action(kind: unknown, args: Args): DirectStep {
  expect(typeof kind === 'string' && Object.hasOwn(actions, kind), 'Unknown action kind.')
  validateInput(actions[kind as keyof typeof actions], args)
  const { mode, ref, label, x, y, from, to, hold, condition, ...rest } = args
  switch (kind) {
    case 'tap': {
      const points = x !== undefined || y !== undefined
      expect(
        Number(ref !== undefined) + Number(label !== undefined) + Number(points) === 1,
        'Use one reference, label or point.',
      )
      const tapKind = (mode ?? 'tap') as 'tap' | 'doubleTap' | 'longPress'
      if (points) {
        expect(typeof x === 'number' && typeof y === 'number', 'Give both x and y.')
        return { kind: tapKind, x, y }
      }
      return { kind: tapKind, label: (ref ?? label) as string }
    }
    case 'drag':
      if (from !== undefined || to !== undefined) {
        expect(
          typeof from === 'string' &&
            typeof to === 'string' &&
            !Object.keys(rest).length &&
            hold !== false,
          'Use two labels/refs or four coordinates.',
        )
        return { kind: 'move', from, to }
      }
      expect(Object.keys(rest).length === 4, 'Give fromX, fromY, toX and toY.')
      return { kind: hold ? 'holdDrag' : 'drag', ...rest } as DirectStep
    case 'wait':
      return {
        kind: condition === 'tap' ? 'waitTap' : condition === 'gone' ? 'waitGone' : 'waitFor',
        label: label as string,
        ...rest,
      }
    case 'keys':
      return { kind: 'tapSequence', ...args } as DirectStep
    case 'move_icon':
      return { kind: 'moveIcon', from: from as string, to: to as string }
    default:
      return { kind, ...args } as DirectStep
  }
}
export function directSteps(args: Args) {
  const steps = (args.steps as Args[]).map(({ kind, ...input }) => action(kind, input))
  return { steps, after: args.after === true }
}

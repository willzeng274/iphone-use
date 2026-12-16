import type { keyPaths } from '../../lib/batch.ts'
import type { Device } from '../../lib/device.ts'
import type { TreeNode } from '../../lib/types.ts'

export type KeyPaths = ReturnType<typeof keyPaths>
export type MobileCall = [string, Record<string, unknown>]

// A fixture receives the raw Appium payload at the driver boundary.
// Keep the mock disconnected. Missing methods must never fall through to USB.
interface DriverBody {
  actions?: KeyPaths
  settings?: { animationCoolOffTimeout: number }
  orientation?: string
  text?: string
}
export type Stub = Partial<Omit<Device, 'cmd' | 'mobile' | 'tree' | 'refreshSize'>> & {
  cmd?: (path: string, body?: DriverBody) => Promise<unknown>
  mobile?: (name: string, params: Record<string, unknown>) => Promise<unknown>
  tree?: (includeVisibility: boolean) => Promise<Omit<TreeNode, 'type'> & { type?: string }>
  refreshSize?: () => Promise<unknown>
  app?: string
  label?: string
}

export function replaceDeviceMethods(device: Device, methods: Stub) {
  Object.assign(device, methods)
}
export function stubDevice(
  stub: Stub & { app: string; label: string },
): Device & { app: string; label: string }
export function stubDevice(stub: Stub & { app: string }): Device & { app: string }
export function stubDevice(stub: Stub): Device
export function stubDevice(stub: Stub): Device {
  return stub as Device
}

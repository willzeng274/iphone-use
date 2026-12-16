import type { Size, TreeNode } from './types.ts'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { homedir } from 'node:os'
import net from 'node:net'
import { inspectSafari } from './safari.ts'

const run = promisify(execFile)
export class Problem extends Error {}
export function check(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new Problem(msg)
}
export const safari = 'com.apple.mobilesafari'
export const spring = 'com.apple.springboard'
const apple = {
  'app store': 'AppStore',
  safari: 'mobilesafari',
  calculator: 'calculator',
  settings: 'Preferences',
  clock: 'mobiletimer',
  maps: 'Maps',
  notes: 'mobilenotes',
  photos: 'mobileslideshow',
  music: 'Music',
  calendar: 'mobilecal',
  weather: 'weather',
  camera: 'camera',
  messages: 'MobileSMS',
  mail: 'mobilemail',
  reminders: 'reminders',
  podcasts: 'podcasts',
  files: 'DocumentsApp',
  contacts: 'MobileAddressBook',
}
export const norm = (s: unknown) =>
  String(s ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, '')
const defaults = new Map(Object.entries(apple).map(([key, id]) => [norm(key), 'com.apple.' + id]))
export async function wired() {
  const { stdout } = await run('idevice_id', ['-l'], { timeout: 4000 }).catch(() => ({
    stdout: '',
  }))
  const ids = stdout.trim().split(/\s+/).filter(Boolean)
  check(
    ids.length === 1,
    ids.length
      ? 'Connect only one iPhone by USB.'
      : 'Connect and unlock your iPhone, then trust this Mac.',
  )
  return ids[0]
}
async function freePort() {
  const socket = net.createServer()
  await new Promise<void>((resolve, reject) =>
    socket.once('error', reject).listen(0, '127.0.0.1', resolve),
  )
  const address = socket.address()
  check(address && typeof address === 'object', 'No free local port.')
  const port = address.port
  await new Promise((resolve) => socket.close(resolve))
  return port
}
// Use the Xcode-built host on this Mac. Signing data stays outside the repo.
export async function runnerSigning(root: string) {
  const app = root + '/Build/Products/Debug-iphoneos/WebDriverAgentRunner-Runner.app'
  const { stdout } = await run('/usr/bin/plutil', [
    '-extract',
    'CFBundleIdentifier',
    'raw',
    app + '/Info.plist',
  ])
  const { stderr } = await run('/usr/bin/codesign', ['-dv', app])
  const team = /^TeamIdentifier=([A-Z0-9]{10})$/m.exec(stderr)?.[1]
  const bundle = /^([a-zA-Z0-9.-]+)\.xctrunner$/.exec(stdout.trim())?.[1]
  check(team && bundle, 'Build the signed iPhone runner in Xcode first.')
  return { xcodeOrgId: team, xcodeSigningId: 'Apple Development', updatedWDABundleId: bundle }
}
export class Device {
  child?: import('node:child_process').ChildProcess
  base = ''
  sid: string | null = null
  locked = false
  os?: string
  paired?: string
  state = 'Offline'
  apps = new Map<string, string | null>(defaults)
  size = { width: 440, height: 956 }
  async startDriver() {
    if (this.child?.exitCode === null && !this.child.signalCode) return
    const bin = dirname(process.execPath)
    const port = await freePort()
    this.base = 'http://127.0.0.1:' + port
    const env = {
      ...process.env,
      PATH: (existsSync(bin + '/appium') ? bin + ':' : '') + process.env.PATH,
    }
    const child = (this.child = spawn(
      'appium',
      ['--address', '127.0.0.1', '--port', String(port), '--log-level', 'error'],
      { env, stdio: 'ignore' },
    ))
    let failed = false
    child.on('error', () => (failed = true))
    child.on('exit', () => {
      if (this.child === child) this.reset()
    })
    for (let i = 0; i < 60 && !failed && child.exitCode === null; i++) {
      await sleep(200)
      if (
        await fetch(this.base + '/status', { signal: AbortSignal.timeout(1000) }).then(
          (r) => r.ok,
          () => false,
        )
      )
        return
    }
    child.kill()
    throw new Problem('Could not start local Appium. Check Node 24 and XCUITest.')
  }
  reset() {
    this.sid = null
    this.locked = false
    this.state = 'Offline'
    this.apps = new Map<string, string | null>(defaults)
  }
  async request<T = unknown>(
    path: string,
    body?: unknown,
    method?: string | null,
    timeout = 25000,
  ): Promise<T> {
    const res = await fetch(this.base + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: { 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeout),
      redirect: 'error',
    }).catch(() => null)
    const value = await res?.json().then(
      (x) => x.value,
      () => null,
    )
    if (
      !res ||
      value?.error === 'invalid session id' ||
      /socket hang up|ECONNREFUSED|not running|not reachable/i.test(value?.message || '')
    ) {
      this.reset()
      throw new Problem('Connection lost. Check USB and unlock the iPhone.')
    }
    check(
      res.ok && !value?.error,
      path === '/session'
        ? 'Could not start WDA. Unlock the iPhone and check Developer Mode.'
        : 'iOS could not complete that request.',
    )
    return value as T
  }
  async connect() {
    if (this.sid) return
    this.state = 'Connecting'
    try {
      const udid = await wired()
      check(!this.paired || this.paired === udid, 'Phone changed. Restart iphone-use to pair.')
      this.paired = udid
      await this.startDriver()
      const derivedDataPath = homedir() + '/Library/Application Support/iPhone Use/Kap'
      check(
        existsSync(derivedDataPath + '/.iphone-use'),
        'Kap runner missing. Run scripts/kap.sh and reopen iphone-use.',
      )
      const signing = await runnerSigning(derivedDataPath)
      const caps = {
        automationName: 'XCUITest',
        udid,
        derivedDataPath,
        ...signing,
        usePrebuiltWDA: true,
        noReset: true,
        autoLaunch: false,
        skipLogCapture: true,
        includeSafariInWebviews: true,
        webviewConnectRetries: 2,
        webviewConnectTimeout: 3500,
        wdaLocalPort: await freePort(),
        wdaRemotePort: 8100,
        newCommandTimeout: 180,
        waitForIdleTimeout: 1,
        screenshotQuality: 2,
        showXcodeLog: false,
        mjpegServerPort: 9100,
        'settings[mjpegServerScreenshotQuality]': 36,
        'settings[mjpegScalingFactor]': 50,
        'settings[mjpegServerFramerate]': 12,
      }
      const alwaysMatch: Record<string, unknown> = { platformName: 'iOS' }
      for (const [k, v] of Object.entries(caps)) alwaysMatch['appium:' + k] = v
      const session = await this.request<{
        sessionId: string
        capabilities?: { platformVersion?: string }
      }>('/session', { capabilities: { alwaysMatch } }, null, 120000)
      this.sid = session.sessionId
      this.os = session.capabilities?.platformVersion
      this.size = await this.cmd('/window/rect')
      this.state = 'Connected'
    } catch (err) {
      await this.closeSession()
      throw err
    }
  }
  async closeSession() {
    if (this.sid) await this.request('/session/' + this.sid, null, 'DELETE', 7000).catch(() => {})
    this.reset()
  }
  async shutdown() {
    await this.closeSession()
    this.child?.kill()
  }
  cmd(path: '/window/rect'): Promise<Size>
  cmd(path: '/screenshot' | '/orientation'): Promise<string>
  cmd(path: '/appium/device/is_locked', data: object): Promise<boolean>
  cmd(path: '/appium/settings'): Promise<{ animationCoolOffTimeout: number }>
  cmd(path: '/element/active'): Promise<Record<string, string>>
  cmd(path: string, data?: unknown): Promise<unknown>
  cmd(path: string, data?: unknown) {
    check(this.sid, 'Reconnect the iPhone.')
    return this.request('/session/' + this.sid + path, data)
  }
  mobile(name: 'activeAppInfo'): Promise<{ bundleId: string }>
  mobile(name: 'source', params: object): Promise<TreeNode>
  mobile(
    name: 'listApps',
    params: object,
  ): Promise<Record<string, { CFBundleName?: string; CFBundleDisplayName?: string }>>
  mobile(
    name: 'getContexts',
    params: object,
  ): Promise<{ id: string; bundleId?: string; url: string }[]>
  mobile(name: string, params?: object): Promise<unknown>
  mobile(name: string, params = {}) {
    return this.cmd('/execute/sync', { script: 'mobile: ' + name, args: [params] })
  }
  async refreshSize() {
    if (!this.sid) return this.size
    const rect = await this.cmd('/window/rect')
    check(rect?.width > 0 && rect?.height > 0, 'Phone size unavailable.')
    this.size = rect
    return rect
  }
  async appSwitcher() {
    const { width, height } = this.size
    const x = Math.round(width / 2)
    const move = (y: number, duration: number) => ({
      type: 'pointerMove',
      duration,
      x,
      y,
      origin: 'viewport',
    })
    return this.cmd('/actions', {
      actions: [
        {
          type: 'pointer',
          id: 'finger',
          parameters: { pointerType: 'touch' },
          actions: [
            // Start exactly on the bottom edge. A point inside the viewport scrolls the page.
            move(height, 0),
            { type: 'pointerDown', button: 0 },
            move(height - 31, 40),
            move(Math.round(height * 0.581), 280),
            move(Math.round(height * 0.575), 610),
            { type: 'pointerUp', button: 0 },
          ],
        },
      ],
    })
  }
  async active() {
    return (await this.mobile('activeAppInfo')).bundleId
  }
  async tree(includeVisibility = true) {
    const excluded =
      'frame,nativeFrame,accessible,nativeAccessibilityElement,traits,customActions,placeholderValue,minValue,maxValue'
    return this.mobile('source', {
      format: 'json',
      excludedAttributes: excluded + (includeVisibility ? '' : ',visible'),
    })
  }
  async frame() {
    return Buffer.from(await this.cmd('/screenshot'), 'base64')
  }
  installedApps() {
    return this.mobile('listApps', {
      applicationType: 'Any',
      returnAttributes: ['CFBundleIdentifier', 'CFBundleName', 'CFBundleDisplayName'],
    })
  }
  async resolve(name: string) {
    const key = norm(name)
    if (!this.apps.has(key)) {
      const apps = await this.installedApps()
      for (const [id, a] of Object.entries(apps)) {
        for (const title of [a.CFBundleDisplayName, a.CFBundleName, id].filter(Boolean)) {
          const k = norm(title)
          if (!this.apps.has(k)) this.apps.set(k, id)
          else if (this.apps.get(k) !== id && !defaults.has(k)) this.apps.set(k, null)
        }
      }
    }
    const id = this.apps.get(key)
    check(
      id && (!name.includes('.') || name === id || !name.startsWith('com.')),
      'No unique installed app matched. Use its full name.',
    )
    return id
  }
  async contexts(origin?: string) {
    if (origin !== undefined) {
      const url = typeof origin === 'string' && URL.parse(origin)
      check(
        url && ['https:', 'http:'].includes(url.protocol) && url.origin === origin,
        'Use an exact HTTP(S) origin without a path.',
      )
    }
    check((await this.active()) === safari, 'Open Safari and load a page first.')
    const tabs = await this.mobile('getContexts', { waitForWebviewMs: 900 })
    return tabs
      .filter(
        (t) =>
          t.id?.startsWith('WEBVIEW_') &&
          t.bundleId === safari &&
          (origin === undefined || URL.parse(t.url)?.origin === origin),
      )
      .map((t) => t.id)
  }
  async dom(id?: string, origin?: string, inspect = inspectSafari) {
    const ids = await this.contexts(origin)
    const candidates =
      id === undefined && origin !== undefined
        ? ids.reverse().slice(0, 3)
        : ids.filter((x) => x === id)
    check(candidates.length, 'Safari tab unavailable. Check the origin and Web Inspector.')
    const page = await inspect({
      udid: this.paired,
      platformVersion: this.os,
      ids: candidates,
      origin,
    }).catch(() => null)
    check(
      page && (origin === undefined || page.origin === origin),
      'Bring the requested Safari tab to the foreground and try again.',
    )
    check((await this.active()) === safari, 'Safari is no longer open.')
    return page
  }
}

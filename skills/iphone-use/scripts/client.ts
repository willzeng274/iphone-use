import type { PhoneAPI } from './protocol.ts'
import { homedir } from 'node:os'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { AsyncLocalStorage } from 'node:async_hooks'

export const cancellation = new AsyncLocalStorage<AbortSignal>()
export class ControllerError extends Error {}
let sequence = 0
export async function call<Method extends keyof PhoneAPI>(
  method: Method,
  ...args: undefined extends PhoneAPI[Method]['params']
    ? [params?: PhoneAPI[Method]['params']]
    : [params: PhoneAPI[Method]['params']]
): Promise<PhoneAPI[Method]['result']> {
  const [params = {}] = args
  const token = (
    await readFile(homedir() + '/Library/Application Support/iPhone Use/token', 'utf8')
  ).trim()
  const id = ++sequence
  const cancel = cancellation.getStore()
  const timeout = AbortSignal.timeout(360000)
  const r = await fetch('http://127.0.0.1:4387/rpc', {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, method, params }),
    signal: cancel ? AbortSignal.any([cancel, timeout]) : timeout,
  })
  const reply: { id: number; error?: { message?: string }; result: PhoneAPI[Method]['result'] } =
    await r.json()
  if (reply.id !== id) throw new Error('Unexpected RPC response.')
  if (reply.error) throw new ControllerError(reply.error.message || 'Failed local request.')
  return reply.result
}
export async function main() {
  try {
    const status = await call('Device.status')
    console.log(
      status.connection,
      status.locked ? 'locked' : '',
      status.size.width + ' × ' + status.size.height,
    )
    if (process.argv.includes('--demo')) {
      const result = await call('App.launch', { app: 'App Store' })
      const snapshot = await call('Accessibility.snapshot')
      console.log(
        result.verified && snapshot.app === 'com.apple.AppStore'
          ? 'App Store verified'
          : 'Check the iPhone',
      )
    }
  } catch {
    console.error('Could not complete the check. Start iphone-use and unlock the phone.')
    process.exitCode = 1
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()

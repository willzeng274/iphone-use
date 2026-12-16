import { readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { check, Problem } from './device.ts'

const base = homedir() + '/Library/Application Support/iPhone Use'
const pin = base + '/personal.sha256'
const message = 'Switch Codex back to the pinned personal ChatGPT login.'
export function identity(auth: {
  auth_mode: string
  tokens: { account_id: string; access_token: string }
}) {
  try {
    const { account_id, access_token } = auth.tokens
    const claims = JSON.parse(
      Buffer.from(access_token.split('.')[1], 'base64url').toString('utf8'),
    )['https://api.openai.com/auth']
    check(
      auth.auth_mode === 'chatgpt' &&
        typeof account_id === 'string' &&
        account_id.length > 0 &&
        claims.chatgpt_account_id === account_id &&
        ['free', 'go', 'plus', 'pro'].includes(claims.chatgpt_plan_type),
      message,
    )
    const owner = createHash('sha256')
      .update('iphone-use:personal:' + account_id)
      .digest('hex')
    return {
      owner,
      headers: { Authorization: 'Bearer ' + access_token, 'ChatGPT-Account-Id': account_id },
    }
  } catch {
    throw new Problem(message)
  }
}
async function current() {
  try {
    return identity(JSON.parse(await readFile(homedir() + '/.codex/auth.json', 'utf8')))
  } catch {
    throw new Problem(message)
  }
}
export function match(owner: string, pinned: string) {
  check(owner === pinned && /^[a-f0-9]{64}$/.test(owner), message)
}
export async function authorization() {
  const auth = await current()
  const pinned = await readFile(pin, 'utf8').catch(() => '')
  match(auth.owner, pinned.trim())
  return auth
}
// Run at installation only. A normal launch or a context reset cannot change the pin.
export async function pinPersonal() {
  const { owner } = await current()
  try {
    await writeFile(pin, owner + '\n', { mode: 0o600, flag: 'wx' })
  } catch (e) {
    if (!(e instanceof Error && 'code' in e && e.code === 'EEXIST')) throw e
  }
  await authorization()
}

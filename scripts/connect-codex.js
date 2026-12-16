import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'

const entry = '/Applications/iphone-use.app/Contents/Resources/skills/iphone-use/scripts/mcp.js'
if (!existsSync(entry)) {
  console.error('Run npm run build first.')
  process.exit(1)
}
execFileSync('codex', ['mcp', 'add', 'iphone-use', '--', process.execPath, entry], {
  stdio: 'inherit',
})

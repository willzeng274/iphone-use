export { call } from '../skills/iphone-use/scripts/client.ts'
import { main } from '../skills/iphone-use/scripts/client.ts'
import { pathToFileURL } from 'node:url'

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()

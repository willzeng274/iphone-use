import type { WebPage } from './types.ts'
import type { SafariRequest } from './safari.ts'
import { workerData, parentPort } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { join, dirname } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'

async function inspect({ udid, platformVersion, ids, origin }: SafariRequest) {
  // Resolve the inspector bundled with the installed XCUITest driver.
  const home = process.env.APPIUM_HOME || join(homedir(), '.appium')
  const require = createRequire(join(home, 'node_modules/appium-xcuitest-driver/package.json'))
  const pkg = require.resolve('appium-remote-debugger/package.json')
  const entry = join(dirname(pkg), require(pkg).exports['.'].import)
  const { createRemoteDebugger } = await import(pathToFileURL(entry).href)
  const bundleId = 'com.apple.mobilesafari'
  const remote = createRemoteDebugger(
    {
      udid,
      platformVersion,
      bundleId,
      transport: 'usbmux',
      isSafari: true,
      includeSafari: true,
      targetCreationTimeoutMs: 1000,
      pageLoadMs: 1500,
    },
    true,
  )
  try {
    await remote.connect(1800)
    const pages: { bundleId: string; id: string; url: string }[] = await remote.selectApp(
      undefined,
      2,
      true,
    )
    // A tab can navigate or be suspended between enumeration and attachment.
    // Check visibility and origin inside the same evaluation as the read.
    for (const id of ids) {
      const page = pages.find((p) => p.bundleId === bundleId && 'WEBVIEW_' + p.id === id)
      if (!page || !/^\d+\.\d+$/.test(page.id)) continue
      const expected = URL.parse(page.url)?.origin
      if (!expected || expected === 'null' || (origin !== undefined && expected !== origin))
        continue
      try {
        const [app, tab] = page.id.split('.').map(Number)
        await remote.selectPage(app, tab, true)
        const result: WebPage | null = await remote.execute(`(()=>{
          if(document.visibilityState!=='visible'||location.origin!==${JSON.stringify(expected)})return null
          return {
            title:document.title.slice(0,256),origin:location.origin,
            text:(document.body?.innerText||'').slice(0,16000),
            controls:Array.from(document.querySelectorAll('a,button,input,select,textarea,[role="button"]')).slice(0,200)
              .map(e=>({tag:e.localName,label:(e.getAttribute('aria-label')||e.innerText||e.placeholder||'').slice(0,160)}))
          }
        })()`)
        if (result?.origin === expected) return result
      } catch {} // A background page may have no running WebKit target.
    }
  } finally {
    await remote.disconnect().catch(() => {})
  }
}
inspect(workerData).then(
  (page) => parentPort?.postMessage(page),
  () => parentPort?.postMessage(null),
)

// Run Web Inspector in a disposable worker. A suspended tab can block
// Appium's /context queue for minutes, including the switch back to native.
import { Worker } from 'node:worker_threads'

export function inspectSafari(data) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./safari-worker.js', import.meta.url), {
      workerData: data,
      stdout: true,
      stderr: true,
      execArgv: [],
    })
    // Never forward Web Inspector logs, URLs or page content.
    worker.stdout.resume()
    worker.stderr.resume()
    let done = false
    const finish = (page) => {
      if (done) return
      done = true
      clearTimeout(timer)
      worker.terminate().catch(() => {})
      if (page) resolve(page)
      else reject(new Error('Safari inspection unavailable'))
    }
    const timer = setTimeout(() => finish(), 6500)
    worker.once('message', finish)
    worker.once('error', () => finish())
    worker.once('exit', () => finish())
  })
}

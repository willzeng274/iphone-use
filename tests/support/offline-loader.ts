// Registered in the isolated test child only. No test switches in the product.
const stubs = new Map([
  [
    new URL('../../lib/connection.ts', import.meta.url).href,
    'export const connect=()=>null,events=async()=>null,closePlanner=()=>{}',
  ],
  [
    new URL('../../lib/identity.ts', import.meta.url).href,
    "export const authorization=async()=>({owner:'fixture',headers:{}})",
  ],
])
export const load: import('node:module').LoadHook = async (url, ctx, next) => {
  if (stubs.has(url)) return { format: 'module', source: stubs.get(url)!, shortCircuit: true }
  return next(url, ctx)
}

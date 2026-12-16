// XCUITest needs separate touch paths. Stagger their offsets so the device
// sees one finger at a time, including when the same key is used twice.
export function keyPaths(points) {
  return points.map(({ x, y }, i) => ({
    type: 'pointer',
    id: 'key' + i,
    parameters: { pointerType: 'touch' },
    actions: [
      { type: 'pause', duration: i * 160 },
      { type: 'pointerMove', origin: 'viewport', duration: 0, x, y },
      { type: 'pointerDown', button: 0 },
      { type: 'pause', duration: 55 },
      { type: 'pointerUp', button: 0 },
    ],
  }))
}

// Only adjust this controller's WDA setting, and only for the serialized
// action. Leave the normal animation wait intact when navigating between apps.
export async function dispatchKeys(device, points, signal) {
  const actions = keyPaths(points)
  return withShortAnimationWait(device, signal, () => device.cmd('/actions', { actions }))
}

export async function withShortAnimationWait(device, signal, run) {
  const settings = await device.cmd('/appium/settings')
  const prior = settings?.animationCoolOffTimeout
  const adjust = Number.isFinite(prior) && prior > 0.12
  const update = (animationCoolOffTimeout) =>
    device.cmd('/appium/settings', { settings: { animationCoolOffTimeout } })
  signal.throwIfAborted()
  try {
    if (adjust) await update(0.12)
    signal.throwIfAborted()
    return await run()
  } finally {
    if (adjust && device.sid) await update(prior)
  }
}

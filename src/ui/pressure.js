// Coarse, best-effort browser pressure signals for one run. Every measurement is
// optional: anything the browser doesn't support is simply left out. Nothing is
// stored beyond the watcher itself, and no failure here may reach the caller.

const round = (value, step) => Math.round(value / step) * step

export function watchPressure(env = globalThis) {
  let longTasks = 0
  let blockedMs = 0
  let hidden = false
  let observer = null
  let doc = null
  let result = null
  let longSupported = false

  const onVisibility = () => { if (doc?.visibilityState === 'hidden') hidden = true }

  try {
    const Observer = env.PerformanceObserver
    if (Observer?.supportedEntryTypes?.includes?.('longtask')) {
      observer = new Observer(list => {
        for (const entry of list.getEntries()) {
          longTasks++
          blockedMs += Math.max(0, (entry.duration || 0) - 50)
        }
      })
      observer.observe({ type: 'longtask', buffered: false })
      longSupported = true
    }
  } catch { observer = null; longSupported = false }

  try {
    doc = env.document
    if (doc && typeof doc.visibilityState === 'string') {
      onVisibility()
      doc.addEventListener('visibilitychange', onVisibility)
    } else doc = null
  } catch { doc = null }

  const cleanup = () => {
    try { observer?.disconnect() } catch {}
    try { doc?.removeEventListener('visibilitychange', onVisibility) } catch {}
    observer = null
    doc = null
  }

  const stop = () => {
    if (result) return { ...result }
    result = {}
    try {
      const mem = env.performance?.memory
      const used = mem?.usedJSHeapSize
      const limit = mem?.jsHeapSizeLimit
      if (used > 0 && limit > 0) result.heap_pct = Math.min(100, round((used / limit) * 100, 5))
    } catch {}
    if (longSupported) {
      result.long_tasks = Math.min(longTasks, 100)
      result.blocked_ms = round(Math.min(blockedMs, 600000), 50)
    }
    if (doc || hidden) result.hidden = hidden
    cleanup()
    return { ...result }
  }

  stop.cancel = () => {
    if (!result) result = {}
    cleanup()
  }
  return stop
}

// Coarse, best-effort browser pressure signals for one run. Every measurement is
// optional: anything the browser doesn't support is simply left out. Nothing is
// stored beyond the watcher itself, and no failure here may reach the caller.

const round = (value, step) => Math.round(value / step) * step
const supportsLong = new WeakMap()
const longOpts = { type: 'longtask', buffered: false }

export function watchPressure(env = globalThis) {
  let longTasks = 0, blockedMs = 0, hidden = false, observer = null, doc = null, result = null, longSupported = false

  const offVis = () => { try { doc?.removeEventListener('visibilitychange', onVisibility) } catch {}; doc = null }
  const onVisibility = () => { if (doc?.visibilityState === 'hidden') { hidden = true; offVis() } }

  try {
    const Observer = env.PerformanceObserver
    let ok = Observer && supportsLong.get(Observer)
    if (Observer && ok === undefined) supportsLong.set(Observer, ok = !!Observer.supportedEntryTypes?.includes?.('longtask'))
    if (ok) {
      observer = new Observer(list => {
        const entries = list.getEntries()
        longTasks += entries.length
        for (let i = 0; i < entries.length; i++) {
          const over = (entries[i].duration || 0) - 50
          if (over > 0) blockedMs += over
        }
      })
      observer.observe(longOpts)
      longSupported = true
    }
  } catch { observer = null; longSupported = false }

  try {
    doc = env.document
    if (doc && typeof doc.visibilityState === 'string') {
      if (doc.visibilityState === 'hidden') { hidden = true; doc = null }
      else doc.addEventListener('visibilitychange', onVisibility)
    } else doc = null
  } catch { doc = null }

  const cleanup = () => {
    try { observer?.disconnect() } catch {}
    observer = null
    offVis()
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

import test from 'node:test'
import assert from 'node:assert/strict'
import { watchPressure } from '../src/ui/pressure.js'

function fakeEnv({ longtask = true, memory, visibility = 'visible' } = {}) {
  const state = { observers: [], listeners: new Set(), disconnected: 0 }
  class Observer {
    static supportedEntryTypes = longtask ? ['longtask'] : ['mark']
    constructor(cb) { this.cb = cb; state.observers.push(this) }
    observe() {}
    disconnect() { state.disconnected++ }
    emit(...durations) { this.cb({ getEntries: () => durations.map(duration => ({ duration })) }) }
  }
  const document = {
    visibilityState: visibility,
    addEventListener: (_, fn) => state.listeners.add(fn),
    removeEventListener: (_, fn) => state.listeners.delete(fn),
  }
  const env = { PerformanceObserver: Observer, document, performance: memory ? { memory } : {} }
  return { env, state, document }
}

test('empty environment returns an empty snapshot', () => {
  const stop = watchPressure({})
  assert.deepEqual(stop(), {})
  stop.cancel()
})

test('reports coarse long tasks, heap, and hidden, then cleans up', () => {
  const { env, state, document } = fakeEnv({ memory: { usedJSHeapSize: 412, jsHeapSizeLimit: 1000 } })
  const stop = watchPressure(env)
  state.observers[0].emit(80, 260, 40)
  document.visibilityState = 'hidden'
  for (const fn of state.listeners) fn()
  document.visibilityState = 'visible'
  const result = stop()
  assert.deepEqual(result, { heap_pct: 40, long_tasks: 3, blocked_ms: 250, hidden: true })
  assert.equal(state.disconnected, 1)
  assert.equal(state.listeners.size, 0)
  result.long_tasks = 99
  assert.deepEqual(stop(), { heap_pct: 40, long_tasks: 3, blocked_ms: 250, hidden: true })
  assert.equal(state.disconnected, 1)
})

test('omits unsupported long tasks and heap', () => {
  const { env } = fakeEnv({ longtask: false })
  assert.deepEqual(watchPressure(env)(), { hidden: false })
})

test('cancel disposes without measuring', () => {
  const { env, state } = fakeEnv()
  const stop = watchPressure(env)
  stop.cancel()
  stop.cancel()
  assert.equal(state.disconnected, 1)
  assert.equal(state.listeners.size, 0)
  assert.deepEqual(stop(), {})
})

test('throwing browser APIs never escape', () => {
  const env = {
    PerformanceObserver: class { static supportedEntryTypes = ['longtask']; constructor() { throw new Error('x') } },
    get document() { throw new Error('x') },
    performance: { get memory() { throw new Error('x') } },
  }
  const stop = watchPressure(env)
  assert.deepEqual(stop(), {})
  assert.doesNotThrow(() => stop.cancel())
})

test('defaults to globalThis in node', () => {
  const stop = watchPressure()
  assert.equal(typeof stop(), 'object')
})

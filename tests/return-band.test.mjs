import test from 'node:test'
import assert from 'node:assert/strict'
import { returnBand, REPORT_DAY_KEY } from '../src/ui/return-band.js'

const DAY = 86400000
const mem = (init = {}) => {
  const m = new Map(Object.entries(init))
  return { m, getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }
}
const T = 20000 * DAY + 5 * 3600000

test('first visit stores only the UTC day number', () => {
  const s = mem()
  assert.equal(returnBand(s, T), 'first')
  assert.deepEqual([...s.m], [[REPORT_DAY_KEY, '20000']])
})

test('bands by gap in UTC days', () => {
  const cases = [[0, 'same_day'], [1, 'week'], [7, 'week'], [8, 'month'], [30, 'month'], [31, 'later'], [400, 'later']]
  for (const [gap, band] of cases) {
    const s = mem({ [REPORT_DAY_KEY]: String(20000 - gap) })
    assert.equal(returnBand(s, T), band, `gap ${gap}`)
    assert.equal(s.m.get(REPORT_DAY_KEY), '20000')
  }
})

test('same UTC day across hours is same_day', () => {
  const s = mem()
  returnBand(s, 20000 * DAY)
  assert.equal(returnBand(s, 20001 * DAY - 1), 'same_day')
  assert.equal(returnBand(s, 20001 * DAY), 'week')
})

test('corrupt or future values are unknown and get repaired', () => {
  for (const v of ['abc', '', '-3', '1.5', '20005', '1e5']) {
    const s = mem({ [REPORT_DAY_KEY]: v })
    assert.equal(returnBand(s, T), 'unknown', v)
    assert.equal(s.m.get(REPORT_DAY_KEY), '20000')
  }
})

test('throwing storage never throws', () => {
  const bad = { getItem() { throw new Error('no') }, setItem() { throw new Error('no') } }
  assert.equal(returnBand(bad, T), 'unknown')
  assert.equal(returnBand(null, T), 'unknown')
  assert.equal(returnBand(undefined), 'unknown')
  const writeFails = { getItem: () => '19999', setItem() { throw new Error('quota') } }
  assert.equal(returnBand(writeFails, T), 'week')
})

test('invalid now is unknown and writes nothing', () => {
  const s = mem({ [REPORT_DAY_KEY]: '19999' })
  assert.equal(returnBand(s, NaN), 'unknown')
  assert.equal(returnBand(s, -1), 'unknown')
  assert.equal(s.m.get(REPORT_DAY_KEY), '19999')
})

test('uses Date.now by default', () => {
  const s = mem({ [REPORT_DAY_KEY]: String(Math.floor(Date.now() / DAY)) })
  assert.equal(returnBand(s), 'same_day')
})

import test from 'node:test'
import assert from 'node:assert/strict'
import { assignExperiment } from '../src/ui/assignment.js'

const base = { experiment: 'voice_startup', eligible: true, savedPreference: null, inCooldown: false, sampleFraction: 0.5 }
const seq = (...values) => () => values.shift()

test('null or missing spec disables assignment', () => {
  assert.equal(assignExperiment(null, seq(0, 0)), undefined)
  assert.equal(assignExperiment(undefined, seq(0, 0)), undefined)
})

test('only voice_startup is allowed', () => {
  assert.equal(assignExperiment({ ...base, experiment: 'other' }, seq(0, 0)), undefined)
})

test('eligibility, saved preference and cooldown guard enrollment', () => {
  assert.equal(assignExperiment({ ...base, eligible: false }, seq(0, 0)), undefined)
  assert.equal(assignExperiment({ ...base, eligible: undefined }, seq(0, 0)), undefined)
  assert.equal(assignExperiment({ ...base, savedPreference: 'fast' }, seq(0, 0)), undefined)
  assert.equal(assignExperiment({ ...base, inCooldown: true }, seq(0, 0)), undefined)
  assert.equal(assignExperiment({ ...base, inCooldown: undefined }, seq(0, 0)), undefined)
})

test('sample fraction gates enrollment', () => {
  assert.equal(assignExperiment(base, seq(0.5, 0)), undefined)
  assert.equal(assignExperiment({ ...base, sampleFraction: 0 }, seq(0, 0)), undefined)
  assert.equal(assignExperiment({ ...base, sampleFraction: 1.5 }, seq(0, 0)), undefined)
  assert.equal(assignExperiment({ ...base, sampleFraction: Number.NaN }, seq(0, 0)), undefined)
})

test('random split chooses control or treatment', () => {
  assert.deepEqual(assignExperiment(base, seq(0.1, 0.2)), { experiment: 'voice_startup', variant: 'control' })
  assert.deepEqual(assignExperiment(base, seq(0.1, 0.7)), { experiment: 'voice_startup', variant: 'treatment' })
  assert.deepEqual(assignExperiment({ ...base, sampleFraction: 1 }, seq(0.99, 0.5)), { experiment: 'voice_startup', variant: 'treatment' })
})

test('bad random output never enrolls', () => {
  assert.equal(assignExperiment(base, seq(Number.NaN, 0)), undefined)
  assert.equal(assignExperiment(base, seq(0.1, 1)), undefined)
  assert.equal(assignExperiment(base, seq(-0.1, 0)), undefined)
})

test('default random yields a valid result or undefined', () => {
  const result = assignExperiment({ ...base, sampleFraction: 1 })
  assert.ok(result && ['control', 'treatment'].includes(result.variant))
})

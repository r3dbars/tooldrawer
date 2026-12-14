// Pure, opt-in experiment assignment. Callers decide when to use the result;
// this module reads no storage and activates nothing.
const ALLOWED = new Set(['voice_startup'])

function draw(random) {
  const value = random()
  return Number.isFinite(value) && value >= 0 && value < 1 ? value : undefined
}

// spec: { experiment, eligible, savedPreference, inCooldown, sampleFraction }
// Returns undefined (not enrolled) or { experiment, variant: 'control' | 'treatment' }.
export function assignExperiment(spec, random = Math.random) {
  if (!spec || typeof spec !== 'object') return undefined
  if (!ALLOWED.has(spec.experiment)) return undefined
  if (spec.eligible !== true) return undefined
  if (spec.savedPreference !== undefined && spec.savedPreference !== null) return undefined
  if (spec.inCooldown !== false) return undefined
  const fraction = spec.sampleFraction
  if (typeof fraction !== 'number' || !(fraction > 0) || fraction > 1) return undefined
  if (typeof random !== 'function') return undefined
  const sample = draw(random)
  if (sample === undefined || sample >= fraction) return undefined
  const split = draw(random)
  if (split === undefined) return undefined
  return { experiment: spec.experiment, variant: split < 0.5 ? 'control' : 'treatment' }
}

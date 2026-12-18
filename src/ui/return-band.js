// Coarse return band for an opted-in report. Stores only the UTC day number of
// the last active day under td-report-day; no identifier is kept.
export const REPORT_DAY_KEY = 'td-report-day'
const DAY_MS = 86400000

export function returnBand(storage, now = Date.now()) {
  const today = Math.floor(Number(now) / DAY_MS)
  if (!Number.isFinite(today) || today < 0) return 'unknown'
  let raw
  try {
    raw = storage.getItem(REPORT_DAY_KEY)
  } catch {
    return 'unknown'
  }
  let band
  if (raw === null || raw === undefined) band = 'first'
  else {
    const prior = /^\d+$/.test(String(raw)) ? Number(raw) : NaN
    const gap = today - prior
    if (!Number.isSafeInteger(prior) || gap < 0) band = 'unknown'
    else if (gap === 0) band = 'same_day'
    else if (gap <= 7) band = 'week'
    else if (gap <= 30) band = 'month'
    else band = 'later'
  }
  try {
    storage.setItem(REPORT_DAY_KEY, String(today))
  } catch {}
  return band
}

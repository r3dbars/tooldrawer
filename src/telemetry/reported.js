// One failure is one error event, even when several catch blocks see it. Whoever
// reports an error marks it, and everyone after that looks for the mark first.
// The symbol is global because a chat panel loads some tools from files that
// were built apart, each with its own copy of this module.
const REPORTED = Symbol.for("td.reported");

export const wasReported = error => !!error?.[REPORTED];

// Returns the error, so `throw markReported(error)` works. A string cannot carry the mark.
export function markReported(error) {
  try { if (!wasReported(error)) Object.defineProperty(error, REPORTED, { value: true }); } catch {}
  return error;
}

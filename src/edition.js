// Public directory builds use the same list at the protocol and UI boundaries.
// Selection depends on the endpoint, never on a client-supplied User-Agent.
// YouTube Transcript stays out: it fetches captions from YouTube, and
// Anthropic's directory policy (§3F) requires us to own or control every
// endpoint the software connects to.
// See docs/connector-submission.md#claude before adding an id.
export const directoryIds = [
  "transcribe", "extract", "spreadsheet", "redact", "compare", "client-check",
  "fit-thread", "cluster", "clean-contacts", "missing-receipts", "find-source",
  "private-copy", "support-ticket", "compare-estimates", "feedback", "fill-forms",
];
export const directoryBuild = typeof __DIRECTORY_BUILD__ !== "undefined" && __DIRECTORY_BUILD__;
export const inEdition = id => !directoryBuild || directoryIds.includes(id);

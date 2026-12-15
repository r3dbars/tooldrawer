// Public directory builds use the same list at the protocol and UI boundaries.
// Selection depends on the endpoint, never on a client-supplied User-Agent.
export const directoryIds = [
  "transcribe", "youtube", "extract", "spreadsheet", "redact", "compare", "client-check",
  "fit-thread", "cluster", "clean-contacts", "missing-receipts", "find-source",
  "private-copy", "support-ticket", "compare-estimates", "feedback", "fill-forms",
];
export const directoryBuild = typeof __DIRECTORY_BUILD__ !== "undefined" && __DIRECTORY_BUILD__;
export const inEdition = id => !directoryBuild || directoryIds.includes(id);

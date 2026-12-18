// Control IDs for the delivery area. Fixed developer labels only, each "delivery.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// Save, Close and Stop waiting in the host save dialog are already recorded by
// td_export (approved, declined, unconfirmed), so only the browser links get IDs.
export default [
  "delivery.large_file_browser",
  "delivery.open_in_browser",
];

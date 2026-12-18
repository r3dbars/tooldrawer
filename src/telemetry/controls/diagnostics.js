// Control IDs for the diagnostics area. Fixed developer labels only, each "diagnostics.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// Emitted through data-td-control on the Diagnostics log buttons (src/ui/diagnostics-view.js).
export default [
  "diagnostics.clear",
  "diagnostics.copy_report",
];

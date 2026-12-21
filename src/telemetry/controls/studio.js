// Control IDs for the studio area. Fixed developer labels only, each "studio.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// The shared file drawer (src/tools/studio.js). Every event carries `tool`.
export default [
  "studio.cancel",
  "studio.pick",
  "studio.replace_accept",
  "studio.replace_keep",
  "studio.retry",
  "studio.sample",
  "studio.start_over",
];

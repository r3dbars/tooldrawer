// Control IDs for the workflow area. Fixed developer labels only, each "workflow.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
export default [
  "workflow.move_up", // reorder a workflow card: index (new position), count
  "workflow.result_edit", // one edit session in a workflow result box: tool, chars, chars_added, chars_removed
  "workflow.review_gate", // "I checked this copy for private details": on
];

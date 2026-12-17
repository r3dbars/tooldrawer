// Control IDs for the host area. Fixed developer labels only, each "host.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
export default [
  // Open a result in another tool in this panel (openLocal handoff).
  "host.handoff_tool",
  // Open a script in Voice from another tool (onOpenInVoice handoff).
  "host.handoff_voice",
  // A tool's "open in browser" link routed through the host's openLink.
  "host.open_link",
  // The drawer's site link routed through the host's openLink (host-input.js).
  "host.open_site",
  // Send a result to the chat as silent model context (updateModelContext).
  "host.send_context",
];

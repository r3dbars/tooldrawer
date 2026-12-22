// Control IDs for the extras area. Fixed developer labels only, each "extras.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
export default [
  "extras.add_advanced",
  "extras.add_app_lmstudio",
  "extras.add_close",
  "extras.add_copy_blocked",
  "extras.add_copy_cli",
  "extras.add_copy_url",
  "extras.add_dismiss",
  "extras.add_host_chatgpt",
  "extras.add_host_claude",
  "extras.add_install",
  "extras.add_open",
  "extras.add_open_chatgpt",
  "extras.add_open_claude",
  // Sound effects toggle; sfx.js setupSound emits it with on.
  "extras.sound",
  "extras.tool_switch",
];

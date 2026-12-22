// Control IDs for the reframe_video area. Fixed developer labels only, each "reframe_video.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// Emitted by src/tools/reframe-video.js when a control has done its job, by button, key, tap or
// drag. They carry no counts, positions or times, and never say who or what is in the picture.
// The scrub bar uses the player area, and a saved video is td_export.
export default [
  "reframe_video.cancel",
  "reframe_video.jump_cut",
  "reframe_video.layout",
  "reframe_video.nudge",
  "reframe_video.pause",
  "reframe_video.pick_face",
  "reframe_video.play",
  "reframe_video.redo",
  "reframe_video.reset",
  "reframe_video.sample",
  "reframe_video.save",
  "reframe_video.scope",
  "reframe_video.show_framing",
  "reframe_video.speed",
  "reframe_video.undo",
];

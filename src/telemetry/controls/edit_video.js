// Control IDs for the edit_video area. Fixed developer labels only, each "edit_video.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// Emitted by src/tools/edit-video.js once an edit has happened, by button, key or tap. `count` is
// how many words and pauses changed, never which. Playback uses the player area, picking a file
// and Cancel the studio area, and a saved video is td_export.
export default [
  "edit_video.clean_up",
  "edit_video.cut",
  "edit_video.put_back",
  "edit_video.redo",
  "edit_video.remove_fillers",
  "edit_video.seek_word",
  "edit_video.shorten_pauses",
  "edit_video.undo",
];

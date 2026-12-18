// Control IDs for the video area. Fixed developer labels only, each "video.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// YouTube Transcript captions, plus the Caption and Clip results
// (src/tools/sound.js). Caption and Clip also reuse the shared studio IDs for
// SRT, VTT and WAV saves, cue edits, clip search, picks and typed points.
export default [
  "video.caption_jump", // transcript timestamp link (index, position_s)
  "video.caption_more", // Show more captions (data-td-control)
  "video.caption_save_txt", // Caption: Save TXT (count)
  "video.caption_search", // one search session: chars, chars_added, chars_removed, count
  "video.clip_play", // Clip: Play clip (position_s)
  "video.clip_set_end", // Clip: Set end from the playhead (position_s)
  "video.clip_set_start", // Clip: Set start from the playhead (position_s)
  "video.cue_seek", // Caption: tap a cue time to listen (index, position_s)
  "video.render", // Caption: Create video (count)
  "video.save_video", // Caption: save the rendered MP4 or WebM
];

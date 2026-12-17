// Control IDs for the video area. Fixed developer labels only, each "video.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
export default [
  "video.caption_jump", // transcript timestamp link (index, position_s)
  "video.caption_more", // Show more captions (data-td-control)
  "video.caption_search", // one search session: chars, chars_added, chars_removed, count
];

// Control IDs for the transcribe area. Fixed developer labels only, each "transcribe.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
//
// Speech to Text and the YouTube transcript panel (tool "transcribe" or
// "youtube"). Capture, replay, copy, TXT and send-to-chat already have
// audio_control, action_taken, export and run events, so they are not here.
export default [
  // Edit text session closed with Cancel edit or Escape. Sizes only.
  "transcribe.edit_cancel",
  // Edit text session saved with Save edits or Cmd/Ctrl+Enter. Sizes only.
  "transcribe.edit_save",
  // Next-step buttons under the transcript (data-td-control).
  "transcribe.open_cluster",
  "transcribe.open_redact",
  "transcribe.open_voice",
];

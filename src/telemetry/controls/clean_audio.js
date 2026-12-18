// Control IDs for the clean_audio area. Fixed developer labels only, each "clean_audio.<name>".
// Owned by one instrumentation slice. Keep sorted. Max 63 chars, [a-z0-9_.].
// Empty on purpose: every Clean Audio press (pick file, start over, play, pause, seek, compare,
// shorten, undo, more options, save and transcribe each version) already sends `audio_control`
// for tool "clean-audio" (src/tools/sound.js, src/tools/studio.js). The scrub gesture details
// come from the shared player controls. Add a label here only for a press with no such event.
export default [];

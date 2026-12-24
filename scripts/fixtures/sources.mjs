// Cleared synthetic and public media already committed in this repository.
// Reused deterministically across fixture domains without any new TTS/audio
// generation or network downloads.
export const CLEARED_SOURCES = Object.freeze({
  "daisy-png": {
    repoPath: "public/examples/daisy.png",
    kind: "image",
    note: "Shipped ToolDrawer cutout showcase image",
  },
  "podcast-webp": {
    repoPath: "public/examples/podcast.webp",
    kind: "image",
    note: "Shipped ToolDrawer studio/podcast still image",
  },
  "podcast-mp3": {
    repoPath: "public/examples/podcast.mp3",
    kind: "audio",
    transcript: "We started this podcast in a closet. Now we have a studio.",
    note: "Shipped ToolDrawer synthetic podcast clip",
  },
  "street-m4a": {
    repoPath: "public/examples/street.m4a",
    kind: "audio",
    note: "Shipped ToolDrawer noisy street recording sample",
  },
  "af_heart-radio": {
    repoPath: "public/examples/speech/v1/af_heart-radio.mp3",
    kind: "audio",
    voice: "af_heart",
    transcript: "A tiny radio sat on the windowsill. Every morning at seven, it played the sound of the sea.",
    note: "Shipped Kokoro af_heart radio sample",
  },
  "af_heart-draft": {
    repoPath: "public/examples/speech/v1/af_heart-draft.mp3",
    kind: "audio",
    voice: "af_heart",
    transcript: "Quick update before Friday. The launch is still on track, but I need two more days for testing. Can we move the review to Tuesday? Hearing a draft out loud makes the clumsy parts easy to spot.",
    note: "Shipped Kokoro af_heart draft sample",
  },
  "am_michael-draft": {
    repoPath: "public/examples/speech/v1/am_michael-draft.mp3",
    kind: "audio",
    voice: "am_michael",
    transcript: "Quick update before Friday. The launch is still on track, but I need two more days for testing. Can we move the review to Tuesday? Hearing a draft out loud makes the clumsy parts easy to spot.",
    note: "Shipped Kokoro am_michael draft sample",
  },
  "bf_emma-story": {
    repoPath: "public/examples/speech/v1/bf_emma-story.mp3",
    kind: "audio",
    voice: "bf_emma",
    transcript: "The lighthouse keeper climbed the stairs one last time. Below him, the sea was calm and silver. He lit the lamp, sat down in his old chair, and waited for the boats to come home.",
    note: "Shipped Kokoro bf_emma story sample",
  },
  "bm_george-pitch": {
    repoPath: "public/examples/speech/v1/bm_george-pitch.mp3",
    kind: "audio",
    voice: "bm_george",
    transcript: "ToolDrawer gives you free AI tools that run on your own device. No uploads. No sign-up. No waiting on a server. Open it, pick a tool, and it just works.",
    note: "Shipped Kokoro bm_george pitch sample",
  },
  "camera-clip-mov": {
    repoPath: "tests/fixtures/camera-clip.mov",
    kind: "video",
    note: "Shipped minimal 16x16 H.264/AAC MOV test fixture",
  },
});

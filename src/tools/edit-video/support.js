// Reading, previewing and saving a cut video needs the browser's own codecs.
// Some chat apps and older browsers leave them out. Checked before the file
// picker opens, so nobody waits for a download that cannot end in a video.
const NEEDS = ["VideoDecoder", "VideoEncoder", "AudioDecoder", "AudioEncoder"];
export const canEditVideo = (scope = globalThis) => NEEDS.every((name) => typeof scope[name] === "function");

// Where a finished video waits in the browser's private storage. studio.js looks
// there before it loads the editor.
export const VIDEO_FOLDER = "edited-videos";

// Reframing decodes, draws and encodes the picture in this browser. Sound is left
// out on purpose: a silent video needs no sound codec, and AAC is copied as it is.
// openVideo() settles the real answer for each file.
const NEEDS = ["VideoDecoder", "VideoEncoder", "OffscreenCanvas"];
export const canReframeVideo = (scope = globalThis) => NEEDS.every(name => typeof scope[name] === "function");
export const MAX_REFRAME_MINUTES = 30;

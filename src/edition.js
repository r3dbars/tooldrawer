// Public directory builds use the same list at the protocol and UI boundaries.
// Selection depends on the endpoint, never on a client-supplied User-Agent.
export const directoryIds = [
  "voice", "transcribe", "cutout", "clean-audio", "upscale", "edit-video", "add-captions", "reframe-video",
  "find-moments", "identify-speakers", "remove-music",
];
export const directoryBuild = typeof __DIRECTORY_BUILD__ !== "undefined" && __DIRECTORY_BUILD__;
export const inEdition = id => !directoryBuild || directoryIds.includes(id);

// Hosted /mcp serves the exact same tools as the website and directory build.
export const hostedMcpOmits = [];

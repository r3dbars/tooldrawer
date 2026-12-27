// The address of a library beside the video workers, in /edit-video-runtime/.
// A worker opened by its versioned address asks for its libraries by theirs, so
// the browser keeps them for good. By plain name each one checks back with the
// site, and a second file fails as soon as the connection is gone. The version
// follows the libraries, not the build, so a deploy does not download them again.
// Benchmarks and the local command open their worker by its plain address.
// scripts/edit-video-runtime.mjs sets __VIDEO_LIBRARIES__ in the worker bundles.
export const libraryName = (name, from = import.meta.url) =>
  typeof __VIDEO_LIBRARIES__ !== "undefined" && new URL(from).searchParams.has("v") ? name + "?v=" + __VIDEO_LIBRARIES__ : name;

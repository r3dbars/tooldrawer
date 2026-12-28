// Opens a HEIC for a tool that lives in its own file, such as Find Video Moments.
// That file borrows modules from the page, and a borrowed module loads with the
// page. This one is a few bytes, and the decoder comes only with a HEIC.
export const openHeic = async (file, options) => (await import("./heic-decode.js")).openHeic(file, options);

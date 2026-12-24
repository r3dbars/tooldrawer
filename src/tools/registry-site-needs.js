// Per-tool studio `needs` loader. In Node tests and single-file chat builds
// `studio.js` carries `needs` directly. Split website builds replace this
// module inside the lazy catalog chunk with per-tool dynamic imports.
export const loadNeed = () => Promise.resolve(null);

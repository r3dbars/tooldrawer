// What the browser says about this device and its connection. No imports here:
// the two video workers load this file too.

// A phone or tablet. An iPad calls itself a Mac, but no Mac has a touch screen.
export const handheld = (n = navigator) =>
  /Android|iPhone|iPad|iPod/.test(n.userAgent) || (n.platform === "MacIntel" && n.maxTouchPoints > 1);

// Chrome, or a browser built on it, on a computer: where the video tools are tested.
export const desktopChrome = (n = navigator) => !handheld(n) && /Chrome\//.test(n.userAgent);

// One to spare extra workers and large pictures: also any other touch screen,
// or less than 8 GB of memory. Safari and Firefox do not tell the memory.
export const limitedDevice = (n = navigator) => handheld(n) || n.maxTouchPoints > 1 || n.deviceMemory < 8;

// Data saver, or 3G and slower. Safari and Firefox do not tell.
export const slowConnection = (connection = navigator.connection) =>
  !!connection?.saveData || /^(slow-2g|2g|3g)$/.test(connection?.effectiveType);

// Remove Background Music takes shorter recordings here: a phone, a tablet, a touch screen or a narrow window.
export const shortRecordings = () => handheld() || !!globalThis.matchMedia?.("(pointer: coarse)").matches ||
  (globalThis.innerWidth > 0 && globalThis.innerWidth < 640);

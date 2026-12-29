import { formatTime } from "./clock.js";

// The same clock with tenths, for comparing two lengths: 0:18.9. Rounds down like
// formatTime, so 0:18.2 here always sits beside 0:18 on a player.
export function formatTenths(sec) {
  const tenths = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) * 10 + 1e-5));
  return formatTime(tenths / 10) + "." + tenths % 10;
}

// A whole-second clock makes a brief clip or section look empty. Use the
// same precision for both ends so the clock stays still during playback.
export function formatClipTime(sec, length = sec) {
  if (!(length > 0 && length < 1)) return formatTime(sec);
  const ticks = Math.max(0, Math.round((Number.isFinite(sec) ? sec : 0) * 100));
  return formatTime(ticks / 100) + "." + String(ticks % 100).padStart(2, "0");
}

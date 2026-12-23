// Minutes and seconds for a media clock: 0:07, 1:05, 72:00. Negative or
// missing values read 0:00 so a player never shows NaN before metadata.
export function formatTime(sec) {
  sec = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) + 1e-6));
  return Math.floor(sec / 60) + ":" + String(sec % 60).padStart(2, "0");
}

// The same clock with tenths, for comparing two lengths: 0:18.9. Rounds down like
// formatTime, so 0:18.2 here always sits beside 0:18 on a player.
export function formatTenths(sec) {
  const tenths = Math.max(0, Math.floor((Number.isFinite(sec) ? sec : 0) * 10 + 1e-5));
  return formatTime(tenths / 10) + "." + tenths % 10;
}

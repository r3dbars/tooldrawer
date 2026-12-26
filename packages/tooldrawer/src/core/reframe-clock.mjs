// Picture/sound clock helpers for native Reframe. Pure numbers: no FFmpeg, no models.

export function pictureLead(videoStart, audioStart, formatStart) {
  return Number(videoStart) > Number(audioStart)
    ? Math.max(0, Number(videoStart) - Number(formatStart ?? audioStart)) : 0;
}

export function scoringWindow(first, count) {
  // Seeking straight to a tick discards the picture already on screen.
  // Decode up to a second earlier on the same 25 Hz grid, then trim.
  const lead = Math.min(first, 25), end = lead + count;
  return {
    lead,
    end,
    filter: `fps=25:start_time=0,trim=start_frame=${lead}:end_frame=${end},setpts=PTS-STARTPTS`,
    seekSeconds: (first - lead) / 25,
    durationSeconds: (end + 1) / 25,
  };
}

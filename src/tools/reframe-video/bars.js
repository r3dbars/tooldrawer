// Finds black bars above and below a picture, or at its sides, so the new video is
// cut from the picture alone. A bar is black in every picture of the whole video, on
// two opposite sides, and ends in a straight edge. A dark scene has no such edge, and
// a fade to black changes nothing, so in any doubt this reports nothing.
const BLACK = 24, LIT = 40; // Of 255. A bar never gets brighter than BLACK.
const MARK = 0.15, EDGE = 0.6; // How much of a line a small logo in a bar may light, and how much the picture's first line must.
const LEAST = 0.02, SOFT = 4, CHECK = 25;

export function createBarFinder() {
  let peak, width, height, seen = 0, over = false;
  // The share of a line that was ever brighter than `level`, between `from` and `to`.
  const lit = (across, line, level, from, to) => {
    let n = 0;
    for (let i = from; i < to; i++) if (peak[across ? line * width + i : i * width + line] > level) n++;
    return n / (to - from);
  };
  // How many lines to leave out at the start and the end, or null.
  function pair(across, from, to) {
    const lines = across ? height : width, least = Math.ceil(LEAST * lines);
    const side = at => {
      let bar = 0;
      while (bar < lines / 2 && lit(across, at(bar), BLACK, from, to) <= MARK) bar++;
      if (bar < least) return 0;
      for (let k = bar; k <= bar + SOFT; k++) if (lit(across, at(k), LIT, from, to) >= EDGE) return k + 1; // The edge itself is a blend, and the tiles of a call end a line or two apart.
      return 0;
    };
    const start = side(k => k), end = start && side(k => lines - 1 - k);
    return start && end && start + end < 0.7 * lines ? [start, lines - end] : null;
  }
  // Once an outer line has been lit, there is no bar on that side any more.
  const gone = across => {
    const lines = across ? height : width, k = Math.ceil(LEAST * lines) - 1, length = across ? width : height;
    return [k, lines - 1 - k].some(line => lit(across, line, BLACK, 0, length) > MARK);
  };
  return {
    // Every picture has the same size.
    push(rgba, w, h) {
      if (over) return;
      if (!peak) [peak, width, height] = [new Uint8Array(w * h), w, h];
      for (let i = 0, p = 0; i < peak.length; i++, p += 4) {
        const luma = 77 * rgba[p] + 150 * rgba[p + 1] + 29 * rgba[p + 2] >> 8;
        if (luma > peak[i]) peak[i] = luma;
      }
      if (++seen % CHECK === 1) over = gone(true) && gone(false);
    },
    /** The part of a `video` that is not bars, in its own pixels, or null when it has none. */
    active(video) {
      if (!peak || over) return null;
      let rows = pair(true, 0, width);
      const columns = pair(false, ...rows ?? [0, height]);
      if (columns && !rows) rows = pair(true, ...columns);
      if (!rows && !columns) return null;
      const [left, right] = columns ?? [0, width], [top, bottom] = rows ?? [0, height], sx = video.width / width, sy = video.height / height;
      const x = Math.ceil(left * sx), y = Math.ceil(top * sy);
      return { x, y, w: Math.floor(right * sx) - x, h: Math.floor(bottom * sy) - y };
    },
  };
}

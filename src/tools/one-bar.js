// How much of a first job's bar the whole download takes.
const DOWNLOAD = 0.7;

// For a tool that reports the whole job, one bar covers the download as well and
// never goes back. Returns what puts a step's fraction on it. `rest` is where the
// work starts, after what was downloaded.
export function oneBar() {
  let shown = 0, rest = 0, from, first, last;
  return (part, download) => {
    if (download) {
      // The first bytes, or another file. Its share follows what is still to come.
      // A job that joins a download under way keeps that download's place.
      if (!(part >= last)) {
        from = shown;
        first = shown && part;
        const share = DOWNLOAD * (1 - first);
        rest = from + (1 - from) * share / (share + 1 - DOWNLOAD);
      }
      last = part;
      part = from + (rest - from) * (part - first) / (1 - first || 1);
    } else if (part != null) part = rest + (1 - rest) * part;
    // A step that cannot be measured leaves the bar where it is.
    if (part != null || shown) return shown = Math.max(shown, part ?? 0);
  };
}

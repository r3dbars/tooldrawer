// Finished pieces of a long job, held in memory only. A client that gives up
// after a minute can repeat its call, and the job continues from here instead
// of starting over. The oldest pieces go first once `maxBytes` is reached.
export function finishedPieces(maxBytes) {
  const pieces = new Map();
  let total = 0;
  return {
    get: (key) => pieces.get(key)?.value,
    add(key, value, bytes) {
      const previous = pieces.get(key);
      if (previous) {
        total -= previous.bytes;
        pieces.delete(key);
      }
      pieces.set(key, { value, bytes });
      total += bytes;
      for (const [old, piece] of pieces) {
        if (total <= maxBytes) break;
        pieces.delete(old);
        total -= piece.bytes;
      }
    },
  };
}

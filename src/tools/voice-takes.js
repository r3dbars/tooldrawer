const MAX_TAKES = 6;

// Finished takes, oldest first, for replay and for reuse of single sentences.
// A take that leaves also frees its object URL.
export class TakeCache extends Map {
  store(key, take) {
    const prev = this.get(key);
    if (prev) {
      URL.revokeObjectURL(prev.url);
      this.delete(key);
    }
    let bytes = take.bytes;
    for (const item of this.values()) bytes += item.bytes;
    while (this.size && (this.size >= MAX_TAKES || bytes > 32 * 1024 * 1024)) {
      const oldestKey = this.keys().next().value;
      const old = this.get(oldestKey);
      bytes -= old.bytes;
      URL.revokeObjectURL(old.url);
      this.delete(oldestKey);
    }
    this.set(key, take);
  }

  clear() {
    for (const take of this.values()) URL.revokeObjectURL(take.url);
    super.clear();
  }
}

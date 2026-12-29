// A file of its own, so a tool page only downloads it with a result.

// Letters and numbers of every script, accents and emoji stay. Everything a file system or a chat
// app could refuse becomes a dash. Chrome writes an invisible joiner as "_", so those go too.
const NOT_IN_NAMES = /[^\p{L}\p{N}\p{M}\p{Extended_Pictographic}\p{RI}\p{EMod}_.-]+/gu;
const NAME_EDGES = /^[-.\ufe0e\ufe0f]+|[-.]+$/g;
/** A download name that starts with the source file's own name, such as `mug-cutout.png` for `mug.jpg`. */
export function outputName(source, ending, fallback = ending) {
  let base = String(source || "")
    .replace(/\.[^.]+$/, "")
    .normalize("NFC")
    .replace(/\u200d/g, "")
    .replace(NOT_IN_NAMES, "-")
    .replace(NAME_EDGES, "");
  if (base.length > 60) {
    // Cut between whole characters, so an emoji or an accent is never split.
    const parts = Intl.Segmenter ? Array.from(new Intl.Segmenter().segment(base), part => part.segment) : [...base];
    base = "";
    for (const part of parts) {
      if (base.length + part.length > 60) break;
      base += part;
    }
    base = base.replace(NAME_EDGES, "");
  }
  // Windows keeps these names for devices, also when a dot follows.
  base = base.replace(/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\.)/i, "$1_");
  return base ? base + "-" + ending : fallback;
}

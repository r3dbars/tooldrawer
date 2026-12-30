// A path such as ./add-captions/trim-ums.mp4 names a file, not two jobs.
// Keep the final extension in place so "from" and "to" still have meaning.
const extension = /\.(mp[34]|m4[av]|wav|ogg|flac|aac|opus|aiff?|mov|webm|mkv|avi|wmv|jpe?g|png|webp|gif|heic|heif|avif|tiff?|bmp|svg|pdf|docx?|pptx?|xlsx?|csv|txt|md|srt|vtt|json)$/i;

const wrappers = new Map([
  ['"', '"'], ["'", "'"], ["`", "`"], ["“", "”"], ["‘", "’"], ["«", "»"],
  ["「", "」"], ["『", "』"], ["(", ")"], ["（", "）"], ["[", "]"],
]);

// Decide before masking. A lone recording would otherwise become a search for
// "wav". A whole quoted sentence may still be an instruction ending in a file.
export function isBareFilename(query, catalog) {
  if (!query.includes(".")) return false;
  const text = query.trim().replace(/[.,;:!?…。、，．،؛؟；：！？]+$/, "");
  const quoted = text.length > 1 && wrappers.get(text[0]) === text.at(-1);
  const name = quoted ? text.slice(1, -1).trim() : text;
  const suffix = name.match(extension);
  if (!suffix) return false;
  if (/^(?:[a-z]:)?[\p{L}\p{M}\p{N}_.~+()\[\]\\/-]+$/iu.test(name)) return true;
  if (!quoted) return false;
  // Match display names only. "Transcribe audio.wav" is a request even though
  // transcribe_audio is also a call name.
  const stem = name.slice(0, suffix.index).toLowerCase();
  if (catalog.some(tool => tool.name.toLowerCase() === stem)) return true;
  // A quoted path can have spaces. Keep both files in "./in.wav to out.txt".
  return /^(?:[a-z]:|\.{1,2}|~)?[\\/]/i.test(name) &&
    !name.split(/\s+/).slice(0, -1).some(part => extension.test(part));
}

// Consume URLs intact. Quoted names may contain spaces. Leave punctuation
// outside a bare filename and preserve a sentence quoted as a whole.
const token = /(^|[\s([{"'`=,;→>“])(?:(?:\w+:\/\/|www\.)\S+|(["'`])([^\r\n]+?)\2|“([^”\r\n]+)”|((?:[a-z]:)?[\p{L}\p{M}\p{N}_.~+\\/-]+?))(?=$|[\s)\]}"'`,;:!?→”]|->|\.(?=\s|$))/giu;

// A path cut off by the search limit has no reliable extension. Do not
// interpret directory names as actions or look past the limit to find it.
const partialPath = /(^|\s)(?:["'`“](?!(?:\w+:\/\/|www\.))[^"'`”\r\n]*|(?!www\.)(?:[a-z]:)?[^\s:"'`/\\]*[\\/]\S*)$/i;

export function searchFilenames(query, truncated = false) {
  if (typeof query !== "string") return query;
  if (truncated && !extension.test(query)) query = query.replace(partialPath, "$1file");
  if (!query.includes(".")) return query;
  return query.replace(token, (text, before, _quote, quoted, curly, bare, offset) => {
    const name = quoted || curly || bare;
    if (!bare && name && (/^(?:\w+:\/\/|www\.)/i.test(name) || text.trim() === query.trim())) return text;
    const match = name?.match(extension);
    if (!match?.index) return text;
    // Keep a source shape suffix only when a new shape is requested.
    const target = query.slice(offset + text.length);
    const shape = /^(?:mp4|m4v|mov|webm|mkv|avi|wmv)$/i.test(match[1])
      && /^\s+(?:in)?to\s+(?:\d+[x:]\d+|wide|tall|vertical|horizontal|landscape|portrait)\b/i.test(target)
      && name.slice(0, match.index).match(/(?:^|[-_. ])(\d+x\d+|wide|tall|vertical|horizontal|landscape|portrait)$/i);
    return before + (shape ? shape[1] + " " : "") + match[1];
  });
}

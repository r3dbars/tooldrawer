// A path such as ./add-captions/trim-ums.mp4 names a file, not two jobs.
// Keep the final extension in place so "from" and "to" still have meaning.
const extension = /\.(mp[34]|m4[av]|wav|ogg|flac|aac|opus|aiff?|mov|webm|mkv|avi|wmv|jpe?g|png|webp|gif|heic|heif|avif|tiff?|bmp|svg|pdf|docx?|pptx?|xlsx?|csv|txt|md|srt|vtt|json)$/i;

// Consume URLs intact. Only allow spaces inside a quoted path, so ordinary
// prose before a bare file stays in the request. Leave punctuation outside.
const token = /(^|[\s([{"'`=,;→>“])(?:(?:\w+:\/\/|www\.)\S+|["'`“]((?!www\.)(?:[a-z]:)?[^\s:"'`/\\]*[\\/][^"'`”\r\n]+)["'`”]|((?:[a-z]:)?[\p{L}\p{M}\p{N}_.~+\\/-]+?))(?=$|[\s)\]}"'`,;:!?→”]|->|\.(?=\s|$))/giu;

export function searchFilenames(query) {
  if (typeof query !== "string" || !query.includes(".")) return query;
  return query.replace(token, (text, before, path, bare, offset) => {
    const name = path || bare;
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

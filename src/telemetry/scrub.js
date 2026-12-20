// Error message scrubbing with no imports, so a Worker or card script can use
// it without the rest of the telemetry vocabulary. src/telemetry/vocab.js
// re-exports everything here.

export const MAX_MSG = 160;

// Remove anything a person could have supplied: links, hosts, paths, file
// names, emails, quoted text, long numbers and identifiers. Keep the shape of
// the developer message.
// The result is stable (scrubbing it again returns it unchanged), at most 160
// printable ASCII characters, and never contains a quote, backslash, "@",
// "://" or a run of 8 or more hex digits. The collector re-runs this function
// and drops any err_msg that changes.
function scrubOnce(m) {
  return m
    .replace(/\b(?:blob|data|file|chrome-extension|moz-extension|safari-web-extension|webkit-masked-url):[^\s'"`)>\]]*/gi, "<url>")
    .replace(/(?<![\w.@+-])[a-z][a-z0-9+.-]*:\/\/[^\s'"`)>\]]*/gi, "<url>")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+|@[\w-]+(?:\.[\w-]+)+|[\w.+-]+@[\w-]+/g, "<email>")
    .replace(/[\w.+-]*:\/\/[^\s'"`)>\]]*/g, "<url>")
    .replace(/www\.[\w-]+(?:\.[\w-]+)+[^\s'"`)>\]]*/gi, "<url>")
    // A bare document or media filename, such as one a library echoes back,
    // before a host rule reads it as a domain or its non-ASCII letters become
    // spaces. Model and code files (.onnx, .wasm, .js, .json) keep their
    // names, and a name at the end of a path is left for the path rule below.
    .replace(/(?<![\\/\w.-])[^\s'"`()<>[\]\\/]*\.(?:pdf|docx?|odt|rtf|txt|csv|tsv|xlsx?|ods|pptx?|odp|epub|png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?|svg|psd|mp3|wav|m4a|aac|ogg|oga|opus|flac|aiff?|mp4|m4v|mov|webm|mkv|avi|srt|vtt|zip|eml)(?![\w-])/gi, "<file>")
    // Any dotted host with a port or a path, an IPv4 address and localhost.
    .replace(/(?<![\w@])[\w-]+(?:\.[\w-]+)+(?::\d{1,5}\b(?!:\d)|\/)[^\s'"`)>\]]*/g, "<url>")
    .replace(/\d+(?:\.\d+){3,}(?::\d+)?|localhost\b(?::\d{1,5}\b)?(?:\/[^\s'"`)>\]]*)?/gi, "<url>")
    .replace(/[\w-]+(?:\.[\w-]+)*\.(?:com|org|net|io|app|dev|ai|co|me|us|uk|de|fr|jp|cn|ru|info|biz|edu|gov|xyz|site|online|cloud|tech|page|link|ly|tv|gg|so|sh)\b(?:[:/][^\s'"`)>\]]*)?/gi, "<url>")
    .replace(/"(?:[^"\\]|\\.)*"|(?<!\w)'[^'\n]*'(?!\w)|`[^`]*`|“[^”]*”|‘[^’]*’|«[^»]*»/g, "<q>")
    // Never join two runs by deleting what separated them.
    .replace(/[^\x20-\x7e]+/g, " ")
    .replace(/(?:[A-Za-z]:)?(?:[\\/][\w.@%+~-]+){2,}[\\/]?|\b[A-Za-z]:\\[^\s]*|~\/[^\s]*/g, "<path>")
    // A file a person picked, by its extension. Code and model files stay.
    .replace(/[^\s'"`<>()[\]{},;]*\.(?:pdf|docx?|dotx|xlsx?|csv|tsv|txt|rtf|md|pptx?|odt|ods|odp|epub|eml|vcf|ics|zip|jpe?g|png|gif|webp|heic|heif|avif|bmp|tiff?|svg|psd|dng|mp3|wav|m4a|aac|flac|ogg|oga|opus|aiff?|webm|mp4|mov|m4v|mkv|avi|srt|vtt)\b/gi, "<file>")
    .replace(/[0-9a-f]{8,}|\b[A-Za-z0-9+/_-]{24,}={0,2}/gi, "<id>")
    .replace(/\d{4,}/g, "#")
    .replace(/[\\"@]|:\/\//g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function scrubMessage(message) {
  if (typeof message !== "string" || !message) return undefined;
  let m = message.slice(0, 2000);
  // A replacement can expose a new match (a quote next to a new <path>), so
  // repeat until nothing changes. Each pass only shortens or keeps the text.
  for (let i = 0; i < 8; i++) {
    let next = scrubOnce(m);
    if (next.length > MAX_MSG) next = next.slice(0, MAX_MSG - 1).trimEnd() + "~";
    if (next === m) break;
    m = next;
  }
  return m ? m : undefined;
}

// True when a string is exactly what scrubMessage produces for itself. The
// collector uses this to accept err_msg; anything else is dropped.
export function isScrubbedMessage(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_MSG &&
    /^[\x20-\x21\x23-\x3f\x41-\x5b\x5d-\x7e]+$/.test(value) &&
    value.indexOf("://") === -1 &&
    !/[0-9a-f]{8,}|\d{8,}/i.test(value) &&
    scrubMessage(value) === value
  );
}

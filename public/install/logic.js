// Pure helpers for the install page. No DOM access, so tests can import them.

/** Index of the tab a key moves to, or -1 when the key does nothing. */
export function moveIndex(key, index, count) {
  if (count < 1) return -1;
  switch (key) {
    case "ArrowRight":
    case "ArrowDown":
      return (index + 1) % count;
    case "ArrowLeft":
    case "ArrowUp":
      return (index - 1 + count) % count;
    case "Home":
      return 0;
    case "End":
      return count - 1;
    default:
      return -1;
  }
}

/** The client a location hash names, if it is one of ids. */
export function idFromHash(hash, ids) {
  const id = String(hash || "").replace(/^#/, "");
  return ids.includes(id) ? id : null;
}

/** The text a Copy key should place on the clipboard: the code exactly as shown. */
export function copyText(text) {
  return String(text).replace(/\r\n/g, "\n").replace(/^\n+|\s+$/g, "");
}

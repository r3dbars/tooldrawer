import { control } from "./metrics.js";

export function browseTools(event, value) {
  const query = value.trim().slice(0, 200);
  if (!query || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  // Length only, never the words.
  control("library.browse_tools", { chars: query.length });
  location.assign("/tools");
  event.preventDefault();
}

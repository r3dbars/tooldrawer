// Older home pages used digits. An absent choice leaves the surface default intact.
export function readSound(key = "td-sound") {
  try {
    const value = localStorage.getItem(key);
    if (value === "1" || value === "on") return true;
    if (value === "0" || value === "off") return false;
  } catch { /* Storage may be unavailable in an embedded panel. */ }
}

export function saveSound(on, key = "td-sound") {
  try { localStorage.setItem(key, on ? "on" : "off"); } catch { /* Session only. */ }
}

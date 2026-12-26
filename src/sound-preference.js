// Older home pages used digits. An absent choice leaves the surface default intact.
export function readSound(key = "td-sound", unavailable) {
  try {
    const value = localStorage.getItem(key);
    if (value === "1" || value === "on") return true;
    if (value === "0" || value === "off") return false;
  } catch { return unavailable; }
}

export function saveSound(on, key = "td-sound") {
  try {
    localStorage.setItem(key, on ? "on" : "off");
    return true;
  } catch { return false; }
}

// A restored page must not overwrite a session-only mute with an older saved choice.
export function soundPreference(key = "td-sound") {
  let choice = readSound(key);
  let sessionOnly = false;
  return {
    get value() { return choice; },
    set(on) {
      choice = on;
      sessionOnly = !saveSound(on, key);
    },
    follow(change) {
      const sync = () => {
        const next = readSound(key, choice);
        if (next !== choice) {
          choice = next;
          change(next);
        }
      };
      addEventListener("storage", e => {
        if (e.key !== key && e.key !== null) return;
        sessionOnly = false;
        sync();
      });
      addEventListener("pageshow", e => { if (e.persisted && !sessionOnly) sync(); });
    },
  };
}

import { classifyError } from "../telemetry/vocab.js";

export const CHUNK_RELOAD_KEY = "td-chunk-reload";
export const CHUNK_RELOAD_PARAM = "td_reload";
export const CHUNK_RELOAD_WINDOW_MS = 30_000;

export function isChunkLoadError(err) {
  return classifyError(err) === "module_load_failed";
}

export function buildReloadUrl(href, { addGuard = true, pathname } = {}) {
  const url = new URL(href);
  if (pathname && url.pathname !== pathname) {
    url.pathname = pathname;
    url.hash = "";
  }
  if (addGuard) url.searchParams.set(CHUNK_RELOAD_PARAM, "1");
  else url.searchParams.delete(CHUNK_RELOAD_PARAM);
  return url.href;
}

export function canAutoReload({
  embedded = false,
  href,
  online = true,
  protocol,
  isTop = true,
  storage = null,
  now = Date.now(),
} = {}) {
  if (embedded || !isTop || online === false || !/^https?:$/.test(protocol || "")) return false;
  let url;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (url.searchParams.has(CHUNK_RELOAD_PARAM)) return false;
  if (storage) {
    try {
      const prev = Number(storage.getItem(CHUNK_RELOAD_KEY)) || 0;
      if (prev > 0 && now >= prev && now - prev < CHUNK_RELOAD_WINDOW_MS) return false;
    } catch {
      /* Restricted storage: fall back to the URL query guard alone. */
    }
  }
  return true;
}

export function tryChunkReload(err, { embedded = false, win = globalThis.window, nav = globalThis.navigator, now = Date.now() } = {}) {
  if (!isChunkLoadError(err) || embedded || !win?.location) return false;
  let storage = null;
  try {
    storage = win.sessionStorage ?? null;
  } catch {
    storage = null;
  }
  const href = win.location.href;
  const protocol = win.location.protocol;
  const isTop = win.self === win.top;
  const online = nav ? nav.onLine !== false : true;
  if (!canAutoReload({ embedded, href, online, protocol, isTop, storage, now })) return false;
  if (storage) {
    try {
      storage.setItem(CHUNK_RELOAD_KEY, String(now));
    } catch {
      /* Restricted storage: query guard still prevents reload loops. */
    }
  }
  try {
    win.location.replace(buildReloadUrl(href, { addGuard: true }));
    return true;
  } catch {
    return false;
  }
}

export function clearChunkReloadGuard({ embedded = false, win = globalThis.window } = {}) {
  if (embedded || !win?.location) return;
  let url;
  try {
    url = new URL(win.location.href);
  } catch {
    return;
  }
  if (!url.searchParams.has(CHUNK_RELOAD_PARAM)) return;
  url.searchParams.delete(CHUNK_RELOAD_PARAM);
  try {
    win.history?.replaceState?.(win.history.state, "", url.pathname + url.search + url.hash);
  } catch {
    /* Restricted host. */
  }
  try {
    win.sessionStorage?.removeItem(CHUNK_RELOAD_KEY);
  } catch {
    /* Restricted storage. */
  }
}

export function manualChunkReload({ pathname, win = globalThis.window } = {}) {
  if (!win?.location) return;
  try {
    win.sessionStorage?.removeItem(CHUNK_RELOAD_KEY);
  } catch {
    /* Restricted storage. */
  }
  try {
    if (/^https?:$/.test(win.location.protocol)) {
      const next = buildReloadUrl(win.location.href, { addGuard: false, pathname });
      if (next !== win.location.href) {
        win.location.replace(next);
        return;
      }
    }
  } catch {
    /* Fall through to reload(). */
  }
  win.location.reload?.();
}

export function renderChunkRecovery(
  container,
  {
    toolLabel = "",
    offline = false,
    embedded = false,
    canReload = true,
    switching = false,
    targetPath,
    onRetry,
    onDismiss,
    prepend = false,
    doc = container?.ownerDocument || globalThis.document,
    win = globalThis.window,
  } = {}
) {
  if (!container || !doc) return null;
  container.querySelectorAll?.(".td-boot-recovery").forEach((el) => el.remove());

  const box = doc.createElement("div");
  box.className = "td-recovery td-boot-recovery";
  box.setAttribute("role", "alert");

  const title = doc.createElement("strong");
  title.textContent = offline
    ? "You\u2019re offline"
    : toolLabel
      ? `Couldn\u2019t load ${toolLabel}`
      : "Couldn\u2019t load this tool";

  const msg = doc.createElement("span");
  msg.textContent = offline
    ? "Check your connection, then reload to try again."
    : switching
      ? `ToolDrawer may have updated. Reload to open ${toolLabel || "this tool"} \u2014 unsaved work in this tab will be cleared.`
      : embedded && !canReload
        ? "This tool couldn\u2019t finish loading. Try again, or reopen the panel."
        : "ToolDrawer may have updated, or the connection was interrupted. Reload to try again.";

  const action = doc.createElement("button");
  action.type = "button";
  action.className = "hw-btn primary";
  if (onRetry && (!canReload || (embedded && !switching))) {
    action.textContent = "Try again";
    action.addEventListener("click", () => onRetry());
  } else {
    action.textContent = "Reload";
    action.addEventListener("click", () => manualChunkReload({ pathname: targetPath, win }));
  }

  box.append(title, msg, action);

  if (switching && onDismiss) {
    const stay = doc.createElement("button");
    stay.type = "button";
    stay.className = "ghost";
    stay.textContent = "Stay here";
    stay.addEventListener("click", () => onDismiss());
    box.append(stay);
  }

  if (prepend && container.prepend) container.prepend(box);
  else container.append(box);
  return box;
}

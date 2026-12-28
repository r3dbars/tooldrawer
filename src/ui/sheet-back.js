// On a touch screen, Back closes the open sheet instead of leaving the page.
// Opening a sheet adds one history step. Closing it takes the step away again.
let current = null;
let leaving = false;
let listening = false;

const touch = () => !!window.matchMedia?.("(hover: none) and (pointer: coarse)").matches;
const onStep = () => !!history.state?.tdSheet;

function step() {
  // Going back must not reopen a sheet that its own link opened.
  const { pathname, search, hash } = location;
  if (/^#(?:drawer|add(?:-claude|-chatgpt)?)$/.test(hash)) history.replaceState(history.state, "", pathname + search);
  history.pushState({ tdSheet: true }, "", pathname + search + hash);
}

function popped(event) {
  if (leaving) {
    // Our own Back after a tap on Close. A sheet opened meanwhile still needs a step.
    leaving = false;
    event.stopImmediatePropagation();
    if (current) step();
    return;
  }
  if (!current) return;
  const { close, stepped } = current;
  current = null;
  if (stepped) event.stopImmediatePropagation();
  close();
}

/** Call when a sheet opens. Returns the function to call when it has closed, however that happened. */
export function sheetOpened(close) {
  if (!touch() || !/^https?:$/.test(location.protocol)) return () => {};
  if (!listening) {
    listening = true;
    window.addEventListener("popstate", popped, true);
  }
  const mine = current = { close, stepped: true };
  try {
    if (!leaving && !onStep()) step();
  } catch {
    current = null; // A restricted page keeps the browser's own Back.
  }
  return ({ keepStep = false } = {}) => {
    if (current !== mine) return;
    current = null;
    // One sheet can open another in the same tap, or a tool can take the step over.
    if (!keepStep) setTimeout(dropStep);
  };
}

/** Removes a step that no sheet uses. */
export function dropStep() {
  if (current || leaving || !listening || !onStep()) return;
  leaving = true;
  history.back();
}

/** A new address can replace the sheet's step, so Back returns straight to the tool before it. */
export function takeStep() {
  if (!listening || leaving || !onStep()) return false;
  if (current) current.stepped = false;
  return true;
}

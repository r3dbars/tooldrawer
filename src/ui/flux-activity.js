import { el } from "../tools/controls.js";

// A fixed ornament. Only the worker can bring the ridges into focus.
const landscape = [
  "                      +++",
  "                     +++++",
  "         #           +++++",
  "        ##.           +++",
  "       ###..     .",
  "      ####...   ...",
  "  .  ####.#... ..#..       .",
  " ...####.#.#....###..    ...#",
  "...####.#.#.#..#####..  ..###.",
  "..####.#.#.#####.####....#####.",
  ".####.#.#######.#.####..#######.",
  "################################",
  "  ...       .....    +++++   ..",
  "      ....        ..  +++",
  "   ..         ..       +    ..",
];

// Same 8×8 Bayer thresholds as the homepage stage.
const b2 = (x, y) => ((x & 1) / 2 + (y & 1) * .75) % 1;
const bayer = (x, y) => b2(x, y) + b2(x >> 1, y >> 1) / 4 + b2(x >> 2, y >> 2) / 16;

// Split a ridge into the quarters in which a dither would fill it.
function pixels(mark, name, parts = 1) {
  const dots = Array.from({ length: parts }, () => []);
  landscape.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === mark) dots[Math.floor(bayer(x, y) * parts)].push(`${3 * x}px ${3 * y}px`);
    }
  });
  return dots.map(part => {
    const layer = el("span", name);
    layer.style.boxShadow = part.join(",");
    return layer;
  });
}

// Paint only two small repeating tiles, so no canvas or animation loop
// competes with inference.
function dither(level) {
  const cells = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    if (bayer(x, y) < level) cells.push(`M${x} ${y}h1v1h-1z`);
  }
  return `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8' shape-rendering='crispEdges'%3E%3Cpath fill='%233f55ff' d='${cells.join("")}'/%3E%3C/svg%3E")`;
}

const passMs = 4000;
const styles = `
.flux-activity {
  position:relative; overflow:hidden; height:57px; flex:none; min-width:0;
  color:var(--blue,#3f55ff); pointer-events:none;
}
.flux-activity[hidden] { display:none }
.flux-activity::before, .flux-activity::after {
  content:""; position:absolute; inset:0;
  background:${dither(.14)} center / 24px 24px;
  mask-image:linear-gradient(90deg,transparent,#000 35% 65%,transparent);
  opacity:.32;
}
.flux-activity::after {
  background-image:${dither(.33)};
  mask-image:linear-gradient(105deg,transparent 38%,black 50%,transparent 62%);
  opacity:0;
}
.flux-activity > span {
  position:absolute; top:6px; left:calc(50% - 48px); width:3px; height:3px;
  opacity:.12;
}
.flux-activity .far { color:light-dark(#1b22c4,#a9b9ff) }
.flux-activity .sun { color:var(--hot,#ff5428); opacity:.85 }
.flux-activity .far[data-lit="done"] { opacity:.45 }
.flux-activity .near[data-lit="now"] { opacity:.45 }
.flux-activity .near[data-lit="done"] { opacity:.93 }
.flux-activity[data-stage="finishing"] .near,
.flux-activity[data-stage="finishing"] .sun { opacity:1 }
.flux-activity[data-quiet="true"] { opacity:.48 }
@media (prefers-reduced-motion:no-preference) {
  .flux-activity:not([data-quiet="true"]):not([data-rest]) > span { transition:opacity .42s steps(8) }
  .flux-activity:not([hidden]):not([data-quiet="true"]):not([data-rest])::after {
    animation:flux-drift ${passMs}ms steps(112) infinite, flux-glow ${passMs}ms steps(12) infinite;
  }
}
/* Whole 3px cells, so the moving dots stay on the grid of the still ones. */
@keyframes flux-drift {
  0% { transform:translateX(-168px) }
  100% { transform:translateX(168px) }
}
@keyframes flux-glow {
  35%,65% { opacity:.65 }
}`;

export function fluxActivity() {
  const element = el("div", "flux-activity");
  element.setAttribute("aria-hidden", "true");
  element.hidden = true;
  let far = [], near = [], passTimer;

  function rest() {
    clearTimeout(passTimer);
    element.setAttribute("data-rest", "");
  }

  // Fill completed quarters. Only the drawing steps also mark the current one.
  function reveal(layers, done, now = -1) {
    layers.forEach((layer, i) => {
      if (i < done) layer.setAttribute("data-lit", "done");
      else if (i === now) layer.setAttribute("data-lit", "now");
      else layer.removeAttribute("data-lit");
    });
  }

  function stop() {
    element.hidden = true;
    element.replaceChildren();
    far = near = [];
    clearTimeout(passTimer);
    element.removeAttribute("data-stage");
    element.removeAttribute("data-rest");
    delete element.dataset?.quiet;
  }

  function start() {
    stop();
    far = pixels(".", "far", 4);
    near = pixels("#", "near", 4);
    // Keep the same footprint even for portrait and wide output.
    element.append(el("style", "", styles), ...far, ...near, ...pixels("+", "sun"));
    element.setAttribute("data-rest", "");
    element.hidden = false;
  }

  function update(data) {
    if (element.hidden) return;
    const status = data.status || "";
    if (!status && data.activity !== true) return;
    delete element.dataset?.quiet;
    // Counts come from the engine: "9/27" is finished, "Step 2 of 4" has begun.
    const [, count, total] = /(\d+)(?:\/| of )(\d+)/.exec(status) || [];
    if (status.includes("Reading your")) {
      element.setAttribute("data-stage", "reading");
      reveal(near, 0);
      if (total > 0) reveal(far, Math.floor(4 * count / total));
      else if (status.includes("Reading your description")) reveal(far, 0);
    } else if (status.startsWith("Preparing image")) {
      element.setAttribute("data-stage", "reading");
      reveal(far, 4);
      reveal(near, 0);
    } else if (status.startsWith("Drawing")) {
      element.setAttribute("data-stage", "drawing");
      reveal(far, 4);
      if (total > 0) {
        const done = Math.floor(4 * (count - 1) / total);
        reveal(near, done, done);
      }
    } else if (status.startsWith("Finishing image")) {
      element.setAttribute("data-stage", "finishing");
      reveal(far, 4);
      reveal(near, 4);
    } else if (status) {
      // The same worker can return to model checks after a memory retry.
      rest();
      element.removeAttribute("data-stage");
      reveal(far, 0);
      reveal(near, 0);
      return;
    }
    // Keep the same sweep while reports arrive. Expire it after one pass
    // of silence even when reduced motion suppresses CSS animation events.
    element.removeAttribute("data-rest");
    clearTimeout(passTimer);
    passTimer = setTimeout(rest, passMs);
  }

  return { element, start, update, stop };
}

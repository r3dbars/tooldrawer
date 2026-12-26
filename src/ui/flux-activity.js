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

function pixels(mark, name) {
  const layer = el("span", name);
  const dots = [];
  landscape.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === mark) dots.push(`${3 * x}px ${3 * y}px`);
    }
  });
  layer.style.boxShadow = dots.join(",");
  return layer;
}

// Same 8×8 Bayer thresholds as the homepage stage. Paint only two small
// repeating tiles, so no canvas or animation loop competes with inference.
function dither(level) {
  const b2 = (x, y) => ((x & 1) / 2 + (y & 1) * .75) % 1;
  const cells = [];
  for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
    const threshold = b2(x, y) + b2(x >> 1, y >> 1) / 4 + b2(x >> 2, y >> 2) / 16;
    if (threshold < level) cells.push(`M${x} ${y}h1v1h-1z`);
  }
  return `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 8 8' shape-rendering='crispEdges'%3E%3Cpath fill='%233f55ff' d='${cells.join("")}'/%3E%3C/svg%3E")`;
}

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
.flux-activity[data-stage="reading"] .far,
.flux-activity[data-stage="drawing"] .far,
.flux-activity[data-stage="finishing"] .far { opacity:.45 }
.flux-activity[data-stage="drawing"] .near { opacity:.93 }
.flux-activity[data-stage="finishing"] .near,
.flux-activity[data-stage="finishing"] .sun { opacity:1 }
.flux-activity[data-quiet="true"] { opacity:.48 }
@media (prefers-reduced-motion:no-preference) {
  .flux-activity:not([data-quiet="true"]) > span { transition:opacity .42s steps(8) }
  .flux-activity:not([hidden]):not([data-quiet="true"])::after {
    animation:flux-drift 4s steps(96) infinite;
  }
}
@keyframes flux-drift {
  0% { transform:translateX(-48%) }
  35%,65% { opacity:.65 }
  100% { transform:translateX(48%) }
}`;

export function fluxActivity() {
  const element = el("div", "flux-activity");
  element.setAttribute("aria-hidden", "true");
  element.hidden = true;

  function stop() {
    element.hidden = true;
    element.replaceChildren();
    element.removeAttribute("data-stage");
    delete element.dataset?.quiet;
  }

  function start(width, height) {
    stop();
    // Keep the same footprint even for portrait and wide output.
    element.append(el("style", "", styles), pixels(".", "far"), pixels("#", "near"), pixels("+", "sun"));
    element.hidden = false;
  }

  function update(data) {
    if (element.hidden) return;
    if (data.activity === true || data.status) delete element.dataset?.quiet;
    const status = data.status || "";
    if (status.includes("Reading your") || status.startsWith("Preparing image"))
      element.setAttribute("data-stage", "reading");
    else if (status.startsWith("Drawing"))
      element.setAttribute("data-stage", "drawing");
    else if (status.startsWith("Finishing image"))
      element.setAttribute("data-stage", "finishing");
  }

  return { element, start, update, stop };
}

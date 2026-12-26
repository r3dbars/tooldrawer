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

const styles = `
.flux-activity {
  position:relative; overflow:hidden; height:57px; flex:none; min-width:0;
  color:light-dark(#2259bd,#81afff); pointer-events:none;
}
.flux-activity[hidden] { display:none }
.flux-activity::before, .flux-activity::after {
  content:""; position:absolute; inset:0;
  background:radial-gradient(circle,currentColor 1px,transparent 1.25px) center / 6px 6px;
  mask-image:linear-gradient(90deg,transparent,#000 35% 65%,transparent);
  opacity:.16;
}
.flux-activity::after {
  mask-image:linear-gradient(105deg,transparent 38%,black 50%,transparent 62%);
  opacity:0;
}
.flux-activity > span {
  position:absolute; top:6px; left:calc(50% - 48px); width:3px; height:3px;
  opacity:.12;
}
.flux-activity .sun { color:var(--gold,light-dark(#b57b00,#f5cc58)); opacity:.65 }
.flux-activity[data-stage="reading"] .far,
.flux-activity[data-stage="drawing"] .far,
.flux-activity[data-stage="finishing"] .far { opacity:.45 }
.flux-activity[data-stage="drawing"] .near { opacity:.75 }
.flux-activity[data-stage="finishing"] .near,
.flux-activity[data-stage="finishing"] .sun { opacity:1 }
.flux-activity[data-quiet="true"] { opacity:.48 }
@media (prefers-reduced-motion:no-preference) {
  .flux-activity:not([data-quiet="true"]) > span { transition:opacity .7s ease }
  .flux-activity:not([hidden]):not([data-quiet="true"])::after {
    animation:flux-drift 4s ease-in-out infinite;
  }
}
@keyframes flux-drift {
  0% { transform:translateX(-48%) }
  35%,65% { opacity:.48 }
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

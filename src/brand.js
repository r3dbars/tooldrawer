// A square T at every size. In the wordmark its stem matches the weight of
// the lowercase l. As it docks, the compact version gains a little visual weight.
export const wordWidth = 1336;
export const initialX = 84;
export const tileSize = 218;
export function drawerPose(compact = 0) {
  const half = 82 - 11 * compact;
  const edge = half - 2;
  return {
    top: -half + 3 * compact,
    path: `M-${edge} 0H${edge}Q${half} 0 ${half} 2V37Q${half} 39 ${edge} 39H23V${2*half}H-23V39H-${edge}Q-${half} 39 -${half} 37V2Q-${half} 0 -${edge} 0Z`,
    stroke: 2 + 2 * compact,
  };
}
export const handlePath = "M-18 15H18a5 5 0 0 1 0 10H-18a5 5 0 0 1 0-10Z";
export const orange = "#ff5428";
export const cream = "#fffaf0";
export const purple = "#5421e2";

// Inter 890 outlines with individual spacing around the T and curved letters.
// See public/fonts/Inter-OFL.txt. Separate paths let the intro reveal one letter at a time.
const letters = [
  "M202 167q-21 0-36.5-8T142 136.5t-8-33.5 8-33.5T165.5 47t36.5-8q22 0 37 8t23 22.5 8 33.5-8 33.5-23 22.5-37 8m0-33q7 0 11.5-4t6.5-11 2-16q0-10-2-17t-6.5-10.5T202 72q-6 0-10.5 3.5t-7 10.5-2.5 17q0 9 2.5 16t7 11 10.5 4",
  "M347 167q-22 0-37-8t-23-22.5-8-33.5 8-33.5T310 47t37-8q21 0 36 8t23 22.5 8 33.5-8 33.5-23 22.5-36 8m0-33q6 0 10.5-4t7-11 2.5-16q0-10-2.5-17t-7-10.5T347 72q-7 0-11.5 3.5t-7 10.5-2.5 17q0 9 2.5 16t7 11 11.5 4",
  "M472 0v164h-46V0Z",
  "M553 164h-48v-37h46q13 0 22.5-4t14.5-14 5-27-5-27-14.5-14-23.5-4h-46V0h48q27 0 47 10t30.5 28.5T640 82q0 26-10.5 44.5t-30 28T553 164M533 0v164h-47V0Z",
  "M652 164V41h46v24h1q4-14 11.5-20t18.5-6q3 0 6 .5t6 1.5v38q-4-2-9-2.5t-8-.5q-7 0-13 3t-9 8.5-3 12.5v64Z",
  "M789 166q-13 0-22.5-4t-15-11.5T746 130q0-10 3.5-17t10.5-11.5 15.5-7T794 91q12-1 18.5-2t9.5-3 3-6q0-3-2-5.5t-5-3.5-8-1-8.5 1-6 3.5T792 81l-42-4q2-11 9-19t20-13.5 32-5.5q13 0 24.5 3.5t19.5 9T867.5 64t4.5 16v84h-44v-17h-1q-4 7-9.5 11t-12.5 6-16 2m15-27q6 0 10.5-2.5t7.5-6.5 3-9v-11q-1 1-3.5 1.5l-5 1-5 1q-2.5.5-5.5 1.5-5 1-8.5 2.5t-5.5 4-2 6.5q0 3 2 5.5t5 4 7 1.5",
  "M919 164 881 41h49l8 39q3 13 6 28t5 32h-4q3-17 6.5-32l6.5-28 9-39h40l9 39 6.5 28q3.5 15 6.5 32h-4q2-17 5-32t5-28l8-39h50l-39 123h-47l-13-41q-2-6-4-14.5t-3.5-17T983 76h8q-2 7-4 15.5t-3.5 17T980 123l-13 41Z",
  "M1166 167q-21 0-36.5-8t-23.5-22-8-34q0-19 8-33.5t23-22.5 35-8q15 0 27 4.5t21 13 13.5 20 4.5 26.5v10h-118V89h96l-22 5q0-8-2.5-13t-7-8-11.5-3-11.5 3-7 8-2.5 13v17q0 9 2.5 14t8 8 12.5 3q4 0 8-1.5t7-4 5-5.5l41 6q-3 11-11.5 19t-21.5 12.5-29 4.5",
  "M1240 164V41h46v24h1q4-14 12-20t18-6q3 0 6 .5t6 1.5v38q-3-2-8.5-2.5t-8.5-.5q-7 0-12.5 3t-9 8.5-3.5 12.5v64Z",
];
function letterT(pose) {
  return `<path d="${pose.path}"/><path class="td-handle" fill="${orange}" stroke="${orange}" stroke-width="${pose.stroke}" d="${handlePath}"/>`;
}
const tile = drawerPose(1);
const smallT = `<g transform="translate(${tileSize/2} ${tileSize/2 + tile.top})">${letterT(tile)}</g>`;
const svg = 'xmlns="http://www.w3.org/2000/svg" aria-hidden="true"';
export const wordmarkSvg = `<svg ${svg} class="td-wordmark" viewBox="0 -2 ${wordWidth} 170" fill="currentColor"><g class="initial" transform="translate(${initialX} 0)">${letterT(drawerPose())}</g><g class="spelling">${letters.map(d => `<path d="${d}"/>`).join("")}</g></svg>`;
// Small, dark wordmark for the shared standalone stylesheet.
export const toolWordmark = wordmarkSvg.replace("currentColor", "#201934").replace('stroke-width="2"', 'stroke-width="8"');
export const markSvg = `<svg ${svg} class="drawer-t" viewBox="0 0 ${tileSize} ${tileSize}" fill="${cream}">${smallT}</svg>`;
export const iconSvg = `<svg ${svg} width="32" height="32" viewBox="0 0 ${tileSize} ${tileSize}" fill="${cream}"><rect width="${tileSize}" height="${tileSize}" rx="51" fill="${purple}"/>${smallT}</svg>`;

// Keep all page shells on the same revision when the exported artwork changes.
export const iconLinks = '<link rel="icon" type="image/png" sizes="96x96" href="/favicon.png?v=3"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=3">';
export const shareImage = "/art/minimal/share.png?v=3";

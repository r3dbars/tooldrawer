// A square T at every size. In the wordmark its stem matches the weight of
// the lowercase l. As it docks, the compact version gains a little visual weight.
export const wordWidth = 1336;
export const initialX = 84;
export const tileSize = 218;
// The catalog tiles share a finish. The animated drawer uses distinct colors for each tool.
export const tilePurple = ["#936aff", "#6435f6", "#4918ce"];
export const tileCream = ["#fffefa", "#fff9ef", "#f3e8dc"];
export const tileOrange = ["#ff9355", "#ff6028", "#f13c09"];
// Outer corners match the cut terminals in the letter outlines below.
// Give the standalone icon a little more rounding so it reads at small sizes.
export const wordRadius = 7;
export function drawerPose(compact = 0) {
  const half = 82 - 11 * compact;
  const r = wordRadius + 3 * compact;
  const edge = half - r;
  const base = 2 * half;
  return {
    top: -half + 3 * compact,
    path: `M-${edge} 0H${edge}Q${half} 0 ${half} ${r}V${39-r}Q${half} 39 ${edge} 39H23V${base-r}Q23 ${base} ${23-r} ${base}H${r-23}Q-23 ${base} -23 ${base-r}V39H-${edge}Q-${half} 39 -${half} ${39-r}V${r}Q-${half} 0 -${edge} 0Z`,
    stroke: 2 + 2 * compact,
  };
}
export const handlePath = "M-18 15H18a5 5 0 0 1 0 10H-18a5 5 0 0 1 0-10Z";
export const orange = "#ff5428";
export const cream = "#fffaf0";
export const purple = "#5421e2";

// Inter 890 with custom terminals. Keep inside joins sharp and soften the
// diagonal cuts on the w and the curved tips on the a, e and both r’s by eye.
const lowerR = x => `M${x} 157V48q0-7 7-7h32q7 0 7 7v17h1q4-14 11.5-20t18.5-6q4 0 7 .6q5 1 5 7v25q0 7-7 5.5q-5-1.1-10-1.1q-7 0-13 3t-9 8.5-3 12.5v57q0 7-7 7h-33q-7 0-7-7Z`;
// See public/fonts/Inter-OFL.txt. Separate paths let the intro reveal one letter at a time.
const letters = [
  "M202 167q-21 0-36.5-8T142 136.5t-8-33.5 8-33.5T165.5 47t36.5-8q22 0 37 8t23 22.5 8 33.5-8 33.5-23 22.5-37 8m0-33q7 0 11.5-4t6.5-11 2-16q0-10-2-17t-6.5-10.5T202 72q-6 0-10.5 3.5t-7 10.5-2.5 17q0 9 2.5 16t7 11 10.5 4",
  "M347 167q-22 0-37-8t-23-22.5-8-33.5 8-33.5T310 47t37-8q21 0 36 8t23 22.5 8 33.5-8 33.5-23 22.5-36 8m0-33q6 0 10.5-4t7-11 2.5-16q0-10-2.5-17t-7-10.5T347 72q-7 0-11.5 3.5t-7 10.5-2.5 17q0 9 2.5 16t7 11 11.5 4",
  "M433 0H465Q472 0 472 7V157Q472 164 465 164H433Q426 164 426 157V7Q426 0 433 0Z",
  "M493 0H553Q580 0 600 10T630.5 38.5T641 82Q641 108 630.5 126.5T600 154T553 164H493Q486 164 486 157V7Q486 0 493 0ZM533 37V127H551Q564 127 573.5 123T588 109T593 82Q593 65 588 55T573.5 41T550 37Z",
  lowerR(652),
  "M789 166q-13 0-22.5-4t-15-11.5T746 130q0-10 3.5-17t10.5-11.5 15.5-7T794 91q12-1 18.5-2t9.5-3 3-6q0-3-2-5.5t-5-3.5-8-1q-12 0-16 7q-2 4-7 3.5L757 78Q749 77 752 70C759 51 779 39 811 39q13 0 24.5 3.5t19.5 9T867.5 64t4.5 16V157Q872 164 865 164H835Q828 164 828 157V147H827q-4 7-9.5 11t-12.5 6-16 2Zm15-27q6 0 10.5-2.5t7.5-6.5 3-9v-11q-1 1-3.5 1.5l-5 1-5 1q-2.5.5-5.5 1.5-5 1-8.5 2.5t-5.5 4-2 6.5q0 3 2 5.5t5 4 7 1.5Z",
  "M924 164Q918 164 916 158L883 49Q880.5 41 889 41H924Q930 41 931 47L938 80Q943 104 947 128Q952 102 957 80L965 47Q966 41 972 41H1002Q1008 41 1009 47L1017 80Q1022 102 1027 128Q1031 104 1036 80L1043 47Q1044 41 1050 41H1085Q1093.5 41 1091 49L1058 158Q1056 164 1050 164H1013Q1007 164 1005 158L994 123Q990 109 987 93Q984 109 980 123L969 158Q967 164 961 164Z",
  "M1166 167q-21 0-36.5-8t-23.5-22-8-34q0-19 8-33.5t23-22.5 35-8q15 0 27 4.5t21 13 13.5 20 4.5 26.5V106Q1230 113 1223 113H1143Q1144 137 1167 137Q1178 137 1185 129Q1188 125 1193 126L1221 130Q1229 131 1226 138Q1220 152 1204 159.5T1166 167ZM1143 89H1187Q1186 70 1165 70Q1146 70 1143 89Z",
  lowerR(1240),
];
function letterT(pose) {
  return `<path d="${pose.path}"/><path class="td-handle" fill="${orange}" stroke="${orange}" stroke-width="${pose.stroke}" d="${handlePath}"/>`;
}
const tile = drawerPose(1);
const smallT = `<g transform="translate(${tileSize/2} ${tileSize/2 + tile.top})">${letterT(tile)}</g>`;
const svg = 'xmlns="http://www.w3.org/2000/svg" aria-hidden="true"';
export const wordmarkSvg = `<svg ${svg} class="td-wordmark" viewBox="0 -2 ${wordWidth} 170" fill="currentColor"><g class="initial" transform="translate(${initialX} 0)">${letterT(drawerPose())}</g><g class="spelling">${letters.map(d => `<path d="${d}"/>`).join("")}</g></svg>`;
// Small, violet wordmark for the shared standalone stylesheet.
export const toolWordmark = wordmarkSvg.replace("currentColor", purple).replace('stroke-width="2"', 'stroke-width="8"');
export const markSvg = `<svg ${svg} class="drawer-t" viewBox="0 0 ${tileSize} ${tileSize}" fill="${cream}">${smallT}</svg>`;
export const iconBackground = "#17171a";
export const iconSvg = `<svg ${svg} width="32" height="32" viewBox="0 0 ${tileSize} ${tileSize}" fill="#ececee"><rect width="${tileSize}" height="${tileSize}" rx="51" fill="${iconBackground}"/>${smallT.replaceAll(orange, "#f3c443")}</svg>`;
// The tab, home screen and plugin use the same dark mark as the app.
export const appIconSvg = iconSvg.replace(' aria-hidden="true"', '').replace(' width="32" height="32"', '');
// Subtle inset rim keeps the dark mark legible on dark chat surfaces (theme: "dark").
export const appIconDarkSvg = appIconSvg.replace(
  `<rect width="${tileSize}" height="${tileSize}" rx="51" fill="${iconBackground}"/>`,
  `<rect width="${tileSize}" height="${tileSize}" rx="51" fill="${iconBackground}"/><rect x="3" y="3" width="${tileSize - 6}" height="${tileSize - 6}" rx="48" fill="none" stroke="#45454d" stroke-width="6"/>`
);

// Keep all page shells on the same revision when the exported artwork changes.
// Keep the SVG as firstElementChild and the text span as lastElementChild for
// the opening animations (src/ui/atelier/opening.client.js, mark.client.js),
// while exposing full "ToolDrawer" text to crawlers, extractors and assistive tech.
export const siteName = '<span class="atelier-name"><svg aria-hidden="true" viewBox="0 0 32 32" fill="currentColor"><rect x="12" y="5" width="8" height="27" rx="1.4"/><rect width="32" height="8" rx="1.45"/><rect x="10.6" y="2.7" width="10.8" height="2.6" rx="1.3" fill="var(--pull,#f3c443)"/></svg><span><span class="sr-only" style="position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0">T</span>oolDrawer</span></span>';
export const iconLinks = '<link rel="icon" type="image/png" sizes="96x96" href="/favicon.png?v=6"><link rel="icon" type="image/svg+xml" href="/favicon.svg?v=6"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=6">';
import { tagline } from "./tagline.js";
export { tagline };
export const shareImage = "/art/minimal/share.jpg?v=6";
export const shareImageAlt = "ToolDrawer. " + tagline + " An open drawer holds photo, audio and spreadsheet tools.";

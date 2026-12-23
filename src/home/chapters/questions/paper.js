// Everything on the wall that is ordinary HTML: labels, buttons, and what stands up in an open drawer. Each piece goes along with its drawer.
import { back, clamp, smooth } from '../../engine/ease.js';
import { STEP, project } from './pose.js';

// Writes a style, but only when it changed.
export const put = (el, name, value) => {
  const was = el.__was ??= {};
  if (was[name] === value) return;
  was[name] = value;
  el.style.setProperty(name, value);
};

// How much room the words on a label take. The box around them is no help: from two lines on it is as wide as the label.
export const wordsOf = d => {
  const range = document.createRange();
  range.selectNodeContents(d.words);
  const { width, height } = range.getBoundingClientRect(), size = d.label.getBoundingClientRect().width / d.label.offsetWidth; // it is bigger while its drawer is open
  return { w: width / size, h: height / size };
};

// A label hangs on its front. On the shut wall it sits on whole pixels of the screen, so its type is sharp.
const whole = v => Math.round(v * devicePixelRatio) / devicePixelRatio;
export const hangLabel = (S, eye, d, over) => {
  const p = d.pose, { label } = d;
  if (p.z) {
    const { x, y, k } = project(eye, p, p.ly, p.lx);
    put(label, 'transform', `translate(${(x - d.lw / 2).toFixed(2)}px,${(y - d.lh / 2).toFixed(2)}px) scale(${(p.labelSize * k).toFixed(4)})`);
  } else put(label, 'transform', `translate(${whole(d.x + d.lx - d.lw / 2)}px,${whole(d.y - d.ly - d.lh / 2)}px)`);
  put(label, 'z-index', d.k ? '2' : ''); // in front of the ones that are going out

  // Outside the light, and while somebody reads another answer, the paper is gone and the words hang in the dark.
  S.dissolve(d.sheet, d.lit);
  const dark = d.lit < .5;
  put(label, 'background', d.lit < 1 ? 'none' : 'var(--ink)');
  put(label, 'box-shadow', dark ? 'none' : '');
  put(label, 'color', dark ? (over ? 'var(--ink)' : '#9294a2') : '#0a0a0c');

  // Behind an open drawer all of it goes out and presses go through it. Tab still has to find it, so it is only made see-through.
  if (!S.still) S.dissolve(label, Math.max(.05, 1 - d.gone));
  const out = d.gone > .95;
  put(label, 'opacity', out ? '0' : '');
  put(label, 'pointer-events', out ? 'none' : '');
};

// The button of a drawer without a label is as big as its front, so it goes along with it.
export const hangButton = (eye, d) => {
  const p = d.pose;
  if (!p.z) return put(d.front, 'transform', 'none');
  const { x, y, k } = project(eye, p, 0), wide = p.w * k / d.w, high = p.h * k * Math.cos(p.rx) / d.h;
  put(d.front, 'transform', `translate(${(x - d.x).toFixed(1)}px,${(y - d.y).toFixed(1)}px) scale(${wide.toFixed(4)},${high.toFixed(4)})`);
};

// What is inside stands up out of the drawer, from behind the edge of its front. In the dark you only see labels and handles, so a note
// goes when the light goes.
export const raise = (S, eye, d, torch) => {
  put(d.tray, 'visibility', d.up ? 'visible' : 'hidden');
  if (!d.up) return;
  const p = d.pose, { x, y } = project(eye, p, p.h / 2, 0, S.cell * STEP), rise = d.open ? back(d.up, 1.1) : smooth(d.up);
  put(d.tray, 'transform', `translate(${(x - d.to.cardW / 2).toFixed(2)}px,${(y - d.to.cardH + 2).toFixed(2)}px)`);
  put(d.card, 'transform', `translateY(${((1 - rise) * 104).toFixed(2)}%)`);
  if (d.find) S.dissolve(d.find, clamp(torch.on(x, y - d.to.cardH / 2, p.open) * 2.6 - .1));
};

// Takes all of that off an answer again, for a screen that is too low for the wall.
export const takeDown = (S, d) => {
  for (const el of [d.label, d.tray, d.card]) {
    S.dissolve(el, 1);
    el.removeAttribute('style');
    el.__was = null;
  }
};

import { initDrawerPlay } from "./drawer-play.js";

const clamp = value => Math.max(0, Math.min(1, value));

export function initCatalog() {
  const root = document.documentElement;
  const mast = document.querySelector(".mast");
  const nav = mast.querySelector(".nav");
  const links = nav.querySelector(".catalog-links");
  const tour = links.querySelector(".tour");
  const word = nav.querySelector(".home-mark");
  const slot = document.querySelector(".logo-space");
  const welcome = document.querySelector(".welcome");
  const heading = welcome.querySelector("h1");
  const artwork = document.querySelector(".open-drawer");
  const track = document.querySelector(".action-track");
  const button = track.querySelector(".btn");
  const count = document.querySelector("#drawer > h2");
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  let layout, previous, setDrawerProgress;

  function update() {
    if (!layout) return;
    const { start, x, y, width, height, half, title, dock, shift, shrink, buttonHeight } = layout;
    const scroll = Math.min(scrollY, dock);
    if (previous === scroll) return;
    previous = scroll;
    const distance = Math.max(0, scroll - start);
    track.toggleAttribute("data-docked", scroll >= dock);

    // The link itself sticks in CSS. Make space just before it meets the nav.
    const phase = clamp((scroll - dock + half + buttonHeight / 2 + 26) / 32);
    const move = reduced.matches ? Number(phase > 0) : phase * phase * (3 - 2 * phase);
    const hideTour = move >= .625;
    if (hideTour !== tour.inert) {
      if (hideTour && document.activeElement === tour) button.focus({ preventScroll: true });
      tour.inert = hideTour;
    }
    links.style.setProperty("--shift", -shift * move + "px");
    links.style.setProperty("--tour-alpha", 1 - clamp(move * 1.6));

    // Keep the mark on its left edge and let the artwork follow more slowly.
    const remaining = 1 - clamp(distance / (y * 1.46));
    const full = reduced.matches && distance < y - half + height / 2;
    const left = reduced.matches ? Number(full) : remaining ** 2.2;
    const scale = width + (1 - width) * left - shrink * move;
    const dy = reduced.matches ? (full ? y - distance : 0) : y * remaining ** 1.5;
    word.style.clipPath = full ? "inset(" + Math.max(0, half - dy + height / 2) + "px 0 0)" : "none";
    word.style.transform = "translate3d(" + x * left + "px," + dy + "px,0) scale(" + scale + ") translateY(-50%)";
    const gap = title - distance - Math.max(half, dy + height * scale / 2);
    heading.style.opacity = clamp((gap - 3) / 13);
    // Give the drawer enough room to close before it passes under the mast.
    const closing = reduced.matches ? 0 : clamp(distance / layout.closeDistance);
    artwork.style.transform = "translateY(" + closing * layout.drift + "px)";
    setDrawerProgress?.(closing);
  }

  function measure() {
    const active = !root.dataset.arrival || root.hasAttribute("data-at-tools");
    mast.toggleAttribute("data-catalog", active);
    if (!active) {
      layout = null;
      word.style.removeProperty("transform");
      word.style.removeProperty("clip-path");
      heading.style.removeProperty("opacity");
      artwork.style.removeProperty("transform");
      setDrawerProgress?.(0);
      return;
    }
    const box = nav.getBoundingClientRect();
    const origin = slot.getBoundingClientRect();
    const half = box.height / 2;
    const room = links.getBoundingClientRect().left - box.left;
    const width = Math.min(184, box.width * .403, room - 18);
    const shift = button.offsetWidth - tour.offsetWidth;
    const start = welcome.getBoundingClientRect().top + scrollY - box.bottom;
    const closeDistance = welcome.offsetHeight * .42;
    layout = {
      closeDistance,
      drift: Math.max(0, closeDistance - artwork.offsetTop - artwork.offsetHeight * .11),
      start, half, shift, height: origin.height, buttonHeight: button.offsetHeight,
      width: width / origin.width,
      shrink: Math.max(0, width + shift + 13 - room) / origin.width,
      x: origin.left - box.left,
      y: origin.top + scrollY + origin.height / 2 - start - box.top - half,
      title: heading.getBoundingClientRect().top + scrollY - start - box.top - half,
      dock: count.getBoundingClientRect().top + scrollY + count.offsetHeight / 2 - box.top - half,
    };
    word.querySelector("span").style.width = origin.width + "px";
    previous = null;
    update();
  }

  const resize = new ResizeObserver(measure);
  for (const node of [nav, links, slot, button, count, document.querySelector("#story")]) resize.observe(node);
  new MutationObserver(measure).observe(root, { attributeFilter: ["data-arrival", "data-at-tools"] });
  window.addEventListener("scroll", update, { passive: true });
  try {
    setDrawerProgress = initDrawerPlay(artwork, reduced);
  } catch {
    // Keep the wordmark and catalog usable if canvas drawing is unavailable.
  }
  reduced.addEventListener("change", measure);
  measure();
}

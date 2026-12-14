import { initDrawerPlay } from "./drawer-play.js";
import { pageTimeline } from "./scroll-motion.js";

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
  const animations = [];
  let layout, previous, draw, pending = 0, closing = 0;

  function schedule() {
    if (!pending) pending = requestAnimationFrame(render);
  }

  function render(now) {
    pending = 0;
    update();
    // A pending frame can run after the toolbar has switched back to the
    // tour. Only measure() changes the drawer's native scroll range.
    draw?.(closing, now);
  }

  function menuProgress(scroll) {
    const { dock, half, buttonHeight } = layout;
    const phase = clamp(1 - (dock - scroll - half) / (30 + buttonHeight / 2));
    return reduced.matches ? Number(phase > 0) : phase * phase * (3 - 2 * phase);
  }

  function pose(distance, move) {
    const { x, y, width, height, half, title, shrink } = layout;
    const remaining = 1 - clamp(distance / (y * 1.46));
    const full = reduced.matches && distance < y - half + height / 2;
    const left = reduced.matches ? Number(full) : remaining ** 2.2;
    const scale = width + (1 - width) * left - shrink * move;
    const dy = reduced.matches ? (full ? y - distance : 0) : y * remaining ** 1.5;
    const gap = title - distance - Math.max(half, dy + height * scale / 2);
    return {
      transform: "translate3d(" + x * left + "px," + dy + "px,0) scale(" + scale + ") translateY(-50%)",
      clip: full ? "inset(" + Math.max(0, half - dy + height / 2) + "px 0 0)" : "none",
      opacity: clamp((gap - 3) / 13),
    };
  }

  function update() {
    if (!layout) return;
    const scroll = Math.max(0, Math.min(scrollY, layout.dock));
    if (previous === scroll) return;
    previous = scroll;
    const distance = Math.max(0, scroll - layout.start);
    const move = menuProgress(scroll);
    track.toggleAttribute("data-docked", scroll >= layout.dock);
    const hideTour = move >= .625;
    if (hideTour !== tour.inert) {
      if (hideTour && document.activeElement === tour) button.focus({ preventScroll: true });
      tour.inert = hideTour;
    }
    closing = reduced.matches ? 0 : clamp(distance / layout.closeDistance);
    if (animations.length) return;
    const frame = pose(distance, move);
    word.style.clipPath = frame.clip;
    word.style.transform = frame.transform;
    heading.style.opacity = frame.opacity;
    links.style.setProperty("--shift", -layout.shift * move + "px");
    links.style.setProperty("--tour-alpha", 1 - clamp(move * 1.6));
    artwork.style.transform = "translate3d(0," + closing * layout.drift + "px,0)";
  }

  // Safari can scroll the document several frames before delivering a scroll
  // event. Tie the sticky logo, headline and menu to that same native scroll.
  // Sample the curves once per layout, retaining update() as the fallback.
  function linkToScroll() {
    if (reduced.matches) return;
    const { start, dock, shift, drift, closeDistance, half, buttonHeight } = layout;
    const end = dock - half;
    if (end <= start) return;
    try {
      const timeline = pageTimeline();
      if (!timeline) return;
      const bind = (element, frames, from, to) => {
        animations.push(element.animate(frames, {
          timeline, rangeStart: from + "px", rangeEnd: to + "px", fill: "both",
        }));
      };
      const steps = Math.ceil((end - start) / 5);
      const frames = Array.from({ length: steps + 1 }, (_, i) => {
        const distance = (end - start) * i / steps;
        return pose(distance, menuProgress(start + distance));
      });
      bind(word, frames.map(({ transform }) => ({ transform })), start, end);
      bind(heading, frames.map(({ opacity }) => ({ opacity })), start, end);
      if (drift) bind(artwork, [{ transform: "translateY(0)" }, { transform: "translateY(" + drift + "px)" }],
        start, start + closeDistance);
      const from = end - 30 - buttonHeight / 2;
      const menu = Array.from({ length: 13 }, (_, i) => menuProgress(from + (end - from) * i / 12));
      for (const link of links.querySelectorAll("a:not(.tour)")) {
        bind(link, menu.map(t => ({ transform: "translateX(" + -shift * t + "px)" })), from, end);
      }
      bind(tour, menu.map(t => ({ opacity: 1 - clamp(t * 1.6) })), from, end);
      layout.timeline = timeline;
    } catch {
      for (const effect of animations.splice(0)) effect.cancel();
    }
  }

  function measure() {
    for (const effect of animations.splice(0)) effect.cancel();
    const active = !root.dataset.arrival || root.hasAttribute("data-at-tools");
    mast.toggleAttribute("data-catalog", active);
    const box = nav.getBoundingClientRect();
    const start = welcome.getBoundingClientRect().top + scrollY - box.bottom;
    const closeDistance = welcome.offsetHeight * .42;
    if (!active) {
      layout = null;
      word.style.removeProperty("transform");
      word.style.removeProperty("clip-path");
      heading.style.removeProperty("opacity");
      artwork.style.removeProperty("transform");
      closing = 0;
      // Prepare the layers as the drawer approaches the viewport. Keep them
      // through the tour/header handoff, including when scrolling back up.
      draw?.(closing, performance.now(), { start, closeDistance, timeline: !reduced.matches && pageTimeline() });
      return;
    }
    const origin = slot.getBoundingClientRect();
    const half = box.height / 2;
    const room = links.getBoundingClientRect().left - box.left;
    const width = Math.min(184, box.width * .403, room - 18);
    const shift = button.offsetWidth - tour.offsetWidth;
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
    linkToScroll();
    draw?.(closing, performance.now(), layout);
  }

  const resize = new ResizeObserver(measure);
  for (const node of [nav, links, slot, button, count, document.querySelector("#story")]) resize.observe(node);
  // Keep the button sticky through the toolbar transition in both directions.
  // Only the footer can take it past the bottom of its containing block.
  const footer = document.querySelector(".foot");
  if (footer && "IntersectionObserver" in window) {
    new IntersectionObserver(([entry]) => {
      track.toggleAttribute("data-footer", entry.isIntersecting);
    }, { rootMargin: "0px 0px 100px" }).observe(footer);
  } else track.setAttribute("data-footer", "");
  new MutationObserver(measure).observe(root, { attributeFilter: ["data-arrival", "data-at-tools"] });
  window.addEventListener("scroll", () => {
    // Nothing moves beyond the dock, even on a very long list of tools.
    if (layout && (previous !== layout.dock || scrollY < layout.dock)) schedule();
  }, { passive: true });
  try {
    draw = initDrawerPlay(artwork, reduced, schedule);
  } catch {
    // Keep the wordmark and catalog usable if canvas drawing is unavailable.
  }
  reduced.addEventListener("change", measure);
  measure();
}

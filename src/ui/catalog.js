import { initDrawerPlay } from "./drawer-play.js";
import { pageTimeline } from "./scroll-motion.js";
import { reportError } from "./metrics.js";

let motionReported = false;
const clamp = value => Math.max(0, Math.min(1, value));

export function initCatalog() {
  const root = document.documentElement;
  const mast = document.querySelector(".mast");
  const nav = mast.querySelector(".nav");
  const links = nav.querySelector(".catalog-links");
  const tour = links.querySelector(".tour");
  const word = nav.querySelector(".home-mark");
  const wordSpan = word.querySelector("span");
  const otherLinks = [...links.querySelectorAll("a:not(.tour)")];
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
  let isCatalog = mast.hasAttribute("data-catalog");
  let isDocked = track.hasAttribute("data-docked");
  let lastOriginWidth = -1, lastClip = "", lastWordTransform = "", lastHeadingOpacity = -1, lastShift = NaN, lastTourAlpha = -1, lastArtDrift = NaN;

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

  function poseValues(distance, move, isReduced) {
    const { x, y, width, height, half, title, shrink } = layout;
    const remaining = 1 - clamp(distance / (y * 1.46));
    const full = isReduced && distance < y - half + height / 2;
    const left = isReduced ? Number(full) : remaining ** 2.2;
    const scale = width + (1 - width) * left - shrink * move;
    const dy = isReduced ? (full ? y - distance : 0) : y * remaining ** 1.5;
    const gap = title - distance - Math.max(half, dy + height * scale / 2);
    return [
      "translate3d(" + x * left + "px," + dy + "px,0) scale(" + scale + ") translateY(-50%)",
      full ? "inset(" + Math.max(0, half - dy + height / 2) + "px 0 0)" : "none",
      clamp((gap - 3) / 13),
    ];
  }

  function update() {
    if (!layout) return;
    const scroll = Math.max(0, Math.min(scrollY, layout.dock));
    if (previous === scroll) return;
    previous = scroll;
    const distance = Math.max(0, scroll - layout.start);
    const move = menuProgress(scroll);
    const docked = scroll >= layout.dock;
    if (docked !== isDocked) {
      isDocked = docked;
      track.toggleAttribute("data-docked", docked);
    }
    const hideTour = move >= .625;
    if (hideTour !== tour.inert) {
      if (hideTour && document.activeElement === tour) button.focus({ preventScroll: true });
      tour.inert = hideTour;
    }
    const isReduced = reduced.matches;
    closing = isReduced ? 0 : clamp(distance / layout.closeDistance);
    if (animations.length) return;
    const [transform, clip, opacity] = poseValues(distance, move, isReduced);
    if (clip !== lastClip) word.style.clipPath = lastClip = clip;
    if (transform !== lastWordTransform) word.style.transform = lastWordTransform = transform;
    if (opacity !== lastHeadingOpacity) heading.style.opacity = lastHeadingOpacity = opacity;
    const shiftVal = -layout.shift * move;
    if (shiftVal !== lastShift) links.style.setProperty("--shift", (lastShift = shiftVal) + "px");
    const tourAlpha = 1 - clamp(move * 1.6);
    if (tourAlpha !== lastTourAlpha) links.style.setProperty("--tour-alpha", lastTourAlpha = tourAlpha);
    const artDrift = closing * layout.drift;
    if (artDrift !== lastArtDrift) artwork.style.transform = "translate3d(0," + (lastArtDrift = artDrift) + "px,0)";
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
      const wordFrames = new Array(steps + 1);
      const headingFrames = new Array(steps + 1);
      for (let i = 0; i <= steps; i++) {
        const distance = (end - start) * i / steps;
        const [transform, , opacity] = poseValues(distance, menuProgress(start + distance), false);
        wordFrames[i] = { transform };
        headingFrames[i] = { opacity };
      }
      bind(word, wordFrames, start, end);
      bind(heading, headingFrames, start, end);
      if (drift) bind(artwork, [{ transform: "translateY(0)" }, { transform: "translateY(" + drift + "px)" }],
        start, start + closeDistance);
      const from = end - 30 - buttonHeight / 2;
      const shiftFrames = new Array(13);
      const tourFrames = new Array(13);
      for (let i = 0; i < 13; i++) {
        const t = menuProgress(from + (end - from) * i / 12);
        shiftFrames[i] = { transform: "translateX(" + -shift * t + "px)" };
        tourFrames[i] = { opacity: 1 - clamp(t * 1.6) };
      }
      for (let i = 0; i < otherLinks.length; i++) bind(otherLinks[i], shiftFrames, from, end);
      bind(tour, tourFrames, from, end);
      layout.timeline = timeline;
    } catch (err) {
      // measure() reruns on every resize; report the first failure only.
      if (!motionReported) reportError("ui", err);
      motionReported = true;
      for (const effect of animations.splice(0)) effect.cancel();
    }
  }

  function measure() {
    for (const effect of animations.splice(0)) effect.cancel();
    const active = !root.dataset.arrival || root.hasAttribute("data-at-tools");
    if (active !== isCatalog) {
      isCatalog = active;
      mast.toggleAttribute("data-catalog", active);
    }
    const y = scrollY;
    const box = nav.getBoundingClientRect();
    const start = welcome.getBoundingClientRect().top + y - box.bottom;
    const closeDistance = welcome.offsetHeight * .42;
    if (!active) {
      layout = null;
      if (lastWordTransform) { word.style.removeProperty("transform"); lastWordTransform = ""; }
      if (lastClip) { word.style.removeProperty("clip-path"); lastClip = ""; }
      if (lastHeadingOpacity !== -1) { heading.style.removeProperty("opacity"); lastHeadingOpacity = -1; }
      if (!Number.isNaN(lastArtDrift)) { artwork.style.removeProperty("transform"); lastArtDrift = NaN; }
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
      y: origin.top + y + origin.height / 2 - start - box.top - half,
      title: heading.getBoundingClientRect().top + y - start - box.top - half,
      dock: count.getBoundingClientRect().top + y + count.offsetHeight / 2 - box.top - half,
    };
    if (origin.width !== lastOriginWidth) {
      lastOriginWidth = origin.width;
      wordSpan.style.width = origin.width + "px";
    }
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
    let atFooter = track.hasAttribute("data-footer");
    new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting !== atFooter) {
        atFooter = entry.isIntersecting;
        track.toggleAttribute("data-footer", atFooter);
      }
    }, { rootMargin: "0px 0px 100px" }).observe(footer);
  } else track.setAttribute("data-footer", "");
  new MutationObserver(measure).observe(root, { attributeFilter: ["data-arrival", "data-at-tools"] });
  window.addEventListener("scroll", () => {
    // Nothing moves beyond the dock, even on a very long list of tools.
    if (layout && (previous !== layout.dock || scrollY < layout.dock)) schedule();
  }, { passive: true });
  try {
    draw = initDrawerPlay(artwork, reduced, schedule);
  } catch (err) {
    // Keep the wordmark and catalog usable if canvas drawing is unavailable.
    reportError("ui", err);
  }
  reduced.addEventListener("change", measure);
  measure();
}

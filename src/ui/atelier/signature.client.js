// Pegboard signature: a lens follows the pointer and a ripple runs across the
// dots on click, tap, Enter or Space. Reduced motion keeps every dot in place
// and only brightens the empty holes briefly. Touch input never blocks scrolling.
(() => {
  const SPEED = 2300; // board units per second
  const BAND = 120; // ripple band half-width
  const LENS = 150; // hover lens radius
  const MAX_RIPPLES = 4;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");

  function parse(path) {
    const dots = [];
    const re = /M\s*(-?[\d.]+)[\s,]+(-?[\d.]+)\s*a\s*([\d.]+)/g;
    const d = path.getAttribute("d") || "";
    for (let m; (m = re.exec(d)); ) {
      const r = +m[3];
      dots.push({ x: +m[1] + r, y: +m[2], r });
    }
    return dots;
  }

  function setup(svg) {
    if (svg.dataset.signatureReady) return;
    svg.dataset.signatureReady = "";
    const ns = svg.namespaceURI;
    const box = svg.viewBox.baseVal;
    const width = box && box.width ? box.width : 3840;
    const height = box && box.height ? box.height : 576;
    const center = { x: width / 2, y: height * 0.44 };
    const reach = Math.hypot(width, height);
    let dots = null, frame = 0, last = 0;
    let lens = { x: center.x, y: center.y, tx: center.x, ty: center.y, p: 0, target: 0 };
    let ripples = [];

    svg.setAttribute("role", "button");
    svg.setAttribute("tabindex", "0");
    svg.removeAttribute("aria-labelledby");
    svg.setAttribute("aria-label", "ToolDrawer. Send a wave across the dots");

    // Swap each compound path for a group of circles the first time it's needed.
    function build() {
      if (dots) return;
      dots = [];
      for (const path of [...svg.querySelectorAll(":scope > path")]) {
        const g = document.createElementNS(ns, "g");
        for (const { name, value } of path.attributes) if (name !== "d") g.setAttribute(name, value);
        const hole = Number(path.getAttribute("fill-opacity") || 1) < 1;
        const base = Number(path.getAttribute("fill-opacity") || 1);
        for (const dot of parse(path)) {
          const c = document.createElementNS(ns, "circle");
          c.setAttribute("cx", dot.x);
          c.setAttribute("cy", dot.y);
          c.setAttribute("r", dot.r);
          g.append(c);
          dots.push({ ...dot, el: c, hole, base, moved: false });
        }
        path.replaceWith(g);
      }
    }

    function toBoard(clientX, clientY) {
      const m = svg.getScreenCTM();
      if (!m) return { ...center };
      const p = new DOMPoint(clientX, clientY).matrixTransform(m.inverse());
      return { x: p.x, y: p.y };
    }

    function wake() {
      if (!frame) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    }

    function reset() {
      cancelAnimationFrame(frame);
      frame = 0;
      ripples = [];
      lens.p = lens.target = 0;
      if (dots) for (const d of dots) restore(d);
    }

    function restore(d) {
      if (!d.moved) return;
      d.el.setAttribute("cx", d.x);
      d.el.setAttribute("cy", d.y);
      d.el.setAttribute("r", d.r);
      d.el.removeAttribute("fill-opacity");
      d.moved = false;
    }

    function ripple(origin) {
      build();
      if (ripples.length >= MAX_RIPPLES) ripples.shift();
      ripples.push({ x: origin.x, y: origin.y, start: performance.now() });
      wake();
    }

    function tick(now) {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const still = motion.matches;
      const k = 1 - Math.exp(-dt * 9);
      lens.p += (lens.target - lens.p) * k;
      lens.x += (lens.tx - lens.x) * Math.min(1, k * 1.6);
      lens.y += (lens.ty - lens.y) * Math.min(1, k * 1.6);
      // Snap once settled so a resting pointer doesn't keep the loop running.
      const settled = Math.abs(lens.target - lens.p) < 0.004 && Math.abs(lens.tx - lens.x) + Math.abs(lens.ty - lens.y) < 0.5;
      if (settled) {
        lens.p = lens.target;
        lens.x = lens.tx;
        lens.y = lens.ty;
      }

      // Drop finished ripples: the band has left the board and faded.
      ripples = ripples.filter(r => {
        const age = (now - r.start) / 1000;
        return still ? age < 0.9 : age < (reach + 2 * BAND) / SPEED + 0.2;
      });
      const live = ripples.map(r => {
        const age = (now - r.start) / 1000;
        return { x: r.x, y: r.y, radius: age * SPEED, fade: Math.exp(-age * 1.15), age };
      });
      const lensOn = !still && lens.p > 0;
      const glow = still ? live.reduce((s, r) => Math.max(s, Math.sin(Math.PI * Math.min(1, r.age / 0.9))), 0) : 0;

      for (const d of dots) {
        let swell = 0, px = 0, py = 0, bright = glow;
        if (lensOn) {
          const dx = d.x - lens.x, dy = d.y - lens.y;
          const dist2 = dx * dx + dy * dy;
          if (dist2 < 9 * LENS * LENS) {
            const h = lens.p * Math.exp(-dist2 / (2 * LENS * LENS));
            const dist = Math.sqrt(dist2) || 1;
            swell += 0.7 * h;
            bright = Math.max(bright, h);
            px += (dx / dist) * 7 * h;
            py += (dy / dist) * 7 * h;
          }
        }
        if (!still) {
          for (const r of live) {
            const dx = d.x - r.x, dy = d.y - r.y;
            const dist = Math.hypot(dx, dy) || 1;
            const u = (dist - r.radius) / BAND;
            if (u < -3 || u > 3) continue;
            const g = Math.exp(-u * u) * r.fade;
            swell += g;
            bright = Math.max(bright, g);
            // Dots ahead of the crest lean out and dots behind it settle back.
            const push = -u * 1.65 * g * 18;
            px += (dx / dist) * push;
            py += (dy / dist) * push;
          }
        }
        if (swell < 0.002 && bright < 0.002 && Math.abs(px) + Math.abs(py) < 0.05) {
          restore(d);
          continue;
        }
        d.moved = true;
        swell = Math.min(swell, 1.4);
        const scale = d.hole ? 1 + 0.75 * swell : 1 + 0.2 * swell;
        d.el.setAttribute("cx", (d.x + px).toFixed(1));
        d.el.setAttribute("cy", (d.y + py).toFixed(1));
        d.el.setAttribute("r", (d.r * scale).toFixed(2));
        if (d.hole) d.el.setAttribute("fill-opacity", (d.base + 0.34 * Math.min(1, bright)).toFixed(3));
      }

      if (ripples.length || !settled) {
        frame = requestAnimationFrame(tick);
      } else {
        frame = 0;
      }
    }

    // Hover lens: mouse and pen only. Touch scrolls freely and taps ripple.
    svg.addEventListener("pointermove", e => {
      if (e.pointerType === "touch" || motion.matches) return;
      build();
      const p = toBoard(e.clientX, e.clientY);
      lens.tx = p.x;
      lens.ty = p.y;
      if (lens.target === 0 && lens.p === 0) {
        lens.x = p.x;
        lens.y = p.y;
      }
      lens.target = 1;
      wake();
    }, { passive: true });
    const leave = () => {
      lens.target = 0;
      if (dots) wake();
    };
    svg.addEventListener("pointerleave", leave, { passive: true });
    svg.addEventListener("pointercancel", leave, { passive: true });

    // Keyboard focus swells the middle of the board as a second focus cue.
    svg.addEventListener("focus", () => {
      if (motion.matches || !svg.matches(":focus-visible")) return;
      build();
      Object.assign(lens, { tx: center.x, ty: center.y, target: 1 });
      if (lens.p === 0) Object.assign(lens, { x: center.x, y: center.y });
      wake();
    });
    svg.addEventListener("blur", leave);

    svg.addEventListener("click", e => {
      ripple(e.detail === 0 ? center : toBoard(e.clientX, e.clientY));
    });
    svg.addEventListener("keydown", e => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (!e.repeat) ripple(center);
      } else if (e.key === " " || e.key === "Spacebar") {
        e.preventDefault(); // Space activates on release, like a native button.
      }
    });
    svg.addEventListener("keyup", e => {
      if (e.key === " " || e.key === "Spacebar") {
        e.preventDefault();
        ripple(center);
      }
    });

    motion.addEventListener?.("change", reset);
  }

  function init() {
    document.querySelectorAll("svg[data-signature]").forEach(setup);
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init, { once: true });
  else init();
})();

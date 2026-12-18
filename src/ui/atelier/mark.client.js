// A rigid tray slides through a fixed opening. Only the seated cabinet turns.
{
  const button = document.querySelector("button.brand");
  const mark = button.querySelector(".atelier-name");
  const find = (part) => mark.querySelector("[data-" + part + "]");
  const lip = find("lip"), drawer = find("drawer"), front = find("front"), stem = find("stem");
  const shell = find("shell"), topFace = find("top"), body = find("case"), edge = find("edge");
  const rim = find("rim"), bevel = find("bevel"), tray = find("tray"), inserts = find("inserts");
  const opening = find("opening"), shade = find("shade");
  const letters = mark.lastElementChild;
  const cards = [...mark.querySelectorAll("[data-card]")].map(card => ({
    card,
    half: Number(card.querySelector("rect").getAttribute("width")) / 2,
    side: card.querySelector("[data-depth]"),
    top: card.querySelector("[data-crown]"),
  }));
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const transform = (el, value) => el.setAttribute("transform", value);
  const visible = (el, show) => el.setAttribute("visibility", show ? "visible" : "hidden");
  const mix = (a, b, t) => a * (1 - t) + b * t;
  let frame, center = 16, scale = 1, unit = 1;
  const seated = 2170, turnAt = seated + 165, duration = turnAt + 1450;

  // Tilt a tile as it clears the lip. Its back is two units behind its
  // face. Project that offset into face coordinates for the top and side.
  function tile({card, half, side, top}, i, rise, falling) {
    visible(card, rise > 0);
    if (rise <= 0) return;
    const outer = i - 1;
    const swing = Math.sin(Math.PI * rise);
    const yaw = .32 + outer * .07 + swing * (falling ? .38 : .25);
    const pitch = .32 + (1 - rise) * .31 + swing * (falling ? .08 : .25);
    const dx = 2 * Math.tan(yaw);
    const dy = -2 * Math.tan(pitch) / Math.cos(yaw);
    const roll = outer * (8 * rise + 5 * swing) - 4;
    const x = .85 + outer * 9.65;
    const y = mix(3.8, i === 1 ? -13.4 : -10.6, rise);
    const face = `matrix(${Math.cos(yaw)} ${Math.sin(yaw)*Math.sin(pitch)} 0 ${Math.cos(pitch)} 0 0)`;
    transform(card, `translate(${x} ${y}) rotate(${roll}) ${face}`);
    const right = half + dx;
    side.setAttribute("d", `M${half-2} 0l${dx} ${dy}q2 0 2 2V16H${half-2}Z`);
    top.setAttribute("d", `M${-half+.3} .6l${dx} ${dy}q.5-.6 1.3-.6H${right-1.6}q.9 0 1.35 .7l${-dx} ${-dy}L0 2Z`);
  }

  function draw(t) {
    function phase(start, length) {
      const u = Math.max(0, Math.min(1, (t - start) / length));
      return u * u * (3 - 2 * u);
    }

    // A short pause after the cards disappear lets the empty tray read.
    const pull = phase(115, 560) - phase(1580, seated - 1580);
    const fold = (delay, length) => phase(turnAt + delay, length);
    const tilt = 1 - fold(0, 605);
    const grow = fold(290, 615);
    const size = mix(scale, 1, fold(130, 1170));
    const dock = fold(370, 950);
    const reveal = fold(880, 570);
    const thickness = mix(.88, 1, tilt);

    // Project front, top and right planes in the same basis. The cabinet is
    // 9.8 units deep along (1,-1). Zero travel seats the face in the opening.
    const d = 9.8 * tilt;
    const travel = 9 * pull;
    const x = mix(center - .5 * scale, 16, dock);
    const y = mix(16 - .35 * scale, 3.96, fold(0, 815)) - 5 * grow * (1 - dock);
    transform(drawer, `translate(${x} ${y - size * 4.5 * thickness}) scale(${size}) skewY(${8 * tilt})`);
    const slide = `translate(${-travel} ${travel})`;
    transform(front, slide);
    transform(tray, slide);
    // The light falls from the cabinet roof. Only the exposed tray can catch it.
    shade.setAttribute("gradientTransform", `translate(0 ${-travel})`);
    visible(tray, travel > 0);
    visible(opening, travel > 0);
    transform(lip, `scale(1 ${thickness})`);

    // The back corners rotate out of sight behind the closed drawer front.
    const tuck = fold(270, 365);
    transform(body, `translate(0 ${1.2*tuck}) scale(${1 - .15*tuck} ${1 - .43*tuck})`);
    visible(body, tuck < 1);
    if (tuck < 1) {
      shell.setAttribute("d", `M-16.45 -.45l${d} ${-d}q.55-.55 1.45-.55h30q2 0 2 2v7q0 1-.6 1.45l${-d} ${d}L15 10H-15Z`);
      topFace.setAttribute("d", `M-16.45 -.45l${d} ${-d}q.55-.55 1.45-.55h30q1 0 1.45 .55l${-d} ${d}Z`);
      edge.setAttribute("d", `M16.45 -.45l${d} ${-d}`);
    }
    visible(rim, travel > 0);
    visible(bevel, tilt > 0);
    bevel.style.opacity = tilt;
    const exposed = Math.min(1, travel);
    transform(rim, `translate(${exposed} ${-exposed})`);
    const width = mix(28, 8, fold(170, 380));
    stem.setAttribute("x", -width / 2);
    stem.setAttribute("width", width);
    stem.setAttribute("height", mix(9 * thickness - 5, 27, grow));

    // Slide the cards behind the lip at full size instead of compressing them.
    visible(inserts, t < 1580);
    cards.forEach((card, i) => {
      const up = phase(353 + i * 100, 390);
      const down = phase(1110 + i * 64, 330);
      const settle = .045 * Math.sin(Math.PI * phase(650 + i * 100, 175));
      tile(card, i, up + settle - down, down > 0);
    });
    const offset = (x - 16 + 16 * (size - 1)) * unit / 32;
    letters.style.opacity = reveal;
    letters.style.transform = reveal === 0 ? "none" : `translateX(${offset + 6 * (1 - reveal)}px)`;
  }

  function replay() {
    cancelAnimationFrame(frame);
    button.disabled = motion.matches;
    button.setAttribute("aria-label", motion.matches ? "ToolDrawer" : "Replay the ToolDrawer logo");
    if (motion.matches) return draw(duration);
    unit = mark.firstElementChild.getBoundingClientRect().width;
    center = mark.offsetWidth / unit * 16;
    scale = Math.min(4.08, 83 / unit);
    draw(0);
    let start;
    function tick(now) {
      start ??= now;
      draw(now - start);
      if (now - start < duration) frame = requestAnimationFrame(tick);
    }
    frame = requestAnimationFrame(tick);
  }
  button.addEventListener("click", replay);
  motion.addEventListener("change", replay);
  replay();
}

// The last step of the plan in planner.js, which passes its own limits as K.
// A shot too short to pick or judge joins the section before it. The video still cuts
// there, so the shot keeps its own framing as an insert: the crop before it was set for
// another picture. `own` is where the section's own picture ends, and how far edits reach.
export function joinFlashes(segments, shots, K) {
  const parts = new Map(), empty = new Set(shots.filter(S => !S.people.length && !S.object && !S.c.screen).map(S => S.shot.id)), list = [];
  for (const s of segments) parts.set(s.shot, (parts.get(s.shot) ?? 0) + 1);
  for (const s of segments) {
    const p = list.at(-1), last = p?.inserts?.at(-1), fade = s === segments.at(-1) && empty.has(s.shot);
    if (!p || parts.get(s.shot) > 1 || s.end - s.start >= (fade ? K.FADE : K.FLASH) - K.EPS || s.edited && !p.edited) { list.push(s); continue; }
    const { start, end, layout, targets, backdrop, divider, views } = s;
    const whole = p.layout === "whole" || p.layout === "fit" && (layout === "fit" || p.edited && !s.edited);
    if (fade && !s.edited) { if (last?.end > start - K.EPS) last.end = end; }
    else if (!whole) (p.inserts ??= []).push({ start, end, layout, targets, backdrop, divider, views });
    p.own ??= p.end; p.end = end;
  }
  // At the very start there is no section before, so it joins the one after. `from` is
  // where that section's own picture begins.
  const [first, next] = list;
  if (next && parts.get(first.shot) === 1 && (first.own ?? first.end) - first.start < K.FLASH - K.EPS && (next.edited || !first.edited)) {
    const { start, layout, targets, backdrop, divider, views } = first;
    if (!(next.layout === "whole" || next.layout === "fit" && (layout === "fit" || next.edited && !first.edited)))
      next.inserts = [{ start, end: first.own ?? first.end, layout, targets, backdrop, divider, views }, ...first.inserts ?? [], ...next.inserts ?? []];
    next.from = next.start; next.start = start;
    list.shift();
  }
  return list;
}

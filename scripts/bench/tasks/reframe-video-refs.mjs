// Made-up conversations and framing scores for Reframe Video. The browser task
// (reframe-video.mjs) and tests/reframe-video-quality.test.mjs load the same file.
//
// This measures the planner only: which person the crop shows, how soon it cuts to a new speaker
// and whether the face stays inside. Boxes and speaker scores are drawn from a seed, with errors
// added, so it says nothing about how well the models find faces or speakers in real footage.
import { rng } from "../quality.mjs";

const STEP = 0.04;      // the speaker scores' grid, and how often the framing is scored
const BOX_EVERY = 2;    // a face box every second step, as the finders make them
const MISS_MS = 3000;   // a new speaker who is never shown counts as this late
const BEFORE = 0.4, AFTER = 1; // a cut is right when its person has the floor this close to it

const between = (random, [a, b]) => a + (b - a) * random();
const inside = (list, t) => list.some((s) => t >= s.start && t < s.end);
const clamp01 = (v) => Math.min(1, Math.max(0, v));
const wobble = (random, size) => (random() + random() + random() - 1.5) * size / 0.75;

// Who has the floor and when, plus short remarks that should not move the picture.
function conversation(test, random) {
  const { seconds, people } = test, turns = [], remarks = [];
  if (people.length === 1) return { turns: [{ who: 0, start: 0, end: seconds }], remarks };
  for (let t = 0.2, who = Math.floor(random() * people.length); t < seconds - 1;) {
    const end = Math.min(seconds, t + between(random, test.turn));
    turns.push({ who, start: t, end });
    t = end + between(random, test.gap);
    who = (who + 1 + Math.floor(random() * (people.length - 1))) % people.length;
  }
  const long = turns.filter((s) => s.end - s.start > 3);
  for (let i = 0; i < (test.remarks ?? 0) && long.length; i++) {
    const s = long[Math.floor(random() * long.length)], start = between(random, [s.start + 1, s.end - 1.5]);
    remarks.push({ who: (s.who + 1) % people.length, start, end: start + between(random, [0.2, 0.5]) });
  }
  return { turns, remarks };
}

// Where one person's face is at every step.
function positions(person, count, random) {
  if (!person.walk) return Array.from({ length: count }, (_, i) => person.x + 12 * Math.sin(i * STEP * 0.7));
  const [low, high] = person.walk, out = [];
  for (let i = 0, x = person.x, aim = x, speed = 0, wait = 2; i < count; i++) {
    if (Math.abs(aim - x) <= speed * STEP) {
      x = aim;
      if ((wait -= STEP) <= 0) { aim = between(random, [low, high]); speed = between(random, person.speed); wait = between(random, [1, 4]); }
    } else x += Math.sign(aim - x) * speed * STEP;
    out.push(x);
  }
  return out;
}

const faceAt = (x, size) => ({ x: x - size / 2, y: 400 - size * 0.6, w: size, h: size * 1.25 });

/** The same case every time for one seed: `analysis` for the planner and `truth` for the score. */
export function makeTalk(test) {
  const random = rng(test.seed), { seconds, width, height, people } = test, count = Math.round(seconds / STEP);
  const { turns, remarks } = conversation(test, random), said = [...turns, ...remarks];
  const paths = people.map((p) => positions(p, count, random));
  // A hand, a cup or a turned head hides the face of whoever is talking.
  const hidden = Array.from({ length: test.hidden ?? 0 }, () => {
    const s = turns[Math.floor(random() * turns.length)], start = between(random, [s.start, s.end]);
    return { who: s.who, start, end: start + between(random, [0.4, 1.2]) };
  });
  const tracks = people.map((p, who) => {
    const talks = said.filter((s) => s.who === who), away = hidden.filter((s) => s.who === who), frames = [];
    for (let i = 0; i < count; i++) {
      const t = i * STEP, dx = wobble(random, test.jitter), score = clamp01((inside(talks, t) ? test.talking : test.quiet) + wobble(random, test.noise));
      if (i % BOX_EVERY) continue;
      const x = paths[who][i] + dx, seen = !inside(away, t), box = faceAt(x, p.size);
      frames.push({
        t, faceBox: seen ? box : null, asdScore: seen && people.length > 1 ? score : null,
        eyes: seen ? [{ x: x - p.size * 0.2, y: box.y + p.size * 0.5 }, { x: x + p.size * 0.2, y: box.y + p.size * 0.5 }] : null,
        personBox: { x: x - p.size * 1.4, y: box.y - p.size * 0.2, w: p.size * 2.8, h: p.size * 5 },
      });
    }
    return { id: "p" + who, shot: 0, kind: "person", score: 0.9, frames };
  });
  return {
    analysis: {
      width, height, tracks, shots: [{ id: 0, start: 0, end: seconds }],
      audio: { hop: STEP, vad: Array.from({ length: count }, (_, i) => (inside(said, i * STEP) ? 0.95 : 0.03)) },
    },
    truth: { width, height, turns, paths, sizes: people.map((p) => p.size) },
  };
}

const holds = (src, box) => box.x >= src.x && box.y >= src.y && box.x + box.w <= src.x + src.w && box.y + box.h <= src.y + src.h;

/**
 * plan and cameraAt come from the app's planner. A face counts as shown only when a crop holds all
 * of it. The whole wide picture does not count, because it follows no one.
 */
export function framingScores(truth, plan, cameraAt) {
  const { turns, paths, sizes } = truth, middle = (truth.width - truth.height * 9 / 16) / 2;
  const face = (who, t) => faceAt(paths[who][Math.min(paths[who].length - 1, Math.floor(t / STEP + 1e-6))], sizes[who]);
  const crop = (who, t) => cameraAt(plan, t).views.find((v) => v.kind === "crop" && holds(v.src, face(who, t)));
  let steps = 0, shown = 0, still = 0, off = 0;
  const late = [];
  turns.forEach((s, i) => {
    let first = null;
    for (let t = s.start; t < s.end; t += STEP) {
      const view = crop(s.who, t), box = face(s.who, t);
      steps++;
      if (holds({ x: middle, y: 0, w: truth.height * 9 / 16, h: truth.height }, box)) still++;
      if (!view) continue;
      first ??= t;
      shown++;
      off += Math.abs(box.x + box.w / 2 - view.src.x - view.src.w / 2) / view.src.w;
    }
    if (i && turns[i - 1].who !== s.who) late.push(first === null ? MISS_MS : Math.min(MISS_MS, 1000 * (first - s.start)));
  });
  let cuts = 0, falseCuts = 0;
  plan.segments.forEach((s, i) => {
    const added = i ? s.targets.filter((id) => !plan.segments[i - 1].targets.includes(id)) : [];
    if (!added.length) return;
    cuts++;
    if (!added.some((id) => turns.some((q) => "p" + q.who === id && q.start < s.start + AFTER && q.end > s.start - BEFORE))) falseCuts++;
  });
  return {
    shown: shown / steps, centerShown: still / steps, offCenter: shown ? off / shown : 1, cuts, falseCuts, turns: late.length,
    lateMs: late.length ? late.reduce((a, b) => a + b, 0) / late.length : null,
  };
}

// ---- Score records (scripts/bench/scores.mjs) ------------------------------------------------
const FIELDS = [
  ["speaker_shown", "shown", "ratio", "higher"], ["false_cuts", "falseCuts", "count", "lower"],
  ["cut_late_ms", "lateMs", "ms", "lower"], ["off_center", "offCenter", "ratio", "lower"],
  // What a crop that never leaves the middle would show: how much there is to gain.
  ["center_crop_shown", "centerShown", "ratio", "none"],
];
// One person has no change of speaker, so that case makes no lateness record.
export const reframeVideoQuality = (scores) => FIELDS.flatMap(([metric, field, unit, better]) =>
  scores.filter((s) => s[field] != null).map((s) => ({ metric: metric + "." + s.name, value: s[field], unit, better, seed: s.seed })));

const pct = (v) => (100 * v).toFixed(1) + "%";
export const REFRAME_VIDEO_SCORECARD = { "reframe-video": ["Speaker shown (made-up boxes and scores, no models)",
  (s) => pct(s.shown) + " (" + s.falseCuts + " false of " + s.cuts + " cuts" + (s.lateMs == null ? "" : ", " + Math.round(s.lateMs) + " ms late") + ")"] };

// Pure shared planning and override compilation for Reframe Video agents (CLI,
// local MCP, and headless browser). Imports only ./planner.js and ./edits.js so
// it stays byte-identical across browser and Node with zero telemetry or UI code.
import { paint } from "./edits.js";
import { K, median, planVideo, prepare, summarizePlan } from "./planner.js";

const MAX_OVERRIDES = 100;
// A range edge this close to a cut would leave one or two frames of the old framing.
const NEAR_CUT = 2 * K.DT + K.EPS;
const ALLOWED_OVERRIDE_KEYS = new Set(["scene", "start", "end", "layout", "speaker", "offsetX", "panel"]);
const OVERRIDE_LAYOUTS = ["follow", "split", "fit"];
const SCENE_LAYOUT_MAP = { single: "follow", split: "split", slides: "slides", fit: "fit", whole: "fit" };

const invalid = (message) => Object.assign(new Error(message), { code: "invalid_input", plain: true, override: true });

/**
 * Validate and normalize declarative overrides before launching Chrome or planning.
 * Throws an error with `{ code: "invalid_input", plain: true }` on any invalid item.
 */
export function validateOverrides(overrides) {
  if (overrides === undefined) return [];
  if (!Array.isArray(overrides)) throw invalid("overrides must be an array.");
  if (overrides.length > MAX_OVERRIDES) throw invalid(`overrides can contain at most ${MAX_OVERRIDES} items.`);

  const clean = [];
  for (let i = 0; i < overrides.length; i++) {
    const item = overrides[i];
    const n = i + 1;
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw invalid(`Override ${n} must be an object.`);
    }
    for (const key of Object.keys(item)) {
      if (!ALLOWED_OVERRIDE_KEYS.has(key)) {
        throw invalid(`Override ${n} has unknown field "${key}".`);
      }
    }

    const hasScene = item.scene !== undefined;
    const hasRange = item.start !== undefined || item.end !== undefined;
    if (!hasScene && !hasRange) {
      throw invalid(`Override ${n} must specify either scene or start and end.`);
    }
    if (hasScene && hasRange) {
      throw invalid(`Override ${n} cannot combine scene with start or end. Send one or the other.`);
    }
    if (hasScene) {
      if (!Number.isSafeInteger(item.scene) || item.scene < 1) {
        throw invalid(`Override ${n} scene must be an integer >= 1. Where a reply shows null, send start and end instead.`);
      }
    } else {
      if (typeof item.start !== "number" || !Number.isFinite(item.start) || item.start < 0) {
        throw invalid(`Override ${n} start must be a finite number >= 0.`);
      }
      if (typeof item.end !== "number" || !Number.isFinite(item.end) || item.end <= item.start) {
        throw invalid(`Override ${n} end must be a finite number greater than start.`);
      }
    }

    const hasLayout = item.layout !== undefined;
    const hasSpeaker = item.speaker !== undefined;
    const hasOffset = item.offsetX !== undefined;
    const hasPanel = item.panel !== undefined;
    if (!hasLayout && !hasSpeaker && !hasOffset) {
      throw invalid(`Override ${n} must specify at least one of layout, speaker, or offsetX.`);
    }
    if (hasLayout && !OVERRIDE_LAYOUTS.includes(item.layout)) {
      throw invalid(`Override ${n} layout must be follow, split, or fit.`);
    }
    let speaker;
    if (hasSpeaker) {
      if (typeof item.speaker !== "string" || !item.speaker.trim()) {
        throw invalid(`Override ${n} speaker must be a non-empty string.`);
      }
      if (item.layout === "split" || item.layout === "fit") {
        throw invalid(`Override ${n}: speaker cannot be combined with layout "split" or "fit".`);
      }
      speaker = item.speaker.trim();
    }
    if (hasOffset) {
      if (typeof item.offsetX !== "number" || !Number.isFinite(item.offsetX) || item.offsetX < -1 || item.offsetX > 1) {
        throw invalid(
          `Override ${n}: offsetX must be between -1 and 1 (fraction of crop width, e.g. -0.2 moves left, 0.2 moves right).`,
        );
      }
      if (item.layout === "fit") {
        throw invalid(`Override ${n}: offsetX cannot be combined with layout "fit".`);
      }
    }
    if (hasPanel) {
      if (item.panel !== 0 && item.panel !== 1) {
        throw invalid(`Override ${n} panel must be 0 or 1.`);
      }
      if (!hasOffset) {
        throw invalid(`Override ${n}: panel requires offsetX.`);
      }
      if (item.panel === 1 && (item.layout === "follow" || item.layout === "fit")) {
        throw invalid(`Override ${n}: panel 1 cannot be combined with layout "${item.layout}".`);
      }
      if (item.panel === 1 && hasSpeaker) {
        throw invalid(`Override ${n}: panel 1 cannot be combined with speaker, which shows one person.`);
      }
    }

    const out = hasScene ? { scene: item.scene } : { start: item.start, end: item.end };
    if (hasLayout) out.layout = item.layout;
    if (hasSpeaker) out.speaker = speaker;
    if (hasOffset) out.offsetX = item.offsetX;
    if (hasPanel) out.panel = item.panel;
    clean.push(out);
  }
  return clean;
}

/** True when any override requires face/person tracking or speaker analysis. */
export function overridesNeedAnalysis(overrides) {
  return Array.isArray(overrides) && overrides.some(
    (o) => o.layout !== "fit" || o.speaker !== undefined || o.offsetX !== undefined,
  );
}

// Internal helper retaining horizontal median position `_sceneX` for tie-breaking.
function scenePeopleWithX(P, S, start, end) {
  if (!S) return [];
  const a = Math.max(0, Math.round((start - S.shot.start) / K.DT));
  const b = Math.min(S.n, Math.round((end - S.shot.start) / K.DT));
  const candidates = [...S.people];
  if (S.c?.webcam?.trackId) {
    const cam = S.byId.get(S.c.webcam.trackId);
    if (cam && !candidates.includes(cam)) candidates.push(cam);
  }

  const present = [];
  for (const p of candidates) {
    let seen = p.frames.some((f) => f.t >= start - K.T_SEEN && f.t <= end + K.T_SEEN);
    if (!seen) {
      for (let k = a; k < b; k++) {
        if (p.body[k] || p.S[k] === p.S[k]) {
          seen = true;
          break;
        }
      }
    }
    if (!seen) continue;
    const sub = b > a ? p.x.subarray(a, b) : [];
    const mx = sub.length ? median(sub) : p.mx;
    const sceneX = Number.isFinite(mx) ? mx : p.mx;
    present.push({ p, sceneX });
  }

  present.sort((u, v) => u.sceneX - v.sceneX || (u.p.id < v.p.id ? -1 : 1));
  const minFrames = Math.min(Math.round(K.T_CONFIRM / K.DT), Math.max(1, Math.ceil((b - a) * 0.25)));

  return present.map(({ p, sceneX }, i) => {
    let side;
    if (present.length === 1) {
      const rel = (sceneX - P.area.x) / P.area.w;
      side = rel < 1 / 3 ? "left" : rel > 2 / 3 ? "right" : "middle";
    } else if (present.length === 2) {
      side = i === 0 ? "left" : "right";
    } else {
      const place = i / (present.length - 1);
      side = place < 1 / 3 ? "left" : place > 2 / 3 ? "right" : "middle";
    }

    let activeFrames = 0;
    for (let k = a; k < b; k++) {
      if (S.vad[k] >= K.VAD_ON && p.S[k] >= K.ON) activeFrames++;
    }
    // Voices are only matched to faces where two or more share the picture.
    const checked = p.frames.some((f) => f.asdScore != null && f.t >= start - K.EPS && f.t < end);
    const speaking = checked ? b > a && activeFrames >= minFrames : null;
    return { id: p.id, side, speaking, sceneX };
  });
}

/** Present people in [start, end) for prepared shot `S`, sorted left-to-right. */
export function scenePeople(P, S, start, end) {
  return scenePeopleWithX(P, S, start, end).map(({ id, side, speaking }) => ({ id, side, speaking }));
}

/**
 * Scene list derived from `analysis` and `plan`. `scene` is always the number an
 * override can send: the scene's place in `basePlan`, the plan without overrides.
 * It is null where overrides cut or joined scenes, so no number can point elsewhere.
 */
export function buildScenes(analysis, plan, basePlan = plan) {
  const P = prepare(analysis);
  const shots = new Map(P.shots.map((s) => [s.shot.id, s]));
  const near = (a, b) => Math.abs(a - b) <= K.EPS;
  let index = 0;
  return plan.segments.map((seg) => {
    const S = shots.get(seg.shot);
    // The same stretch resolveOverrides reads, so every side listed here can be named there.
    const people = scenePeople(P, S, seg.from ?? seg.start, seg.own ?? seg.end);
    let speaker = null;
    if ((seg.layout === "single" || seg.layout === "slides") && seg.targets.length === 1) {
      const person = people.find((p) => p.id === seg.targets[0]);
      speaker = person ? person.side : null;
    }
    // Both lists are in time order. Walk the original once, including across joins.
    while (basePlan.segments[index]?.start < seg.start - K.EPS) index++;
    const base = basePlan.segments[index];
    return {
      scene: base && near(base.start, seg.start) && near(base.end, seg.end) ? index + 1 : null,
      start: Number(seg.start.toFixed(3)),
      end: Number(seg.end.toFixed(3)),
      layout: SCENE_LAYOUT_MAP[seg.layout] ?? "fit",
      speaker,
      people,
      why: seg.why,
      ...(seg.edited === true ? { edited: true } : {}),
    };
  });
}

export const describeScenes = buildScenes;

// Move a range edge onto a cut one or two frames away, so a rounded time leaves no
// flash of the old framing. A range too short to survive that stays as asked.
function snapRange(plan, from, to) {
  if (!plan.segments.length) return [from, to];
  const cuts = [...plan.segments.map((s) => s.start), plan.segments.at(-1).end];
  const snap = (t) => {
    const cut = cuts.reduce((best, c) => (Math.abs(c - t) < Math.abs(best - t) ? c : best));
    return Math.abs(cut - t) <= NEAR_CUT ? cut : t;
  };
  const a = snap(from), b = snap(to);
  return b - a > NEAR_CUT ? [a, b] : [from, to];
}

/**
 * Compile declarative agent overrides into `edits.js`'s canonical `paint()` override list.
 * All `scene` targets resolve against the unedited base plan so earlier overrides never
 * shift later scene indices.
 */
export function resolveOverrides(analysis, { mode = "auto", autoSplit = true, overrides = [] } = {}) {
  const clean = validateOverrides(overrides);
  if (!clean.length) return [];

  const P = prepare(analysis);
  const planWith = (list) => planVideo(analysis, { v: 1, mode, autoSplit, overrides: list });
  const basePlan = planWith([]);
  // paint() returns a new list. Reuse a plan while the list is unchanged.
  let internal = [], planned = internal, current = basePlan;
  const currentPlan = () => {
    if (planned !== internal) {
      current = planWith(internal);
      planned = internal;
    }
    return current;
  };
  const canNudge = ({ from, to, panel }) => currentPlan().segments.some((s) =>
    (s.layout === "split" || (panel !== 1 && s.layout === "single")) &&
    Math.min(to, s.end) - Math.max(from, s.start) >= K.DT / 2);
  const pendingNudges = [];
  const duration = analysis.duration ?? analysis.length ?? basePlan.segments.at(-1)?.end ?? 0;

  for (const [i, o] of clean.entries()) {
    let from, to;
    if (o.scene !== undefined) {
      const seg = basePlan.segments[o.scene - 1];
      if (!seg) {
        throw invalid(
          `Override scene ${o.scene} is out of range (video has ${basePlan.segments.length} scenes before any override). ` +
          "To change a scene whose number is null, send its start and end.",
        );
      }
      from = seg.from ?? seg.start;
      to = seg.own ?? seg.end; // a flash that joined the scene keeps its own framing
    } else {
      if (o.start >= duration - K.EPS) {
        throw invalid(`Override start ${o.start}s is past the video duration (${duration.toFixed(2)}s).`);
      }
      from = o.start;
      to = Math.min(o.end, duration);
      if (to <= from + 1e-3) continue;
      [from, to] = snapRange(currentPlan(), from, to);
    }

    const offsetKey = o.panel === 1 ? "offsetX2" : "offsetX";
    const hasOffset = o.offsetX !== undefined;

    if (o.speaker === undefined) {
      let patch;
      if (o.layout === "fit") {
        patch = { targetTrackId: null, layout: "fit", offsetX: null, offsetX2: null };
      } else if (o.layout === "split") {
        patch = { targetTrackId: null, layout: "split", ...(hasOffset && { [offsetKey]: o.offsetX }) };
      } else if (o.layout === "follow") {
        patch = { targetTrackId: null, layout: "single", offsetX2: null, ...(hasOffset && { offsetX: o.offsetX }) };
      } else {
        patch = { [offsetKey]: o.offsetX };
      }
      internal = paint(internal, from, to, patch);
      if (hasOffset) {
        const nudge = { n: i + 1, panel: o.panel, layout: o.layout, from, to };
        if (!canNudge(nudge)) pendingNudges.push(nudge);
      }
      continue;
    }

    const normalized = o.speaker === "center" ? "middle" : o.speaker;
    const isSide = normalized === "left" || normalized === "right" || normalized === "middle";
    const overlapping = P.shots.filter((q) => Math.min(to, q.shot.end) - Math.max(from, q.shot.start) >= 1e-3);
    let matchedAny = false;

    for (const S of overlapping) {
      const subFrom = Math.max(from, S.shot.start);
      const subTo = Math.min(to, S.shot.end);
      const people = scenePeopleWithX(P, S, subFrom, subTo);

      let picked = null;
      if (isSide) {
        const sameSide = people.filter((p) => p.side === normalized);
        if (sameSide.length === 1) {
          picked = sameSide[0];
        } else if (sameSide.length > 1) {
          const center = P.area.x + P.area.w / 2;
          picked = [...sameSide].sort((a, b) => Math.abs(a.sceneX - center) - Math.abs(b.sceneX - center))[0];
        }
      } else {
        picked = people.find((p) => p.id === normalized) ??
          (S.byId.get(normalized)?.kind === "person" ? { id: normalized } : null);
      }

      if (!picked) {
        if (o.scene !== undefined || overlapping.length === 1) {
          const avail = people.length ? people.map((p) => `${p.id} (${p.side})`).join(", ") : "none";
          throw invalid(
            `No speaker "${o.speaker}" found in ${o.scene ? `scene ${o.scene}` : `${from}–${to}s`} (available: ${avail}).`,
          );
        }
        continue;
      }

      matchedAny = true;
      internal = paint(internal, subFrom, subTo, {
        layout: "single",
        targetTrackId: picked.id,
        offsetX2: null,
        ...(hasOffset ? { offsetX: o.offsetX } : { offsetX: null }),
      });
    }
    if (!matchedAny) throw invalid(`No speaker "${o.speaker}" found in ${from}–${to}s.`);
  }
  // A later override can add the missing crop.
  for (const nudge of pendingNudges) {
    if (canNudge(nudge)) continue;
    const { n, panel, layout, from, to } = nudge;
    if (panel !== 1) throw invalid(`Override ${n}: offsetX needs a cropped picture. Use layout "follow" or "split", or leave out offsetX.`);
    throw invalid(`Override ${n}: panel 1 needs a split screen, and ${Number(from.toFixed(3))}–${Number(to.toFixed(3))}s has none. ` +
      (layout === "split" ? "Splitting needs two people there." : 'Leave out panel to move the picture, or add layout "split".'));
  }
  return internal;
}

export const compileOverrides = resolveOverrides;

/**
 * Full pure-JS planning entry point shared by `agent.js` (Chrome) and `reframe-video.mjs` (Node fast path).
 * Always clones `analysis` with `out` so `planner.js`'s `PREPARED` WeakMap recomputes geometry for `size`.
 */
export function planForAgent(analysis, { mode = "auto", size, autoSplit = true, overrides = [] } = {}) {
  const clean = validateOverrides(overrides);
  const targetW = size ?? analysis.out?.w ?? (Math.min(analysis.width, analysis.height) >= 1000 ? 1080 : 720);
  const targetH = targetW * 16 / 9;
  const analysisWithOut = { ...analysis, out: { w: targetW, h: targetH } };
  const internal = resolveOverrides(analysisWithOut, { mode, autoSplit, overrides: clean });
  const plan = planVideo(analysisWithOut, { v: 1, mode, autoSplit, overrides: internal });
  const basePlan = internal.length ? planVideo(analysisWithOut, { v: 1, mode, autoSplit, overrides: [] }) : plan;
  const scenes = buildScenes(analysisWithOut, plan, basePlan);
  const needsAnalysis = mode !== "fit" || overridesNeedAnalysis(clean);
  const summary = (!needsAnalysis && !clean.length)
    ? { shots: 1, speakerCuts: 0, layout: "fit", wholePictureScenes: 1 }
    : summarizePlan(plan);
  return { plan, scenes, summary, internal, analysis: analysisWithOut };
}

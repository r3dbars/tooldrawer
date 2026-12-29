// Pure-JS indexed transcript alignment and disjoint interval subtraction helpers
// for Identify Speakers. Zero DOM, zero Node-only imports — shared verbatim
// between the browser bundle and the Node CLI / local MCP runtime.
// No default exports.

function round3Local(n) {
  return Math.round(n * 1000) / 1000;
}

/**
 * Coerce a timestamp while keeping 0, ±Infinity, and finite negatives.
 * `Number(0) || fallback` would treat a real 0 as missing.
 */
export function coerceTimestamp(value, fallback) {
  const n = Number(value);
  if (n === 0) return 0;
  if (Number.isFinite(n) || n === Infinity || n === -Infinity) return n;
  return fallback;
}

/**
 * Inclusive [start, end] for a transcript segment. Zero is a valid end time.
 * Inverted or missing ends collapse to a zero-length cue at start.
 */
export function segmentTimes(seg) {
  const start = coerceTimestamp(seg?.start, 0);
  const end = Math.max(start, coerceTimestamp(seg?.end, start));
  return { start, end };
}

/**
 * Label for an assigned speaker id. Numeric 0 is a real id; null/"" are Unknown.
 */
export function assignedSpeakerLabel(chosenId, labelById) {
  if (chosenId == null || chosenId === "") return "Unknown";
  return labelById.get(chosenId) || chosenId;
}

function assignedRecord(seg, chosenId, labelById, segStart, segEnd) {
  return {
    speakerId: chosenId,
    speaker: assignedSpeakerLabel(chosenId, labelById),
    start: round3Local(segStart),
    end: round3Local(segEnd),
    text: String(seg?.text || "").trim(),
  };
}

/**
 * Verify that `intervals` is finite, non-inverted, sorted, and strictly disjoint
 * (`intervals[k - 1][1] < intervals[k][0] <= intervals[k][1]`).
 */
export function isDisjointCleanIntervals(intervals) {
  let prevEnd = -Infinity;
  for (let i = 0; i < intervals.length; i++) {
    const iv = intervals[i];
    const s = iv[0];
    const e = iv[1];
    if (!Number.isFinite(s) || !Number.isFinite(e) || e < s || (i > 0 && s <= prevEnd)) {
      return false;
    }
    prevEnd = e;
  }
  return true;
}

/**
 * Binary-search + single-pass subtraction of sorted disjoint clean intervals from [a, b].
 * Precondition: `others.length > 0`, `isDisjointCleanIntervals(others)`, `Number.isFinite(a)`, `Number.isFinite(b)`.
 */
export function subtractDisjointIntervals(a, b, others) {
  let lo = 0;
  let hi = others.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (others[mid][1] <= a) lo = mid + 1;
    else hi = mid;
  }
  if (lo >= others.length || others[lo][0] >= b) return [[a, b]];
  if (b <= a) return [];
  const parts = [];
  let cur = a;
  for (let k = lo; k < others.length; k++) {
    const iv = others[k];
    const os = iv[0];
    const oe = iv[1];
    if (os >= b) break;
    if (os > cur) parts.push([cur, os]);
    if (oe >= b) return parts;
    if (oe > cur) cur = oe;
  }
  parts.push([cur, b]);
  return parts;
}

/**
 * Extract typed-array bounds and prefix-max-end tables from sorted diarization turns.
 * Sets `cleanTurns = false` if any turn has non-finite or inverted bounds so callers
 * fall back to the exact linear scan.
 */
export function prepareTurnIndex(sortedTurns) {
  const numTurns = sortedTurns.length;
  let cleanTurns = true;
  let hasZeroLenTurn = false;
  const tStart = new Float64Array(numTurns);
  const tEnd = new Float64Array(numTurns);
  const prefixMaxEnd = new Float64Array(numTurns);
  const prefixMaxEndIdx = new Int32Array(numTurns);
  let maxEnd = -Infinity;
  let maxEndIdx = 0;
  for (let i = 0; i < numTurns; i++) {
    const s = sortedTurns[i].start;
    const e = sortedTurns[i].end;
    if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) {
      cleanTurns = false;
      break;
    }
    if (e === s) hasZeroLenTurn = true;
    tStart[i] = s;
    tEnd[i] = e;
    if (e > maxEnd) {
      maxEnd = e;
      maxEndIdx = i;
    }
    prefixMaxEnd[i] = maxEnd;
    prefixMaxEndIdx[i] = maxEndIdx;
  }
  return { cleanTurns, hasZeroLenTurn, tStart, tEnd, prefixMaxEnd, prefixMaxEndIdx };
}

function pickBestOverlapSpeaker(overlapBySpeaker, firstTurnBySpeaker) {
  let chosenId = null;
  let bestOv = -1;
  let bestStart = Infinity;
  for (const [spkId, ov] of overlapBySpeaker.entries()) {
    const st = firstTurnBySpeaker.get(spkId) ?? Infinity;
    if (ov > bestOv + 1e-6 || (Math.abs(ov - bestOv) <= 1e-6 && st < bestStart)) {
      bestOv = ov;
      bestStart = st;
      chosenId = spkId;
    }
  }
  return chosenId;
}

function assignSegmentLinear(sortedTurns, segStart, segEnd, maxNearestGapSec, overlapBySpeaker, firstTurnBySpeaker) {
  overlapBySpeaker.clear();
  firstTurnBySpeaker.clear();
  for (let i = 0; i < sortedTurns.length; i++) {
    const turn = sortedTurns[i];
    if (turn.end <= segStart) continue;
    if (turn.start >= segEnd) break;
    const ov = Math.min(segEnd, turn.end) - Math.max(segStart, turn.start);
    if (ov > 0) {
      overlapBySpeaker.set(turn.speakerId, (overlapBySpeaker.get(turn.speakerId) || 0) + ov);
      if (!firstTurnBySpeaker.has(turn.speakerId)) firstTurnBySpeaker.set(turn.speakerId, turn.start);
    }
  }
  if (overlapBySpeaker.size > 0) {
    return pickBestOverlapSpeaker(overlapBySpeaker, firstTurnBySpeaker);
  }
  if (!sortedTurns.length) return null;
  let bestDist = Infinity;
  let bestTurn = null;
  for (let i = 0; i < sortedTurns.length; i++) {
    const turn = sortedTurns[i];
    const dist = segEnd < turn.start ? turn.start - segEnd : segStart > turn.end ? segStart - turn.end : 0;
    if (dist < bestDist) {
      bestDist = dist;
      bestTurn = turn;
    }
  }
  return bestTurn && bestDist <= maxNearestGapSec ? bestTurn.speakerId : null;
}

function findNearestTurnSpeaker(
  sortedTurns,
  tStart,
  tEnd,
  prefixMaxEnd,
  prefixMaxEndIdx,
  segStart,
  segEnd,
  maxNearestGapSec,
) {
  const numTurns = sortedTurns.length;
  // First index with tStart[i] > segEnd.
  let lo = 0;
  let hi = numTurns;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tStart[mid] <= segEnd) lo = mid + 1;
    else hi = mid;
  }
  const rightIdx = lo;

  let bestTurn = null;
  let bestDist = Infinity;

  // Any turn i < rightIdx with tEnd[i] >= segStart has dist === 0; pick the earliest index.
  if (rightIdx > 0 && prefixMaxEnd[rightIdx - 1] >= segStart) {
    let zlo = 0;
    let zhi = rightIdx;
    while (zlo < zhi) {
      const mid = (zlo + zhi) >>> 1;
      if (prefixMaxEnd[mid] < segStart) zlo = mid + 1;
      else zhi = mid;
    }
    bestTurn = sortedTurns[zlo];
    bestDist = 0;
  } else {
    if (rightIdx > 0) {
      let leftIdx = prefixMaxEndIdx[rightIdx - 1];
      const leftDist = segStart - tEnd[leftIdx];
      // Preserve earliest-index tie-breaking if IEEE-754 subtraction rounds an earlier turn to the same leftDist.
      if (leftDist <= maxNearestGapSec && leftIdx > 0 && segStart - prefixMaxEnd[leftIdx - 1] === leftDist) {
        let tlo = 0;
        let thi = leftIdx;
        while (tlo < thi) {
          const mid = (tlo + thi) >>> 1;
          if (segStart - prefixMaxEnd[mid] > leftDist) tlo = mid + 1;
          else thi = mid;
        }
        leftIdx = tlo;
      }
      if (leftDist < bestDist) {
        bestTurn = sortedTurns[leftIdx];
        bestDist = leftDist;
      }
    }
    if (rightIdx < numTurns) {
      const rightDist = tStart[rightIdx] - segEnd;
      if (rightDist < bestDist) {
        bestTurn = sortedTurns[rightIdx];
        bestDist = rightDist;
      }
    }
  }

  return bestTurn && bestDist <= maxNearestGapSec ? bestTurn.speakerId : null;
}

/**
 * Assign each transcript segment to the speaker with max temporal overlap (or nearest turn
 * within `maxNearestGapSec`), using an O(T + S + K) sweep-line with exact fallback semantics.
 */
export function assignSegmentsToSpeakers(sortedTurns, turnIndex, transcriptSegments, labelById, maxNearestGapSec) {
  const numTurns = sortedTurns.length;
  const numSegs = transcriptSegments.length;
  const assigned = new Array(numSegs);
  const overlapBySpeaker = new Map();
  const firstTurnBySpeaker = new Map();
  const { cleanTurns, hasZeroLenTurn, tStart, tEnd, prefixMaxEnd, prefixMaxEndIdx } = turnIndex;

  if (numTurns === 0) {
    for (let i = 0; i < numSegs; i++) {
      const seg = transcriptSegments[i];
      const { start: segStart, end: segEnd } = segmentTimes(seg);
      assigned[i] = assignedRecord(seg, null, labelById, segStart, segEnd);
    }
    return assigned;
  }

  if (!cleanTurns) {
    for (let i = 0; i < numSegs; i++) {
      const seg = transcriptSegments[i];
      const { start: segStart, end: segEnd } = segmentTimes(seg);
      const chosenId = assignSegmentLinear(
        sortedTurns,
        segStart,
        segEnd,
        maxNearestGapSec,
        overlapBySpeaker,
        firstTurnBySpeaker,
      );
      assigned[i] = assignedRecord(seg, chosenId, labelById, segStart, segEnd);
    }
    return assigned;
  }

  const segStarts = new Float64Array(numSegs);
  const segEnds = new Float64Array(numSegs);
  let segsSorted = true;
  let prevFiniteS = -Infinity;
  let finiteCount = 0;
  for (let i = 0; i < numSegs; i++) {
    const { start: s, end: e } = segmentTimes(transcriptSegments[i]);
    segStarts[i] = s;
    segEnds[i] = e;
    if (Number.isFinite(s) && Number.isFinite(e)) {
      finiteCount++;
      if (s < prevFiniteS) segsSorted = false;
      else prevFiniteS = s;
    }
  }

  // Positive-length view keeps overlap sweep O(T + S + K) even if zero-length turns exist.
  let posCount = numTurns;
  let posStart = tStart;
  let posEnd = tEnd;
  let posTurns = sortedTurns;
  if (hasZeroLenTurn) {
    posTurns = [];
    for (let i = 0; i < numTurns; i++) {
      if (tEnd[i] > tStart[i]) posTurns.push(sortedTurns[i]);
    }
    posCount = posTurns.length;
    posStart = new Float64Array(posCount);
    posEnd = new Float64Array(posCount);
    for (let i = 0; i < posCount; i++) {
      posStart[i] = posTurns[i].start;
      posEnd[i] = posTurns[i].end;
    }
  }

  let order = null;
  if (!segsSorted) {
    order = new Int32Array(finiteCount);
    let w = 0;
    for (let i = 0; i < numSegs; i++) {
      if (Number.isFinite(segStarts[i]) && Number.isFinite(segEnds[i])) {
        order[w++] = i;
      }
    }
    order.sort((a, b) => (segStarts[a] < segStarts[b] ? -1 : segStarts[a] > segStarts[b] ? 1 : 0));
  }

  // Sweep-line state: `active` holds positive-length turn indices i < startedPtr with posEnd[i] > segStart,
  // strictly ordered by ascending index in sortedTurns.
  const active = [];
  let startedPtr = 0;
  const sweepLen = order ? order.length : numSegs;

  // Hoisted single-speaker fast-path state (avoids per-segment closure & Map allocations).
  let hit = false;
  let singleId = null;
  let singleOv = 0;
  let singleStart = 0;
  let multiSpeaker = false;

  const recordOverlap = (spkId, ov, ts) => {
    if (!hit) {
      hit = true;
      // Match Map SameValueZero key canonicalization (-0 -> +0) used by the baseline overlapBySpeaker Map.
      singleId = spkId === 0 ? 0 : spkId;
      singleOv = ov;
      singleStart = ts;
    } else if (!multiSpeaker && spkId === singleId) {
      singleOv += ov;
    } else {
      if (!multiSpeaker) {
        multiSpeaker = true;
        overlapBySpeaker.clear();
        firstTurnBySpeaker.clear();
        overlapBySpeaker.set(singleId, singleOv);
        firstTurnBySpeaker.set(singleId, singleStart);
      }
      const prevOv = overlapBySpeaker.get(spkId);
      if (prevOv === undefined) {
        overlapBySpeaker.set(spkId, ov);
        firstTurnBySpeaker.set(spkId, ts);
      } else {
        overlapBySpeaker.set(spkId, prevOv + ov);
      }
    }
  };

  for (let k = 0; k < sweepLen; k++) {
    const idx = order ? order[k] : k;
    const segStart = segStarts[idx];
    const segEnd = segEnds[idx];

    if (!order && (!Number.isFinite(segStart) || !Number.isFinite(segEnd))) {
      const chosenId = assignSegmentLinear(
        sortedTurns,
        segStart,
        segEnd,
        maxNearestGapSec,
        overlapBySpeaker,
        firstTurnBySpeaker,
      );
      assigned[idx] = assignedRecord(transcriptSegments[idx], chosenId, labelById, segStart, segEnd);
      continue;
    }

    let chosenId = null;
    if (segEnd > segStart) {
      while (startedPtr < posCount && posStart[startedPtr] <= segStart) {
        if (posEnd[startedPtr] > segStart) active.push(startedPtr);
        startedPtr++;
      }

      if (active.length) {
        let w = 0;
        for (let a = 0; a < active.length; a++) {
          const ti = active[a];
          if (posEnd[ti] > segStart) active[w++] = ti;
        }
        active.length = w;
      }

      hit = false;
      singleId = null;
      singleOv = 0;
      singleStart = 0;
      multiSpeaker = false;

      // 1. Active turns (posStart <= segStart < posEnd) in ascending sortedTurns order.
      for (let a = 0; a < active.length; a++) {
        const ti = active[a];
        const te = posEnd[ti];
        const ov = (segEnd < te ? segEnd : te) - segStart;
        if (ov > 0) recordOverlap(posTurns[ti].speakerId, ov, posStart[ti]);
      }

      // 2. Turns starting strictly inside (segStart, segEnd) in ascending sortedTurns order.
      for (let j = startedPtr; j < posCount && posStart[j] < segEnd; j++) {
        const ts = posStart[j];
        const te = posEnd[j];
        const ov = (segEnd < te ? segEnd : te) - ts;
        if (ov > 0) recordOverlap(posTurns[j].speakerId, ov, ts);
      }

      if (hit) {
        chosenId = multiSpeaker
          ? pickBestOverlapSpeaker(overlapBySpeaker, firstTurnBySpeaker)
          : singleId;
      } else {
        chosenId = findNearestTurnSpeaker(
          sortedTurns,
          tStart,
          tEnd,
          prefixMaxEnd,
          prefixMaxEndIdx,
          segStart,
          segEnd,
          maxNearestGapSec,
        );
      }
    } else {
      chosenId = findNearestTurnSpeaker(
        sortedTurns,
        tStart,
        tEnd,
        prefixMaxEnd,
        prefixMaxEndIdx,
        segStart,
        segEnd,
        maxNearestGapSec,
      );
    }

    assigned[idx] = assignedRecord(transcriptSegments[idx], chosenId, labelById, segStart, segEnd);
  }

  // Handle any non-finite segments omitted from the sorted order array.
  if (order && finiteCount < numSegs) {
    for (let i = 0; i < numSegs; i++) {
      if (assigned[i] !== undefined) continue;
      const segStart = segStarts[i];
      const segEnd = segEnds[i];
      const chosenId = assignSegmentLinear(
        sortedTurns,
        segStart,
        segEnd,
        maxNearestGapSec,
        overlapBySpeaker,
        firstTurnBySpeaker,
      );
      assigned[i] = assignedRecord(transcriptSegments[i], chosenId, labelById, segStart, segEnd);
    }
  }

  return assigned;
}

/**
 * Return a lookup from an assigned segment to the detected turn it was spoken in:
 * its speaker's turn with the most overlap, or else the nearest one. Unknown has none.
 */
export function turnFinder(sortedTurns) {
  const bySpeaker = new Map();
  for (const turn of sortedTurns) {
    let own = bySpeaker.get(turn.speakerId);
    if (!own) bySpeaker.set(turn.speakerId, (own = { turns: [], maxEnd: [] }));
    own.maxEnd.push(Math.max(turn.end, own.maxEnd.at(-1) ?? -Infinity));
    own.turns.push(turn);
  }
  return ({ speakerId, start, end }) => {
    const own = bySpeaker.get(speakerId);
    if (!own) return null;
    const { turns, maxEnd } = own;
    let lo = 0;
    let hi = turns.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (turns[mid].start < end) lo = mid + 1;
      else hi = mid;
    }
    // The next turn to start, then back through every turn that can still reach this segment.
    let best = turns[lo] ?? null;
    let bestOverlap = best ? end - best.start : -Infinity;
    for (let i = lo - 1; i >= 0; i--) {
      const overlap = Math.min(end, turns[i].end) - Math.max(start, turns[i].start);
      if (overlap >= bestOverlap) {
        best = turns[i];
        bestOverlap = overlap;
      }
      if (i > 0 && bestOverlap > maxEnd[i - 1] - start) break;
    }
    return best;
  };
}

/**
 * Build a flat top-2 distinct-speaker max-end segment tree over turns of length >= 0.25s
 * for strict worst-case O(log T) intervening-turn checks with zero DFS backtracking.
 */
export function buildInterveneIndex(sortedTurns, tStart, tEnd) {
  const numTurns = sortedTurns.length;
  let size = 1;
  while (size < numTurns) size *= 2;
  const total = size * 2;
  const max1 = new Float64Array(total);
  const max2 = new Float64Array(total);
  max1.fill(-Infinity);
  max2.fill(-Infinity);
  const spk1 = new Array(total);
  for (let i = 0; i < numTurns; i++) {
    if (tEnd[i] - tStart[i] >= 0.25) {
      max1[size + i] = tEnd[i];
      spk1[size + i] = sortedTurns[i].speakerId;
    }
  }
  for (let i = size - 1; i >= 1; i--) {
    const l = i * 2;
    const r = l + 1;
    const m1L = max1[l];
    const m1R = max1[r];
    if (m1L === -Infinity && m1R === -Infinity) continue;
    if (m1R === -Infinity) {
      max1[i] = m1L;
      spk1[i] = spk1[l];
      max2[i] = max2[l];
    } else if (m1L === -Infinity) {
      max1[i] = m1R;
      spk1[i] = spk1[r];
      max2[i] = max2[r];
    } else if (m1L >= m1R) {
      max1[i] = m1L;
      spk1[i] = spk1[l];
      const other = spk1[l] === spk1[r] ? max2[r] : m1R;
      max2[i] = max2[l] > other ? max2[l] : other;
    } else {
      max1[i] = m1R;
      spk1[i] = spk1[r];
      const other = spk1[r] === spk1[l] ? max2[l] : m1L;
      max2[i] = max2[r] > other ? max2[r] : other;
    }
  }
  return { size, max1, max2, spk1 };
}

/**
 * Return true iff any turn in `sortedTurns` with `speakerId !== excludeSpeakerId`
 * overlaps `[a, b]` by at least 0.25s, assuming `cleanTurns` and `b - a >= 0.25`.
 *
 * Uses the exact IEEE-754 identity:
 *   min(t.end, b) - max(t.start, a) === min(t.end - t.start, t.end - a, b - t.start, b - a).
 */
export function hasInterveningTurn(tStart, index, a, b, excludeSpeakerId) {
  const numTurns = tStart.length;
  let lo = 0;
  let hi = numTurns;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (b - tStart[mid] >= 0.25) lo = mid + 1;
    else hi = mid;
  }
  if (hi === 0) return false;

  const { size, max1, max2, spk1 } = index;
  let l = size;
  let r = size + hi;
  while (l < r) {
    if (l & 1) {
      const bestEnd = spk1[l] === excludeSpeakerId ? max2[l] : max1[l];
      if (bestEnd - a >= 0.25) return true;
      l++;
    }
    if (r & 1) {
      r--;
      const bestEnd = spk1[r] === excludeSpeakerId ? max2[r] : max1[r];
      if (bestEnd - a >= 0.25) return true;
    }
    l >>>= 1;
    r >>>= 1;
  }
  return false;
}

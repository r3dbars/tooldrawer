"""Compare three local filters on cleared speech. Run with --out NEW_DIRECTORY."""

import argparse
import json
from pathlib import Path
import subprocess
import time
import wave

import numpy as np

from repair import CANDIDATES, RATE

ROOT = Path(__file__).resolve().parents[2]
SOURCES = {
    "podcast": "podcast.mp3",
    "radio": "speech/v1/af_heart-radio.mp3",
    "draft": "speech/v1/am_michael-draft.mp3",
    "story": "speech/v1/bf_emma-story.mp3",
}


def speech(relative):
    raw = subprocess.check_output([
        "ffmpeg", "-v", "error", "-nostdin", "-threads", "1", "-i",
        str(ROOT / "public/examples" / relative), "-ac", "1", "-ar", str(RATE),
        "-f", "f32le", "-",
    ])
    x = np.frombuffer(raw, dtype="<f4").astype(float)
    if not np.isfinite(x).all() or not x.any():
        raise ValueError("Expected non-silent speech")
    x *= 0.25 / np.max(np.abs(x))
    # Leave room for reflections after the last audible sound.
    end = np.flatnonzero(np.abs(x) > 0.0025)[-1] + 1
    return np.pad(x[:end], (0, RATE))


def rooms():
    yield "dry", np.ones(1)
    slap = np.zeros(1484)
    slap[0], slap[-1] = 1, 0.48
    yield "slap", slap
    for name, decay, strength, seed in [
        ("office", 0.36, 0.4, 17), ("hall", 0.85, 0.72, 91), ("studio", 0.52, 0.33, 102),
    ]:
        t = np.arange(round(decay * RATE)) / RATE
        h = np.random.default_rng(seed).normal(size=len(t)) * 10 ** (-3 * t / decay)
        h[t < 0.035] = 0
        h *= strength / np.linalg.norm(h)
        h[0], h[177], h[377] = 1, 0.21, -0.14
        if name == "studio":
            # A different early pattern plus high-frequency damping.
            h[177], h[377] = 0, 0
            h[229], h[406] = -0.18, 0.09
            h[1:] = np.convolve(h[1:], [0.25, 0.5, 0.25], mode="same")
        yield name, h


def convolve(x, h):
    n = 1 << (len(x) + len(h) - 2).bit_length()
    return np.fft.irfft(np.fft.rfft(x, n) * np.fft.rfft(h, n), n)[:len(x)]


def roundtrip(path, x):
    if not np.isfinite(x).all() or np.max(np.abs(x)) >= 1:
        raise ValueError("Nonfinite or clipping audio")
    pcm = np.rint(x * 32767).astype("<i2").tobytes()
    with wave.open(str(path), "wb") as out:
        out.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        out.writeframes(pcm)
    with wave.open(str(path), "rb") as saved:
        if saved.getparams()[:4] != (1, 2, RATE, len(x)) or saved.readframes(len(x)) != pcm:
            raise ValueError("WAV round trip failed")
    return np.frombuffer(pcm, dtype="<i2") / 32767.0


def energy(x):
    return np.sum(x ** 2)


def db(a, b):
    return float(10 * np.log10(max(a, 1e-20) / max(b, 1e-20)))


def si_sdr(ref, y):
    projected = ref * (np.sum(ref * y) / energy(ref))
    return db(energy(projected), energy(y - projected))


def scores(dry, wet, y):
    if y.shape != dry.shape or not np.isfinite(y).all() or not y.any():
        raise ValueError("Invalid output")
    # Active 20 ms frames from the dry reference only. Score quiet frames
    # separately so that wiping out soft sounds cannot hide in the average.
    def frames(x):
        return x[:len(x) // 320 * 320].reshape(-1, 320)

    power = np.mean(frames(dry) ** 2, axis=1)
    active = power > power.max() * 1e-4
    quiet = active & (power < power.max() * 0.01)
    if not quiet.any():
        raise ValueError("Missing quiet speech control")
    ref, before, after = (frames(x)[active] for x in (dry, wet, y))
    row = dict(activeLevelDb=db(energy(after), energy(ref)),
               quietLevelDb=db(energy(frames(y)[quiet]), energy(frames(dry)[quiet])),
               peak=float(np.max(np.abs(y))))
    if np.array_equal(dry, wet):
        row["unchanged"] = np.array_equal(dry, y)
        row["dryErrorDb"] = db(energy(y - dry), energy(dry)) if not row["unchanged"] else None
    else:
        # Normalize tail energy by active energy so global attenuation scores zero.
        tail = slice(-RATE + RATE // 20, None)
        row["inputTailDb"] = db(energy(wet[tail]), energy(before))
        row["tailReductionDb"] = row["inputTailDb"] - db(energy(y[tail]), energy(after))
        # Internal pauses are independent of how the final sentence ends.
        pauses = (power < power.max() * 1e-6)
        pauses[np.flatnonzero(active)[-1]:] = False
        pauses[:np.flatnonzero(active)[0]] = False
        if pauses.any():
            row["pauseReductionDb"] = (db(energy(frames(wet)[pauses]), energy(before)) -
                                       db(energy(frames(y)[pauses]), energy(after)))
        row["inputSiSdrDb"] = si_sdr(dry, wet)
        row["siSdrGainDb"] = si_sdr(dry, y) - row["inputSiSdrDb"]
        row["activeSiSdrGainDb"] = si_sdr(ref, after) - si_sdr(ref, before)
    return row


def run(out):
    if ROOT == out or ROOT in out.parents:
        raise ValueError("Keep evidence outside the checkout")
    out.mkdir(parents=True, exist_ok=False)
    rows = []
    for source, relative in SOURCES.items():
        dry = roundtrip(out / f"{source}-dry.wav", speech(relative))
        for room, h in rooms():
            stem = f"{source}-{room}"
            wet = dry if room == "dry" else roundtrip(out / f"{stem}.wav", convolve(dry, h))
            wet.flags.writeable = False
            for name, repair in CANDIDATES.items():
                start = time.perf_counter()
                y = repair(wet)
                elapsed = time.perf_counter() - start
                saved = roundtrip(out / f"{stem}-{name}.wav", y)
                rows.append(dict(source=source, room=room, candidate=name,
                                 seconds=len(wet) / RATE, elapsed=elapsed, **scores(dry, wet, saved)))
    (out / "scores.json").write_text(json.dumps(rows, allow_nan=False, indent=2) + "\n")
    print(f"Scored {len(rows)} outputs in {out}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", required=True, type=Path)
    run(parser.parse_args().out.resolve())

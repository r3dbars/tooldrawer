"""Measures every rendered file with tools the engine does not use (scipy, ffmpeg). Usage: check.py <wav or mp3 dir> [ext]"""
import subprocess, sys, re, pathlib, numpy as np
from concurrent.futures import ThreadPoolExecutor
d = pathlib.Path(sys.argv[1]); ext = sys.argv[2] if len(sys.argv) > 2 else "wav"
def load(f):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", f, "-f", "f32le", "-ac", "2", "-ar", "48000", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, "f4").reshape(-1, 2)
def one(f):
    x = load(f); m = x.mean(1); pk = abs(x).max(); e = subprocess.run(["ffmpeg", "-hide_banner", "-i", f, "-af", "apad=pad_dur=0.4,ebur128=peak=true", "-f", "null", "-"], capture_output=True, text=True).stderr
    lufs = float(re.findall(r"I:\s+(-?[\d.]+|-inf) LUFS", e)[-1]); tp = float(re.findall(r"Peak:\s+(-?[\d.]+|-?inf) dBFS", e)[-1])
    w = np.abs(np.fft.rfft(m)) ** 2; fr = np.fft.rfftfreq(len(m), 1 / 48000); tot = w.sum() + 1e-20
    cen = (w * fr).sum() / tot; low = w[fr < 300].sum() / tot; hi = w[fr > 6000].sum() / tot
    on = np.argmax(abs(x).max(1) > pk * .1) / 48; tail = abs(x[-96:]).max(); corr = np.corrcoef(x[:, 0], x[:, 1])[0, 1]
    flags = [n for n, b in [("CLIP", tp > 0), ("SILENT", pk < .05), ("LATE", on > 60), ("TAIL", tail > .003), ("QUIET", lufs < -24), ("BOOMY", low > .8), ("HISSY", hi > .5), ("DC", abs(m.mean()) > .002), ("PHASE", corr < 0)] if b]
    return f"{f.stem:32s} {len(x)/48000:5.2f}s pk {20*np.log10(pk):5.1f} tp {tp:5.1f} lufs {lufs:6.1f} cen {cen:5.0f} low {low:4.2f} hi {hi:4.2f} on {on:5.1f}ms {' '.join(flags)}"
with ThreadPoolExecutor(3) as ex: print("\n".join(ex.map(one, sorted(d.glob("*." + ext)))))

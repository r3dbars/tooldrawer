"""Offline mono 16 kHz candidates. Each sees only the recording."""

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

RATE = 16000
FRAME = 512
HOP = 128
WINDOW = np.hanning(FRAME)


def single_echo(x):
    """Find one strong, stationary reflection from the real cepstrum."""
    if len(x) < RATE // 2:
        return x.copy()
    size = 1 << (2 * len(x) - 1).bit_length()
    amplitude = np.abs(np.fft.rfft(x, size))
    floor = max(1e-12, amplitude.max() * 1e-6)
    cepstrum = np.fft.irfft(np.log(amplitude + floor))
    start = RATE * 30 // 1000
    delay = start + np.argmax(np.abs(cepstrum[start:RATE // 5]))
    # log|1 + a exp(-i w d)| has a first peak of a/2 at lag d.
    gain = 2 * cepstrum[delay]
    if abs(gain) < 0.12 or abs(gain) > 0.8:
        return x.copy()
    # Stable causal inverse, one delay block at a time.
    y = x.copy()
    for i in range(delay, len(x), delay):
        block = y[i:i + delay]
        block -= gain * y[i - delay:i - delay + len(block)]
    return y


def spectral_tail(z):
    """Estimate per-bin late power from a delayed, decaying energy envelope."""
    power = np.abs(z) ** 2
    late = np.zeros_like(power)
    for t in range(5, len(z)):
        late[t] = 0.82 * late[t - 1] + 0.18 * power[t - 5]
    # Preserve phase. A gain floor limits damage to quiet speech after a vowel.
    gain = np.sqrt(np.maximum(0.16, 1 - 0.22 * late / (power + 1e-12)))
    return z * gain


def weighted_prediction(z):
    """Two iterations of single-channel weighted delayed linear prediction."""
    delay, taps = 4, 12
    start = delay + taps - 1
    if len(z) < start + 4 * taps:
        return z.copy()
    # Bound the working set for the complex normal equations. Bins are independent.
    out = z.copy()
    for b in range(0, z.shape[1], 16):
        band = np.ascontiguousarray(z[:, b:b + 16].T)
        out[start:, b:b + 16] = predict_band(band, delay, taps).T
    return out


def predict_band(band, delay, taps):
    # [frequency, time, tap], last tap is 32 ms behind the target.
    past = sliding_window_view(band[:, :-delay], taps, axis=1).copy()
    target = band[:, delay + taps - 1:]
    estimate = target
    # Floor relative to each bin so silent frames cannot dominate the fit.
    floor = np.maximum(np.mean(np.abs(target) ** 2, axis=1, keepdims=True) * 0.01, 1e-12)
    for _ in range(2):
        weights = 1 / np.maximum(np.abs(estimate) ** 2, floor)
        adjoint = past.conj().transpose(0, 2, 1) * weights[:, None, :]
        normal = np.einsum("fit,ftj->fij", adjoint, past) + 0.05 * target.shape[1] * np.eye(taps)
        rhs = np.einsum("fit,ft->fi", adjoint, target)[..., None]
        filt = np.linalg.solve(normal, rhs)
        estimate = target - np.einsum("fti,fi->ft", past, filt[..., 0])
    return estimate


def overlap_add(x, transform):
    padded = np.pad(x, FRAME)
    frames = sliding_window_view(padded, FRAME)[::HOP]
    spectrum = np.fft.rfft(frames * WINDOW)
    restored = np.fft.irfft(transform(spectrum))
    audio = np.zeros_like(padded)
    weight = np.zeros_like(padded)
    for i, frame in enumerate(restored):
        sl = slice(i * HOP, i * HOP + FRAME)
        audio[sl] += frame * WINDOW
        weight[sl] += WINDOW ** 2
    return audio[FRAME:-FRAME] / weight[FRAME:-FRAME]


CANDIDATES = {
    "single": single_echo,
    "spectral": lambda x: overlap_add(x, spectral_tail),
    "prediction": lambda x: overlap_add(x, weighted_prediction),
}

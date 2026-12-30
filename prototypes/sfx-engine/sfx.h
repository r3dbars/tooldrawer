// sfx.h: a small sound-effects synthesizer. Every sound is computed; there are no samples.
// Header-only, no allocations and no standard library, so the same file builds natively
// (render.cpp) and as WebAssembly (wasm.cpp).
//
// A recipe calls building blocks that add into a stereo mix:
//   tone    sine partials with glide, for soft UI notes and water drops
//   fm      two-operator FM, for bells and electric piano
//   air     noise through a sweeping filter, for swooshes and clicks
//   strike  modal synthesis: a contact pulse rings the modes of a material
//   pluck   Karplus-Strong string or tine
//   Bank    a modal body driven by a continuous signal (rain, rolling, sliding)
// finish() then adds reverb, removes DC, trims, normalizes loudness and fades the ends.
#pragma once

extern "C" {
float sinf(float); float cosf(float); float expf(float); float powf(float, float);
float tanhf(float); float log10f(float); float log2f(float);
}

namespace sfx {

constexpr float SR = 48000.f, PI = 3.14159265358979f, TAU = 2 * PI;
constexpr int MAXN = 48000 * 10;

// The three live controls. 1 is the sound as designed.
struct Params { float pitch = 1, bright = 1, decay = 1; };

inline Params P;
inline int N;                              // samples in the current render
inline float L[MAXN], R[MAXN], W[MAXN];    // dry left, dry right, reverb send
inline float X[MAXN];                      // scratch signal for driven models
inline unsigned rngState = 1;

// ---- helpers ----
inline float clampf(float x, float a, float b) { return x < a ? a : x > b ? b : x; }
inline float absf(float x) { return x < 0 ? -x : x; }
inline float mixf(float a, float b, float t) { return a + (b - a) * t; }
inline float smooth(float t) { t = clampf(t, 0, 1); return t * t * (3 - 2 * t); }
inline float note(float midi) { return 440.f * powf(2.f, (midi - 69) / 12); }
inline float rnd() {                       // 0..1
  rngState ^= rngState << 13; rngState ^= rngState >> 17; rngState ^= rngState << 5;
  return (rngState >> 8) * (1.f / 16777216.f);
}
inline float rnd(float a, float b) { return a + (b - a) * rnd(); }
inline float white() { return rnd() * 2 - 1; }
inline float decayCoef(float t60) { return expf(-6.9078f / (t60 * SR)); }

inline int at(float t) { return int(t * SR) + 48; }   // everything starts 1 ms in, so the opening fade never eats an attack
inline void put(int i, float x, float gl, float gr, float send) {
  L[i] += x * gl; R[i] += x * gr; W[i] += x * send;
}
struct Pan { float l, r; explicit Pan(float p) {      // equal power, p in -1..1
  float a = (clampf(p, -1, 1) + 1) * PI / 4; l = cosf(a) * 1.4142f; r = sinf(a) * 1.4142f; } };

// ---- filters ----
struct Svf {                               // stable while its cutoff moves
  float a = 0, b = 0, g = 0, k = 1, lp = 0, bp = 0, hp = 0;
  void set(float f, float q) {
    f = clampf(f, 20, 20000); float w = PI * f / SR; g = sinf(w) / cosf(w); k = 1 / q;
  }
  void run(float x) {
    float h = 1 / (1 + g * (g + k));
    hp = (x - (g + k) * a - b) * h;
    float v = g * hp; bp = v + a; a = bp + v;
    v = g * bp; lp = v + b; b = lp + v;
  }
};
struct Biquad {
  float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0, z1 = 0, z2 = 0;
  float run(float x) {
    float y = b0 * x + z1; z1 = b1 * x - a1 * y + z2; z2 = b2 * x - a2 * y; return y;
  }
  static Biquad highShelf(float f, float db) {
    float A = powf(10.f, db / 40), w = TAU * f / SR, c = cosf(w), al = sinf(w) * .7071f;
    float s = 2 * __builtin_sqrtf(A) * al, a0 = (A + 1) - (A - 1) * c + s;
    Biquad q;
    q.b0 = A * ((A + 1) + (A - 1) * c + s) / a0; q.b1 = -2 * A * ((A - 1) + (A + 1) * c) / a0;
    q.b2 = A * ((A + 1) + (A - 1) * c - s) / a0; q.a1 = 2 * ((A - 1) - (A + 1) * c) / a0;
    q.a2 = ((A + 1) - (A - 1) * c - s) / a0; return q;
  }
  static Biquad highPass(float f) {
    float w = TAU * f / SR, c = cosf(w), al = sinf(w) * .7071f, a0 = 1 + al;
    Biquad q; q.b0 = q.b2 = (1 + c) / 2 / a0; q.b1 = -(1 + c) / a0; q.a1 = -2 * c / a0; q.a2 = (1 - al) / a0;
    return q;
  }
};

// ---- tone: a sine with a soft attack, exponential decay and optional glide ----
struct Tone {
  float t = 0, f = 440, a = .5f, atk = .004f, d = .3f;
  float from = 1, glide = .02f;            // starts at f*from and settles to f
  float rise = 0;                          // steady rise per second, as in a closing bubble
  float h2 = 0, h3 = 0, pan = 0, send = .15f;
};
inline void tone(Tone o) {
  int s = at(o.t), na = int(o.atk * SR) + 1;
  float d = o.d * P.decay, c = decayCoef(d), e = 1, ph = 0, g = 1, gc = expf(-1 / (o.glide * SR));
  int n = int((d * 1.2f + o.atk) * SR); Pan p(o.pan);
  for (int i = 0; i < n && s + i < N; i++) {
    float f = o.f * P.pitch * (1 + (o.from - 1) * g) * (1 + o.rise * i / SR);
    g *= gc; ph += f / SR; if (ph > 1) ph -= 1;
    float w = ph * TAU, x = sinf(w);
    if (o.h2) x += o.h2 * P.bright * e * sinf(2 * w);
    if (o.h3) x += o.h3 * P.bright * e * sinf(3 * w);
    float env = i < na ? .5f - .5f * cosf(PI * i / na) : (e *= c);
    put(s + i, x * env * o.a, p.l, p.r, o.send);
  }
}

// ---- fm: the modulation index decays faster than the note, so attacks sparkle ----
struct Fm {
  float t = 0, f = 440, ratio = 1, idx = 1, idxd = .1f, a = .5f, atk = .002f, d = .5f;
  float from = 1, glide = .02f, pan = 0, send = .2f;
};
inline void fm(Fm o) {
  int s = at(o.t), na = int(o.atk * SR) + 1;
  float d = o.d * P.decay, c = decayCoef(d), ic = decayCoef(o.idxd * P.decay), e = 1, ie = 1;
  float ph = 0, pm = 0, g = 1, gc = expf(-1 / (o.glide * SR));
  int n = int((d * 1.2f + o.atk) * SR); Pan p(o.pan);
  for (int i = 0; i < n && s + i < N; i++) {
    float f = o.f * P.pitch * (1 + (o.from - 1) * g); g *= gc;
    ph += f / SR; if (ph > 1) ph -= 1;
    pm += f * o.ratio / SR; while (pm > 1) pm -= 1;
    float env = i < na ? .5f - .5f * cosf(PI * i / na) : (e *= c); ie *= ic;
    put(s + i, sinf(TAU * ph + o.idx * P.bright * ie * sinf(TAU * pm)) * env * o.a, p.l, p.r, o.send);
  }
}

// ---- air: filtered noise. peak > 0 makes a swell that crests there; peak = 0 decays ----
enum Kind { BP, LP, HP };
struct Air {
  float t = 0, dur = .2f, f0 = 1000, f1 = 1000, q = .8f, a = .5f, peak = 0;
  float pan0 = 0, pan1 = 0, send = .1f; Kind kind = BP;
};
inline void air(Air o) {
  float dur = o.dur * (o.peak > 0 ? __builtin_sqrtf(P.decay) : P.decay);
  int s = at(o.t), n = int(dur * SR); Svf v; Pan p(o.pan0);
  float lr = log2f(o.f1 / o.f0), k = P.pitch * __builtin_sqrtf(P.bright);
  for (int i = 0; i < n && s + i < N; i++) {
    float u = float(i) / n;
    if (i % 32 == 0) { v.set(o.f0 * powf(2.f, lr * u) * k, o.q); p = Pan(mixf(o.pan0, o.pan1, u)); }
    v.run(white());
    float x = o.kind == BP ? v.bp * v.k : o.kind == LP ? v.lp : v.hp;
    float env = o.peak > 0 ? (u < o.peak ? smooth(u / o.peak) : smooth((1 - u) / (1 - o.peak)))
                           : expf(-6.9f * u) * (i < 24 ? i / 24.f : 1);
    put(s + i, x * env * env * o.a, p.l, p.r, o.send);
  }
}

// ---- strike: modal synthesis ----
struct Mode { float ratio, amp; };
struct Material { const Mode* m; int n; float loss; };   // loss: how much faster high modes die
inline constexpr Mode mGlass[] = {{1,1},{2.32f,.5f},{4.25f,.3f},{6.63f,.16f},{9.38f,.08f}};
inline constexpr Mode mBar[] = {{1,1},{2.756f,.4f},{5.404f,.22f},{8.933f,.1f}};
inline constexpr Mode mMarimba[] = {{1,1},{3.98f,.22f},{9.4f,.07f}};
inline constexpr Mode mWood[] = {{1,1},{1.59f,.6f},{2.14f,.5f},{2.71f,.4f},{3.42f,.3f},{4.35f,.22f},{5.8f,.15f},{7.7f,.1f}};
inline constexpr Mode mPlastic[] = {{1,1},{1.47f,.7f},{2.09f,.5f},{2.93f,.38f},{3.71f,.26f},{5.13f,.2f},{6.9f,.12f}};
inline constexpr Mode mDisc[] = {{1,1},{1.004f,.55f},{1.73f,.45f},{2.33f,.5f},{2.36f,.3f},{3.91f,.3f},{4.11f,.22f},{6.3f,.12f}};
inline constexpr Mode mBowl[] = {{1,1},{1.0045f,.8f},{2.71f,.5f},{2.722f,.4f},{5.03f,.2f},{5.05f,.16f},{7.85f,.07f}};
inline constexpr Material glass{mGlass,5,.3f}, bar{mBar,4,.35f}, marimba{mMarimba,3,.9f}, wood{mWood,8,.55f},
  plastic{mPlastic,7,.5f}, disc{mDisc,8,.12f}, bowl{mBowl,7,.45f};

struct Strike {
  float t = 0; const Material& m = wood; float f = 800, a = .5f;
  float c = .3f;                           // contact time in ms: short is hard and bright
  float d = .1f;                           // seconds for the lowest mode to fall 60 dB
  float rough = 0, pan = 0, wide = .25f, send = .08f;
};
inline void strike(Strike o) {
  constexpr int MAXC = 1024; float ex[MAXC];
  float len = o.c * .001f * SR / P.bright;
  int s = at(o.t), nc = int(clampf(len, 2, MAXC - 1)); float sum = 0;
  for (int i = 0; i < nc; i++) { float w = .5f - .5f * cosf(TAU * (i + .5f) / nc); sum += w; ex[i] = w * (1 + o.rough * white()); }
  for (int i = 0; i < nc; i++) ex[i] /= sum;
  for (int m = 0; m < o.m.n; m++) {
    float f = o.f * P.pitch * o.m.m[m].ratio; Pan p(o.pan + (m ? o.wide * white() : 0));
    if (f > 19000) continue;
    float d = o.d * P.decay / (1 + o.m.loss * (o.m.m[m].ratio - 1));
    float w = TAU * f / SR, r = decayCoef(d), a1 = 2 * r * cosf(w), a2 = -r * r, g = sinf(w) * o.m.m[m].amp * o.a;
    float y1 = 0, y2 = 0; int n = int(d * 1.3f * SR) + nc;
    for (int i = 0; i < n && s + i < N; i++) {
      float y = a1 * y1 + a2 * y2 + (i < nc ? ex[i] * g : 0); y2 = y1; y1 = y;
      put(s + i, y, p.l, p.r, o.send);
    }
  }
}

// ---- Bank: the same modes driven by a continuous signal in X ----
struct Bank {
  static constexpr int MAX = 40; int n = 0; float a1[MAX], a2[MAX], g[MAX], y1[MAX] = {}, y2[MAX] = {};
  void add(float f, float amp, float d) {
    f *= P.pitch; if (f > 19000 || n == MAX) return;
    float r = decayCoef(d * P.decay), w = TAU * f / SR;
    a1[n] = 2 * r * cosf(w); a2[n] = -r * r; g[n] = sinf(w) * amp; n++;
  }
  void add(const Material& m, float f, float amp, float d) {
    for (int i = 0; i < m.n; i++) add(f * m.m[i].ratio, amp * m.m[i].amp, d / (1 + m.loss * (m.m[i].ratio - 1)));
  }
  float run(float x) {
    float s = 0;
    for (int i = 0; i < n; i++) { float y = a1[i] * y1[i] + a2[i] * y2[i] + g[i] * x; y2[i] = y1[i]; y1[i] = y; s += y; }
    return s;
  }
};
inline void clearX() { for (int i = 0; i < N; i++) X[i] = 0; }
inline void bump(float t, float a, float ms) {            // one soft contact, unit area, into X
  int s = at(t), n = int(clampf(ms * .001f * SR / P.bright, 2, 2000));
  for (int i = 0; i < n && s + i < N; i++) X[s + i] += a * (1 - cosf(TAU * (i + .5f) / n)) / n;
}
inline void driveX(Bank& b, float pan, float send, float gain = 1) {
  Pan p(pan); for (int i = 0; i < N; i++) put(i, b.run(X[i]) * gain, p.l, p.r, send);
}

// ---- pluck: Karplus-Strong with fractional tuning, pick position and loop damping ----
struct Pluck { float t = 0, f = 440, a = .5f, d = 1, tone = .5f, pos = .2f, pan = 0, send = .2f; };
inline void pluck(Pluck o) {
  constexpr int MAXD = 2048; static float dl[MAXD];
  float f = o.f * P.pitch, damp = clampf(.5f - .42f * o.tone * P.bright, .03f, .5f);
  float period = SR / f - damp; int n = int(period); float frac = period - n;
  if (n >= MAXD - 2 || n < 4) return;
  float lp = 0, c = clampf(o.tone * .8f * P.bright, .08f, 1), pk = 1e-6f; static float ex[MAXD];
  for (int i = 0; i < n; i++) { lp += c * (white() - lp); ex[i] = lp; }
  int k = int(n * o.pos) + 1;
  for (int i = 0; i < n; i++) { dl[i] = ex[i] - ex[(i + n - k) % n]; pk = absf(dl[i]) > pk ? absf(dl[i]) : pk; }
  float g = powf(10.f, -3 / (f * o.d * P.decay)), z = 0, ap = 0, apx = 0, eta = (1 - frac) / (1 + frac);
  int s = at(o.t), len = int(o.d * P.decay * 1.2f * SR), q = 0; Pan p(o.pan);
  for (int i = 0; i < len && s + i < N; i++) {
    float x = dl[q], y = g * ((1 - damp) * x + damp * z); z = x;
    float v = eta * (y - ap) + apx; apx = y; ap = v;      // allpass gives the fractional delay
    dl[q] = v; if (++q >= n) q = 0;
    put(s + i, x / pk * o.a * (i < 48 ? i / 48.f : 1), p.l, p.r, o.send);
  }
}

// ---- reverb: eight-line feedback delay network, Householder mixing ----
struct Space { float t60 = .5f, size = .5f, damp = .45f, wet = .5f; };
inline void reverb(Space o) {
  constexpr int D = 8, MAXL = 4096; static float dl[D][MAXL], ap[2][512];
  constexpr int base[D] = {1031, 1327, 1523, 1871, 2053, 2311, 2687, 3001}; int len[D], pos[D] = {}, q[2] = {};
  constexpr int apl[2] = {113, 337};
  float g[D], z[D] = {}, t60 = o.t60 * __builtin_sqrtf(P.decay);
  for (int d = 0; d < D; d++) {
    len[d] = int(base[d] * (.25f + o.size)); if (len[d] > MAXL) len[d] = MAXL;
    g[d] = powf(10.f, -3 * len[d] / (t60 * SR)); for (int i = 0; i < MAXL; i++) dl[d][i] = 0;
  }
  for (int a = 0; a < 2; a++) for (int i = 0; i < 512; i++) ap[a][i] = 0;
  Biquad hp = Biquad::highPass(180);
  for (int i = 0; i < N; i++) {
    float x = hp.run(W[i]);
    for (int a = 0; a < 2; a++) { float d = ap[a][q[a]], v = x - .6f * d; ap[a][q[a]] = v; x = d + .6f * v; if (++q[a] >= apl[a]) q[a] = 0; }
    float s = 0, y[D];
    for (int d = 0; d < D; d++) { y[d] = dl[d][pos[d]]; z[d] += (1 - o.damp) * (y[d] * g[d] - z[d]); s += z[d]; }
    s *= 2.f / D;
    for (int d = 0; d < D; d++) { dl[d][pos[d]] = x + z[d] - s; if (++pos[d] >= len[d]) pos[d] = 0; }
    L[i] += o.wet * .5f * (y[0] - y[2] + y[4] - y[6]); R[i] += o.wet * .5f * (y[1] - y[3] + y[5] - y[7]);
  }
}

// ---- finish: clean up, trim, and set loudness ----
inline float loudness(int n) {             // BS.1770 integrated, short sounds padded with silence
  static float pw[MAXN / 4800 + 8]; int hops = n / 4800 + 1;
  for (int h = 0; h < hops + 4; h++) pw[h] = 0;
  for (int c = 0; c < 2; c++) {
    Biquad a{1.53512486f, -2.69169619f, 1.19839281f, -1.69065929f, .73248077f}, b{1, -2, 1, -1.99004745f, .99007225f};
    const float* s = c ? R : L;
    for (int i = 0; i < n; i++) { float y = b.run(a.run(s[i])); pw[i / 4800] += y * y; }
  }
  float gate = 1.1724e-7f, mean = 0;       // -70 LUFS first, then 10 LU below the mean
  for (int pass = 0; pass < 2; pass++) {
    float sum = 0; int k = 0;
    for (int h = 0; h < hops; h++) {
      float m = (pw[h] + pw[h + 1] + pw[h + 2] + pw[h + 3]) / 19200;
      if (m > gate) { sum += m; k++; }
    }
    if (!k) return -99; mean = sum / k; gate = mean * .1f;
  }
  return -.691f + 10 * log10f(mean);
}
constexpr float TARGET_LUFS = -16, PEAK = .84f;           // -1.5 dBFS leaves room for MP3 overshoot

inline int finish() {
  float db = 5 * log2f(P.bright);
  Biquad hp[2] = {Biquad::highPass(45), Biquad::highPass(45)}, sh[2] = {Biquad::highShelf(2500, db), Biquad::highShelf(2500, db)};
  float pk = 0;
  for (int i = 0; i < N; i++) {
    L[i] = sh[0].run(hp[0].run(L[i])); R[i] = sh[1].run(hp[1].run(R[i]));
    float a = absf(L[i]), b = absf(R[i]); if (b > a) a = b; if (a > pk) pk = a;
  }
  if (pk < 1e-6f) return 0;
  int end = N; while (end > 960 && absf(L[end - 1]) < pk * .0009f && absf(R[end - 1]) < pk * .0009f) end--;
  end = end + 480 < N ? end + 480 : N;
  // Spiky sounds reach full scale long before they are loud. Push them up to 6 dB further (9 for long ones)
  // and let a lookahead limiter shave the tips: 1 ms in, 40 ms out.
  float g = powf(10.f, (TARGET_LUFS - loudness(end)) / 20), most = PEAK / pk * (end > SR ? 2.8f : 2.f); if (g > most) g = most;
  float r = 1; constexpr float in = .06f, out = .0005f;
  for (int i = end - 1; i >= 0; i--) {
    float a = absf(L[i]), b = absf(R[i]), top = g * (a > b ? a : b), need = top > PEAK ? PEAK / top : 1;
    r += (1 - r) * in; if (need < r) r = need; W[i] = r;
  }
  r = 1; for (int i = 0; i < end; i++) { r += (1 - r) * out; if (W[i] < r) r = W[i]; L[i] *= r; R[i] *= r; }
  int cap = end == N ? 28800 : 1920, fo = end / 5 < cap ? end / 5 : cap;   // cut off mid-sound: fade slowly
  for (int i = 0; i < end; i++) {
    float e = g; if (i < 24) e *= i / 24.f; if (i >= end - fo) e *= .5f - .5f * cosf(PI * (end - 1 - i) / fo);
    L[i] *= e; R[i] *= e;
  }
  return end;
}

struct Sound {
  const char *id, *group, *name, *about; const char* variant[3]; void (*make)(int v); float len; Space space;
};

inline int render(const Sound& s, int v, Params p) {
  P.pitch = clampf(p.pitch, .25f, 4); P.bright = clampf(p.bright, .25f, 4); P.decay = clampf(p.decay, .25f, 4);
  float want = s.len * (P.decay > 1 ? P.decay : 1) * SR; N = want > MAXN ? MAXN : int(want);
  for (int i = 0; i < N; i++) L[i] = R[i] = W[i] = 0;
  rngState = 2166136261u; for (const char* c = s.id; *c; c++) rngState = (rngState ^ *c) * 16777619u;
  rngState ^= (v + 1) * 2654435761u; if (!rngState) rngState = 1;
  s.make(v); reverb(s.space); return finish();
}

}  // namespace sfx

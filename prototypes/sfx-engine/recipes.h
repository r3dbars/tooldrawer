// recipes.h: the sound set. Each recipe is one function; v picks one of three variants.
// UI and product notes stay in D major so any two of them sit together.
#pragma once
#include "sfx.h"

namespace sfx {

// midi notes used by the set
enum { D4 = 62, E4 = 64, Fs4 = 66, G4 = 67, A4 = 69, B4 = 71, D5 = 74, E5 = 76, Fs5 = 78, G5 = 79, A5 = 81, B5 = 83,
       Cs6 = 85, D6 = 86, E6 = 88, Fs6 = 90, A6 = 93, B6 = 95, D7 = 98 };

// ---- shared phrases ----
inline void pop(float t, float f, float a, float d = .07f, float from = 1.6f) {   // a soft fingertip
  tone({.t = t, .f = f, .a = a, .atk = .0015f, .d = d, .from = from, .glide = .006f, .h2 = .12f, .send = .06f});
  strike({.t = t, .m = plastic, .f = f * 2.3f, .a = a * .16f, .c = .35f, .d = .018f});
}
inline void ting(float t, float f, float a, float d, float pan = 0, float send = .22f) {   // small glass bell
  strike({.t = t, .m = glass, .f = f, .a = a, .c = .28f, .d = d, .pan = pan, .send = send});
}
inline void bell(float t, float f, float a, float d, float pan = 0) {             // warm FM bell
  fm({.t = t, .f = f, .ratio = 3.5f, .idx = .9f, .idxd = .12f, .a = a, .atk = .003f, .d = d, .pan = pan, .send = .3f});
  tone({.t = t, .f = f, .a = a * .5f, .atk = .004f, .d = d * 1.2f, .pan = -pan, .send = .3f});
}
inline void keys(float t, float f, float a, float d, float pan = 0) {             // soft electric piano
  fm({.t = t, .f = f, .ratio = 1, .idx = .8f, .idxd = .5f, .a = a, .atk = .004f, .d = d, .pan = pan, .send = .3f});
  fm({.t = t, .f = f, .ratio = 14, .idx = .16f, .idxd = .07f, .a = a * .5f, .atk = .002f, .d = d * .3f, .pan = pan, .send = .3f});
}
inline void mallet(float t, float f, float a, float d = .5f, float pan = 0) {
  strike({.t = t, .m = marimba, .f = f, .a = a, .c = .7f, .d = d, .pan = pan, .send = .25f});
  strike({.t = t, .m = wood, .f = 430, .a = a * .12f, .c = .8f, .d = .04f, .pan = pan});
}
inline void tine(float t, float f, float a, float d = 1.1f, float pan = 0) {      // kalimba: tine plus its box
  strike({.t = t, .m = bar, .f = f, .a = a, .c = 1.1f, .d = d, .pan = pan, .wide = .1f, .send = .28f});
  tone({.t = t, .f = f, .a = a * .4f, .atk = .003f, .d = d * .8f, .pan = pan, .send = .25f});
  strike({.t = t, .m = wood, .f = 260, .a = a * .25f, .c = 1.2f, .d = .07f, .pan = pan, .send = .2f});
}
inline void snick(float t, float f, float a, float d = .02f, float pan = 0) {     // small plastic latch
  strike({.t = t, .m = plastic, .f = f, .a = a, .c = .14f, .d = d, .rough = .5f, .pan = pan});
  air({.t = t, .dur = .012f, .f0 = 5200, .f1 = 3800, .q = .9f, .a = a * .35f, .pan0 = pan, .pan1 = pan, .send = .04f});
}
inline void thunk(float t, float f, float a, float d = .09f, float c = 1.6f, float pan = 0) {
  strike({.t = t, .m = wood, .f = f, .a = a, .c = c, .d = d, .rough = .3f, .pan = pan, .send = .12f});
  strike({.t = t, .m = plastic, .f = f * 3.1f, .a = a * .4f, .c = c * .45f, .d = d * .45f, .rough = .4f, .pan = pan});   // the part a phone speaker can play
  tone({.t = t, .f = f * .8f, .a = a * .35f, .atk = .002f, .d = d * .9f, .from = 1.5f, .glide = .012f, .send = .05f});
}
inline void bubble(float t, float f, float a, float d, float rise = 6, float pan = 0, float send = .25f) {
  tone({.t = t, .f = f, .a = a, .atk = .002f, .d = d, .rise = rise, .pan = pan, .send = send});
}

// ==== UI ====
inline void tap(int v) {
  if (v == 0) pop(0, 640, .6f, .06f);
  if (v == 1) ting(0, note(A6), .6f, .16f, 0, .1f);
  if (v == 2) strike({.m = wood, .f = 890, .a = .8f, .c = .4f, .d = .06f});
}
inline void toggleOn(int v) {
  if (v == 0) { pop(0, note(D5), .4f, .05f, 1.2f); pop(.055f, note(A5), .6f, .1f, 1.15f); }
  if (v == 1) { ting(0, note(D6), .4f, .1f, -.15f, .1f); ting(.06f, note(A6), .55f, .24f, .15f, .15f); }
  if (v == 2) { snick(0, 1500, .45f); snick(.034f, 2250, .7f, .026f); thunk(.034f, 420, .35f, .04f, .9f); }
}
inline void toggleOff(int v) {
  if (v == 0) { pop(0, note(A5), .45f, .05f, 1.2f); pop(.055f, note(D5), .6f, .09f, 1.25f); }
  if (v == 1) { ting(0, note(A6), .4f, .08f, .15f, .1f); ting(.06f, note(D6), .5f, .18f, -.15f, .12f); }
  if (v == 2) { snick(0, 2100, .45f); snick(.03f, 1300, .6f, .024f); thunk(.03f, 330, .45f, .045f, 1.1f); }
}
inline void success(int v) {
  if (v == 0) { bell(0, note(D5), .35f, .5f, -.2f); bell(.1f, note(A5), .45f, .9f, .2f); }
  if (v == 1) { mallet(0, note(D5), .5f, .4f, -.25f); mallet(.085f, note(Fs5), .5f, .4f); mallet(.17f, note(A5), .65f, .6f, .25f); }
  if (v == 2) { ting(0, note(D6), .35f, .7f, -.3f, .35f); ting(.07f, note(Fs6), .3f, .7f, 0, .35f); ting(.14f, note(A6), .4f, 1.1f, .3f, .4f); }
}
inline void error(int v) {
  if (v == 0) { keys(0, note(Fs4), .5f, .22f, -.1f); keys(.13f, note(Fs4) * .9439f, .6f, .4f, .1f); }
  if (v == 1) for (int i = 0; i < 2; i++) { thunk(i * .11f, 300, .7f, .07f, 1.4f); strike({.t = i * .11f, .m = wood, .f = 620, .a = .3f, .c = .8f, .d = .04f}); }
  if (v == 2) for (int i = 0; i < 2; i++) for (int k = 0; k < 2; k++)
    fm({.t = i * .12f, .f = 233.f * (k ? 1.414f : 1), .ratio = 1, .idx = 1.8f, .idxd = .3f, .a = .3f, .atk = .006f, .d = i ? .24f : .1f, .pan = k ? .2f : -.2f, .send = .1f});
}
inline void notification(int v) {
  if (v == 0) { bell(0, note(A5), .4f, .6f, -.2f); bell(.14f, note(E6), .4f, 1.2f, .2f); }
  if (v == 1) { tine(0, note(D6), .5f, .8f, -.2f); tine(.11f, note(A5), .45f, .8f, .1f); tine(.22f, note(E6), .55f, 1.2f, .25f); }
  if (v == 2) { strike({.m = bowl, .f = note(D5), .a = .5f, .c = .6f, .d = 2.4f, .send = .35f}); ting(.09f, note(A6), .12f, .9f, .2f, .4f); }
}
inline void send(int v) {
  if (v == 0) { air({.dur = .34f, .f0 = 500, .f1 = 4200, .q = 1.1f, .a = .8f, .peak = .55f, .pan0 = -.5f, .pan1 = .6f, .send = .25f});
    tone({.t = .02f, .f = note(A5), .a = .14f, .atk = .09f, .d = .25f, .from = .45f, .glide = .08f, .send = .3f}); }
  if (v == 1) { tone({.f = note(D6), .a = .5f, .atk = .03f, .d = .24f, .from = .4f, .glide = .055f, .h2 = .08f, .send = .3f});
    air({.dur = .2f, .f0 = 1500, .f1 = 6000, .q = 1.5f, .a = .25f, .peak = .5f, .pan0 = -.2f, .pan1 = .5f, .send = .3f}); }
  if (v == 2) { air({.dur = .2f, .f0 = 700, .f1 = 4200, .q = .8f, .a = .7f, .peak = .75f, .pan0 = -.6f, .pan1 = .5f, .send = .15f});
    strike({.t = .165f, .m = wood, .f = 1250, .a = .3f, .c = .3f, .d = .04f, .pan = .5f}); }
}
inline void remove(int v) {
  if (v == 0) { tone({.f = 210, .a = .6f, .atk = .004f, .d = .2f, .from = 3.4f, .glide = .045f, .h2 = .15f}); air({.dur = .16f, .f0 = 2400, .f1 = 300, .a = .3f, .peak = .2f}); }
  if (v == 1) {                                     // paper: a cluster of tiny folds that thins out
    for (int i = 0; i < 46; i++) { float u = rnd(), t = .02f + .34f * u * u;
      air({.t = t, .dur = rnd(.004f, .022f), .f0 = rnd(1400, 6500), .f1 = rnd(1000, 4000), .q = 1.3f, .a = rnd(.15f, .8f) * (1 - .6f * u), .pan0 = rnd(-.5f, .5f), .pan1 = 0, .send = .08f}); }
    thunk(.4f, 240, .5f, .07f, 2.2f); }
  if (v == 2) { air({.dur = .24f, .f0 = 5200, .f1 = 420, .q = 1.2f, .a = .7f, .peak = .3f, .pan0 = .5f, .pan1 = -.3f, .send = .15f}); snick(.2f, 900, .5f, .03f, -.2f); thunk(.2f, 260, .5f, .06f); }
}
inline void keyClick(int v) {
  if (v == 0) { strike({.m = plastic, .f = 760, .a = .7f, .c = .7f, .d = .03f}); strike({.m = wood, .f = 310, .a = .35f, .c = 1.4f, .d = .04f}); }
  if (v == 1) { strike({.m = wood, .f = 1420, .a = .7f, .c = .32f, .d = .026f}); tone({.f = 820, .a = .3f, .atk = .001f, .d = .03f, .from = 1.3f, .glide = .005f, .send = .03f}); }
  if (v == 2) { snick(0, 2600, .5f, .016f); strike({.t = .004f, .m = plastic, .f = 1050, .a = .5f, .c = .4f, .d = .025f}); }
}
inline void sliderTick(int v) {
  if (v == 0) strike({.m = plastic, .f = 1900, .a = .6f, .c = .3f, .d = .014f});
  if (v == 1) strike({.m = bar, .f = 3100, .a = .5f, .c = .16f, .d = .035f});
  if (v == 2) { float t = 0; for (int i = 0; i < 12; i++) { strike({.t = t, .m = plastic, .f = 1500 * powf(2.f, i / 12.f), .a = .35f + .02f * i, .c = .25f, .d = .016f}); t += .042f + .05f * (i - 5.5f) * (i - 5.5f) / 30; } }
}
inline void refresh(int v) {
  if (v == 0) { tone({.f = note(E5), .a = .34f, .atk = .34f, .d = .06f, .from = .42f, .glide = .22f, .h2 = .2f}); pop(.36f, note(A5), .65f, .12f, .6f); }
  if (v == 1) { float t = 0; for (int i = 0; i < 9; i++) { snick(t, 1200 + 90 * i, .14f + .03f * i, .014f); t += .052f - .0035f * i; } ting(t + .05f, note(D6), .5f, .45f, 0, .3f); }
  if (v == 2) { air({.dur = .42f, .f0 = 380, .f1 = 2600, .q = 2.4f, .a = .6f, .peak = .8f, .send = .2f}); bubble(.37f, note(D5), .55f, .11f, 7); bubble(.44f, note(A5), .4f, .1f, 7, .2f); }
}
inline void unlock(int v) {
  if (v == 0) { snick(0, 1250, .4f, .022f); snick(.07f, 1900, .55f, .026f); thunk(.07f, 380, .4f, .05f); bell(.09f, note(A5), .22f, .5f); bell(.15f, note(D6), .25f, .7f, .2f); }
  if (v == 1) { ting(0, note(A5), .35f, .3f, -.2f); ting(.075f, note(D6), .4f, .35f); ting(.15f, note(A6), .5f, .7f, .2f, .3f); }
  if (v == 2) { strike({.m = bar, .f = 720, .a = .4f, .c = .35f, .d = .09f, .rough = .5f}); snick(.045f, 1700, .4f); air({.t = .05f, .dur = .12f, .f0 = 700, .f1 = 1500, .q = 1.5f, .a = .25f, .peak = .6f});
    thunk(.17f, 200, .9f, .13f, 1.5f); strike({.t = .17f, .m = bar, .f = 430, .a = .45f, .c = .5f, .d = .22f, .send = .25f}); }
}
inline void lock(int v) {
  if (v == 0) { snick(0, 1900, .4f, .02f); snick(.055f, 1100, .6f, .026f); thunk(.055f, 290, .65f, .06f); }
  if (v == 1) { ting(0, note(A6), .3f, .14f, .2f); ting(.07f, note(D6), .45f, .3f, 0, .2f); }
  if (v == 2) { air({.dur = .11f, .f0 = 1600, .f1 = 600, .q = 1.5f, .a = .25f, .peak = .7f}); thunk(.1f, 185, 1, .15f, 1.5f); strike({.t = .1f, .m = bar, .f = 360, .a = .5f, .c = .45f, .d = .26f, .send = .3f}); snick(.15f, 1300, .3f); }
}
inline void menuOpen(int v) {
  if (v == 0) { tone({.f = note(A5), .a = .5f, .atk = .012f, .d = .13f, .from = .55f, .glide = .022f, .h2 = .1f}); }
  if (v == 1) { for (int i = 0; i < 4; i++) ting(i * .032f, note(i == 0 ? D6 : i == 1 ? Fs6 : i == 2 ? A6 : D7), .2f + .07f * i, .16f, -.3f + .2f * i, .15f); }
  if (v == 2) { for (int i = 0; i < 3; i++) strike({.t = i * .038f, .m = wood, .f = 640.f + 190 * i, .a = .5f + .1f * i, .c = .45f, .d = .05f, .pan = -.2f + .2f * i}); }
}
inline void copied(int v) {
  if (v == 0) { pop(0, note(A5), .35f, .04f, 1.3f); pop(.075f, note(A5), .6f, .07f, 1.3f); }
  if (v == 1) { ting(0, note(E6), .3f, .09f, -.3f, .1f); ting(.08f, note(E6), .5f, .28f, .3f, .2f); }
  if (v == 2) { for (int i = 0; i < 2; i++) { air({.t = i * .085f, .dur = .06f, .f0 = 2600, .f1 = 5200, .q = .9f, .a = .4f, .peak = .7f}); snick(i * .085f + .045f, 1500.f + 300 * i, .5f); } }
}

// ==== Product moments ====
inline void recordStart(int v) {
  if (v == 0) { keys(0, note(A4), .35f, .2f, -.1f); keys(.09f, note(E5), .5f, .5f, .1f); }
  if (v == 1) { for (int k = 0; k < 2; k++) tone({.t = k * .15f, .f = note(k ? D6 : D5), .a = .45f, .atk = .008f, .d = k ? .3f : .16f, .h3 = .06f, .send = .12f}); }
  if (v == 2) { snick(0, 900, .6f, .03f); thunk(0, 190, .8f, .1f); thunk(.06f, 270, .5f, .06f); strike({.t = .06f, .m = bar, .f = 1250, .a = .15f, .c = .4f, .d = .1f});
    air({.t = .08f, .dur = .75f, .f0 = 1500, .f1 = 4200, .q = .7f, .a = .16f, .peak = .35f});
    tone({.t = .08f, .f = 240, .a = .12f, .atk = .2f, .d = .8f, .from = .3f, .glide = .12f, .h2 = .5f, .h3 = .3f}); }
}
inline void recordStop(int v) {
  if (v == 0) { keys(0, note(E5), .4f, .2f, .1f); keys(.09f, note(A4), .5f, .45f, -.1f); }
  if (v == 1) { for (int k = 0; k < 2; k++) tone({.t = k * .15f, .f = note(k ? D5 : D6), .a = .45f, .atk = .008f, .d = k ? .34f : .14f, .h3 = .06f, .send = .12f}); }
  if (v == 2) { tone({.f = 80, .a = .16f, .atk = .01f, .d = .35f, .from = 3, .glide = .08f, .h2 = .5f, .h3 = .3f}); air({.dur = .16f, .f0 = 3600, .f1 = 700, .a = .18f, .peak = .1f});
    snick(.13f, 1100, .7f, .03f); thunk(.13f, 230, .85f, .1f, 1.5f); strike({.t = .17f, .m = bar, .f = 980, .a = .14f, .c = .5f, .d = .12f}); }
}
inline void thinking(int v) {
  static constexpr int sc[] = {D5, Fs5, A5, B5, D6, E6, A5, Fs5, B5, E6, D6, A5};
  if (v == 0) for (int i = 0; i < 12; i++) { float b = i * .22f, sw = .5f + .5f * sinf(i * .52f); mallet(b, note(sc[i]), .18f + .3f * sw, .45f, .6f * sinf(i * 1.9f)); }
  if (v == 1) for (int i = 0; i < 26; i++) { float t = i * .105f + rnd(0, .05f); bubble(t, rnd(420, 1500), rnd(.1f, .45f), rnd(.05f, .13f), rnd(4, 11), rnd(-.7f, .7f), .4f); }
  if (v == 2) for (int k = 0; k < 7; k++) for (int j = 0; j < 2; j++)      // two slow voices breathing past each other
    tone({.t = k * .4f, .f = note(j ? A5 : D5) * (j ? 1.002f : .998f), .a = j == k % 2 ? .34f : .16f, .atk = .16f, .d = .75f, .h2 = .12f, .pan = (j ? .6f : -.6f) * (k % 2 ? 1.f : -1.f), .send = .45f});
}
inline void done(int v) {
  static constexpr int ch[] = {D4, A4, D5, Fs5, A5};
  if (v == 0) for (int i = 0; i < 5; i++) keys(i * .045f, note(ch[i]), .26f + .03f * i, 1.5f, -.4f + .2f * i);
  if (v == 1) { tine(0, note(A5), .4f, .9f, -.3f); tine(.12f, note(B5), .4f, .9f, 0); tine(.24f, note(D6), .5f, 1.4f, .2f); tine(.255f, note(Fs6), .3f, 1.3f, .35f); tine(.24f, note(D5), .35f, 1.4f, -.2f); }
  if (v == 2) { ting(0, note(D6), .4f, 1.4f, -.2f, .5f); ting(.012f, note(A6), .28f, 1.2f, .2f, .5f); tone({.f = note(D5), .a = .25f, .atk = .01f, .d = 1.2f, .send = .4f}); tone({.f = note(A5), .a = .12f, .atk = .05f, .d = 1.1f, .send = .4f}); }
}
inline void uploaded(int v) {
  if (v == 0) { air({.dur = .36f, .f0 = 400, .f1 = 3600, .q = 1.2f, .a = .5f, .peak = .8f, .pan0 = -.3f, .pan1 = .3f, .send = .3f}); bell(.3f, note(D6), .4f, 1, .1f); bell(.31f, note(A5), .25f, 1, -.2f); }
  if (v == 1) { for (int i = 0; i < 6; i++) { static constexpr int up[] = {D5, E5, Fs5, A5, B5, D6}; mallet(i * .058f, note(up[i]), .2f + .07f * i, i == 5 ? .7f : .22f, -.4f + .16f * i); } }
  if (v == 2) { tone({.f = note(D6), .a = .28f, .atk = .2f, .d = .3f, .from = .35f, .glide = .13f, .send = .3f}); ting(.28f, note(A6), .45f, .9f, .1f, .4f); thunk(.28f, 330, .3f, .06f); }
}
inline void dictationStart(int v) {                  // short, so the microphone does not hear its own cue
  if (v == 0) { tone({.f = note(D5), .a = .4f, .atk = .006f, .d = .13f, .h2 = .15f, .send = .12f}); tone({.t = .07f, .f = note(A5), .a = .5f, .atk = .006f, .d = .22f, .h2 = .12f, .send = .15f}); }
  if (v == 1) { bubble(0, note(A5), .6f, .1f, 5.5f, 0, .12f); ting(.05f, note(E6), .3f, .2f, 0, .12f); }
  if (v == 2) { mallet(0, note(A5), .5f, .14f); mallet(.06f, note(E6), .6f, .22f); }
}
inline void dictationStop(int v) {
  if (v == 0) { tone({.f = note(A5), .a = .4f, .atk = .006f, .d = .12f, .h2 = .15f, .send = .12f}); tone({.t = .07f, .f = note(D5), .a = .5f, .atk = .006f, .d = .24f, .h2 = .12f, .send = .15f}); }
  if (v == 1) { ting(0, note(E6), .3f, .12f, 0, .1f); bubble(.05f, note(A5), .6f, .12f, -3.5f, 0, .12f); }
  if (v == 2) { mallet(0, note(E6), .45f, .12f); mallet(.06f, note(A5), .65f, .24f); }
}
inline void needsYou(int v) {                        // rises to a note that wants an answer
  if (v == 0) { keys(0, note(D5), .35f, .35f, -.2f); keys(.15f, note(E5), .35f, .35f); keys(.3f, note(B5), .5f, .9f, .2f); }
  if (v == 1) { for (int i = 0; i < 2; i++) { tine(i * .42f, note(A5), .45f, .6f, -.2f); tine(i * .42f + .1f, note(Cs6), .5f, .8f, .2f); } }
  if (v == 2) { for (int i = 0; i < 2; i++) strike({.t = i * .16f, .m = wood, .f = 720, .a = .7f, .c = .55f, .d = .09f, .send = .3f}); ting(.36f, note(E6), .35f, .7f, .1f, .35f); }
}
inline void connected(int v) {
  if (v == 0) { snick(0, 1400, .5f); thunk(.004f, 260, .6f, .06f); tone({.t = .03f, .f = note(D5), .a = .35f, .atk = .03f, .d = .45f, .h2 = .2f, .send = .3f}); tone({.t = .1f, .f = note(A5), .a = .3f, .atk = .03f, .d = .6f, .h2 = .1f, .send = .3f}); }
  if (v == 1) { snick(0, 2300, .4f); snick(.022f, 1700, .7f, .03f); strike({.t = .022f, .m = bar, .f = 1180, .a = .3f, .c = .3f, .d = .16f}); thunk(.022f, 340, .5f, .05f); }
  if (v == 2) { fm({.f = note(D5), .ratio = 2, .idx = 1.6f, .idxd = .25f, .a = .4f, .atk = .01f, .d = .55f, .from = .5f, .glide = .035f, .send = .3f}); ting(.12f, note(D7), .2f, .4f, .2f, .4f); }
}
inline void fileDropped(int v) {
  if (v == 0) { air({.dur = .1f, .f0 = 1800, .f1 = 700, .a = .25f, .peak = .5f}); thunk(.075f, 230, .9f, .1f, 2); strike({.t = .13f, .m = wood, .f = 340, .a = .2f, .c = 1.4f, .d = .05f}); }
  if (v == 1) { air({.dur = .09f, .f0 = 3000, .f1 = 1100, .a = .4f, .peak = .6f}); for (int i = 0; i < 9; i++) air({.t = .07f + .008f * i, .dur = .012f, .f0 = rnd(1500, 4500), .f1 = 1500, .q = 1, .a = .6f / (1 + i * .5f)}); thunk(.075f, 310, .5f, .05f, 2.4f); }
  if (v == 2) { bubble(0, note(D5), .6f, .16f, 4, 0, .3f); bubble(.09f, note(A5), .28f, .1f, 6, .25f, .35f); }
}

// ==== Physical and fun ====
// Four-stroke engine: each cylinder fires a pressure pulse at its crank angle into a pipe that
// reflects at the open end. Uneven banks give the V8 its burble.
inline void engineRev(int v) {
  struct Spec { int cyl; float idle, top, pipe[2], refl, tau, low, drive, pops; };
  static constexpr Spec specs[] = {{4, 950, 6900, {5.1f, 5.1f}, .62f, .9f, 1900, 1.5f, .16f}, {8, 720, 5600, {7.4f, 8.3f}, .68f, 1.35f, 1300, 1.9f, .1f}, {1, 1500, 7600, {2.6f, 2.6f}, .45f, .7f, 3000, 1.2f, 0}};
  static constexpr int bankOf[] = {0, 1, 1, 0, 1, 0, 0, 1};               // cross-plane V8 firing order by bank
  const Spec& s = specs[v]; static float dl[2][2048]; for (auto& d : dl) for (float& x : d) x = 0;
  float rpm = s.idle, cyc = .01f, load = 0, pt[8], amp[8] = {}, lp[2] = {}, prev[2] = {}; for (float& x : pt) x = 9;
  Svf body[2][3], out[2], intake; Biquad hp[2] = {Biquad::highPass(70), Biquad::highPass(70)}; int q = 0;
  float len[2]; for (int b = 0; b < 2; b++) { len[b] = clampf(s.pipe[b] * .001f * SR / P.pitch, 8, 2000); body[b][0].set(130 * P.pitch, 1.6f); body[b][1].set(410 * P.pitch, 1.8f); body[b][2].set(1150 * P.pitch, 1.5f); }
  float nz = 0;
  for (int i = 0; i < N; i++) {
    float t = i / SR;                                                      // two blips of the throttle
    float thr = smooth((t - .55f) / .08f) * (1 - smooth((t - .85f) / .07f)) * .6f + smooth((t - 1.45f) / .1f) * (1 - smooth((t - 2.15f) / .08f));
    load += (thr - load) * (thr > load ? .0005f : .0003f);
    float goal = s.idle * (1 + .04f * sinf(t * 9)) + thr * (s.top - s.idle), tc = thr > .1f ? .26f : .42f;
    rpm += (goal - rpm) / (tc * SR);
    float last = cyc; cyc += rpm * P.pitch / 120 / SR; float wrap = cyc >= 1 ? 1 : 0;
    float in[2] = {};
    for (int c = 0; c < s.cyl; c++) {
      float off = float(c) / s.cyl; if ((last < off || wrap) && cyc - wrap >= off && !(last >= off && !wrap)) {
        float rough = .08f + .16f * (1 - load); pt[c] = 0; amp[c] = (.35f + .75f * load) * (1 + rough * white());
        if (load < .12f && rpm > s.top * .42f && rnd() < s.pops) amp[c] = rnd(1.3f, 2.4f);
      }
      if (pt[c] < 9) { float x = pt[c] * expf(1 - pt[c]) * amp[c]; nz += .16f * (white() - nz); in[s.cyl == 8 ? bankOf[c] : 0] += x * (1 + (.3f + .5f * load) * nz); pt[c] += 1000 / (SR * s.tau) * P.pitch; }
    }
    if (wrap) cyc -= 1;
    intake.set((500 + rpm * .16f) * P.pitch, 1.2f); intake.run(white());
    for (int b = 0; b < (s.cyl == 8 ? 2 : 1); b++) {
      float rp = q - len[b]; if (rp < 0) rp += 2048; int k = int(rp); float fr = rp - k;
      float d = mixf(dl[b][k], dl[b][(k + 1) & 2047], fr); lp[b] += .45f * (d - lp[b]);
      dl[b][q] = in[b] - s.refl * lp[b];
      float x = (d - prev[b]) * 5 + d * .35f; prev[b] = d;                 // an open pipe radiates the change in pressure
      float y = x * .5f; for (int k = 0; k < 3; k++) { body[b][k].run(x); y += body[b][k].bp * (.3f + .25f * k); }
      if (i % 32 == 0) out[b].set((s.low + 3200 * load) * P.bright, .75f);
      out[b].run(tanhf(y * s.drive)); float z = hp[b].run(out[b].lp) * .6f + intake.bp * .035f * (load + .1f);
      if (s.cyl == 8) { put(i, z, b ? .55f : 1, b ? 1 : .55f, .06f); } else put(i, z, 1, 1, .06f);
    }
    q = (q + 1) & 2047;
  }
  for (float t = 0; t < N / SR; t += .021f) strike({.t = t + rnd(0, .004f), .m = bar, .f = rnd(2300, 3100), .a = .012f, .c = .2f, .d = .02f});   // valve train
}

inline void marble(int v) {
  clearX(); static constexpr float drop[] = {.34f, .4f, .13f}, rest[] = {.76f, .7f, .55f}; float t = .01f, gap = drop[v], a = 1; int k = 0;
  while (gap > .006f && k++ < 40) {
    bump(t, a, .17f + .08f * (1 - a));                                     // softer hits last a little longer
    strike({.t = t, .m = glass, .f = 5200, .a = .2f * a, .c = .1f, .d = .04f, .pan = -.4f + .02f * k});
    t += gap; gap *= rest[v]; a *= rest[v];
  }
  float end = v == 2 ? 2.7f : t + .55f, lp = 0, turn = 0;                  // then it rolls: tiny random contacts, once around per turn
  for (int i = int(t * SR); i < N && i < int(end * SR); i++) {
    float u = (i / SR - t) / (end - t), sp = 1 - .75f * u; turn += TAU * 9 * sp / SR; lp += .25f * (white() - lp);
    X[i] += (lp * .02f + (rnd() < 700 * sp / SR ? rnd(.02f, .14f) : 0)) * sp * (.6f + .4f * sinf(turn)) * smooth(u * 12) * smooth((1 - u) * 5) * (v == 2 ? 1.3f : .8f);
  }
  Bank b; if (v == 0) { b.add(wood, 690, .7f, .06f); b.add(wood, 1840, .6f, .035f); b.add(240, .35f, .08f); }
  if (v == 1) { b.add(wood, 340, 1, .16f); b.add(wood, 910, .4f, .08f); b.add(225, 1.2f, .28f); b.add(388, .8f, .2f); }
  if (v == 2) { b.add(wood, 780, .7f, .055f); b.add(wood, 2050, .6f, .03f); b.add(260, .3f, .07f); }
  driveX(b, 0, .1f);
}
inline void clink(float t, float f, float a, float d, float pan) {
  strike({.t = t, .m = glass, .f = f, .a = a, .c = .1f, .d = d, .pan = pan, .send = .25f});
  strike({.t = t, .m = glass, .f = f * 1.0035f, .a = a * .6f, .c = .1f, .d = d * .9f, .pan = pan, .send = .25f});    // rims are never quite round
  air({.t = t, .dur = .006f, .f0 = 8000, .f1 = 7000, .a = a * .25f, .pan0 = pan, .pan1 = pan});
}
inline void glassClink(int v) {
  if (v == 0) { clink(0, 1480, .5f, 1.5f, -.35f); clink(.001f, 1790, .45f, 1.3f, .35f); clink(.052f, 1480, .1f, .9f, -.3f); }
  if (v == 1) { clink(0, 2650, .5f, .22f, -.3f); clink(.001f, 3120, .5f, .18f, .3f); clink(.038f, 2650, .18f, .15f, -.3f); strike({.m = wood, .f = 900, .a = .15f, .c = .3f, .d = .03f}); }
  if (v == 2) { static constexpr float tm[] = {0, .19f, .31f, .52f}, fr[] = {1660, 1980, 1480, 2220}; for (int i = 0; i < 4; i++) { clink(tm[i], fr[i], .45f - .06f * i, 1.4f, -.6f + .4f * i); clink(tm[i] + .001f, fr[(i + 1) % 4] * 1.01f, .3f, 1.1f, .5f - .3f * i); } }
}
inline void rainRoof(int v) {                        // drops land on three loose tin sheets; thin metal radiates its high modes best
  static constexpr float rate[] = {150, 26, 620}, big[] = {.8f, 1.3f, .6f};
  for (int sheet = 0; sheet < 3; sheet++) {
    clearX(); float pan = (sheet - 1) * .75f, lp = 0;
    for (float t = 0; t < N / SR; t += -2.3026f * log10f(rnd() + 1e-5f) * 3 / rate[v]) {
      float u = rnd(), size = u * u * u; bump(t, (.1f + .7f * size) * big[v], rnd(.07f, .2f) + size * .22f);
      if (size > .35f) air({.t = t + .002f, .dur = rnd(.01f, .03f), .f0 = rnd(3000, 7000), .f1 = 2500, .q = .7f, .a = size * .16f, .pan0 = pan, .pan1 = pan});
    }
    for (int i = 0; i < N; i++) { lp += .3f * (white() - lp); X[i] += lp * (v == 2 ? .012f : v == 0 ? .004f : .001f); }   // the drops too small to pick out
    Bank b; for (int m = 0; m < 40; m++) { float f = 520 * powf(2.f, m * .107f) * rnd(.95f, 1.05f); b.add(f, rnd(.35f, 1) * f / 1500, rnd(.03f, .09f) / (1 + f / 9000)); }
    driveX(b, pan, .1f);
  }
  for (int i = 0; i < 19200 && i < N; i++) { float e = smooth(i / 19200.f); L[i] *= e; R[i] *= e; W[i] *= e; }
}
inline void keyPress(int v, float t, float vel, float pan, float size) {
  float j = rnd(.95f, 1.05f) / size;
  if (v == 0) {                                      // clicky: the leaf snaps before the key lands
    strike({.t = t, .m = plastic, .f = 3700 * j, .a = .45f * vel, .c = .09f, .d = .016f, .pan = pan});
    strike({.t = t + .011f, .m = plastic, .f = 1080 * j, .a = .8f * vel, .c = .35f, .d = .032f, .rough = .4f, .pan = pan});
    strike({.t = t + .011f, .m = wood, .f = 270 * j, .a = .4f * vel, .c = 1.3f, .d = .05f, .pan = pan});
    strike({.t = t + .012f, .m = bar, .f = 2850 * j, .a = .025f * vel, .c = .3f, .d = .22f, .pan = pan});
    strike({.t = t + .085f, .m = plastic, .f = 3100 * j, .a = .22f * vel, .c = .1f, .d = .014f, .pan = pan});
  } else if (v == 1) {                               // thock: thick caps, damped case
    strike({.t = t, .m = plastic, .f = 520 * j, .a = .9f * vel, .c = .8f, .d = .045f, .rough = .3f, .pan = pan});
    strike({.t = t, .m = wood, .f = 235 * j, .a = .6f * vel, .c = 1.5f, .d = .06f, .pan = pan});
    strike({.t = t + .09f, .m = plastic, .f = 830 * j, .a = .22f * vel, .c = .6f, .d = .025f, .pan = pan});
  } else {                                           // typewriter: type bar on paper over a hard roller
    snick(t, 1300 * j, .3f * vel, .02f, pan);
    strike({.t = t + .024f, .m = bar, .f = 1750 * j, .a = .35f * vel, .c = .15f, .d = .05f, .rough = .6f, .pan = pan});
    strike({.t = t + .024f, .m = wood, .f = 480 * j, .a = .7f * vel, .c = .45f, .d = .05f, .rough = .5f, .pan = pan});
    strike({.t = t + .08f, .m = plastic, .f = 900 * j, .a = .2f * vel, .c = .4f, .d = .025f, .pan = pan});
  }
}
inline void keyboard(int v) {
  float t = .01f; for (int i = 0; i < 15; i++) {
    bool space = i == 5 || i == 10; keyPress(v, t, rnd(.7f, 1), rnd(-.45f, .45f) * (space ? .1f : 1), space ? 1.35f : 1);
    t += i == 5 ? .2f : rnd(.075f, .15f) * (v == 2 ? 1.25f : 1);
  }
  if (v == 2) { ting(t + .05f, 2350, .3f, 1, .4f, .2f); }                  // end of the line
  else { keyPress(v, t + .1f, 1.15f, .5f, 1.2f); }
}
inline void shutter(int v) {
  if (v == 0) {                                      // SLR: mirror up, curtains, mirror back
    thunk(0, 330, .5f, .04f, .9f); snick(.002f, 1500, .4f); air({.dur = .03f, .f0 = 2500, .f1 = 1500, .a = .4f});
    snick(.034f, 3300, .5f, .012f); strike({.t = .034f, .m = bar, .f = 2100, .a = .14f, .c = .15f, .d = .05f});
    snick(.082f, 2900, .5f, .012f); thunk(.105f, 260, .7f, .05f, 1); snick(.105f, 1150, .5f, .025f); strike({.t = .107f, .m = bar, .f = 1450, .a = .12f, .c = .3f, .d = .09f}); }
  if (v == 1) { snick(0, 3600, .5f, .01f, -.1f); strike({.m = bar, .f = 3900, .a = .12f, .c = .12f, .d = .03f}); snick(.021f, 2700, .6f, .012f, .1f); strike({.t = .021f, .m = plastic, .f = 1250, .a = .3f, .c = .4f, .d = .02f}); }
  if (v == 2) { snick(0, 2100, .5f); thunk(.002f, 300, .6f, .045f); snick(.06f, 1300, .6f, .02f); thunk(.06f, 250, .5f, .05f);          // then the motor winds on
    for (int i = 0; i < 26; i++) { float t = .12f + i * .0185f; snick(t, 1700 + 130 * sinf(i * 2.f), .16f, .01f); strike({.t = t, .m = wood, .f = 390, .a = .14f, .c = .7f, .d = .02f}); }
    fm({.t = .11f, .f = 370, .ratio = 2.02f, .idx = 1.6f, .idxd = 6, .a = .1f, .atk = .05f, .d = 1.6f, .from = .5f, .glide = .05f, .send = .05f});
    for (int i = int(.6f * SR); i < N; i++) { float e = 1 - smooth((i / SR - .6f) / .03f); L[i] *= e; R[i] *= e; W[i] *= e; }
    snick(.605f, 1500, .5f); thunk(.605f, 280, .5f, .05f); }
}
inline void coin(int v) {
  if (v == 0) { strike({.m = disc, .f = 3900, .a = .5f, .c = .09f, .d = 1.3f, .send = .15f});                  // thumbnail flick, then the coin turns over
    for (int i = 0; i < 9; i++) air({.t = .03f + i * .062f, .dur = .05f, .f0 = 5200, .f1 = 6200, .q = 2, .a = .05f, .peak = .5f});
    for (int i = int(.62f * SR); i < N; i++) { float e = expf(-(i / SR - .62f) * 45); L[i] = L[i] * e; R[i] = R[i] * e; W[i] *= e; }
    strike({.t = .62f, .m = plastic, .f = 520, .a = .5f, .c = 1.5f, .d = .035f}); }
  if (v == 1) {                                      // dropped on a table: bounces, then spins faster and faster as it settles
    float t = 0, gap = .2f, a = 1; for (int i = 0; i < 4; i++) { strike({.t = t, .m = disc, .f = 4300, .a = .4f * a, .c = .1f, .d = .35f, .send = .12f}); thunk(t, 420, .35f * a, .05f, .6f); t += gap; gap *= .66f; a *= .7f; }
    float s0 = t, T = 1.35f, ph = 0; int k = 0;
    while (t < s0 + T - .012f) { float u = (t - s0) / T, w = 11 * powf(1 - u, -.42f); float amp = (.13f + .06f * sinf(ph)) * (1 - .35f * u);
      strike({.t = t, .m = disc, .f = 4300 + 60 * sinf(k * 1.3f), .a = amp, .c = .13f, .d = .11f, .pan = .4f * sinf(k * .8f), .send = .1f}); strike({.t = t, .m = wood, .f = 640, .a = amp * .8f, .c = .4f, .d = .03f}); t += 1 / w; ph += 1.1f; k++; } }
  if (v == 2) for (int i = 0; i < 9; i++) { float t = i * .06f + rnd(0, .035f), f = rnd(3300, 5600); strike({.t = t, .m = disc, .f = f, .a = rnd(.2f, .45f), .c = .1f, .d = rnd(.12f, .4f), .pan = rnd(-.5f, .5f), .send = .12f}); strike({.t = t, .m = disc, .f = f * 1.21f, .a = .15f, .c = .1f, .d = .15f, .pan = rnd(-.5f, .5f)}); }
}
inline void drawer(int v) {
  bool shut = v == 1; float T = shut ? .34f : v == 2 ? .5f : .46f; clearX(); float lp = 0;     // runners: noise and roller bumps that follow the speed
  for (int i = 0; i < int(T * SR); i++) { float u = i / (T * SR), sp = shut ? .35f + .65f * u : sinf(PI * powf(u, .7f)); lp += .2f * (white() - lp);
    X[i] = (lp * .03f + (rnd() < 260 * sp / SR ? rnd(.03f, .2f) : 0)) * sp; }
  Bank b; if (v == 2) { b.add(bar, 410, .5f, .06f); b.add(bar, 730, .5f, .05f); b.add(bar, 1190, .5f, .05f); } else { b.add(wood, 210, .9f, .06f); b.add(wood, 460, .6f, .04f); }
  driveX(b, 0, .1f, v == 2 ? .7f : .9f);
  if (v < 2) { thunk(T, shut ? 125 : 165, shut ? 1.f : .7f, .12f, 2); strike({.t = T, .m = wood, .f = 390, .a = .5f, .c = .9f, .d = .07f, .rough = .3f, .send = .15f}); if (shut) thunk(T + .06f, 150, .25f, .08f, 2.2f); }
  else { strike({.t = T, .m = bar, .f = 310, .a = .6f, .c = .5f, .d = .2f, .rough = .5f, .send = .2f}); thunk(T, 180, .7f, .09f);
    for (int i = 0; i < 12; i++) { float u = rnd(); strike({.t = T + .01f + .28f * u * u, .m = bar, .f = rnd(1100, 3400), .a = .26f * (1 - u), .c = .16f, .d = rnd(.05f, .22f), .pan = rnd(-.6f, .6f), .send = .15f}); } }
}
inline void lightSwitch(int v) {
  if (v == 0) { strike({.m = plastic, .f = 620, .a = .4f, .c = .7f, .d = .03f}); snick(.026f, 1250, .8f, .03f); thunk(.026f, 230, .6f, .06f, 1); }
  if (v == 1) { snick(0, 1900, .6f, .016f); strike({.t = .003f, .m = plastic, .f = 980, .a = .5f, .c = .4f, .d = .025f}); }
  if (v == 2) { for (int i = 0; i < 7; i++) strike({.t = i * .017f, .m = bar, .f = 3000.f + 170 * (i % 3), .a = .06f + .01f * i, .c = .14f, .d = .035f, .pan = -.1f}); snick(.15f, 1600, .7f, .024f); strike({.t = .15f, .m = bar, .f = 1350, .a = .25f, .c = .3f, .d = .14f, .send = .15f});
    for (int i = 0; i < 6; i++) strike({.t = .25f + i * .035f, .m = bar, .f = 3200, .a = .05f / (1 + i * .4f), .c = .16f, .d = .05f, .pan = .2f}); }
}
inline void waterDrop(int v) {                       // the note is a bubble ringing as it closes
  auto drop = [](float t, float f, float a, float pan, float s) { air({.t = t, .dur = .006f, .f0 = 5000, .f1 = 3000, .a = a * .12f, .pan0 = pan, .pan1 = pan, .send = s}); bubble(t + .018f, f, a, .085f, 9, pan, s); };
  if (v == 0) { drop(0, 780, .6f, 0, .3f); bubble(.075f, 1250, .16f, .05f, 12, .1f, .3f); }
  if (v == 1) { drop(0, 690, .6f, -.3f, .8f); drop(.72f, 940, .45f, .4f, .8f); drop(1.15f, 610, .5f, .05f, .8f); }
  if (v == 2) for (int i = 0; i < 30; i++) { float u = i / 30.f; bubble(i * .042f + rnd(0, .025f), rnd(330, 700) * (1 + .7f * u), rnd(.15f, .5f), rnd(.04f, .1f), rnd(4, 12), rnd(-.4f, .4f), .15f); }
}
inline void singingBowl(int v) {
  static constexpr float f[] = {396, 594, 0}; 
  if (v < 2) { strike({.m = bowl, .f = f[v], .a = .5f, .c = v ? 1.6f : 2.4f, .d = v ? 5.5f : 7.5f, .wide = .5f, .send = .15f}); strike({.m = wood, .f = 300, .a = .08f, .c = 2.5f, .d = .05f}); }
  else { static constexpr int n[] = {D5, A5, B5, Fs5}; for (int i = 0; i < 4; i++) strike({.t = i * .55f, .m = bowl, .f = note(n[i]), .a = .4f, .c = 1.4f, .d = 3.6f, .pan = -.5f + .33f * i, .wide = .4f, .send = .25f}); }
}
inline void plucks(int v) {
  static constexpr int ph[] = {D5, A5, Fs5, B5, A5, E6, D6}; static constexpr float tm[] = {0, .16f, .32f, .48f, .8f, .96f, 1.28f};
  for (int i = 0; i < 7; i++) { float pan = .4f * sinf(i * 2.f), a = i % 2 ? .4f : .5f;
    if (v == 0) tine(tm[i], note(ph[i]), a, 1, pan);
    if (v == 1) pluck({.t = tm[i], .f = note(ph[i] - 12), .a = a, .d = 1.8f, .tone = .55f, .pos = .28f, .pan = pan, .send = .25f});
    if (v == 2) { strike({.t = tm[i], .m = bar, .f = note(ph[i] + 12), .a = a * .6f, .c = .2f, .d = 1.3f, .pan = pan, .send = .3f}); snick(tm[i] - (i ? .012f : 0), 2600, .05f, .01f, pan); } }
}

// ==== the set ====
constexpr Space dry{.25f, .15f, .6f, .35f}, room{.5f, .4f, .5f, .45f}, hall{1.5f, .8f, .4f, .5f}, cave{2.8f, 1, .35f, .7f};
#define UI "UI"
#define PRODUCT "Product moments"
#define PHYSICAL "Physical and fun"
inline constexpr Sound sounds[] = {
  {"tap", UI, "Tap", "The everyday button press.", {"Soft", "Glass", "Wood"}, tap, .5f, dry},
  {"toggle-on", UI, "Toggle on", "Two quick steps up.", {"Soft", "Glass", "Switch"}, toggleOn, .7f, dry},
  {"toggle-off", UI, "Toggle off", "The same two steps, back down.", {"Soft", "Glass", "Switch"}, toggleOff, .7f, dry},
  {"success", UI, "Success", "It worked. Short, bright and finished.", {"Bell", "Marimba", "Glass"}, success, 2, room},
  {"error", UI, "Error", "Something needs fixing, without scolding.", {"Keys", "Knock", "Buzz"}, error, 1.2f, dry},
  {"notification", UI, "Notification", "Something new is waiting.", {"Bell", "Kalimba", "Bowl"}, notification, 3, room},
  {"send", UI, "Send", "A swoosh that leaves to the right.", {"Air", "Whistle", "Paper"}, send, 1.2f, room},
  {"delete", UI, "Delete", "Dropped, crumpled or swept away.", {"Drop", "Crumple", "Sweep"}, remove, 1.1f, dry},
  {"key-click", UI, "Keyboard click", "One key on a touch keyboard.", {"Thock", "Tock", "Crisp"}, keyClick, .4f, dry},
  {"slider-tick", UI, "Slider tick", "One notch, small enough to repeat all day.", {"Plastic", "Metal", "Full drag"}, sliderTick, 1.6f, dry},
  {"refresh", UI, "Pull to refresh", "Tension builds, then lets go.", {"Rubber", "Ratchet", "Bubble"}, refresh, 1.4f, room},
  {"unlock", UI, "Unlock", "A latch gives way.", {"Latch", "Glass", "Vault"}, unlock, 1.6f, room},
  {"lock", UI, "Lock", "Closed and safe.", {"Latch", "Glass", "Vault"}, lock, 1.2f, room},
  {"menu-open", UI, "Menu open", "A menu springs out from under the finger.", {"Bubble", "Glass", "Wood"}, menuOpen, .8f, dry},
  {"copy", UI, "Copy", "One, then its twin.", {"Soft", "Glass", "Paper"}, copied, .8f, dry},

  {"record-start", PRODUCT, "Recording starts", "We are rolling.", {"Keys", "Studio", "Tape deck"}, recordStart, 1.5f, room},
  {"record-stop", PRODUCT, "Recording stops", "And that is saved.", {"Keys", "Studio", "Tape deck"}, recordStop, 1.3f, room},
  {"dictation-start", PRODUCT, "Dictation starts", "Mic is live. Over fast, so you can start talking.", {"Lift", "Drop", "Mallet"}, dictationStart, .7f, dry},
  {"dictation-stop", PRODUCT, "Dictation stops", "The same cue, turned around.", {"Lift", "Drop", "Mallet"}, dictationStop, .7f, dry},
  {"thinking", PRODUCT, "AI thinking", "Quiet motion while the work happens.", {"Marimba", "Bubbles", "Breathing"}, thinking, 4.8f, hall},
  {"done", PRODUCT, "Done", "The big job finished.", {"Chord", "Kalimba", "Glass"}, done, 3, hall},
  {"upload-complete", PRODUCT, "Upload complete", "It rises, then lands.", {"Swoosh", "Steps", "Glass"}, uploaded, 2.2f, room},
  {"needs-you", PRODUCT, "Agent needs you", "A question, not an alarm.", {"Keys", "Kalimba", "Knock"}, needsYou, 2.2f, room},
  {"connected", PRODUCT, "Connected", "Two things snap together.", {"Magnet", "Click", "Hum"}, connected, 1.4f, room},
  {"file-dropped", PRODUCT, "File dropped", "A file lands in the drawer.", {"Felt", "Paper", "Bubble"}, fileDropped, .9f, room},

  {"engine-rev", PHYSICAL, "Engine rev", "Combustion pulses through an exhaust pipe. Two blips.", {"Four", "V8", "Moped"}, engineRev, 3.6f, dry},
  {"marble", PHYSICAL, "Marble on wood", "Drop, bounce, roll.", {"Table", "Hollow box", "Long roll"}, marble, 3.2f, room},
  {"glass-clink", PHYSICAL, "Glass clink", "Two rims touch.", {"Wine", "Tumbler", "Toast"}, glassClink, 2.6f, room},
  {"rain-roof", PHYSICAL, "Rain on a tin roof", "Every drop rings its own patch of metal.", {"Steady", "First drops", "Downpour"}, rainRoof, 6, room},
  {"mechanical-keyboard", PHYSICAL, "Mechanical keyboard", "A quick sentence, then Enter.", {"Clicky", "Thock", "Typewriter"}, keyboard, 4, dry},
  {"camera-shutter", PHYSICAL, "Camera shutter", "Mirror, curtain, mirror.", {"SLR", "Rangefinder", "Motor wind"}, shutter, 1, room},
  {"coin", PHYSICAL, "Coin", "Flipped, dropped or poured out.", {"Flip", "Spin", "Handful"}, coin, 2.6f, room},
  {"drawer", PHYSICAL, "Drawer", "Runners, then the stop.", {"Open", "Close", "Tool chest"}, drawer, 1.4f, room},
  {"light-switch", PHYSICAL, "Light switch", "A small lever with a big spring.", {"Bakelite", "Rocker", "Pull chain"}, lightSwitch, .9f, room},
  {"water-drop", PHYSICAL, "Water drop", "A bubble ringing as it closes.", {"Glass", "Cave", "Pour"}, waterDrop, 3.6f, cave},
  {"singing-bowl", PHYSICAL, "Singing bowl", "Slow beating from a rim that is not quite round.", {"Large", "Small", "Four bowls"}, singingBowl, 7, room},
  {"plucks", PHYSICAL, "Plucked phrase", "Seven notes, three instruments.", {"Kalimba", "Harp", "Music box"}, plucks, 3.6f, hall},
};
constexpr int COUNT = sizeof(sounds) / sizeof(sounds[0]);
}  // namespace sfx

// WebAssembly entry points. The page asks for a sound, then copies the two channels out of memory.
#include "recipes.h"
#define EXPORT extern "C" __attribute__((visibility("default")))
EXPORT int sfx_render(int sound, int variant, float pitch, float bright, float decay) {
  if (sound < 0 || sound >= sfx::COUNT || variant < 0 || variant > 2) return 0;
  return sfx::render(sfx::sounds[sound], variant, {pitch, bright, decay});
}
EXPORT float* sfx_left() { return sfx::L; }
EXPORT float* sfx_right() { return sfx::R; }

// Command line renderer.  sfx list | sfx render <dir> [id] | sfx one <id> <variant 0-2> <pitch> <bright> <decay> <out.wav>
// Writes 48 kHz 16-bit stereo WAVs. "list" prints the sound set as JSON.
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include "recipes.h"
using namespace sfx;

static bool writeWav(const std::string& path, int n) {
  FILE* f = fopen(path.c_str(), "wb"); if (!f) { perror(path.c_str()); return false; }
  uint32_t bytes = n * 4, riff = 36 + bytes, sixteen = 16, rate = 48000, bps = rate * 4; uint16_t pcm = 1, ch = 2, al = 4, bits = 16;
  fwrite("RIFF", 1, 4, f); fwrite(&riff, 4, 1, f); fwrite("WAVEfmt ", 1, 8, f); fwrite(&sixteen, 4, 1, f); fwrite(&pcm, 2, 1, f); fwrite(&ch, 2, 1, f);
  fwrite(&rate, 4, 1, f); fwrite(&bps, 4, 1, f); fwrite(&al, 2, 1, f); fwrite(&bits, 2, 1, f); fwrite("data", 1, 4, f); fwrite(&bytes, 4, 1, f);
  std::vector<int16_t> s(n * 2);
  for (int i = 0; i < n; i++) { s[2 * i] = int16_t(lrintf(clampf(L[i], -1, 1) * 32767)); s[2 * i + 1] = int16_t(lrintf(clampf(R[i], -1, 1) * 32767)); }
  bool ok = fwrite(s.data(), 4, n, f) == size_t(n); return fclose(f) == 0 && ok;
}
static std::string slug(const char* s) { std::string o; for (; *s; s++) o += *s == ' ' ? '-' : char(tolower(*s)); return o; }

int main(int argc, char** argv) {
  std::string cmd = argc > 1 ? argv[1] : "";
  if (cmd == "list") {
    printf("[\n");
    for (int i = 0; i < COUNT; i++) { const Sound& s = sounds[i];
      printf("{\"id\":\"%s\",\"group\":\"%s\",\"name\":\"%s\",\"description\":\"%s\",\"variants\":[\"%s\",\"%s\",\"%s\"]}%s\n", s.id, s.group, s.name, s.about, s.variant[0], s.variant[1], s.variant[2], i + 1 < COUNT ? "," : ""); }
    printf("]\n"); return 0;
  }
  if (cmd == "render" && argc > 2) {
    for (const Sound& s : sounds) for (int v = 0; v < 3; v++) {
      if (argc > 3 && strcmp(argv[3], s.id)) continue;
      auto t0 = std::chrono::steady_clock::now(); int n = render(s, v, {});
      float ms = std::chrono::duration<float, std::milli>(std::chrono::steady_clock::now() - t0).count();
      std::string file = std::string(s.id) + "-" + slug(s.variant[v]);
      if (!writeWav(std::string(argv[2]) + "/" + file + ".wav", n)) return 1;
      printf("%s\t%.3f\t%.1f\n", file.c_str(), n / SR, ms);
    }
    return 0;
  }
  if (cmd == "one" && argc == 8) for (const Sound& s : sounds) if (!strcmp(argv[2], s.id))
    return writeWav(argv[7], render(s, clampf(atoi(argv[3]), 0, 2), {float(atof(argv[4])), float(atof(argv[5])), float(atof(argv[6]))})) ? 0 : 1;
  fprintf(stderr, "usage: sfx list | render <dir> [id] | one <id> <variant 0-2> <pitch> <bright> <decay> <out.wav>\n"); return 2;
}

import { mulberry32 } from "./voice-timeline.js";

// Nine rows of dots per voice, as SVG circles for a 28 by 28 view box. The
// preview button and the closed picker share the mark.
export function voiceMark(v) {
  let rows = {
    Heart:[0,102,255,255,255,126,60,24,0], Nova:[16,16,56,124,511,124,56,16,16],
    George:[0,56,198,257,313,257,198,56,0], Bella:[0,108,108,16,198,16,108,108,0],
    Sky:[0,0,24,36,194,257,254,0,0], Michael:[0,16,56,124,254,124,56,16,0],
    Adam:[16,40,68,130,257,130,68,40,16], Emma:[16,84,56,84,387,84,56,84,16],
    Luna:[0,120,28,14,14,30,190,124,0], Jasper:[0,0,68,170,273,68,170,17,0],
    Rosie:[0,56,56,198,214,198,56,56,0], Bruno:[0,0,14,28,56,112,224,0,0],
  }[v.name];
  if (!rows) {
    // Deterministic symmetric 9x9 glyph for voices without a handcrafted mark.
    rows = [0];
    for (let y = 1; y < 8; y++) {
      let bits = 0;
      for (let x = 0; x <= 4; x++) {
        if (mulberry32((v.seed || 7) * 97 + y * 13 + x) > 0.56) bits |= (1 << x) | (1 << (8 - x));
      }
      rows.push(bits);
    }
    rows.push(0);
  }
  let dots = "";
  rows.forEach((bits,y) => {
    for (let x=0; x<9; x++) if (bits & (1<<x))
      dots += '<circle cx="'+(x*3+(v.name==="Heart"?3.5:2))+'" cy="'+(y*3+2)+'" r="1.22"/>';
  });
  return dots;
}

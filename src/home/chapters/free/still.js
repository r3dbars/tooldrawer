// Reduced motion: both sides at once, as two tags that hang still. Side by side on a wide screen, one below the other on a tall one.
import { makeTag, hangs, BELOW } from './tag.js';
import { clamp, mix } from '../../engine/ease.js';

export const hangBoth = (S, c) => {
  const front = makeTag(c.group), rear = makeTag(c.group), sides = [{ el: c.$('.face'), tag: front, at: front.face }, { el: c.$('.back'), tag: rear, at: rear.back }];
  sides.forEach(s => { s.tag.upper.visible = false; });
  return f => {
    const w = f.box('.face').w, { facing, lean } = hangs(f.tall);
    sides.forEach((s, i) => {
      const x = f.vw / 2 + (f.tall ? -.06 : i ? .57 : -.6) * w, y = f.tall ? (1.02 + 1.7 * i) * w : f.vh * .53;
      // On a tall screen the second cord runs up behind the first tag.
      s.tag.o.position.set(x, 0, f.tall ? -.1 * w * i : 0); s.tag.o.scale.setScalar(w);
      s.tag.hang({ x: 0, y: y / w - BELOW, tilt: 0, yaw: facing + Math.PI * i, lean: (i ? -1 : 1) * lean }); s.tag.shine(f.c.x + x, -(f.y0 + y), w); S.print(f, s.el, s.at, 1);
    });
    const here = 1 - clamp(Math.abs(f.y0 + f.vh / 2 - f.scroll - S.vh / 2) / S.vh);
    S.lampTo(f.vw / 2 - .2 * w, f.y0 + (f.tall ? 1.1 : .1) * w, .8 * w, here, 3 * (w / 522) / f.u); S.ambient(mix(.32, .15, here)); S.sky(1 - here);
  };
};

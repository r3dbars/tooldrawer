// The measurements of the picture. Units: a video of 1600 by 900, y down. markup.mjs reads some of them too, so nothing in here may need a browser.
export const SET = { w: 1600, h: 900, tall: 900 * 9 / 16 };
export const TABLE = { top: 711, front: 807 };                                  // the pale surface, and where its front begins

// The drawings: the top left corner, how many units one px of the file is, and the size of the file in px.
export const HOST = { x: 911, y: 81, k: .94, w: 573, h: 673 };
export const MIC = { x: 885.7, y: 430.7, k: .94, w: 180, h: 312 };              // stands by itself, so it stays there when the host leans. Left of the captions
export const COHOST = { x: 76.7, y: 257.8, k: 1.341, w: 560, h: 373 };
export const LAMP = { x: 25, y: 0, k: 1.667, w: 113, h: 125 };

// On the drawing of the host, in its px: the eyes, and where the head turns on the neck.
export const EYES = [[226, 258], [328, 237]], NECK = [280, 438];
export const LOOKS_FROM = [HOST.x + 277 * HOST.k, HOST.y + 248 * HOST.k];        // the point between the eyes, in the picture

// The middle of the frame when it follows the host, and when someone moves it to the co-host.
export const TALKING = 1168, ASLEEP = 493;

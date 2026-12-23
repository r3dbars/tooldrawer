// The page's six inks as paint that no light falls on, and the pattern of its dots. What is made with these sets its own dots, and the stage leaves them alone.
import { THREE } from '../../engine/forms.js';

// Each of these comes out of the stage as one solid colour of the page. One hundredth more or less, and there are dots of the next colour in it.
export const INK = {
  black: [0, 0, 0], deep: [.0364, .0364, .0364], blue: [.214, .214, .214], pale: [.6415, .6415, .6415], white: [2, 2, 2], orange: [1, .07, .01],
};
export const paint = name => new THREE.MeshBasicMaterial({ color: new THREE.Color(...INK[name]), toneMapped: false });

// For shaders: DEEP, BLUE and the others, and threshold(), which says how full of ink a place has to be, 0 to 1, for the dot at this pixel to be set.
// The pattern is the stage's own. It lies still in the window. `slide` moves it by whole dots, for things that move along with the page.
// It repeats after 8 dots. Counting on from there would lead to numbers so big that they get rounded, and to single dots of the wrong ink.
export const DOTS = `${Object.entries(INK).map(([name, rgb]) => `const vec3 ${name.toUpperCase()}=vec3(${rgb.map(v => v.toFixed(4))});`).join('\n')}
float b2(vec2 a){a=floor(a);return fract(a.x/2.+a.y*a.y*.75);}
float threshold(float slide){vec2 a=mod(floor(gl_FragCoord.xy)+vec2(0.,slide),8.);return b2(.25*a)*.0625+b2(.5*a)*.25+b2(a)+.008;}`;

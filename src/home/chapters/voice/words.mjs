// Every word of this chapter that is said out loud. markup.mjs prints them, film.js gives them their times.

// The script, line by line as it stands on the page. It explains the tool that is reading it.
export const SCRIPT = [
  'Hi. Nobody recorded this.',
  'Someone typed it into',
  'ToolDrawer, and now',
  'Text to Speech is reading it',
  'out loud. Paste in a script,',
  'a story or a whole article,',
  'pick a voice, and save the',
  'recording. It’s free, and it',
  'runs on your own device.',
];
// The same words as they come out of the megaphone: one piece at a time, enormous, and never more than an eye takes in at a glance.
export const PIECES = [
  'Hi.', 'Nobody', 'recorded', 'this.',
  'Someone', 'typed it into', 'ToolDrawer,', 'and now', 'Text to Speech', 'is reading', 'it out loud.',
  'Paste in', 'a script,', 'a story', 'or a whole', 'article,', 'pick a voice,', 'and save', 'the recording.',
  'It’s free,', 'and it runs', 'on your own', 'device.',
];
export const HEADLINE = 'Hear it.';

// Whoever is picked says "Hi, I'm Emma. Want me to read that for you?" The name comes out between the first of these and the second.
export const GREETING = ['Hi, I’m', 'Want me', 'to read that', 'for you?'];

// `is` describes the voice in one word. `weight` is how heavy its letters are when they come out: a deep voice is black, an airy one is thin.
// `tilt` is how it holds the megaphone, in radians, up or down. The first one reads until somebody picks another.
export const VOICES = [
  { id: 'heart', name: 'Heart', is: 'Warm', weight: 580, tilt: 0 },
  { id: 'bella', name: 'Bella', is: 'Soft', weight: 360, tilt: -.08 },
  { id: 'nova', name: 'Nova', is: 'Bright', weight: 660, tilt: .16 },
  { id: 'sky', name: 'Sky', is: 'Airy', weight: 230, tilt: .1 },
  { id: 'michael', name: 'Michael', is: 'Deep', weight: 880, tilt: -.14 },
  { id: 'adam', name: 'Adam', is: 'Crisp', weight: 740, tilt: .03 },
  { id: 'emma', name: 'Emma', is: 'British', weight: 430, tilt: .05 },
  { id: 'george', name: 'George', is: 'British', weight: 520, tilt: -.03 },
];

// Everything that can come out of the megaphone, in the order it stands in the page. The commas stay in the small lines: as tall as a hand, one looks like a sentence that was cut off.
export const SHOUTS = [...PIECES.map(says => says.replace(/,$/, '')), ...GREETING, ...VOICES.map(v => v.name + '.'), HEADLINE];

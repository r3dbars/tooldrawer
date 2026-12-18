// How Who Said What labels words from the model's speaker turns, shared with the quality
// benchmark (scripts/bench) so it scores the labels the panel shows. Pure, no imports.

// The first turn that spans a moment in seconds, or undefined.
export const turnAt = (turns, t) => turns.find((turn) => turn.start <= t && turn.end >= t);
// The panel's speaker for a model turn id: 0 is A, 1 is B.
export const speakerLabel = (id) => id % 2;

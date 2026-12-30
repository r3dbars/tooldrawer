// Speech alone still loses up to 0.05 dB. Below this much, saying "music
// removed" would be wrong. The cut-off has not been checked by ear.
const LEAST_MUSIC_DB = 0.5;

export const foundMusic = ({ musicRemovedDb }) => musicRemovedDb >= LEAST_MUSIC_DB;

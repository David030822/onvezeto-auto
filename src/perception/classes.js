// What the perception network tells apart (M4.3). Index 0 is "nothing here"; detect() takes it
// as its background class. The light classes are the state of a vehicle signal head facing the
// camera; heads seen from behind are background, like any other pole.
export const CLASSES = Object.freeze(['background', 'car', 'pedestrian', 'light red', 'light yellow', 'light green']);
export const CLASS = Object.freeze({ background: 0, car: 1, pedestrian: 2, red: 3, yellow: 4, green: 5 });
/** Names for the UI (Hungarian, CLAUDE.md rule 5). */
export const CLASS_NAMES_HU = Object.freeze(['háttér', 'autó', 'gyalogos', 'piros lámpa', 'sárga lámpa', 'zöld lámpa']);

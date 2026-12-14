// What the perception network tells apart (M4.3). Index 0 is "nothing here"; detect() takes it
// as its background class. The light classes are the state of a vehicle signal head facing the
// camera; heads seen from behind are background, like any other pole.
export const CLASSES = Object.freeze(['background', 'car', 'pedestrian', 'light red', 'light yellow', 'light green']);
export const CLASS = Object.freeze({ background: 0, car: 1, pedestrian: 2, red: 3, yellow: 4, green: 5 });
/** Names for the UI (Hungarian, CLAUDE.md rule 5). */
export const CLASS_NAMES_HU = Object.freeze(['háttér', 'autó', 'gyalogos', 'piros lámpa', 'sárga lámpa', 'zöld lámpa']);

/**
 * Where each class can be, in metres above the road, for the point detect() locates with the depth
 * image (David's test round, 2026-12-14: red boxes on speed-limit signs and trees, people in tree
 * crowns). A vehicle signal head spans 3.25–4.2 m on its post; a sign's plate and a pedestrian
 * signal 2.2–2.8 m; cars and people stand on the road or the 15 cm kerb. Prior knowledge of the
 * classes, like their names: nothing from the simulator at run time.
 */
export const CLASS_HEIGHTS = Object.freeze([null, [-0.5, 2.6], [-0.5, 2.4], [2.9, 5.5], [2.9, 5.5], [2.9, 5.5]]);

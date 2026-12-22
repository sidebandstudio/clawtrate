// The one rule for a computer's own name on a screen. The app, its desktop host and the engine's
// sentences all use it, so nothing here may need Node or a DOM.

const LOCAL = /\.local\.?$/i;
const plain = (name: string): string => name.replace(LOCAL, "").trim();

/**
 * A computer's own name as it is shown: "studio" for `studio.local`. Where a different name in
 * `known`, the computers shown beside it, would then read the same, both keep the full one. Never
 * for a name a person gave, nor for one that is kept, compared, or used to reach the computer.
 */
export function shownComputer(name: string, known: readonly string[] = []): string {
  const short = plain(name);
  const alike = (other: string) =>
    other !== name && plain(other).toLowerCase() === short.toLowerCase();
  return short === "" || known.some(alike) ? name : short;
}

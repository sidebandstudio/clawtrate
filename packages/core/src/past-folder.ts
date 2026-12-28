// On its own and importing nothing: `actions.ts` reads it, and `state-bounds.ts`, which
// `command-title.ts` leads to, is built from constants of `actions.ts`.

/** A `cd` to a folder that is written out, up to the command after it. */
const TO_FOLDER =
  /^\s*cd[ \t]+(?:--[ \t]+)?(?:"(?:[^"`$\\]|\\.|\$(?!\())*"|'[^']*'|\\.|[^\s;&|<>()"'`\\])+[ \t]*(?:&&|;|\r?\n)\s*/u;

/** A command from what it does on: without the change of folder before it, where more follows. */
export function pastFolder(command: string): string {
  let rest = command;
  for (let found = TO_FOLDER.exec(rest); found; found = TO_FOLDER.exec(rest)) {
    const after = rest.slice(found[0].length);
    if (after.trim() === "") break;
    rest = after;
  }
  return rest;
}

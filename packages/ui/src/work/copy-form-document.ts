// The one thing of a page the Markdown parser asks for as it loads in the copy form's worker: an
// element to decode a named character reference through (`&amp;`, `&not;`), which the browser
// build of `decode-named-character-reference` makes as it loads. A worker has no page, so the
// element here answers from the table that package's own build for workers reads, which gives
// the same character, or none, for every reference.

import { characterEntities } from "character-entities";

const own = {}.hasOwnProperty;

if (typeof document === "undefined")
  (globalThis as { document?: unknown }).document = {
    createElement: () => {
      let text = "";
      return {
        // Set as `&name;`: the character the name stands for, or the reference unchanged.
        set innerHTML(reference: string) {
          const name = reference.slice(1, -1);
          text = own.call(characterEntities, name) ? characterEntities[name]! : reference;
        },
        get textContent() {
          return text;
        },
      };
    },
  };

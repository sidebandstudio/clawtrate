// The element the copy form's worker gives the Markdown parser to decode character references
// through (#1370, F-641): read as the parser's browser build reads it, it gives the same answer
// as the build for workers, a lookup in the same table, for every reference.
import { characterEntities } from "character-entities";
import { expect, it } from "vitest";
import "../src/work/copy-form-document.ts";

/** The browser build's decode, as `decode-named-character-reference` writes it. */
function decode(value: string): string | false {
  const element = document.createElement("i");
  const reference = `&${value};`;
  element.innerHTML = reference;
  const character = element.textContent;
  if (character.charCodeAt(character.length - 1) === 59 && value !== "semi") return false;
  return character === reference ? false : character;
}

it("F-641: a named reference decodes to its character, and any other to none, as in a worker build", () => {
  expect(decode("amp")).toBe("&");
  expect(decode("not")).toBe("¬");
  expect(decode("semi")).toBe(";");
  expect(decode("notit")).toBe(false);
  expect(decode("nonsense")).toBe(false);
  for (const [name, character] of Object.entries(characterEntities))
    expect(decode(name), name).toBe(character);
});

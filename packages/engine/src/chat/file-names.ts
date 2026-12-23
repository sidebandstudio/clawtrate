// How a file from a chat is named (#4187). Whoever attached it chose the name, so in every line the
// bot is told it stands in quotes: no name reads as the person's words or as Clawtrate's.
import { quotedName } from "@clawtrate/agents";

/** A file's name as a sent file's can be (`nameRefusal`): its end is kept, with the ending. */
export function nameOf(name: string): string {
  const letters = [...name.replace(/[/\\:\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").trim()];
  while (Buffer.byteLength(letters.join("")) > 200) letters.shift();
  const kept = letters.join("").trim();
  return /^\.{0,2}$/.test(kept) ? "file" : kept;
}

/** Those names in a line that the bot is told and its person reads. */
export const saidNames = (names: readonly string[]): string =>
  names.map((name) => (name.trim() === "" ? "a file" : quotedName(nameOf(name)))).join(", ");

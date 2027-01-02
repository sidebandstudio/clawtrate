// A shell command taken apart as both bash and zsh read it, and only in what the two read alike:
// words, quotes, parts joined by `&&`, `||`, `;` or `|`, `2>&1` and output thrown away. A second line,
// a variable, a `$(…)`, a comment, a job in the background, any other redirect or an escaped
// character isn't read. And the words of one call, against what its program may be given (`looks.ts`).

import { lstatSync } from "node:fs";
import { dirname } from "node:path";
import { leadsOut, systemPath } from "../paths.ts";

/** A word as the program gets it. `open`: it holds a `*` or `?` the shell fills in. */
export interface Word {
  readonly text: string;
  readonly open: boolean;
}
interface Part {
  readonly words: readonly Word[];
  /** What joins it to the part before; none for the first. */
  readonly after: string | undefined;
}

/** Longer than this, a command isn't read. */
const COMMAND_MAX_CHARS = 10_000;

/** What may stand outside quotes: nothing either shell gives a meaning of its own. */
const BARE = /[\p{L}\p{N}_./:,@%+\-=!*?~]/u;
const NOWHERE = /^(?:[12]?> ?\/dev\/null|2>&1)(?=[\s;|]|$)/u;

/** The parts of `command`, or undefined when some of it isn't read here. */
export function readParts(command: string): Part[] | undefined {
  // Only what a shell takes off as well: any other space at an end belongs to a name.
  const given = command.replaceAll(/^[ \t\n]+|(?<![ \t\n])[ \t\n]+$/gu, "");
  if (given === "" || given.length > COMMAND_MAX_CHARS) return undefined;
  // Characters that show as nothing, or that only some shells take as a space.
  if (/[^\P{C}\t]|[^\P{Z} ]/u.test(given)) return undefined;
  const parts: Part[] = [];
  let words: Word[] = [];
  let after: string | undefined;
  let word: { text: string; open: boolean } | undefined;
  const endWord = () => {
    if (word !== undefined) words.push({ text: word.text, open: word.open });
    word = undefined;
  };
  for (let at = 0; at < given.length;) {
    const rest = given.slice(at);
    const char = rest[0]!;
    if (char === " " || char === "\t") {
      endWord();
      at += 1;
      continue;
    }
    const joint = /^(?:&&|\|\||[;|])/u.exec(rest)?.[0];
    if (joint !== undefined) {
      endWord();
      if (words.length === 0) return undefined;
      parts.push({ words, after });
      [words, after] = [[], joint];
      at += joint.length;
      continue;
    }
    if (word === undefined) {
      const thrown = NOWHERE.exec(rest)?.[0];
      if (thrown !== undefined && words.length > 0) {
        at += thrown.length;
        continue;
      }
      // `~` leads home, and zsh reads `=name` as where a program is.
      if (char === "~" || char === "=") return undefined;
    }
    word ??= { text: "", open: false };
    if (char === "'") {
      const end = given.indexOf("'", at + 1);
      if (end === -1) return undefined;
      word.text += given.slice(at + 1, end);
      at = end + 1;
      continue;
    }
    if (char === '"') {
      const quoted = /^"((?:[^"\\$`]|\\[^\n])*)"/u.exec(rest);
      if (quoted === null) return undefined;
      word.text += quoted[1]!.replaceAll(/\\(["\\$`])/gu, "$1");
      at += quoted[0].length;
      continue;
    }
    const letter = String.fromCodePoint(rest.codePointAt(0)!);
    if (!BARE.test(letter)) return undefined;
    // Led home after these two as well, where a shell is set to.
    if (letter === "~" && /[=:]$/u.test(word.text)) return undefined;
    word.open ||= letter === "*" || letter === "?";
    word.text += letter;
    at += letter.length;
  }
  endWord();
  if (words.length === 0) return undefined;
  parts.push({ words, after });
  return parts;
}

/** What a program on the list takes. Any other option asks. */
export interface Takes {
  /** Letters that stand alone, together behind one `-`. */
  readonly flags?: string;
  /** Letters that take a value, in the same word or the next, and the form it has to have. */
  readonly values?: Readonly<Record<string, RegExp>>;
  /** Whole options that stand alone; one with a value of its choice behind `=` too. */
  readonly long?: readonly string[];
  /** Whole options that take a value, behind `=` or as the next word. */
  readonly longValues?: readonly string[];
  /** Whole words of its own, such as `-5` or find's. */
  readonly words?: RegExp;
  /** What its other words are: places, or words that lead nowhere. */
  readonly rest?: "places" | "words";
  /** The first of them is a pattern, unless one of these options gave it. */
  readonly pattern?: readonly string[];
  /** The most of them. */
  readonly most?: number;
  /** A `*` or `?` may stand in a place: none of its options can write or run anything. */
  readonly open?: true;
  /** No folder: it would go through what is in it, and follow what leads out. */
  readonly files?: true;
}

/** The words of a call that are no option, or undefined when one of its options isn't on the list. */
export function restOf(
  words: readonly Word[],
  { flags = "", values = {}, long = [], longValues = [], words: own }: Takes,
): { rest: Word[]; given: Set<string> } | undefined {
  const rest: Word[] = [];
  const given = new Set<string>();
  for (let at = 0; at < words.length; at += 1) {
    const { text, open } = words[at]!;
    if (text === "--") return { rest: [...rest, ...words.slice(at + 1)], given };
    if (own?.test(text) && !open) continue;
    if (text === "-" || !text.startsWith("-")) {
      rest.push(words[at]!);
      continue;
    }
    if (text.startsWith("--")) {
      const equals = text.indexOf("=");
      const name = equals === -1 ? text : text.slice(0, equals);
      given.add(name);
      if (longValues.includes(name)) {
        // The value is the next word where there is no `=`; a shell may make several of an open one.
        if (equals === -1 && (words[(at += 1)] === undefined || words[at]!.open)) return undefined;
        continue;
      }
      if (open || !long.includes(name)) return undefined;
      continue;
    }
    if (open) return undefined;
    for (let letter = 1; letter < text.length; letter += 1) {
      const name = text[letter]!;
      given.add(`-${name}`);
      const form = Object.hasOwn(values, name) ? values[name] : undefined;
      if (form === undefined) {
        if (!flags.includes(name)) return undefined;
        continue;
      }
      const behind = text.slice(letter + 1);
      const value = behind === "" ? words[(at += 1)] : { text: behind, open: false };
      if (value === undefined || value.open || !form.test(value.text)) return undefined;
      break;
    }
  }
  return { rest, given };
}

/** Where a command's relative paths start from, and the bot's folder they may not leave. */
export interface Place {
  readonly folder: string;
  readonly cwd: string;
}

/** Whether `path` is one a program would read in the bot's folder, links followed. */
export function staysIn({ folder, cwd }: Place, path: string): boolean {
  // A `\` parts names on some systems, and what begins with two slashes may be another computer.
  if (path.includes("\\") || /^\/{2}/u.test(path)) return false;
  return !leadsOut(folder, cwd, path);
}

/** Every folder from `cwd` up to the bot's own, that one last. */
export function upTo({ folder, cwd }: Place): string[] {
  const root = systemPath(folder);
  const found: string[] = [];
  for (let at = systemPath(cwd); ; at = dirname(at)) {
    found.push(at);
    if (at === root || dirname(at) === at) return found;
  }
}

/** The entry at `path`, no link followed; undefined when there is none. Throws when it can't be told. */
export const entryAt = (path: string) => lstatSync(path, { throwIfNoEntry: false });

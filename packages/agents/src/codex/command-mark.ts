// The part a command line of a bot that asks carries, so that every line goes by the person's
// answer in Clawtrate. It does nothing where it runs, and is taken out again wherever the line is
// shown or compared: `marked` puts it in, `unmarked` takes it out.

import { randomBytes } from "node:crypto";

/** How a line is written: for a POSIX shell, or for PowerShell. */
export type ShellKind = "posix" | "powershell";

export interface Mark {
  /** The one word that tells a line of this start of Codex. */
  readonly word: string;
  readonly shell: ShellKind;
  /** The person's own shell, which a line taken whole names. */
  readonly program: string;
}

export const newMarkWord = (): string => `clawtrate-${randomBytes(4).toString("hex")}`;

/** The mark for a start of Codex on `platform` with `env`. */
export function markFor(
  word: string,
  platform: NodeJS.Platform,
  env: Readonly<Record<string, string>>,
): Mark {
  const shell = env.SHELL ?? "";
  return {
    word,
    shell: platform === "win32" ? "powershell" : "posix",
    program: /^\/[\w./-]+$/u.test(shell) ? shell : "/bin/sh",
  };
}

/** Nothing after `true ||` runs, and none of it says anything about what the line does. */
const posixPart = ({ word }: Mark) => `true || yes ${word} || column ${word}`;
const powershellPart = ({ word }: Mark) => `Out-Null -InputObject ${word}; `;
/** What comes before a line that is taken whole, up to the quote that opens it. */
const wholePart = (mark: Mark) => `${posixPart(mark)} || ${mark.program} -lc :; eval '`;

const QUOTE = /'/gu;
const QUOTED = /'"'"'/gu;

/**
 * `line` with the part; `whole` for a line PowerShell gets that can't be marked, which is asked
 * about as it is; undefined for a patch written as a command, which stays as it is, since Codex
 * takes it as a change of files and never runs it.
 */
export function marked(line: string, mark: Mark): string | "whole" | undefined {
  if (isPatch(line)) return undefined;
  if (mark.shell === "powershell")
    return isPlain(line, POWERSHELL) ? powershellPart(mark) + line : "whole";
  if (isPlain(line, POSIX)) return `${posixPart(mark)}; ${line}`;
  return `${wholePart(mark)}${line.replace(QUOTE, `'"'"'`)}'`;
}

/** A script as the bot wrote it: `script` without the part. */
export function unmarkedScript(script: string, mark: Mark): string {
  const whole = wholePart(mark);
  const at = script.indexOf(whole);
  if (at !== -1 && script.endsWith("'"))
    return script.slice(0, at) + script.slice(at + whole.length, -1).replace(QUOTED, "'");
  const part = mark.shell === "powershell" ? powershellPart(mark) : `${posixPart(mark)}; `;
  return script.replace(part, () => "");
}

/** A command as Codex names it, its program and arguments joined into one line, without the part. */
export function unmarked(command: string, mark: Mark): string {
  if (!command.includes(mark.word)) return command;
  const words = shellWords(command);
  if (words === undefined) return unmarkedScript(command, mark);
  const own = words.map((word) => unmarkedScript(word, mark));
  // A line that is itself the script, not a shell called with one.
  return own.every((word, index) => word === words[index])
    ? unmarkedScript(command, mark)
    : shellLine(own);
}

/**
 * What Codex says about a command, which names it first, without the part: "`<command>` requires
 * approval by policy". Undefined when the command in it can't be told from the rest.
 */
export function unmarkedSaying(text: string, mark: Mark): string | undefined {
  if (!text.includes(mark.word)) return text;
  const [, command, rest] = /^`(.*)`( (?:requires|rejected)\b.*)$/su.exec(text) ?? [];
  if (command === undefined) return undefined;
  const own = `\`${unmarked(command, mark)}\`${rest}`;
  return own.includes(mark.word) ? undefined : own;
}

/** What a line written for each shell may be made of to be taken apart command by command. */
interface Plain {
  readonly bare: RegExp;
  readonly double: RegExp;
  /** Words that begin something other than a plain command. */
  readonly reserved: ReadonlySet<string>;
}

const POSIX: Plain = {
  bare: /[\w\p{L}\p{M}\p{N}%+,./:@=-]/u,
  double: /^(?:[^"$`\\]|\\(?!["$`\\\n]))*$/u,
  reserved: new Set(
    (
      "if then else elif fi for while until do done case esac in function select coproc time " +
      "declare typeset export readonly local unset unsetenv"
    ).split(" "),
  ),
};
const POWERSHELL: Plain = {
  // Codex takes a `=` apart only within a `--flag=value`.
  bare: /[\w+./:=\\-]/u,
  double: /^[^"$`“”„‘’‚‛]*$/u,
  reserved: new Set(
    (
      "if else elseif for foreach while do until switch function filter try catch finally trap " +
      "throw return exit break continue param begin process end class enum using data workflow"
    ).split(" "),
  ),
};

/**
 * Whether `line` is only commands of plain words, joined by `&&`, `||`, `;`, `|` or a new line: the
 * lines Codex takes apart itself, so a rule about one of their commands is weighed as before.
 */
function isPlain(line: string, plain: Plain): boolean {
  let at = 0;
  /** The words of the command being read; its joiner is owed one after it. */
  let words = 0;
  let owed = true;
  const text = line.trim();
  while (at < text.length) {
    const rest = text.slice(at, at + 2);
    if (rest[0] === " " || rest[0] === "\t") {
      at += 1;
    } else if (rest === "&&" || rest === "||") {
      if (words === 0) return false;
      [words, owed] = [0, true];
      at += 2;
    } else if (rest[0] === "|" || rest[0] === ";") {
      if (words === 0) return false;
      [words, owed] = [0, rest[0] === "|"];
      at += 1;
    } else if (rest[0] === "\n") {
      if (owed && words === 0) return false;
      [words, owed] = [0, false];
      at += 1;
    } else {
      const end = wordEnd(text, at, plain, words === 0);
      if (end === undefined) return false;
      words += 1;
      at = end;
    }
  }
  return words > 0 || !owed;
}

/** Where the word at `at` ends; undefined for one that isn't plain. A command's `first` is bare. */
function wordEnd(text: string, at: number, plain: Plain, first: boolean): number | undefined {
  let end = at;
  while (end < text.length) {
    const char = text[end]!;
    if (plain.bare.test(char)) {
      end += 1;
      continue;
    }
    if (char !== "'" && char !== '"') break;
    if (first) return undefined;
    const close = text.indexOf(char, end + 1);
    if (close === -1) return undefined;
    if (char === '"' && !plain.double.test(text.slice(end + 1, close))) return undefined;
    end = close + 1;
  }
  const word = text.slice(at, end);
  if (word === "" || word.startsWith("=")) return undefined;
  if (plain === POWERSHELL && word.includes("=") && !word.startsWith("--")) return undefined;
  if (
    first &&
    (word.includes("=") || /^\d+$/u.test(word) || plain.reserved.has(word.toLowerCase()))
  )
    return undefined;
  return end;
}

/** One `apply_patch` with its patch as a here-document, after at most one `cd`, and nothing else. */
function isPatch(line: string): boolean {
  const head =
    /^(?:cd[ \t]+(?:[\w./@+-]+|'[^'\n]+'|"[^"$`\\\n]+")[ \t]*&&[ \t]*)?(?:apply_patch|applypatch)[ \t]*<<(?:(['"])([A-Za-z_]\w*)\1|([A-Za-z_]\w*))\n/u.exec(
      line.trim(),
    );
  if (head === null) return false;
  const lines = line.trim().slice(head[0].length).split("\n");
  // The first line that is the closing word ends the patch: it has to be the last one.
  return lines.indexOf(head[2] ?? head[3]!) === lines.length - 1;
}

/** `line` split as a POSIX shell splits words, or undefined when a quote is left open. */
export function shellWords(line: string): string[] | undefined {
  const words: string[] = [];
  let word: string | undefined;
  for (let at = 0; at < line.length; at += 1) {
    const char = line[at]!;
    if (" \t\n".includes(char)) {
      if (word !== undefined) words.push(word);
      word = undefined;
    } else if (char === "'") {
      const close = line.indexOf("'", at + 1);
      if (close === -1) return undefined;
      word = (word ?? "") + line.slice(at + 1, close);
      at = close;
    } else if (char === '"') {
      word ??= "";
      for (at += 1; line[at] !== '"'; at += 1) {
        if (at >= line.length) return undefined;
        if (line[at] === "\\" && '$`"\\\n'.includes(line[at + 1] ?? " ")) {
          at += 1;
          if (line[at] === "\n") continue;
        }
        word += line[at];
      }
    } else if (char === "\\") {
      at += 1;
      if (at >= line.length) return undefined;
      if (line[at] !== "\n") word = (word ?? "") + line[at];
    } else {
      word = (word ?? "") + char;
    }
  }
  if (word !== undefined) words.push(word);
  return words;
}

/**
 * Words joined into one line as Codex joins them, so a line without the part is the one Codex would
 * have named. Ported from the shlex crate 1.3.0 (`try_join`; MIT or Apache-2.0).
 */
export const shellLine = (words: readonly string[]): string => words.map(quoted).join(" ");

const BARE = /[+\-./:@\]_0-9A-Za-z]/u;

function quoted(word: string): string {
  if (word === "") return "''";
  let out = "";
  let rest = word;
  while (rest !== "") {
    const { length, how } = nextChunk(rest);
    const chunk = rest.slice(0, length);
    out +=
      how === "bare"
        ? chunk
        : how === "single"
          ? `'${chunk}'`
          : `"${chunk.replace(/[$`"\\]/gu, "\\$&")}"`;
    rest = rest.slice(length);
  }
  return out;
}

/** The longest beginning of `rest` one way of quoting takes, the lightest way first. */
function nextChunk(rest: string): { length: number; how: "bare" | "single" | "double" } {
  let [bare, single, double] = [true, true, true];
  let at = 0;
  // A `^` first is safe only in single quotes.
  if (rest.startsWith("^")) [bare, double, at] = [false, false, 1];
  for (; at < rest.length; at += 1) {
    const char = rest[at]!;
    const now = {
      bare: bare && BARE.test(char),
      single: single && !"'^\\".includes(char),
      double: double && !"`$!^".includes(char),
    };
    if (!now.bare && !now.single && !now.double) break;
    ({ bare, single, double } = now);
  }
  return { length: at, how: bare ? "bare" : single ? "single" : "double" };
}

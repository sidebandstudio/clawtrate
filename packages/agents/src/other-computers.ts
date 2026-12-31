// Which other computer a path on Windows names, told by its spelling alone, and what a card says of
// it. Nothing here looks at a path, and on another system no path names a computer.

import { sep } from "node:path";
import type { Blocked } from "./rules.ts";
import { plainly, shownPath } from "./text.ts";

const WINDOWS = sep === "\\";

/** How a path that may be on another computer starts. */
const AWAY = /^[\\/](?:[\\/]|\?\?[\\/])/u;

/** `path` with `\` alone between its parts, and without the system's own ways to start a share. */
const bare = (path: string): string =>
  path
    .replaceAll("/", "\\")
    .replace(/^\\\?\?\\/u, () => "\\\\?\\")
    .replace(/^\\\\[?.]\\UNC\\/iu, () => "\\\\");

/** A drive of this computer's, by the system's own name for it. */
const DRIVE = /^\\\\[?.]\\(?:[a-z]:|Volume\{[\da-f-]+\})(?:\\|$)/iu;

/**
 * The computer that `path` names: "" for a place that starts as one on another does and names none,
 * such as a device; undefined for a path on this computer.
 */
export function computerOf(path: string): string | undefined {
  if (!WINDOWS || !AWAY.test(path)) return undefined;
  const at = bare(path);
  if (!at.startsWith("\\\\") || DRIVE.test(at)) return undefined;
  const name = /^\\+([^\\]*)/u.exec(at)![1]!;
  return name === "." || name === "?" ? "" : name;
}

/** A computer's name as two paths' are compared. */
export const sameName = (name: string): string => name.toLowerCase().replace(/\.$/u, "");

/**
 * A word that is a path on another computer: two slashes, a name, one slash and a share. With the
 * slashes between its parts doubled as well, or with one slash of each kind before the name, it is
 * escaped text or a pattern (`\\bfoo\\b`, `/\bfoo/g`).
 */
const SHARE =
  /^\\\\(?:(?=[^\\]*[\p{L}\p{N}])(?:\$env:)?[\p{L}\p{N}_$%{-][\p{L}\p{N}_$%{}@.~-]*(?<!@)|\[?[\da-f]*:[\da-f]*:[\da-f:]*\]?)\\[^\s\\/:*?"<>|,;=()[\]]/iu;
/** Escaped characters alone, such as `\\n\n`: no name and share are of one letter each. */
const ESCAPED = /^\\\\[a-z\d](?:[\\/][a-z\d])+[^\p{L}\p{N}]*$/iu;
const DEVICE = /^\\\\[?.]\\[\w$-]{3,}/u;

/** What a program or PowerShell takes before such a path. */
const BEFORE = /^(?:file:(?=[\\/]{2}[^\\/])|(?:Microsoft\.PowerShell\.Core\\)?FileSystem::)/iu;

/** Those of a command's `words` that are paths on another computer. */
export const sharesIn = (words: readonly string[]): string[] =>
  !WINDOWS
    ? []
    : words.flatMap((word) => {
        const path = word.replace(BEFORE, "");
        const at = bare(path);
        if (/^(?:\\\/|\/\\)/u.test(path) || ESCAPED.test(path)) return [];
        if (!SHARE.test(at) && !DEVICE.test(at)) return [];
        return computerOf(at) === undefined ? [] : [at];
      });

/** The text a command may only write to a file, as `cat` and `Set-Content` are given it: `body`. */
const WRITTEN: readonly RegExp[] = [
  /(?<=^|[\n;|&])[ \t]*(?:cat|tee)\b[^\n;|&<]*<<-?[ \t]*(?<quote>['"]?)(?<end>\w+)\b\k<quote>[^\n|]*\n(?<body>[\s\S]*?)\n[ \t]*\k<end>(?=\s|$)/gu,
  /@(?<quote>['"])[ \t]*\r?\n(?<body>[\s\S]*?)\r?\n\k<quote>@(?=[ \t]*\|[ \t]*(?:Set-Content|Add-Content|Out-File)\b)/giu,
  /(?<=^|[\n;|])[ \t]*(?:Set-Content|Add-Content)\b[^\n;|]*@(?<quote>['"])[ \t]*\r?\n(?<body>[\s\S]*?)\r?\n\k<quote>@/giu,
];

/** Where such a text may start. */
const WRITTEN_STARTS = /(?<=^|[\n;|&])[ \t]*(?:cat|tee)\b[^\n;|&<]*<<|@['"][ \t]*\r?\n/giu;

/** A command that may hold more such texts is read whole: each costs a look at all the rest of it. */
export const WRITTEN_MAX = 8;

/** `cat` with what it prints sent to a file, and not to another program or out of the command. */
const TO_FILE = /(?:^|[^<>&\d])[1&]?>{1,2}\|?[ \t]*(?![\s&(<>]|['"]?\/dev\/)/u;

/** What runs the file it is given. */
const RUNS =
  /^(?:\.|&|source|call|start|exec|env|sudo|nohup|time|iex|xargs|npx|node|bun|deno|tsx|py|python[\d.]*|perl|ruby|php|cmd|make|[a-z]*sh|powershell)(?:\.exe)?$/iu;

/** What runs the text it is handed. */
const RUNS_TEXT =
  /\|[ \t]*(?:&[ \t]*)?(?:\S{0,200}[\\/])?(?:[a-z]{0,20}sh|iex|invoke-expression|cmd|node|python[\d.]*)\b|\beval\b|[ \t]-c\b/iu;

const lastName = (word: string): string =>
  word.slice(Math.max(word.lastIndexOf("/"), word.lastIndexOf("\\")) + 1).toLowerCase();

/** Whether what is `around` a text written by the `line` runs the file it is written to. */
function runsIt(line: string, around: string): boolean {
  const wordsOf = (text: string) => text.split(/[\s'"`<>()=,]+/u).filter(Boolean);
  const files = new Set(
    wordsOf(line.split(/&&|;/u, 1)[0]!).flatMap((word) =>
      /^-|^[^\p{L}\p{N}]*$/u.test(word) ? [] : lastName(word),
    ),
  );
  const isIt = (word: string) => files.has(lastName(word)) && !/^(?:cat|tee)$/iu.test(word);
  const handed = RUNS_TEXT.test(around);
  const parts = around.split(/[\n;|&{}]|\$\(/u).map(wordsOf);
  return parts.some((words) => {
    const first = words.find((word) => !/^(?:then|do|else|if|while|until|!)$/iu.test(word)) ?? "";
    const runner = words.findIndex((word) => RUNS.test(lastName(word)));
    const after = handed ? words.slice(1) : runner === -1 ? [] : words.slice(runner + 1);
    return (isIt(first) && !/^(?:(?:set|add)-content|out-file)$/iu.test(first)) || after.some(isIt);
  });
}

/**
 * `command` without such text. It stays where the shell would run a part of it, where it goes on to
 * another program, and where the same command runs the file.
 */
const withoutWritten = (command: string): string =>
  WRITTEN.reduce(
    (text, written) =>
      text.replace(written, (whole: string, ...given: unknown[]) => {
        const { body } = given.at(-1) as { body: string };
        const at = given.at(-3) as number;
        const before = text.slice(0, at);
        const after = text.slice(at + whole.length);
        const line = whole.slice(0, whole.indexOf("\n"));
        const rest = after.split(/[\n;]/u, 1)[0]!;
        const handedOn = /^[ \t]*cat\b/u.test(line)
          ? !TO_FILE.test(line)
          : /^[ \t]*tee\b/u.test(line)
            ? !TO_FILE.test(line) && /[(|`]/u.test(before + after)
            : /[ \t]-pas/iu.test(line + rest);
        const around = `${before}\n${line.replace(/^[ \t]*(?:cat|tee)\b[^&;]*/u, "")}\n${after}`;
        return /\$\(|`/u.test(body) || handedOn || runsIt(line + rest, around)
          ? whole
          : whole.replace(body, () => "");
      }),
    command,
  );

/**
 * How a command's text is read for the paths it goes to: without what it only writes to a file, or
 * whole when it may hold more than `WRITTEN_MAX` such texts. Each command is also read once with its
 * quotes removed, and once with spaces in their place: one quote in a text that stays would hide
 * what comes after it, and a path can have quotes inside it.
 */
export const readingsOf = (command: string): string[] => {
  const starts = command.match(WRITTEN_STARTS)?.length ?? 0;
  const text = starts > WRITTEN_MAX ? command : withoutWritten(command);
  return [...new Set([text, ...["", " "].map((put) => text.replace(/['"]/gu, put))])];
};

/** What names this computer itself, or a Linux on it, as well as it may name another one. */
const MAYBE_HERE =
  /^(?:wsl\$|wsl\.localhost|localhost|127\.0\.0\.1|\[?::1\]?|(?:--1|0(?:-0){6}-1)\.ipv6-literal\.net)$/u;

const NAME_MAX_CHARS = 64;
const NAMES_MAX = 3;

/** A name as it stands in a sentence of ours: in quotes, codes in it, where it isn't one word. */
const said = (name: string): string => {
  const plain = /^[\p{L}\p{N}_.$@:%{}[\]-]+$/u.test(name) ? name : plainly(name, /^$/u)!;
  return shownPath(plain, NAME_MAX_CHARS)!;
};

const listed = (names: readonly string[]): string => {
  const more = names.length - NAMES_MAX;
  return names.slice(0, NAMES_MAX).map(said).join(", ") + (more > 0 ? ` and ${more} more` : "");
};

/**
 * What a card says of a call that would reach the computers of these names; none without a name.
 * One that isn't `sure` was read out of a command's text, and may be no computer's.
 */
export function otherComputerWords(
  names: readonly string[],
  sure: readonly string[] = names,
): string | undefined {
  const named = names.filter((name) => name.trim() !== "");
  const maybe = named.filter(
    (name) => !sure.includes(name) || MAYBE_HERE.test(sameName(name.replace(/@.*$/su, ""))),
  );
  const others = named.filter((name) => !maybe.includes(name));
  const says = [
    ...(others.length > 0 ? [`This is on another computer: ${listed(others)}`] : []),
    ...(maybe.length > 0 ? [`This may be on another computer: ${listed(maybe)}`] : []),
  ];
  return says.length === 0 ? undefined : says.join("\n");
}

/** At most this many places can be granted at once where one is on another computer. */
export const PLACES_MAX = 8;
const MORE_ACCESS = "more access on another computer";
/** What a row in the chat says of a refused request for more access there, by why it was refused. */
export const ACCESS_BLOCKED = {
  unclear: {
    what: MORE_ACCESS,
    rule: `each place must be named by its full path, ${PLACES_MAX} at most, with nothing else in the request`,
  },
  settings: { what: MORE_ACCESS, rule: "access there can't include a bot's settings files" },
  silent: {
    what: MORE_ACCESS,
    rule: "that computer didn't answer, so the path couldn't be checked",
  },
  /** The check itself went wrong. */
  failed: { what: MORE_ACCESS, rule: "that computer has to answer a check first" },
} as const satisfies Record<string, Blocked>;

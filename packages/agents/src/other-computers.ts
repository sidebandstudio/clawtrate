// Which other computer a path on Windows names, told by its spelling alone, and what a card says of
// it. Nothing here looks at a path, and on another system no path names a computer.

import { sep } from "node:path";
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

/** The text a command only writes to a file, as `cat` and `Set-Content` are given it: `body`. */
const WRITTEN: readonly RegExp[] = [
  /(?<=^|[\n;|&])[ \t]*(?:cat|tee)\b[^\n;|&]*<<-?[ \t]*(?<quote>['"]?)(?<end>\w+)\k<quote>[^\n|]*\n(?<body>[\s\S]*?)\n[ \t]*\k<end>(?=\s|$)/gu,
  /@(?<quote>['"])[ \t]*\r?\n(?<body>[\s\S]*?)\r?\n\k<quote>@(?=[ \t]*\|[ \t]*(?:Set-Content|Add-Content|Out-File)\b)/giu,
  /(?<=^|[\n;|])[ \t]*(?:Set-Content|Add-Content)\b[^\n;|]*@(?<quote>['"])[ \t]*\r?\n(?<body>[\s\S]*?)\r?\n\k<quote>@/giu,
];

/** `command` without such text, but where the shell would run a part of it. */
export const withoutWritten = (command: string): string =>
  WRITTEN.reduce(
    (text, written) =>
      text.replace(written, (whole: string, ...given: unknown[]) => {
        const { body } = given.at(-1) as { body: string };
        return /\$\(|`/u.test(body) ? whole : whole.replace(body, () => "");
      }),
    command,
  );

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

/** What a card says of a call that would reach the computers of these names; none without a name. */
export function otherComputerWords(names: readonly string[]): string | undefined {
  const named = names.filter((name) => name.trim() !== "");
  const here = named.filter((name) => MAYBE_HERE.test(sameName(name.replace(/@.*$/su, ""))));
  const others = named.filter((name) => !here.includes(name));
  const says = [
    ...(others.length > 0 ? [`This is on another computer: ${listed(others)}`] : []),
    ...(here.length > 0 ? [`This may be on another computer: ${listed(here)}`] : []),
  ];
  return says.length === 0 ? undefined : says.join("\n");
}

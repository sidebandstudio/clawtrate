// Which shell commands only look at what is in the bot's folder. The list names what is let be, never
// what has to ask: a command is a look only when every part of it is understood here, each program,
// each option and each path (`command-words.ts`). Anything else is put to the person.

import { readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { systemPath } from "../paths.ts";
import { type Place, readParts, restOf, staysIn, type Takes, type Word } from "./command-words.ts";
import { gitLooks } from "./looks-git.ts";

/** The most names one `*` is checked against. */
const NAMES_MAX = 2_000;

const ANY = /^/u;
const COUNT = /^[-+]?\d{1,12}[bkKmMGT]?$/u;
const NUMBER = /^\d{1,9}$/u;

const COLOR = ["--color", "--colour"];
const MATCHING = [
  ...COLOR,
  "--count",
  "--files-with-matches",
  "--files-without-match",
  "--fixed-strings",
  "--ignore-case",
  "--invert-match",
  "--line-number",
  "--no-filename",
  "--no-messages",
  "--null",
  "--only-matching",
  "--text",
  "--with-filename",
  "--word-regexp",
];
const AROUND = ["--after-context", "--before-context", "--context", "--max-count", "--regexp"];

const PROGRAMS: Readonly<Record<string, Takes>> = {
  ls: {
    flags: "1aAbBcCdfFgGhHiklmnopqrRsStuUx",
    long: [
      ...COLOR,
      "--all",
      "--almost-all",
      "--classify",
      "--directory",
      "--full-time",
      "--group-directories-first",
      "--human-readable",
      "--inode",
      "--recursive",
      "--reverse",
      "--size",
    ],
    longValues: ["--sort", "--time", "--time-style"],
    open: true,
  },
  cat: {
    flags: "AbeEnstTuv",
    long: ["--number", "--number-nonblank", "--show-all", "--squeeze-blank"],
    open: true,
  },
  head: {
    flags: "qv",
    values: { n: COUNT, c: COUNT },
    long: ["--quiet", "--verbose"],
    longValues: ["--lines", "--bytes"],
    words: /^-\d{1,9}$/u,
    open: true,
  },
  tail: {
    flags: "qrv",
    values: { n: COUNT, c: COUNT },
    long: ["--quiet", "--verbose"],
    longValues: ["--lines", "--bytes"],
    words: /^[-+]\d{1,9}$/u,
    open: true,
  },
  wc: { flags: "clLmw", long: ["--bytes", "--chars", "--lines", "--words"], open: true },
  nl: { flags: "p", values: { b: /^[atn]$/u, w: NUMBER, s: ANY, v: NUMBER } },
  pwd: { flags: "LP", most: 0 },
  echo: { words: /^-/u, rest: "words" },
  true: { most: 0 },
  whoami: { most: 0 },
  uname: { flags: "amnprsv", most: 0 },
  date: { flags: "u", words: /^\+/u, most: 0 },
  basename: { most: 2 },
  dirname: {},
  realpath: {},
  tr: { flags: "cCdsu", rest: "words", most: 2 },
  which: { flags: "a", rest: "words" },
  file: {
    flags: "bhiIkL",
    long: ["--brief", "--dereference", "--mime", "--mime-encoding", "--mime-type"],
    open: true,
  },
  stat: {
    // What is behind `-f` and `-c` is a form here and a file there: held to be a place.
    flags: "cfFlLnqrstx",
    long: ["--dereference", "--terse"],
    longValues: ["--format", "--printf"],
    open: true,
  },
  du: {
    flags: "achkmsx",
    values: { d: NUMBER },
    long: ["--all", "--apparent-size", "--human-readable", "--summarize", "--total"],
    longValues: ["--max-depth"],
    open: true,
  },
  diff: {
    flags: "abBcdeinNqstTuwy",
    values: { U: NUMBER, C: NUMBER, W: NUMBER },
    long: [
      ...COLOR,
      "--brief",
      "--ignore-all-space",
      "--ignore-blank-lines",
      "--ignore-space-change",
      "--report-identical-files",
      "--side-by-side",
      "--strip-trailing-cr",
      "--suppress-common-lines",
      "--unified",
    ],
    files: true,
  },
  sort: {
    flags: "bcCdfghimMnrsuVz",
    values: { k: /^[\d.,bdfginMrV]+$/u, t: ANY },
    long: [
      "--human-numeric-sort",
      "--ignore-case",
      "--numeric-sort",
      "--reverse",
      "--unique",
      "--version-sort",
    ],
    longValues: ["--field-separator", "--key"],
  },
  cut: {
    flags: "ns",
    values: { b: ANY, c: ANY, d: ANY, f: ANY },
    long: ["--complement", "--only-delimited"],
    longValues: ["--bytes", "--characters", "--delimiter", "--fields", "--output-delimiter"],
  },
  // Lines printed by their numbers alone: what else it is told can write and run.
  sed: { words: /^-n$/u, pattern: [], most: 40 },
  grep: {
    flags: "acEFGhHiIlLnoPqrsvwxy",
    values: { A: NUMBER, B: NUMBER, C: NUMBER, m: NUMBER, e: ANY },
    long: [...MATCHING, "--extended-regexp", "--perl-regexp", "--recursive"],
    longValues: [...AROUND, "--exclude", "--exclude-dir", "--include"],
    words: /^-\d{1,9}$/u,
    pattern: ["-e", "--regexp"],
    open: true,
  },
  rg: {
    flags: "0acFHiIlnNopPqsSuUvwx.",
    values: {
      A: NUMBER,
      B: NUMBER,
      C: NUMBER,
      d: NUMBER,
      e: ANY,
      g: ANY,
      j: NUMBER,
      m: NUMBER,
      M: NUMBER,
      r: ANY,
      t: ANY,
      T: ANY,
    },
    long: [
      ...MATCHING,
      "--case-sensitive",
      "--column",
      "--heading",
      "--hidden",
      "--json",
      "--multiline",
      "--multiline-dotall",
      "--no-config",
      "--no-heading",
      "--no-ignore",
      "--no-line-number",
      "--pcre2",
      "--smart-case",
      "--stats",
      "--trim",
      "--vimgrep",
    ],
    longValues: [
      ...AROUND,
      "--colors",
      "--glob",
      "--iglob",
      "--max-columns",
      "--max-depth",
      "--max-filesize",
      "--replace",
      "--sort",
      "--sortr",
      "--threads",
      "--type",
      "--type-not",
    ],
    pattern: ["-e", "--regexp"],
  },
};

/** What `find` asks of each file, with a value behind it or not. The rest of its words do things. */
const FIND_ALONE = new Set([
  "!",
  "(",
  ")",
  "-a",
  "-and",
  "-depth",
  "-empty",
  "-false",
  "-ls",
  "-mount",
  "-not",
  "-o",
  "-or",
  "-print",
  "-print0",
  "-prune",
  "-true",
  "-xdev",
]);
const FIND_VALUES = new Set([
  "-amin",
  "-atime",
  "-cmin",
  "-ctime",
  "-iname",
  "-ipath",
  "-iregex",
  "-maxdepth",
  "-mindepth",
  "-mmin",
  "-mtime",
  "-name",
  "-path",
  "-perm",
  "-regex",
  "-size",
  "-type",
]);

/** Whether every name a `*` or `?` in the last part of `path` may stand for stays in the folder too. */
function openStaysIn(place: Place, path: string): boolean {
  const from = path.lastIndexOf("/") + 1;
  const above = path.slice(0, from);
  // Two of them together: a shell can be set to go through every folder below.
  if (path.includes("**") || /[*?]/u.test(above) || !staysIn(place, above || ".")) return false;
  try {
    const at = resolve(place.cwd, above);
    const names = readdirSync(at, { withFileTypes: true });
    if (names.length > NAMES_MAX) return false;
    return names.every(
      (entry) =>
        // A name that begins with `-` would be taken for an option.
        (from > 0 || !entry.name.startsWith("-")) &&
        (!entry.isSymbolicLink() || staysIn(place, join(at, entry.name))),
    );
  } catch {
    return false;
  }
}

function findLooks(place: Place, words: readonly Word[]): boolean {
  if (words.some(({ open }) => open)) return false;
  const texts = words.map(({ text }) => text);
  const begins = texts.findIndex((text) => /^[-!()]/u.test(text));
  const [places, asks] =
    begins === -1 ? [texts, []] : [texts.slice(0, begins), texts.slice(begins)];
  for (let at = 0; at < asks.length; at += 1) {
    if (FIND_ALONE.has(asks[at]!)) continue;
    if (!FIND_VALUES.has(asks[at]!) || asks[(at += 1)] === undefined) return false;
  }
  return places.every((path) => staysIn(place, path));
}

/** Whether one call of a program on the list only looks. */
function programLooks(place: Place, name: string, words: readonly Word[]): boolean {
  if (name === "find") return findLooks(place, words);
  const takes = Object.hasOwn(PROGRAMS, name) ? PROGRAMS[name] : undefined;
  if (takes === undefined) return false;
  const read = restOf(words, takes);
  if (read === undefined || read.rest.length > (takes.most ?? Number.POSITIVE_INFINITY))
    return false;
  let { rest } = read;
  if (takes.rest === "words") return rest.every(({ open }) => !open);
  if (takes.pattern !== undefined && !takes.pattern.some((option) => read.given.has(option))) {
    // `rg --files` has none, and isn't read here.
    const [pattern, ...places] = rest;
    if (pattern === undefined || pattern.open) return false;
    if (name === "sed") {
      const alone = words[0]?.text === "-n" && /^\d+(?:,(?:\d+|\$))?p$/u.test(pattern.text);
      if (!alone || words.filter(({ text }) => text === "-n").length !== 1) return false;
    }
    rest = places;
  }
  return rest.every(({ text, open }) => {
    if (open) return takes.open === true && openStaysIn(place, text);
    if (!staysIn(place, text)) return false;
    return takes.files !== true || !isFolder(resolve(place.cwd, text));
  });
}

function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/** The programs a command starts by name; none for one that can't be read. */
export const programsOf = (command: unknown): ReadonlySet<string> =>
  new Set(
    (typeof command === "string" ? (readParts(command) ?? []) : []).map(
      ({ words }) => words[0]!.text,
    ),
  );

/**
 * Whether `command`, run in `cwd`, only looks at what is in the bot's `folder`. What the person has
 * set for git and `rg` elsewhere is looked at on its own (`looks-settings.ts`).
 */
export function onlyLooks(command: unknown, folder: string, cwd: string): boolean {
  const parts = typeof command === "string" ? readParts(command) : undefined;
  if (parts === undefined) return false;
  const start: Place = { folder, cwd };
  if (!staysIn(start, ".")) return false;
  let place = start;
  for (const [index, { words }] of parts.entries()) {
    const [program, ...rest] = words;
    if (program!.open) return false;
    const name = program!.text;
    if (name === "cd") {
      // Read only as the first thing, with all of the rest waiting for it: behind a `;` or a `||`
      // the shell goes on where it was when there is no such folder. And by a path no setting
      // leads elsewhere: a shell may look for any other in a list of its own.
      const to = rest[0];
      if (index !== 0 || rest.length !== 1 || to!.open) return false;
      if (!/^(?:\/|\.{1,2}(?:\/|$))/u.test(to!.text) || !staysIn(start, to!.text)) return false;
      if (parts.length > 1 && parts[1]!.after !== "&&") return false;
      if (parts.some(({ after }) => after === ";" || after === "||")) return false;
      place = { folder, cwd: resolve(cwd, to!.text) };
      // A `..` behind a link leads to one folder by the names and to another by where the link goes,
      // and a shell can be set to either.
      const real = to!.text.startsWith("/") ? to!.text : `${cwd}/${to!.text}`;
      if (systemPath(place.cwd) !== systemPath(real)) return false;
      continue;
    }
    if (name === "git") {
      if (systemPath(place.cwd) !== systemPath(cwd) || !gitLooks(place, rest)) return false;
      continue;
    }
    if (!programLooks(place, name, rest)) return false;
  }
  return true;
}

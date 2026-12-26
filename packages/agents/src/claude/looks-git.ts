// Which git commands only look (`looks.ts`). Git runs programs its settings name, some of them for a
// command that only shows something, so a command here counts only in a repository whose own settings
// are of a short list that names none, with no hook that a look sets off and no repository inside it
// whose settings git would go by as well. What git goes by elsewhere is asked of it (`looks-settings.ts`).

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  entryAt,
  type Place,
  restOf,
  staysIn,
  type Takes,
  upTo,
  type Word,
} from "./command-words.ts";

/** The settings of a repository that name no program and lead nowhere else, by section. */
const PLAIN_SETTINGS: Readonly<Record<string, readonly string[]>> = {
  core: [
    "autocrlf",
    "bare",
    "filemode",
    "ignorecase",
    "logallrefupdates",
    "precomposeunicode",
    "repositoryformatversion",
    "symlinks",
  ],
  // Beside git's own, what VS Code and `gh` write there.
  branch: ["gh-merge-base", "merge", "pushremote", "rebase", "remote", "vscode-merge-base"],
  init: ["defaultbranch"],
  pull: ["ff", "rebase"],
  remote: ["fetch", "gh-resolved", "pushurl", "url"],
  user: ["email", "name"],
};
const SETTINGS_MAX_BYTES = 256 * 1024;
const INDEX_MAX_BYTES = 16 * 1024 * 1024;

/** Whether every line of a repository's settings is one of `PLAIN_SETTINGS`. */
function settingsArePlain(text: string): boolean {
  let keys: readonly string[] = [];
  return text.split(/\r?\n/u).every((line) => {
    if (/^\s*(?:[#;].*)?$/u.test(line)) return true;
    const section = /^\s*\[([a-z]+)(?: "[^"\\]*")?\]\s*$/iu.exec(line)?.[1]?.toLowerCase();
    if (section !== undefined) {
      if (!Object.hasOwn(PLAIN_SETTINGS, section)) return false;
      keys = PLAIN_SETTINGS[section]!;
      return true;
    }
    const key = /^\s*([a-z][a-z\d-]*)\s*=[^\\]*$/iu.exec(line)?.[1]?.toLowerCase();
    return key !== undefined && keys.includes(key);
  });
}

/**
 * Whether the repository's list of files says it holds another repository, whose settings git goes
 * by too as it looks for changes. True for a list that can't be read for certain.
 */
function holdsAnother(index: Buffer): boolean {
  const end = index.length - 20;
  if (index.toString("latin1", 0, 4) !== "DIRC" || end < 12) return true;
  const version = index.readUInt32BE(4);
  if (version !== 2 && version !== 3) return true;
  let at = 12;
  for (let left = index.readUInt32BE(8); left > 0; left -= 1) {
    if (at + 62 > end) return true;
    const kind = index.readUInt32BE(at + 24) >>> 12;
    // A file or a link; anything else is another repository or a folder kept as one.
    if (kind !== 0o10 && kind !== 0o12) return true;
    const longer = (index.readUInt16BE(at + 60) & 0x4000) !== 0 ? 2 : 0;
    const name = index.indexOf(0, at + 62 + longer);
    if (name === -1 || name >= end) return true;
    at += Math.ceil((name + 1 - at) / 8) * 8;
  }
  while (at < end) {
    // What only makes it faster, by the names git gives it; another may lead to a second list.
    if (at + 8 > end || !/^(?:TREE|REUC|EOIE|IEOT)$/u.test(index.toString("latin1", at, at + 4)))
      return true;
    at += 8 + index.readUInt32BE(at + 4);
  }
  return at !== end;
}

/** Whether git, run in `place`, finds a repository there that starts no program for a look. */
function repositoryIsPlain(place: Place): boolean {
  try {
    for (const folder of upTo(place)) {
      const git = join(folder, ".git");
      const entry = entryAt(git);
      if (entry === undefined) {
        // A folder that is a repository itself, with its settings beside the files.
        if (existsSync(join(folder, "HEAD"))) return false;
        continue;
      }
      if (!entry.isDirectory()) return false;
      const names = new Set(readdirSync(git));
      if (["commondir", "config.worktree", "modules"].some((name) => names.has(name))) return false;
      const hooks = entryAt(join(git, "hooks"));
      if (hooks !== undefined) {
        if (!hooks.isDirectory()) return false;
        if (readdirSync(join(git, "hooks")).some((name) => !name.endsWith(".sample"))) return false;
      }
      const file = (name: string, most: number) => {
        const path = join(git, name);
        const there = entryAt(path);
        if (there === undefined) return undefined;
        if (!there.isFile() || there.size > most) throw new Error("not read");
        return readFileSync(path);
      };
      const settings = file("config", SETTINGS_MAX_BYTES);
      if (settings === undefined || !settingsArePlain(settings.toString("utf8"))) return false;
      const index = file("index", INDEX_MAX_BYTES);
      return index === undefined || !holdsAnother(index);
    }
  } catch {
    return false;
  }
  // One further up, or none: what is outside the bot's folder isn't looked at.
  return false;
}

const NUMBER = /^\d{1,9}$/u;
const ANY = /^/u;

/** How changes are shown, by `diff`, `log` and `show` alike. */
const CHANGES: Takes = {
  flags: "abRwpuszCM",
  values: { U: NUMBER, S: ANY, G: ANY },
  long: [
    "--cached",
    "--check",
    "--color",
    "--compact-summary",
    "--dirstat",
    "--exit-code",
    "--find-copies",
    "--find-renames",
    "--full-index",
    "--function-context",
    "--histogram",
    "--ignore-all-space",
    "--ignore-blank-lines",
    "--ignore-space-at-eol",
    "--ignore-space-change",
    "--merge-base",
    "--minimal",
    "--name-only",
    "--name-status",
    "--no-color",
    "--no-ext-diff",
    "--no-patch",
    "--no-renames",
    "--no-textconv",
    "--numstat",
    "--patch",
    "--patch-with-stat",
    "--patience",
    "--quiet",
    "--raw",
    "--shortstat",
    "--staged",
    "--stat",
    "--summary",
    "--word-diff",
  ],
  longValues: ["--diff-algorithm", "--diff-filter", "--unified"],
};
/** Which changes, and how each is told. */
const HISTORY: Takes = {
  flags: `${CHANGES.flags}giEFmc`,
  values: { ...CHANGES.values, n: NUMBER, L: ANY },
  long: [
    ...CHANGES.long!,
    "--abbrev-commit",
    "--all",
    "--branches",
    "--cherry-pick",
    "--date-order",
    "--decorate",
    "--first-parent",
    "--follow",
    "--full-history",
    "--graph",
    "--left-right",
    "--merges",
    "--name-only",
    "--no-decorate",
    "--no-merges",
    "--no-notes",
    "--oneline",
    "--pretty",
    "--remotes",
    "--reverse",
    "--source",
    "--tags",
    "--topo-order",
    "--walk-reflogs",
  ],
  longValues: [
    ...CHANGES.longValues!,
    "--after",
    "--author",
    "--before",
    "--committer",
    "--date",
    "--format",
    "--grep",
    "--max-count",
    "--skip",
    "--since",
    "--until",
  ],
  words: /^-\d{1,9}$/u,
};

const COMMANDS: Readonly<Record<string, Takes>> = {
  status: {
    flags: "bsuvz",
    long: [
      "--ahead-behind",
      "--branch",
      "--ignored",
      "--long",
      "--no-ahead-behind",
      "--no-renames",
      "--porcelain",
      "--short",
      "--show-stash",
      "--untracked-files",
    ],
    words: /^-u(?:no|normal|all)$/u,
  },
  diff: CHANGES,
  log: HISTORY,
  show: HISTORY,
  blame: {
    flags: "cefflnpstwCM",
    values: { L: ANY },
    long: ["--line-porcelain", "--porcelain", "--show-email", "--show-name", "--show-number"],
    longValues: ["--date", "--since"],
  },
  "ls-files": {
    flags: "cdkmostuz",
    long: [
      "--cached",
      "--deleted",
      "--directory",
      "--error-unmatch",
      "--exclude-standard",
      "--full-name",
      "--ignored",
      "--killed",
      "--modified",
      "--others",
      "--stage",
    ],
  },
  "rev-parse": {
    flags: "q",
    long: [
      "--abbrev-ref",
      "--git-dir",
      "--is-bare-repository",
      "--is-inside-work-tree",
      "--quiet",
      "--short",
      "--show-cdup",
      "--show-prefix",
      "--show-toplevel",
      "--symbolic-full-name",
      "--verify",
    ],
  },
  // A name here would make one: only a list is a look.
  branch: {
    flags: "arv",
    long: ["--all", "--list", "--no-color", "--remotes", "--show-current", "--verbose"],
    longValues: ["--format", "--sort"],
    most: 0,
  },
  remote: { flags: "v", long: ["--verbose"], most: 0 },
  tag: { flags: "l", long: ["--list"], longValues: ["--format", "--sort"], most: 0 },
};

/** Whether `git` with these words only looks, in a repository that starts no program for it. */
export function gitLooks(place: Place, given: readonly Word[]): boolean {
  if (given.some(({ open }) => open)) return false;
  const words = given[0]?.text === "--no-pager" ? given.slice(1) : given;
  const name = words[0]?.text ?? "";
  const takes = Object.hasOwn(COMMANDS, name) ? COMMANDS[name]! : undefined;
  if (takes === undefined) return false;
  // How a signature is told, or sorted by, runs the program that checks it.
  if (words.some(({ text }) => text.includes("%G") || /signature/iu.test(text))) return false;
  const read = restOf(words.slice(1), takes);
  if (read === undefined || read.rest.length > (takes.most ?? Number.POSITIVE_INFINITY))
    return false;
  return read.rest.every(({ text }) => staysIn(place, text)) && repositoryIsPlain(place);
}

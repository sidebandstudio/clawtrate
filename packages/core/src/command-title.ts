// What a command a bot asks to run is called. What it deletes, moves or writes over is read from the
// command itself and never from what the bot says of it. Only one that does nothing but read, in the
// bot's own folder, goes by the bot's words. The text is only read: nothing here runs it, looks at a
// file or works out a variable. Where what it goes to isn't written out, the words say what is known
// and send the person to the command.
import { shownExactly } from "./approvals.ts";
import { jsonTextLength } from "./bounds.ts";
import { pastFolder } from "./past-folder.ts";
import { MAX_ASKING_CALL_CHARS } from "./state-bounds.ts";
import { cutEnd, cutMiddle } from "./web-address.ts";

/** A word of a command, without its quotes. `plain` when the shell would change nothing in it. */
type Word = { text: string; plain: boolean };
/**
 * One command of the text: its words, the files `>` empties for it, and what `<<` gives it. `other`
 * when it reads or adds to a file that isn't among them, `adds` when it may add to one. `piped` when
 * it is given what the one before it says.
 */
type Command = {
  words: Word[];
  writes: Word[];
  given: string[];
  other?: true;
  adds?: true;
  piped?: true;
};

const MAX_DEPTH = 6;

/** Whether all of a text in brackets is in a second pair: `((…))`, which is a sum, and not `((…); …)`. */
function isSum(inside: string): boolean {
  let open = 0;
  for (let at = 0; at < inside.length; at++) {
    if (inside[at] === "(") open++;
    else if (inside[at] === ")" && --open === 0) return at === inside.length - 1;
  }
  return false;
}

/**
 * The commands in a text, those inside `$(…)` and backticks too; `whole` false where it can't be read
 * to its end. Of a `quoted` text, such as a sum, only those inside: the rest of it runs nothing.
 */
function commandsIn(
  source: string,
  depth = 0,
  quoted = false,
): { commands: Command[]; whole: boolean } {
  const commands: Command[] = [];
  let whole = depth <= MAX_DEPTH;
  let at = 0;
  let command: Command = { words: [], writes: [], given: [] };
  let word: Word | null = null;
  /** What the next word is, where it isn't one of the command's own. */
  let next: "writes" | "adds" | "skip" | "until" | null = null;
  let tabs = false;
  /** What `<<` gives as it is written: its end is in quotes. */
  let asWritten = false;
  let givens: { to: Command; until: string; tabs: boolean; asWritten: boolean }[] = [];

  const put = (text: string, plain = true) => {
    word ??= { text: "", plain: true };
    word.text += text;
    if (!plain) word.plain = false;
  };
  const endWord = () => {
    if (word === null) return;
    if (next === "writes") command.writes.push(word);
    else if (next === "until") givens.push({ to: command, until: word.text, tabs, asWritten });
    else if (next === "skip") command.other = true;
    else if (next === "adds") {
      command.other = true;
      if (!word.plain || !NOWHERE.test(word.text)) command.adds = true;
    } else command.words.push(word);
    next = null;
    word = null;
  };
  const endCommand = () => {
    endWord();
    next = null;
    const any = command.words.length > 0 || command.writes.length > 0;
    if (any) commands.push(command);
    // After "|" the command may start on the next line, or in a bracket.
    const piped = !any && command.piped;
    command = { words: [], writes: [], given: [], ...(piped && { piped }) };
  };
  const nested = (text: string, inQuotes = false) => {
    const inner = commandsIn(text, depth + 1, inQuotes);
    commands.push(...inner.commands);
    if (!inner.whole) whole = false;
  };
  /** The text in brackets from `at`, on its "(", and past them; quotes in it hide a bracket. */
  const bracketed = (): string => {
    const start = at + 1;
    let open = 0;
    let quote = "";
    for (; at < source.length; at++) {
      const char = source[at]!;
      if (char === "\\" && quote !== "'") at++;
      else if (quote) quote = char === quote ? "" : quote;
      else if (char === "'" || char === '"') quote = char;
      else if (char === "(") open++;
      else if (char === ")" && --open === 0) return source.slice(start, at++);
    }
    whole = false;
    return "";
  };
  /** What starts with "$" or a backtick at `at`: what it becomes isn't known, what it runs is read. */
  const expansion = () => {
    put("", false);
    if (source[at] === "`") {
      const end = source.indexOf("`", at + 1);
      if (end === -1) whole = false;
      else nested(source.slice(at + 1, end));
      at = end === -1 ? source.length : end + 1;
    } else if (source[at + 1] === "(") {
      at++;
      const inside = bracketed();
      nested(inside, isSum(inside));
    } else if (source[at + 1] === "{") {
      const end = source.indexOf("}", at);
      if (end === -1) whole = false;
      else nested(source.slice(at + 2, end), true);
      at = end === -1 ? source.length : end + 1;
    } else at++;
  };
  const newLine = () => {
    endCommand();
    for (const { to, until, tabs: indented, asWritten: plain } of givens) {
      const start = at;
      let end = -1;
      while (at < source.length && end === -1) {
        const stop = source.indexOf("\n", at);
        const line = source.slice(at, stop === -1 ? source.length : stop);
        if ((indented ? line.replace(/^\t+/u, "") : line) === until) end = at;
        at = stop === -1 ? source.length : stop + 1;
      }
      const text = source.slice(start, end === -1 ? source.length : end);
      to.given.push(text);
      if (!plain) nested(text, true);
    }
    givens = [];
  };

  while (whole && at < source.length) {
    const char = source[at]!;
    if (char === "\\") {
      const escaped = source[at + 1];
      at += 2;
      if (escaped === undefined) whole = false;
      // Before a letter it may be a Windows path, which it means something else in.
      else if (escaped !== "\n") put(escaped, !/[\p{L}\p{N}]/u.test(escaped));
    } else if (quoted) {
      if (char === "$" || char === "`") expansion();
      else at++;
    } else if (char === "'") {
      const end = source.indexOf("'", at + 1);
      if (end === -1) whole = false;
      else put(source.slice(at + 1, end));
      at = end + 1;
    } else if (char === '"') {
      put("");
      for (at++; at < source.length && source[at] !== '"';) {
        if (source[at] === "$" || source[at] === "`") expansion();
        else if (source[at] === "\\" && /["\\$`\n]/u.test(source[at + 1] ?? "")) {
          if (source[at + 1] !== "\n") put(source[at + 1]!);
          at += 2;
        } else put(source[at++]!);
      }
      if (at >= source.length) whole = false;
      at++;
    } else if (char === "$" || char === "`") expansion();
    else if (char === "\n") {
      at++;
      newLine();
    } else if (/\s/u.test(char)) {
      endWord();
      at++;
    } else if (char === "#" && word === null) {
      const end = source.indexOf("\n", at);
      at = end === -1 ? source.length : end;
    } else if (char === ">" || (char === "&" && source[at + 1] === ">")) {
      // The number before it is a stream's, not a word.
      if (word !== null && /^\d+$/u.test((word as Word).text)) word = null;
      endWord();
      if (char === "&") at++;
      const [sign] = /^>(?:>|\||&(?:\d+|-)?)?/u.exec(source.slice(at, at + 8))!;
      at += sign.length;
      if (source[at] === "(") nested(bracketed());
      else if (!/^>&[\d-]/u.test(sign))
        next = command.words[0]?.text === "[[" ? "skip" : sign === ">>" ? "adds" : "writes";
    } else if (char === "<") {
      if (word !== null && /^\d+$/u.test((word as Word).text)) word = null;
      endWord();
      const [sign] = /^<(?:<<|<-?|&(?:\d+|-)?|>)?/u.exec(source.slice(at, at + 8))!;
      at += sign.length;
      if (source[at] === "(") {
        put("", false);
        nested(bracketed());
      } else if (sign === "<<" || sign === "<<-") {
        next = "until";
        tabs = sign === "<<-";
        asWritten = /^[ \t]*[^\s;&|<>()]*["'\\]/u.test(source.slice(at, at + 80));
      } else if (!/^<&[\d-]/u.test(sign)) next = sign === "<>" ? "adds" : "skip";
    } else if (char === "(" && source[at + 1] === "(" && word === null) {
      // In a sum, ">" compares.
      const inside = bracketed();
      nested(inside, isSum(inside));
    } else if (/[;&|()]/u.test(char)) {
      endCommand();
      if (char === "|" && source[at - 1] !== "|" && source[at + 1] !== "|") command.piped = true;
      at++;
    } else {
      // More than one file, or another one, may be meant.
      put(char, !/[*?[{]/u.test(char));
      at++;
    }
  }
  if (!quoted) endCommand();
  return { commands, whole };
}

type Does = "delete" | "move" | "write" | "copy";
/** What one command does to files, by their paths as written. Without `paths`, to which isn't known. */
type Effect = { does: Does; paths?: string[]; inside?: "folder" | "any" | "empty"; to?: string };

/** Words that only lead into the command after them. */
const BEFORE = new Set(["if", "then", "elif", "else", "while", "until", "do", "!", "{", "time"]);
const AFTER = new Set(["fi", "done", "esac", "}"]);
const WRAPPERS = new Set(["sudo", "doas", "env", "nohup", "command", "builtin", "exec", "nice"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);
const DELETES = new Set("rm rmdir unlink remove-item ri rd del erase".split(" "));
const MOVES = new Set(["mv", "move-item", "move"]);
/** What only reads or shows something, or goes to a folder: nothing more to say beside a deletion. */
const QUIET = new Set(
  "cd pushd popd echo printf true : pwd ls test [ [[ cat exit set head tail wc grep stat du df".split(
    " ",
  ),
);
/** Places of the system's own that hold nothing. */
const NOWHERE = /^\/dev\/(?:null|stdout|stderr|tty|fd\/\d+)$/u;

const lastPart = (path: string): string => path.replace(/\/+$/u, "").split("/").pop()!;

/** The last part of a path, as a person knows it. */
const nameOf = (path: string): string => inWords(lastPart(path), 48);

/** A path with a name of its own; undefined where it isn't written out. */
function pathOf({ text, plain }: Word): string | undefined {
  const named = plain && !["", ".", "..", "~"].includes(lastPart(text));
  return named && !/\\|^[a-z]:/iu.test(text) ? text : undefined;
}

/** A name or a path as a title says it, cut to `max` characters, in quotes unless it is a plain one. */
export function inWords(path: string, max: number): string {
  const shown = cutMiddle(shownExactly(path).replace(/\s+/gu, " "), max);
  return /^[\p{L}\p{M}\p{N}_.@+~/-]+$/u.test(shown) ? shown : `\u201c${shown}\u201d`;
}

/** Every path, or none where one isn't written out. */
function pathsOf(words: Word[]): { paths?: string[] } {
  const paths = words.map(pathOf);
  return paths.every((path) => path !== undefined) ? { paths } : {};
}

/** The flags among a command's words, and the rest; what follows "--" is no flag. */
function flagsOf(words: Word[]): { flags: string[]; rest: Word[] } {
  const end = words.findIndex(({ text }) => text === "--");
  const before = end === -1 ? words : words.slice(0, end);
  const isFlag = ({ text }: Word) => /^-./u.test(text);
  return {
    flags: before.filter(isFlag).map(({ text }) => text),
    rest: [...before.filter((word) => !isFlag(word)), ...(end === -1 ? [] : words.slice(end + 1))],
  };
}

/** Whether a flag was given: by its letter, alone or among others, or by its whole name. */
const has = (flags: string[], letters: string, ...long: string[]): boolean =>
  flags.some((flag) =>
    flag.startsWith("--")
      ? long.includes(flag.replace(/=.*$/su, ""))
      : [...letters].some((letter) => flag.includes(letter)),
  );

function removal(program: string, words: Word[]): Effect[] {
  const { flags, rest } = flagsOf(words);
  if (rest.length === 0 || has(flags, "", "--help", "--version")) return [];
  if (program === "rmdir")
    return [
      { does: "delete", inside: "empty", ...(!has(flags, "p", "--parents") && pathsOf(rest)) },
    ];
  if (program !== "rm" && program !== "unlink") return [{ does: "delete" }];
  if (!has(flags, "rR", "--recursive")) return [{ does: "delete", ...pathsOf(rest) }];
  // Only a "/" at its end says that it is a folder. A file is deleted the same way, and no name tells
  // them apart: "Makefile" is a file's, and "reports.d" a folder's.
  const folder = rest.every(({ text }) => text.endsWith("/"));
  return [{ does: "delete", inside: folder ? "folder" : "any", ...pathsOf(rest) }];
}

function transfer(does: "move" | "copy", words: Word[]): Effect[] | null {
  const { flags, rest } = flagsOf(words);
  if (has(flags, "", "--help", "--version")) return [];
  if (does === "copy" && has(flags, "n", "--no-clobber")) return null;
  const to = rest.at(-1);
  if (rest.length < 2 || !to || has(flags, "tn", "--target-directory", "--no-clobber"))
    return [{ does }];
  const path = pathOf(to);
  return [{ does, ...(path !== undefined && { ...pathsOf(rest.slice(0, -1)), to: path }) }];
}

const written = (words: Word[]): Effect[] =>
  words
    .filter(({ text, plain }) => !plain || !NOWHERE.test(text))
    .map((word) => ({ does: "write", ...(!word.text.startsWith("/dev/") && pathsOf([word])) }));

/** The program a word names. A backslash before a known one only passes over an alias. */
const programIn = (word: Word | undefined): string =>
  word && (word.plain || ["[", "[[", "rm", "mv", "cp"].includes(word.text))
    ? word.text.split("/").pop()!.toLowerCase()
    : "";

/** What a program that another one starts does, to files that aren't named beside it. */
function started(words: Word[], depth: number): Effect[] | null {
  const program = programIn(words[0]);
  if (DELETES.has(program)) return [{ does: "delete" }];
  if (MOVES.has(program)) return [{ does: "move" }];
  if (!SHELLS.has(program)) return null;
  const effects = effectsOf({ words, writes: [], given: [] }, depth);
  return effects && effects.map(({ does }) => ({ does }));
}

/** What a command does to files, null for one that does something else, or something unknown. */
function effectsOf(command: Command, depth: number): Effect[] | null {
  let words = command.words;
  for (;;) {
    const first = words[0];
    if (!first) return [];
    if (BEFORE.has(first.text) || /^[a-z_]\w*=/iu.test(first.text)) words = words.slice(1);
    else if (WRAPPERS.has(programIn(first))) {
      words = words.slice(1);
      if (words[0]?.text.startsWith("-")) {
        if (/^-[vV]$/u.test(words[0].text)) return [];
        // Which word its flags leave for the program isn't known.
        return words.map((_, at) => started(words.slice(at), depth)).find((found) => found) ?? null;
      }
    } else break;
  }
  const program = programIn(words[0]);
  const args = words.slice(1);
  const { flags, rest } = flagsOf(args);
  if (QUIET.has(program) || AFTER.has(program)) return [];
  if (DELETES.has(program)) return removal(program, args);
  if (program === "mv") return transfer("move", args);
  if (program === "cp") return transfer("copy", args);
  if (MOVES.has(program)) return [{ does: "move" }];
  if (program === "tee") return has(flags, "a", "--append") ? null : written(rest);
  if (program === "truncate" || program === "shred") return [{ does: "write" }];
  if (program === "dd") {
    const to = args.find(({ text }) => text.startsWith("of="));
    return to ? written([{ ...to, text: to.text.slice(3) }]) : null;
  }
  if (program === "find") {
    if (args.some(({ text }) => text === "-delete")) return [{ does: "delete" }];
    const runs = args.findIndex(({ text }) => /^-(?:exec|ok)(?:dir)?$/u.test(text));
    return runs === -1 ? null : started(args.slice(runs + 1), depth);
  }
  if (program === "xargs") {
    const runs = args.findIndex(({ text }) => /^(?!\d+$)[\w./][\w./-]*$/u.test(text));
    return runs === -1 ? null : started(args.slice(runs), depth);
  }
  if (program === "rsync") {
    const deletes = flags.some((flag) => /^--(?:del|delete.*|remove-source-files)$/u.test(flag));
    return deletes && !has(flags, "n", "--dry-run") ? [{ does: "delete" }] : null;
  }
  if (program === "git") {
    let at = 0;
    while (args[at]?.text.startsWith("-")) at += /^-[cC]$/u.test(args[at]!.text) ? 2 : 1;
    const own = args.slice(at + 1);
    const given = flagsOf(own).flags;
    switch (args[at]?.text) {
      case "clean":
        return has(given, "n", "--dry-run") ? null : [{ does: "delete" }];
      case "rm":
        return has(given, "n", "--dry-run", "--cached") ? null : removal("rm", own);
      case "mv":
        return has(given, "n", "--dry-run") ? null : transfer("move", own);
    }
    return null;
  }
  if (SHELLS.has(program) || program === "eval") {
    const at = args.findIndex(({ text }) => /^-[a-z]*c$/u.test(text));
    const script = program === "eval" ? args : at === -1 ? [] : args.slice(at + 1, at + 2);
    const text = [...script.map((word) => word.text), ...command.given].join(" ");
    const { effects, more } = readFor(text, depth + 1);
    if (effects.length === 0) return more || text === "" ? null : [];
    // What it was given may not be all that it runs.
    const known = script.every(({ plain }) => plain) && !more && command.given.length === 0;
    return known ? effects : effects.map(({ does }) => ({ does }));
  }
  return null;
}

/** All a text does to files, and whether it does more than that. */
function readFor(text: string, depth = 0): { effects: Effect[]; more: boolean } {
  const { commands, whole } = commandsIn(text, depth);
  let more = !whole;
  const effects = commands.flatMap((command) => {
    const own = depth > MAX_DEPTH ? null : effectsOf(command, depth);
    if (own === null || command.adds) more = true;
    return [...(own ?? []), ...written(command.writes)];
  });
  return { effects: whole ? effects : effects.map(({ does }) => ({ does })), more };
}

const UNCLEAR: Record<Does, { asks: string; says: string }> = {
  delete: { asks: "This deletes files. Check the command.", says: "Delete files" },
  move: { asks: "This moves files. Check the command.", says: "Move files" },
  write: { asks: "This overwrites files. Check the command.", says: "Overwrite files" },
  copy: {
    asks: "This copies files and may replace others. Check the command.",
    says: "Copy files",
  },
};
const REPLACES = "replacing any file with the same name";

/** What these effects of one kind do, in words; null where it can't be said of each of them. */
function wordsFor(effects: Effect[], called: (path: string) => string): string | null {
  const [first] = effects;
  if (!first || effects.some((effect) => effect.paths === undefined)) return null;
  const names = effects.flatMap((effect) => effect.paths!.map(called));
  const [name] = names;
  const one = names.length === 1;
  switch (first.does) {
    case "delete":
      if (!one) {
        if (effects.every((each) => each.inside === "folder"))
          return `Delete ${names.length} folders and everything inside them`;
        const inside = effects.some((each) => each.inside === "folder" || each.inside === "any");
        return `Delete ${names.length} items${inside ? ", and everything inside any folders" : ""}`;
      }
      if (first.inside === "folder") return `Delete the folder ${name} and everything inside`;
      if (first.inside === "empty") return `Delete the empty folder ${name}`;
      return `Delete ${name}${first.inside === "any" ? ", and everything inside if it's a folder" : ""}`;
    case "write":
      return one
        ? `Write ${name}, replacing it if it exists`
        : `Write ${names.length} files, replacing any that exist`;
    default: {
      if (effects.length > 1) return null;
      const verb = first.does === "move" ? "Move" : "Copy";
      const target = called(first.to!);
      const to = one && name === target ? "" : ` to ${target}`;
      return `${verb} ${one ? name : `${names.length} items`}${to}, ${REPLACES}`;
    }
  }
}

/** What a program that only reads may be given: any other option may do more, so it isn't read here. */
type Reads = {
  /** Letters that stand alone, and those that take a value. */
  flags: string;
  values?: string;
  /** Its first word is what it looks for. */
  first?: true;
  /** How many of its other words are files, where not all are. */
  files?: number;
  /** With no file, it reads the folder it is in: always, or only where nothing is piped to it. */
  here?: "always" | "unpiped";
};
const READS = new Map<string, Reads>([
  ["cat", { flags: "AbEensTtuv" }],
  ["head", { flags: "qv", values: "cn" }],
  ["tail", { flags: "qrv", values: "cn" }],
  ["wc", { flags: "clLmw" }],
  ["cut", { flags: "s", values: "bcdf" }],
  ["ls", { flags: "1AaFGhlpRrSt", here: "always" }],
  ["grep", { flags: "cEFHhiLlnoqrsvwx", values: "ABCm", first: true, here: "unpiped" }],
  ["rg", { flags: "cFHilNnoSsUvwx", values: "ABCgmt", first: true, here: "unpiped" }],
  ["jq", { flags: "aCcejMnRrSs", first: true }],
  // Unless one of `SHOWS` comes first, it writes out what the archive holds. Its later words are in it.
  ["unzip", { flags: "Cclpqtv", files: 1 }],
  ["tr", { flags: "Ccds", files: 0 }],
]);
const SHOWS = /^-\w*[clptv]/u;
/** What only says something. */
const SAYS = new Set(["echo", "printf", "pwd", "true"]);
/** The lines `sed -n` prints, and nothing else. */
const PRINTS = /^(?:\d+|\$)(?:,(?:\d+|\$))?p$/u;

/** The files one command only reads, null where it may do anything else. */
function filesRead(program: string, args: Word[]): string[] | null {
  const words = args.map(({ text }) => text);
  if (program === "sed") {
    const files = words.slice(2);
    const plain = words[0] === "-n" && PRINTS.test(words[1] ?? "");
    return plain && !files.some((file) => file.startsWith("-")) ? files : null;
  }
  const reads = READS.get(program);
  if (!reads || (program === "unzip" && !SHOWS.test(words[0] ?? ""))) return null;
  const { flags, values = "", first, files } = reads;
  const rest: string[] = [];
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!;
    if (word === "--") {
      rest.push(...words.slice(at + 1));
      break;
    }
    if (!word.startsWith("-") || word === "-") rest.push(word);
    else if (!(values && /^-\d+$/u.test(word))) {
      const letters = word.slice(1);
      const end = [...letters].findIndex((letter) => !flags.includes(letter));
      if (end === -1) continue;
      if (!values.includes(letters[end]!)) return null;
      if (end === letters.length - 1) at++;
    }
  }
  return rest
    .slice(first ? 1 : 0)
    .slice(0, files)
    .filter((file) => file !== "-");
}

/** Whether a program given no file reads the folder it is in. */
const readsHere = (program: string, args: Word[], piped = false): boolean => {
  const here = READS.get(program)?.here;
  return (
    here === "always" ||
    (here === "unpiped" && (!piped || (program === "grep" && has(flagsOf(args).flags, "r"))))
  );
};

/** A path from the folder a command is in, as it is written: a ".." is left for the person to see. */
const placeOf = (path: string, from: string): string =>
  (from === "" || /^(?:[/~\\]|[a-z]:)/iu.test(path)
    ? path
    : // "D:" and "drafts" are "D:drafts", which starts from wherever that drive was left.
      `${from}${/^[a-z]:(?:.*\\)?$|\/$/iu.test(from) ? "" : "/"}${path}`
  )
    // Two slashes at its start stay: they are a computer on the network.
    .replace(/(?<=.)\/(?:\.?\/)+|^\/(?:\.\/+)+/gu, "/")
    .replace(/^\.\/(?=.)/u, "")
    // "D:/" keeps its "/": without it, it would be wherever that drive was left.
    .replace(/(?<=^(?:[a-z]:)?\/)\.$|(?<=.)(?<!^[a-z]:)\/\.?$/iu, "");

/** The folder a text goes to from `start` before the rest of it; null where that isn't written out. */
function folderFor(text: string, start: string): string | null {
  const cd = commandsIn(text.slice(0, text.length - pastFolder(text).length));
  let from = start;
  for (const { words } of cd.commands) {
    const to = words.filter(({ text: word }) => word !== "--").slice(1);
    if (to.length !== 1 || !to[0]!.plain || /^-|^$/u.test(to[0]!.text)) return null;
    from = placeOf(to[0]!.text, from);
  }
  return from;
}

/** A path that starts at a drive, with "/" between its parts; any other as it is. */
const slashed = (path: string): string =>
  /^[a-z]:[\\/]/iu.test(path) ? path.replaceAll("\\", "/") : path;

/** A path in the bot's folder from there on; undefined for one that isn't known to be in it. */
function inFolder(place: string, folder: string | undefined): string | undefined {
  const own = folder && slashed(folder).replace(/\/+$/u, "");
  if (/^[~=\\]|(?:^|[\\/])\.\.(?:[\\/]|$)/u.test(place)) return undefined;
  if (!/^(?:\/|[a-z]:)/iu.test(place)) return place;
  if (!own || own === ".") return undefined;
  const whole = slashed(place).replace(/\/+$/u, "");
  return whole === own
    ? "."
    : whole.startsWith(`${own}/`)
      ? whole.slice(own.length + 1)
      : undefined;
}

/**
 * Each file a text only reads, and by which program; null where it may do anything else. `start`: the
 * folder it starts in, where that is known.
 */
function readsIn(text: string, depth = 0, start = ""): { program: string; place: string }[] | null {
  const after = pastFolder(text);
  const from = folderFor(text, start);
  if (from === null) return null;
  const { commands, whole } = commandsIn(after);
  if (!whole) return null;
  const found: { program: string; place: string }[] = [];
  for (const { words, writes, given, other, piped } of commands) {
    const program = /^(?:(?:\/usr)?\/bin\/)?(\w+)$/u.exec(words[0]?.text ?? "")?.[1];
    if (program === undefined || other || given.length > 0) return null;
    if (![...words, ...writes].every(({ plain }) => plain)) return null;
    if (!writes.every(({ text: to }) => NOWHERE.test(to))) return null;
    if (SAYS.has(program)) continue;
    const args = words.slice(1);
    // Codex gives a command as its shell runs it.
    if (SHELLS.has(program) && commands.length === 1 && from === start && depth === 0)
      return args.length === 2 && /^-l?c$/u.test(args[0]!.text)
        ? readsIn(args[1]!.text, depth + 1, start)
        : null;
    const files = filesRead(program, args);
    if (files === null) return null;
    found.push(...files.map((file) => ({ program, place: placeOf(file, from) })));
    if (files.length === 0 && readsHere(program, args, piped))
      found.push({ program, place: from || "." });
  }
  return found;
}

/**
 * What a request keeps beside its command: why it asks, whose words that is, and the bot's folder,
 * which it starts in. `start`: where else it starts, as `commandDoes` knows it.
 */
type Kept = { reason?: string; botReason?: true; folder?: string; start?: string };
type Title = { asks: string; says: string; unclear?: true; botSays?: true };

/**
 * What a command that only reads is called: what the bot says of it, where all it reads is known to
 * be in the bot's folder. Else by its program and what it reads, a file outside that folder first
 * and by its whole path.
 */
function readingTitle(command: string, { reason, botReason, folder, start }: Kept): Title | null {
  const reads = readsIn(command, 0, start);
  if (reads === null || reads.length === 0) return null;
  const outside = reads.find(({ place }) => inFolder(place, folder) === undefined);
  if (outside === undefined && folder !== undefined && botReason && reason) {
    const said = cutEnd(shownExactly(reason), 120);
    return { asks: said, says: said, botSays: true };
  }
  // Its own folder has no name to say, so a file in it is named first.
  const { program, place } =
    outside ?? reads.find((each) => inFolder(each.place, folder) !== ".") ?? reads[0]!;
  const inside = inFolder(place, folder);
  if (inside === ".") return null;
  const others = new Set(reads.map((each) => each.place)).size - 1;
  const what = inside === undefined ? inWords(place, 80) : inWords(inside, 48);
  const says = `${program} ${what}${others > 0 ? ` and ${others} more` : ""}`;
  return { asks: `Run ${says}?`, says };
}

/** What a command deletes, moves or writes over, each file as `called`; null where it isn't known to. */
function changingTitle(command: string, called: (path: string) => string): Title | null {
  const { effects, more } = readFor(command.trim());
  const does = (["delete", "move", "write", "copy"] as const).find((kind) =>
    effects.some((effect) => effect.does === kind),
  );
  if (does === undefined) return null;
  const unclear: Title = { ...UNCLEAR[does], unclear: true };
  const words = wordsFor(
    effects.filter((effect) => effect.does === does),
    called,
  );
  if (words === null) return unclear;
  const also = more || effects.some((effect) => effect.does !== does);
  const says = also ? `${words}, and run more commands` : words;
  // The task list would cut a longer one, and what else it does stands at its end.
  return jsonTextLength(`${says}?`) > MAX_ASKING_CALL_CHARS ? unclear : { asks: `${says}?`, says };
}

/**
 * What a command deletes, moves or writes over: `asks`, for a request that waits, and `says`, for
 * one that is over, which names what was asked and not that it was done. `unclear` where only the
 * kind is known. One that only reads is called by what it reads, or by the bot's words for it
 * (`botSays`). Null for a command that isn't known to do any of it.
 */
export function commandTitle(command: string, kept: Kept = {}): Title | null {
  return changingTitle(command, nameOf) ?? readingTitle(command, kept);
}

/** What a command that ran is known to do, for its row in the chat. */
export type CommandDoes = {
  /** What it deletes, moves or writes over: what was asked, not that it was done. */
  changes?: string;
  /** With `changes`: which files or in which folder isn't known, so the command stands beside it. */
  unclear?: true;
  /** For one that only reads: its program and the first file it reads. */
  reads?: string;
  /** And the bot's own words for it, where all it reads is known to be in the bot's folder. */
  said?: string;
};

/** What goes to another folder than the one a text starts from. */
const GOES_ON = /\b(?:cd|pushd|popd|chdir)\b|\s-C/u;

/** What a command changes, each file by its path in the bot's folder, or its whole path outside it. */
function changesIn(command: string, folder: string | undefined, start = ""): CommandDoes | null {
  // Codex gives a command as its shell runs it.
  const { commands } = commandsIn(command);
  const [shell, flag, script, ...more] = commands.length === 1 ? commands[0]!.words : [];
  const wrapped = script?.plain && more.length === 0 && SHELLS.has(programIn(shell));
  const text = wrapped && /^-l?c$/u.test(flag!.text) ? script.text : command;
  const from = GOES_ON.test(pastFolder(text)) ? null : folderFor(text, start);
  let lost = false;
  const title = changingTitle(command, (path) => {
    // Neither "D:drafts" nor "\drafts" says where on which drive it is.
    const unknown = from === null || /^(?:\\|[a-z]:(?![\\/]))/iu.test(from);
    if (unknown && !/^[/~]/u.test(path)) lost = true;
    const place = placeOf(path, from ?? "");
    const inside = inFolder(place, folder);
    return inWords(inside === undefined || inside === "." ? place : inside, 80);
  });
  return (
    title && { changes: title.says, ...((title.unclear || lost) && { unclear: true as const }) }
  );
}

/**
 * What the row of a command says of it, by the rules of its request (`commandTitle`). `folder` is the
 * bot's own; `start` is where the command starts, where its program said so. Without it a path that
 * isn't whole may be anywhere, so the bot's words are left out. Null where nothing is known.
 */
export function commandDoes(
  command: string,
  { said, folder, start }: { said?: string; folder?: string; start?: string } = {},
): CommandDoes | null {
  const where = { ...(folder && { folder }), ...(start && { start }) };
  const reads = readsIn(command, 0, start);
  if (reads === null) return changesIn(command, folder, start);
  const title = commandTitle(command, where);
  const placed = reads.every(({ place }) => /^(?:\/|[a-z]:[\\/])/iu.test(place));
  const own =
    said && folder && placed && commandTitle(command, { ...where, reason: said, botReason: true });
  const words = own && own.botSays ? own.says : undefined;
  if (!title && !words) return null;
  return { ...(title && { reads: title.says }), ...(words && { said: words }) };
}

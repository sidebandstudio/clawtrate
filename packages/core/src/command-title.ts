// What a command a bot asks to run deletes, moves or writes over, in words, read from the command
// itself and never from what the bot says of it. The text is only read: nothing here runs it, looks
// at a file or works out a variable. Where what it goes to isn't written out, the words say what is
// known and send the person to the command.
import { shownExactly } from "./approvals.ts";
import { cutMiddle } from "./web-address.ts";

/** A word of a command, without its quotes. `plain` when the shell would change nothing in it. */
type Word = { text: string; plain: boolean };
/** One command of the text: its words, the files `>` empties for it, and what `<<` gives it. */
type Command = { words: Word[]; writes: Word[]; given: string[] };

const MAX_DEPTH = 6;

/** The commands in a text, those inside `$(…)` and backticks too; `whole` false where it can't be read to its end. */
function commandsIn(source: string, depth = 0): { commands: Command[]; whole: boolean } {
  const commands: Command[] = [];
  let whole = depth <= MAX_DEPTH;
  let at = 0;
  let command: Command = { words: [], writes: [], given: [] };
  let word: Word | null = null;
  /** What the next word is, where it isn't one of the command's own. */
  let next: "writes" | "skip" | "until" | null = null;
  let tabs = false;
  let givens: { to: Command; until: string; tabs: boolean }[] = [];

  const put = (text: string, plain = true) => {
    word ??= { text: "", plain: true };
    word.text += text;
    if (!plain) word.plain = false;
  };
  const endWord = () => {
    if (word === null) return;
    if (next === "writes") command.writes.push(word);
    else if (next === "until") givens.push({ to: command, until: word.text, tabs });
    else if (next === null) command.words.push(word);
    next = null;
    word = null;
  };
  const endCommand = () => {
    endWord();
    next = null;
    if (command.words.length > 0 || command.writes.length > 0) commands.push(command);
    command = { words: [], writes: [], given: [] };
  };
  const nested = (text: string) => {
    const inner = commandsIn(text, depth + 1);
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
      const sum = source[at + 1] === "(";
      const inside = bracketed();
      if (!sum) nested(inside);
    } else if (source[at + 1] === "{") {
      const end = source.indexOf("}", at);
      if (end === -1) whole = false;
      at = end === -1 ? source.length : end + 1;
    } else at++;
  };
  const newLine = () => {
    endCommand();
    for (const { to, until, tabs: indented } of givens) {
      const start = at;
      let end = -1;
      while (at < source.length && end === -1) {
        const stop = source.indexOf("\n", at);
        const line = source.slice(at, stop === -1 ? source.length : stop);
        if ((indented ? line.replace(/^\t+/u, "") : line) === until) end = at;
        at = stop === -1 ? source.length : stop + 1;
      }
      to.given.push(source.slice(start, end === -1 ? source.length : end));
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
        next = sign === ">>" || command.words[0]?.text === "[[" ? "skip" : "writes";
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
      } else if (!/^<&[\d-]/u.test(sign)) next = "skip";
    } else if (char === "(" && source[at + 1] === "(" && word === null) {
      // A sum: its ">" compares.
      bracketed();
    } else if (/[;&|()]/u.test(char)) {
      endCommand();
      at++;
    } else {
      // More than one file, or another one, may be meant.
      put(char, !/[*?[{]/u.test(char));
      at++;
    }
  }
  endCommand();
  return { commands, whole };
}

type Does = "delete" | "move" | "write" | "copy";
/** What one command does to files. Without `names`, what it does it to isn't known. */
type Effect = { does: Does; names?: string[]; inside?: "folder" | "any" | "empty"; to?: string };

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

/** The last part of a path, as a person knows it; undefined where it isn't written out. */
function nameOf({ text, plain }: Word): string | undefined {
  const name = text.replace(/\/+$/u, "").split("/").pop()!;
  if (!plain || ["", ".", "..", "~"].includes(name) || /\\|^[a-z]:/iu.test(text)) return undefined;
  const shown = cutMiddle(shownExactly(name).replace(/\s+/gu, " "), 48);
  return /^[\p{L}\p{M}\p{N}_.@+-]+$/u.test(shown) ? shown : `\u201c${shown}\u201d`;
}

/** Every name, or none where one isn't written out. */
function namesOf(words: Word[]): { names?: string[] } {
  const names = words.map(nameOf);
  return names.every((name) => name !== undefined) ? { names } : {};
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
      { does: "delete", inside: "empty", ...(!has(flags, "p", "--parents") && namesOf(rest)) },
    ];
  if (program !== "rm" && program !== "unlink") return [{ does: "delete" }];
  if (!has(flags, "rR", "--recursive")) return [{ does: "delete", ...namesOf(rest) }];
  // Only a "/" at its end says that it is a folder. A file is deleted the same way, and no name tells
  // them apart: "Makefile" is a file's, and "reports.d" a folder's.
  const folder = rest.every(({ text }) => text.endsWith("/"));
  return [{ does: "delete", inside: folder ? "folder" : "any", ...namesOf(rest) }];
}

function transfer(does: "move" | "copy", words: Word[]): Effect[] | null {
  const { flags, rest } = flagsOf(words);
  if (has(flags, "", "--help", "--version")) return [];
  if (does === "copy" && has(flags, "n", "--no-clobber")) return null;
  const to = rest.at(-1);
  if (rest.length < 2 || !to || has(flags, "tn", "--target-directory", "--no-clobber"))
    return [{ does }];
  const name = nameOf(to);
  return [{ does, ...(name !== undefined && { ...namesOf(rest.slice(0, -1)), to: name }) }];
}

const written = (words: Word[]): Effect[] =>
  words
    .filter(({ text, plain }) => !plain || !NOWHERE.test(text))
    .map((word) => ({ does: "write", ...(!word.text.startsWith("/dev/") && namesOf([word])) }));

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
    if (own === null) more = true;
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
function wordsFor(effects: Effect[]): string | null {
  const [first] = effects;
  const names = effects.flatMap((effect) => effect.names ?? []);
  if (!first || effects.some((effect) => effect.names === undefined)) return null;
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
      const to = one && name === first.to ? "" : ` to ${first.to}`;
      return `${verb} ${one ? name : `${names.length} items`}${to}, ${REPLACES}`;
    }
  }
}

/**
 * What a command deletes, moves or writes over: `asks`, for a request that waits, and `says`, for
 * one that is over, which names what was asked and not that it was done. `unclear` where only the
 * kind is known. Null for a command that isn't known to do any of it.
 */
export function commandTitle(
  command: string,
): { asks: string; says: string; unclear?: true } | null {
  const { effects, more } = readFor(command.trim());
  const does = (["delete", "move", "write", "copy"] as const).find((kind) =>
    effects.some((effect) => effect.does === kind),
  );
  if (does === undefined) return null;
  const words = wordsFor(effects.filter((effect) => effect.does === does));
  if (words === null) return { ...UNCLEAR[does], unclear: true };
  const also = more || effects.some((effect) => effect.does !== does);
  const says = also ? `${words}, and run more commands` : words;
  return { asks: `${says}?`, says };
}

/** A `cd` to a folder that is written out, up to the command after it. */
const TO_FOLDER =
  /^\s*cd[ \t]+(?:--[ \t]+)?(?:"(?:[^"`$\\]|\\.|\$(?!\())*"|'[^']*'|\\.|[^\s;&|<>()"'`\\])+[ \t]*(?:&&|;|\r?\n)\s*/u;

/** A command from what it does on: without the change of folder before it, where more follows. */
export function pastFolder(command: string): string {
  let rest = command;
  for (let found = TO_FOLDER.exec(rest); found; found = TO_FOLDER.exec(rest)) {
    const after = rest.slice(found[0].length);
    if (after.trim() === "") break;
    rest = after;
  }
  return rest;
}

// The composer's "/" and "@" menus as a person sees them (F-071, F-070): what opens one, which
// rows match what follows its trigger, what a row and its chip show, what a choice leaves in the
// field, and what a message with a chip sends. Core reads the rows (`composer-menus.ts`); the
// desktop's composer and the iPhone's both draw them by these rules.

import { trimTyped, typedMarks, type MenuRow } from "@clawtrate/core";

/** The tag each kind of "/" or "@" row carries (F-071, F-070): whose a skill is, in words. */
export const TAG: Record<MenuRow["kind"], string> = {
  "your-skill": "Your skill",
  "team-skill": "Team skill",
  skill: "Bot skill",
  command: "Command",
  bot: "Bot",
  routine: "Routine",
  thread: "Task",
  file: "File",
};

/**
 * On the engine, what ends a "/" row of the bot's own skill, after the bot's name ("Ada's own"); an
 * agent's skill or command has no mark.
 */
export const OWN_MARK = "'s own";

/**
 * The tag of a chosen chip above the composer. On the engine a skill's chip says only what it is,
 * whoever's it is: the "/" row already said whose.
 */
export const chipTag = (kind: MenuRow["kind"], engine: boolean): string =>
  engine && kind === "skill" ? "Skill" : TAG[kind];

/**
 * What a row and its chip show: a library skill by its slug, since the generated command name it
 * inserts (`/skill s_tide_tabl_…`) means nothing to a person, a thread by its title, never its
 * link, and a file by its name, its folder beside it; anything else by what it inserts.
 */
export const shown = (row: MenuRow) =>
  row.kind === "your-skill" ||
  row.kind === "team-skill" ||
  row.kind === "thread" ||
  row.kind === "file"
    ? row.name
    : row.insert;

// Not a comment: code pasted with one first is words.
const commandStart = /^\s*\/[^\s/*]/;

/** The words as a message sends them: each chosen chip's text in front, then what was typed. */
export function sentText(chips: readonly MenuRow[], words: string): string {
  if (chips.length === 0) return commandStart.test(words) ? words.trim() : trimTyped(words);
  return [...chips.map((chip) => chip.insert), words.trim()].filter(Boolean).join(" ");
}

/**
 * The command a message begins with, whether chosen from "/" (a chip) or typed at the start of
 * its first line: that line, the words after it, and what kind of command it is, from the "/"
 * menu's rows when they are known (`unknown` otherwise; `/skill …` is always a skill).
 */
export function leadingCommand(
  chips: readonly MenuRow[],
  words: string,
  rows: readonly MenuRow[] | null = null,
): { line: string; rest: string; kind: MenuRow["kind"] | "unknown" } | null {
  if (chips.length > 0)
    return { line: chips.map((chip) => chip.insert).join(" "), rest: words, kind: chips[0]!.kind };
  if (!commandStart.test(words)) return null;
  const typed = words.trimStart();
  const end = typed.indexOf("\n");
  const line = (end < 0 ? typed : typed.slice(0, end)).trimEnd();
  const [first = "", second] = line.split(/\s+/);
  const named = second === undefined ? first : `${first} ${second}`;
  const row = rows?.find(
    (each) =>
      each.insert === first ||
      each.insert === named ||
      each.aliases?.some((alias) => alias === first || alias === named),
  );
  return {
    line,
    rest: end < 0 ? "" : typed.slice(end + 1),
    kind: first.toLowerCase() === "/skill" ? "skill" : (row?.kind ?? "unknown"),
  };
}

/**
 * Why this draft's tasks can't go, or null: behind one of the gateway's own commands, chosen from
 * "/" or typed, which reads only its first line and would drop their links. A skill takes them.
 */
export function tasksRefusal(
  chips: readonly MenuRow[],
  tasks: number,
  words = "",
  rows: readonly MenuRow[] | null = null,
): string | null {
  return tasks > 0 && leadingCommand(chips, words, rows)?.kind === "command"
    ? TASK_COMMAND_REFUSED
    : null;
}
/** Why a gateway command can't go with tasks above the composer. */
export const TASK_COMMAND_REFUSED =
  "This command doesn't take tasks. Remove the command or the tasks to send it.";

/**
 * What an "@" may follow: a space, or a character of a script that writes its words without one
 * (Thai, Chinese and Japanese, with their punctuation but not their wide Latin letters).
 */
const BEFORE_AT = String.raw`(^|[\s\u0e00-\u0e7f\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\uff01-\uff0f\uff1a-\uff1f\uff3b-\uff40\uff5b-\uff9f])`;
const AT_WORD = new RegExp(String.raw`${BEFORE_AT}[@＠]([^\s/@＠]*)$`);
const AT_PHRASE = new RegExp(String.raw`${BEFORE_AT}[@＠]([^\r\n/@＠]*[^\S\r\n][^\r\n/@＠]*)$`);

/** A menu the words before the caret open: its trigger, what follows it, and where it starts. */
export type MenuAt = { trigger: "/" | "@"; query: string; start: number };

/**
 * The menu the words before the caret open, or null. "/" opens only at the start of the message,
 * as a command is written, and only while no skill or command is `chosen`: the gateway runs one
 * per message, so a second is never offered. An "@" query ends at a space, unless `continues`
 * (given only where the menu takes one) says the words after the "@" on the same line, spaces
 * and all, still go on what it offers, so a title with a space can be typed in full.
 */
export function menuAt(
  before: string,
  chosen: boolean,
  continues?: (phrase: string, start: number) => boolean,
): MenuAt | null {
  const command = /^\s*\/([^\s/@]*)$/.exec(before)?.[1];
  if (command !== undefined)
    return chosen
      ? null
      : { trigger: "/", query: command, start: before.length - command.length - 1 };
  const word = AT_WORD.exec(before)?.[2];
  const query = word ?? AT_PHRASE.exec(before)?.[2];
  if (query === undefined) return null;
  const start = before.length - query.length - 1;
  return word !== undefined || continues?.(query, start) ? { trigger: "@", query, start } : null;
}

/**
 * Words as they are searched: case aside, quotes and dashes as typed, and an accent one with its
 * letter, as a Mac may not save it.
 */
export const folded = (words: string) => typedMarks(words).normalize("NFC").toLowerCase();

/**
 * Whether a row matches what was typed after the trigger: by what it shows or inserts. A thread
 * only by its title: its link holds a session key no one sees. A file only by its name.
 */
export function matches(row: MenuRow, query: string): boolean {
  const typed = folded(query);
  return (
    !typed ||
    folded(row.name).includes(typed) ||
    (row.kind !== "thread" && row.kind !== "file" && folded(row.insert).includes(typed))
  );
}

/**
 * The field once `row` is chosen from the menu `at`, the caret at `caret`. A mention stays where
 * it was typed, as text, the caret after it: the gateway's mentions are people only. So does a
 * file's path, which the bot opens with its own tools. A thread
 * becomes a chip sent after the words (`withThreadLinks`), so the trigger and what follows it
 * leave them, the caret where they were. A skill or command becomes a chip, so the trigger and
 * what follows it leave the words.
 */
export function chosenText(
  text: string,
  at: MenuAt,
  caret: number,
  row: MenuRow,
): { text: string; caret: number | null } {
  if (row.kind === "bot" || row.kind === "routine" || row.kind === "file") {
    const inserted = `${row.insert} `;
    return {
      // The spaces after it give way to the one it brings; a line break stays.
      text: text.slice(0, at.start) + inserted + text.slice(caret).replace(/^[^\S\r\n]+/, ""),
      caret: at.start + inserted.length,
    };
  }
  if (row.kind === "thread")
    return { text: text.slice(0, at.start) + text.slice(caret), caret: at.start };
  return { text: (text.slice(0, at.start) + text.slice(caret)).replace(/^\s+/, ""), caret: null };
}

/** The menus' own words. */
export const MENU_WORDS = {
  loading: { "/": "Loading skills and commands…", "@": "Loading bots, routines and tasks…" },
  label: { "/": "Skills and commands", "@": "Mention a bot, routine or task" },
  failed: (error: string) => `Couldn't load the list: ${error}`,
  added: (row: MenuRow) => `${shown(row)} added`,
  removed: (row: MenuRow) => `${row.name} removed`,
  remove: (row: MenuRow) => `Remove ${shown(row)}`,
} as const;

/** On the desktop a chat that a message links is called a chat (#7262); the iPhone says "task". */
export const CHAT_COMMAND_REFUSED =
  "This command doesn't take chats. Remove the command or the chats to send it.";
export const DESKTOP_TAG: typeof TAG = { ...TAG, thread: "Chat" };
export const DESKTOP_AT_WORDS = {
  loading: "Loading bots, routines and chats…",
  label: "Mention a bot, routine or chat",
} as const;

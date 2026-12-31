// A name a bot wrote for itself, applied at once with Undo ("Doing, not asking" in
// docs/decisions.md; F-552): the rules a new name passes, whose ask a rename was, and
// the words the conversation says about it.

import { sha256Hex, utf8Bytes } from "./bytes.ts";
import { asRecord } from "./mapping.ts";
import { type Bot, type NameRecordChange, type NameSource, type NameWhose } from "./types.ts";

/** A name as long as New bot's Name field takes. */
export const MAX_BOT_NAME_CHARS = 40;
export const MAX_RECORD_CHANGES = 8;
/** How long Undo is offered, how long a change is kept, and how long an Undo declines its edit. */
export const UNDO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

const PLACEHOLDERS = new Set(["not set yet", "pick something you like"]);
/**
 * The tools whose result is no outside content: asking the person, a progress card, and handing
 * work to a task (its acceptance only). Any other tool, Clawtrate's own read aside, counts as
 * reading something, a tool this list doesn't know included.
 */
const QUIET_TOOLS = new Set(["ask_user", "progress_card", "sessions_spawn"]);
const WEB_TOOLS = /^(web_search|web_fetch|browser)/;
/** Tools whose result is a file's content, the edits included: their result shows the file's lines. */
const FILE_TOOLS = new Set(["read", "ls", "find", "grep", "glob", "edit", "write", "apply_patch"]);
/** Tools whose result is another conversation's history or results. */
const CONVERSATION_TOOLS = new Set([
  "sessions_send",
  "sessions_history",
  "sessions_list",
  "subagents",
]);
const NAME_WRITES = new Set(["edit", "write", "apply_patch"]);

/**
 * The name an IDENTITY.md gives, read as the gateway reads it: the last line labelled `Name`,
 * with or without a list marker and emphasis (`- **Name:** Johnny`, `- Name: Johnny`), and not
 * the template's placeholder. Null when it gives none.
 */
export function identityName(content: string): string | null {
  let found: string | null = null;
  for (const line of content.split(/\r?\n/)) {
    const cleaned = line.trim().replace(/^-\s*/, "");
    const colon = cleaned.indexOf(":");
    if (colon === -1) continue;
    if (cleaned.slice(0, colon).replace(/[*_`]/g, "").trim().toLowerCase() !== "name") continue;
    const value = cleaned
      .slice(colon + 1)
      .replace(/^[*_`\s]+|[*_`\s]+$/g, "")
      .trim();
    const bare = value
      .replace(/^\((.*)\)$/, "$1")
      .trim()
      .toLowerCase();
    if (value && !PLACEHOLDERS.has(bare)) found = value;
  }
  return found;
}

/**
 * A bot's name as a rename saves it, from text a bot wrote: control characters and line breaks
 * become spaces, direction controls and invisible spaces go, runs of space one, the ends trimmed,
 * as both gateway versions store a name (`sanitizeAgentIdentityLine`); then cut to
 * `MAX_BOT_NAME_CHARS` characters. Null when nothing is left.
 */
export function plainName(raw: string): string | null {
  const spaced = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    // Direction controls and invisible spaces: a name reads as the characters it has. U+200C and
    // U+200D stay, as emoji sequences and some scripts need them.
    .replace(/[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, "");
  const name = Array.from(spaced.replace(/\s+/g, " ").trim())
    .slice(0, MAX_BOT_NAME_CHARS)
    .join("")
    // Emphasis marks the gateway strips when it reads the line back, which a cut can leave at an end.
    .replace(/^[*_`\s]+|[*_`\s]+$/g, "");
  return name || null;
}

/** A name as names are compared: spaces collapsed and case ignored. */
const folded = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

/**
 * Whether a name is one a rename may set, and Undo may put back: exactly what `plainName` leaves
 * of it, so the gateway stores it as it is and reads it back the same.
 */
export const isPlainName = (value: unknown): value is string =>
  typeof value === "string" && plainName(value) === value;

/** Whether another bot than `botId` has `name`, compared as names are. */
export const nameTaken = (bots: readonly Pick<Bot, "id" | "name">[], botId: string, name: string) =>
  bots.some((each) => each.id !== botId && folded(each.name) === folded(name));

/** What an empty name says, instead of being sent. */
export const NEEDS_A_NAME = "A bot needs a name.";

/** Why a new bot can't have `name`, before it is sent: in the engine's words where one has it. */
export function newNameProblem(bots: readonly Pick<Bot, "name">[], name: string): string | null {
  if (folded(name) === "") return NEEDS_A_NAME;
  const other = bots.find((each) => folded(each.name) === folded(name));
  return other === undefined ? null : `Another bot is already called ${other.name}.`;
}

/** The record's tag for a run, or for a file's text: the first 16 hex digits of its SHA-256. */
export const runTag = (runId: string) => sha256Hex(utf8Bytes(runId)).slice(0, 16);

const WORD = /[\p{L}\p{N}\p{M}_]/u;
/** Hyphens join words: "juniper-berry" is one word, not Juniper. */
const HYPHEN = /[-‐‑]/;

/**
 * Whether `name` is in `text` as whole words, both compared as names are: "call yourself Juniper!"
 * names Juniper; "Junipers", "my juniper-berry" and "Pip" in "Pippa" don't. When `cut`, the text
 * stops where the device stopped keeping it, so its end is no word's end.
 */
export function namesInText(text: string, name: string, cut = false): boolean {
  const haystack = folded(text);
  const needle = folded(name);
  if (!needle) return false;
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    const before = Array.from(haystack.slice(Math.max(0, at - 2), at)).at(-1) ?? "";
    const after = Array.from(haystack.slice(at + needle.length, at + needle.length + 2))[0] ?? "";
    const edge = (inner: string, outer: string) =>
      !(WORD.test(inner) && WORD.test(outer)) && !HYPHEN.test(outer);
    const first = Array.from(needle)[0]!;
    const last = Array.from(needle).at(-1)!;
    if (cut && at + needle.length === haystack.length) continue;
    if (edge(first, before) && edge(last, after)) return true;
  }
  return false;
}

/** One step of a run, as the engine has it: the tool, the text of its arguments, and whether it succeeded. */
export type RunStepFacts = {
  toolName: string | null;
  args: string | null;
  ok: boolean;
  /** The gateway's call id, when known: a Code Mode cell's calls are found by it. */
  id?: string | null;
};

/**
 * The `customType` of the row the gateway keeps in history for a call Code Mode's `exec` cell made
 * from its code (OpenClaw 2026.12.2): `chat.history` gives its content as that call's `toolCall`
 * part and its `toolResult` part, each naming the cell (`parentToolCallId`).
 */
export const NESTED_TOOL_ROW = "openclaw.nested-tool.v1";

/**
 * A call a Code Mode cell made, as the rename reads it: its run, its cell, its own id, the step,
 * and whether history shows its cell whole (`nestedCalls`): only a whole cell is replaced by its
 * calls.
 */
export type NestedCall = {
  run: string;
  cell: string;
  id: string;
  step: RunStepFacts;
  whole: boolean;
};

/** The most cells' calls kept for one task: the newest, cut by whole cells. */
export const MAX_NESTED_CALLS = 32;
/** The longest arguments of a cell's write kept: an edit of the Name line, or a short file. */
export const MAX_NESTED_ARGS_CHARS = 4_096;
/** The longest id or tool name of a cell's call read: an id's bound (`MAX_ID_CHARS`). */
const MAX_NESTED_ID_CHARS = 1_024;

/**
 * The calls Code Mode cells made, from a page of history's rows, for the rename alone: each with
 * its tool, whether its own result succeeded (a call with no result didn't), and the text of its
 * arguments for a write of a file (another tool's aren't needed, only that it ran). Arguments
 * longer than `MAX_NESTED_ARGS_CHARS` are not kept, so that call names nothing.
 *
 * A cell is whole, and so replaced by its calls, only when history provably holds all it did in
 * one stretch: every row naming it was read (a row that can't be read marks its cell, or when its
 * cell can't be told its run, or when neither can every cell, as not whole); its own call is on
 * the page; no top-level call comes between its call and its last row, or beside it in its own
 * message; and no `wait` follows it
 * in its run (a cell that yielded did its work around others). At most `MAX_NESTED_CALLS` calls
 * are kept, the newest cells whole: a cell the cap cuts keeps its newest calls and isn't whole.
 */
export function nestedCalls(messages: unknown): NestedCall[] {
  type Group = { run: string; cell: string; at: number; last: number; calls: NestedCall[] };
  const groups = new Map<string, Group>();
  /** Top-level calls in the page's order: their run, id, tool and row. */
  const calls: Array<{ run: string | null; id: string; name: string | null; at: number }> = [];
  const brokenCells = new Set<string>();
  const brokenRuns = new Set<string>();
  let brokenAll = false;
  const rows = Array.isArray(messages) ? messages : [];
  const short = (value: unknown): value is string =>
    typeof value === "string" && value.length <= MAX_NESTED_ID_CHARS;
  rows.forEach((entry, at) => {
    const row = asRecord(entry);
    const run = asRecord(row?.__openclaw)?.runId ?? row?.runId;
    if (row?.role === "assistant" && Array.isArray(row.content))
      for (const part of row.content.map(asRecord))
        if (part?.type === "toolCall" && typeof part.id === "string")
          calls.push({
            run: typeof run === "string" ? run : null,
            id: part.id,
            name: typeof part.name === "string" ? part.name : null,
            at,
          });
    if (row?.role !== "custom" || row.customType !== NESTED_TOOL_ROW) return;
    const [call, result] = Array.isArray(row.content) ? row.content.map(asRecord) : [];
    const cell = call?.parentToolCallId;
    if (
      call?.type !== "toolCall" ||
      !short(run) ||
      !short(cell) ||
      !short(call.id) ||
      !short(call.name)
    ) {
      // Unread, it may have read anything: its cell, its run, or failing both every cell, isn't whole.
      if (short(cell)) brokenCells.add(cell);
      else if (short(run)) brokenRuns.add(run);
      else brokenAll = true;
      return;
    }
    const key = `${run}\n${cell}`;
    const group = groups.get(key) ?? { run, cell, at, last: at, calls: [] };
    group.last = at;
    const text = NAME_WRITES.has(call.name) ? JSON.stringify(call.arguments ?? null) : null;
    group.calls.push({
      run,
      cell,
      id: call.id,
      step: {
        toolName: call.name,
        args: text !== null && text.length <= MAX_NESTED_ARGS_CHARS ? text : null,
        ok:
          result?.type === "toolResult" &&
          result.toolCallId === call.id &&
          result.isError === false,
        id: call.id,
      },
      whole: true,
    });
    groups.set(key, group);
  });
  const kept: NestedCall[][] = [];
  let room = MAX_NESTED_CALLS;
  for (const group of [...groups.values()].reverse()) {
    if (room === 0) break;
    const start = calls.find((each) => each.id === group.cell && each.at < group.at);
    const whole =
      !brokenAll &&
      !brokenRuns.has(group.run) &&
      !brokenCells.has(group.cell) &&
      start !== undefined &&
      group.calls.length <= room &&
      // Nothing else at the top level between the cell's call and its last row; a call beside it
      // in its own message ran in an order history doesn't give.
      !calls.some(
        (each) => each.at >= start.at && each.at < group.last && each.id !== group.cell,
      ) &&
      // No wait after it in its run: a cell that yielded went on around other steps.
      !calls.some((each) => each.at > start.at && each.name === "wait" && each.run === group.run);
    const taken = group.calls.slice(-room);
    room -= taken.length;
    kept.unshift(taken.map((each) => ({ ...each, whole })));
  }
  return kept.flat();
}

/**
 * A run's steps as the rename reads them. A Code Mode cell that history shows whole is replaced by
 * its calls, in its place, each read as the same call at the top level would be (a read of outside
 * content counts, before a nested or a top-level write alike). Any other cell stays where it is, a
 * tool read, followed by the calls kept of it; so does a cell a `wait` among the steps comes after.
 * A live step of one of those calls is dropped, so none counts twice.
 */
export function withNestedCalls(
  steps: RunStepFacts[] | null,
  nested: readonly NestedCall[],
): RunStepFacts[] | null {
  if (steps === null || nested.length === 0) return steps;
  const made = new Set(nested.map((each) => each.id));
  return steps.flatMap((step, index) => {
    if (step.id && made.has(step.id)) return [];
    const calls = step.id ? nested.filter((each) => each.cell === step.id) : [];
    if (calls.length === 0) return [step];
    const waited = steps.slice(index + 1).some((each) => each.toolName === "wait");
    const whole = !waited && calls.every((each) => each.whole);
    return [...(whole ? [] : [step]), ...calls.map((each) => each.step)];
  });
}

/** What this device knows of the run that wrote a name, to judge whose ask it was. */
export type RunFacts = {
  /** This device sent the message that started the run, in this conversation. */
  sentHere: boolean;
  /** What that message said (its first characters), or null. */
  text: string | null;
  /** The text was longer than the device keeps: its end is not the message's. */
  cut?: boolean;
  /** That message carried files. */
  attachments: boolean;
  /** A steer joined the run: one this device sent, or another message seen within it. */
  steered: boolean;
  /** The run's steps, or null when they aren't all held here. */
  steps: RunStepFacts[] | null;
  /** The calls the run's Code Mode cells made, as history kept them (`nestedCalls`). */
  nested?: NestedCall[];
  /**
   * The bot's folder as the gateway gives it (`Transcript.workspaceRoot`), or null when not known:
   * a step's absolute path names the bot's own file only under it.
   */
  workspaceRoot?: string | null;
};

/**
 * Whose a rename was (`NameWhose`), and what the run read first, when known. The person's only
 * when all of these hold: this device sent the run's message in this conversation, with no files;
 * no steer joined the run; a successful write of the bot's own IDENTITY.md is among its steps; no
 * step before the last such write read outside content (a read of any file, the bot's own
 * IDENTITY.md included, the web, another conversation, or a tool this doesn't know); and the name
 * is in the person's message as whole words. A run with such a write that fails any of the rest is
 * the bot's. A run with no such write seen (its steps aren't all held, or the file changed some
 * other way) is the file's: never shown as the person's, nor as the bot renaming itself.
 */
export function judgeRename(
  facts: RunFacts,
  name: string,
): { whose: NameWhose; source: NameSource } {
  const steps = facts.steps;
  if (steps === null) return { whose: "file", source: null };
  const write = steps.findLastIndex(
    (step) =>
      step.ok &&
      step.toolName !== null &&
      NAME_WRITES.has(step.toolName) &&
      ownIdentityFile(step.toolName, step.args, facts.workspaceRoot ?? null),
  );
  if (write === -1) return { whose: "file", source: null };
  const { asked, source } = judgeAsk(facts, write);
  const person = asked && facts.text !== null && namesInText(facts.text, name, facts.cut ?? false);
  return { whose: person ? "person" : "bot", source };
}

/**
 * Whether the person asked for what a run's step `write` did: this device sent the run's message
 * in this conversation, with no files; no steer joined the run; and no step before it read outside
 * content (a read of any file, the web, another conversation, or a tool this doesn't know). With
 * the source of the first outside content when there is one. Renames (`judgeRename`) and the Main
 * Bot's request for a new bot (`bot-requests.ts`) both judge by it.
 */
export function judgeAsk(facts: RunFacts, write: number): { asked: boolean; source: NameSource } {
  // Fails closed: a run whose steps aren't all here can't be the person's ask.
  if (facts.steps === null) return { asked: false, source: null };
  let source: NameSource = null;
  for (const step of facts.steps.slice(0, write)) {
    const tool = step.toolName;
    // A reasoning step has no tool. A read of Clawtrate's own (`clawtrate_*`) and any tool this
    // doesn't know read something a bot or someone else may have written.
    if (!tool || QUIET_TOOLS.has(tool)) continue;
    source = WEB_TOOLS.test(tool)
      ? "web"
      : FILE_TOOLS.has(tool)
        ? "file"
        : CONVERSATION_TOOLS.has(tool)
          ? "conversation"
          : "tool";
    break;
  }
  // Files sent with the message are outside content too: the person's words aren't all of it.
  if (source === null && facts.sentHere && facts.attachments) source = "attachment";
  return { asked: facts.sentHere && !facts.steered && source === null, source };
}

/**
 * Whether a step acts on the bot's own `IDENTITY.md` and nothing else: its path argument names
 * exactly that file at the top of its folder, or, for a patch, every file it names is that one.
 * Text that merely mentions the file, or `notes/IDENTITY.md`, isn't it.
 */
function ownIdentityFile(tool: string, args: string | null, root: string | null): boolean {
  return ownFile(tool, args, "IDENTITY.md", root);
}

/** A patch's changes as some runtimes send them: `{ changes: [{ path, kind, diff }] }`, or null. */
function patchChanges(
  parsed: Record<string, unknown> | null,
): Array<Record<string, unknown> | null> | null {
  return Array.isArray(parsed?.changes) ? parsed.changes.map(asRecord) : null;
}

/**
 * Whether a step acts on the file `name` at the top of the bot's folder and nothing else. A path
 * names it when it is `name` itself, or, with the bot's folder `root` known, exactly `root/name`:
 * compared as written, never resolved, so `root/x/../name` or another folder's `name` isn't it.
 * A patch acts on it when every file it names, in its text or its list of changes, is that one.
 */
export function ownFile(
  tool: string,
  args: string | null,
  name: string,
  root: string | null = null,
): boolean {
  let parsed: Record<string, unknown> | null;
  try {
    parsed = asRecord(JSON.parse(args ?? "null"));
  } catch {
    return false;
  }
  const isOwn = (path: unknown) =>
    typeof path === "string" &&
    (path.trim().replace(/^\.\//, "") === name || (root !== null && path === `${root}/${name}`));
  if (tool === "apply_patch") {
    // A move names the file it moves to as well: a move of the file elsewhere isn't its own.
    const files: unknown[] = [
      ...String(parsed?.input ?? parsed?.patch ?? "").matchAll(
        /^\*\*\* (?:(?:Add|Update|Delete) File|Move to): (.+)$/gm,
      ),
    ].map((match) => match[1]);
    for (const change of patchChanges(parsed) ?? []) {
      files.push(change?.path);
      // An ordinary update says `move_path: null`.
      const kind = asRecord(change?.kind);
      const moved = kind?.move_path ?? kind?.movePath;
      if (moved !== undefined && moved !== null) files.push(moved);
    }
    return files.length > 0 && files.every(isOwn);
  }
  return isOwn(parsed?.path ?? parsed?.file_path);
}

/**
 * Whether a run's own steps wrote `name` into the bot's `IDENTITY.md`: the run's last successful
 * write of that file that changed its `Name:` line (an edit's new text, a write's content, a
 * patch's added lines naming another name than its text before) set that name. A write that
 * changed only other lines, before or after it, doesn't count; one whose arguments aren't all
 * here wrote no name. A later write that took the line away (a whole file without it, or the
 * line's text replaced by text without one) leaves the run no name. A name someone else put in
 * the file meanwhile, or an earlier name of the same run another writer put back, isn't the run's.
 */
export function nameWritten(
  steps: readonly RunStepFacts[] | null,
  name: string,
  root: string | null = null,
): boolean {
  // Each write's name on the line, made plain: undefined when it left the line as it was, null
  // when an edit's text before is missing and what it changed can't be told.
  const set = (steps ?? []).map((step): string | null | undefined => {
    if (!step.ok || step.toolName === null || !NAME_WRITES.has(step.toolName)) return undefined;
    if (!ownIdentityFile(step.toolName, step.args, root)) return undefined;
    let parsed: Record<string, unknown> | null;
    try {
      parsed = asRecord(JSON.parse(step.args ?? "null"));
    } catch {
      return undefined;
    }
    // Each write as its text before and after: a pair whose text before already named it changed
    // nothing about the name (an edit of another line that spans the Name line, say).
    const lines = (patch: string, mark: string) =>
      patch
        .split("\n")
        .filter((line) => line.startsWith(mark) && !line.startsWith(mark.repeat(3)))
        .map((line) => line.slice(1))
        .join("\n");
    const pair = (edit: Record<string, unknown> | null) => ({
      before: edit?.oldText ?? edit?.old_string,
      after: edit?.newText ?? edit?.new_string,
    });
    const patch = String(parsed?.input ?? parsed?.patch ?? "");
    const pairs: Array<{ before: unknown; after: unknown }> =
      step.toolName === "write"
        ? [{ before: undefined, after: parsed?.content }]
        : step.toolName === "apply_patch"
          ? [
              ...(patch ? [{ before: lines(patch, "-"), after: lines(patch, "+") }] : []),
              // Each listed change's diff, as a patch's text: its `-` lines before, `+` after.
              ...(patchChanges(parsed) ?? []).map((change) => {
                const diff = typeof change?.diff === "string" ? change.diff : "";
                return { before: lines(diff, "-"), after: lines(diff, "+") };
              }),
            ]
          : [
              pair(parsed),
              ...(Array.isArray(parsed?.edits)
                ? parsed.edits.map((edit) => pair(asRecord(edit)))
                : []),
            ];
    const named = (text: unknown) => {
      const written = typeof text === "string" ? identityName(text) : null;
      return written === null ? null : plainName(written);
    };
    return pairs.reduce<string | null | undefined>((was, { before, after }) => {
      const to = named(after);
      if (to === null) {
        // No name after it: a whole file written without the line, or a part that had the line
        // replaced by text without one, took the line away. That leaves no name of the run's.
        if (step.toolName === "write") return typeof after === "string" ? null : was;
        return typeof after === "string" && named(before) !== null ? null : was;
      }
      if (step.toolName === "edit" && typeof before !== "string") return null;
      return to === named(before) ? was : to;
    }, undefined);
  });
  const last = set.findLast((each) => each !== undefined);
  return last !== undefined && last === name;
}

/**
 * Whether Undo can be offered for a change: kept, not undone, the latest change of its bot's name,
 * within Undo's window, the bot still called what the change made it, and the name it puts back
 * not another bot's. Where it is offered also takes a connection that may change bots.
 */
export function canUndoName(
  change: NameRecordChange,
  changes: readonly NameRecordChange[],
  bots: readonly Bot[],
  now: number,
): boolean {
  if (change.undone !== undefined || now - change.at > UNDO_WINDOW_MS) return false;
  const latest = changes.filter((each) => each.bot === change.bot).at(-1);
  if (latest?.run !== change.run) return false;
  if (bots.find((bot) => bot.id === change.bot)?.name !== change.to) return false;
  return isPlainName(change.from) && !nameTaken(bots, change.bot, change.from);
}

/**
 * Whether a change landed, as far as Clawtrate can tell: marked done, or its bot's latest change
 * while the bot has its name (a rename whose mark couldn't be written). The bot list shows only
 * the settings: a rename whose file wasn't known to name it yet (`step: "file"`) landed only once
 * marked done. A change an earlier build made in one request (no `step`) is read as it was.
 */
const landed = (
  change: NameRecordChange,
  changes: readonly NameRecordChange[],
  bots: readonly Pick<Bot, "id" | "name">[],
) =>
  change.done !== undefined ||
  (change.step !== "file" &&
    changes.filter((other) => other.bot === change.bot).at(-1)?.run === change.run &&
    bots.find((bot) => bot.id === change.bot)?.name === change.to);

/**
 * The changes a bot's settings list: those that landed, or were undone. A claim whose rename was
 * never confirmed, left by a lost answer or a device that stopped, is not a rename.
 */
export const shownChanges = (changes: readonly NameRecordChange[], bots: readonly Bot[]) =>
  changes.filter((each) => each.undone !== undefined || landed(each, changes, bots));

/** What a name field says when the bot was renamed elsewhere while the person typed. */
export const renamedElsewhere = (from: string, now: string) =>
  `${from} was renamed to ${now} elsewhere. Press Enter to use yours.`;

/** What a person can do to finish a half-made rename or Undo, by where it was pressed. */
export type FinishHint = "enter" | "rename" | "undo";
const FINISH: Record<FinishHint, string> = {
  enter: "Press Enter to finish.",
  rename: "Rename it again to finish.",
  undo: "Press Undo again to finish.",
};

/**
 * A half-made rename or Undo: the bot's identity file names `to`, its settings don't. `why` is
 * what stopped the rest; absent when said from the record after the fact.
 */
export function halfWords(
  to: string,
  listed: string,
  hint: FinishHint,
  why?: "settings-changed" | "refused" | "stopped",
): string {
  const cause =
    why === "settings-changed"
      ? "the gateway's settings changed meanwhile, so "
      : why === "refused"
        ? "the gateway refused the rest, so "
        : why === "stopped"
          ? "the connection changed before the rest was sent, so "
          : "";
  return `Its identity file names ${to}, but ${cause}the gateway still lists it as ${listed}. ${FINISH[hint]}`;
}

// A name a bot wrote for itself, applied at once with Undo ("Doing, not asking" in
// docs/decisions.md; F-552).
//
// A bot asked to take a name edits the `- Name:` line of its own IDENTITY.md.
// The name Clawtrate shows is the bot's identity in the gateway's config,
// which takes precedence over the file, so the edit changes nothing a person
// sees. After each finished run of a bot whose task is open, Clawtrate reads
// that one file. When its name line differs from the bot's name, one device
// renames the bot (`bot-name-write.ts`), keeps the name before in the record of
// changes on the gateway (`users.prefs`, `NAME_RECORD_KEY`), and the
// conversation says what happened, with Undo. Whose ask it was is judged
// silently: the line says the person's only when the run shows it, and Undo
// is always there. A rename that isn't made is said in the same place.
//
// The record is one preference any of the person's paired devices can
// replace, so nothing in it is believed beyond what it can be checked
// against: a name in it passes the rules a new name does, Undo names the name
// it puts back and reads the bot's name back after, and the device that
// applied a rename keeps its own copy of it. One claim per bot in the record
// keeps Clawtrate's own writers to one at a time; a writer outside Clawtrate
// isn't held by it.

import {
  fileName,
  fileRead,
  IDENTITY_FILE,
  settingsEntry,
  writeName,
  type NameWriteRefusal,
  type NameWriteResult,
} from "./bot-name-write.ts";
import { sha256Hex, utf8Bytes } from "./bytes.ts";
import { utf8Length } from "./encoding.ts";
import type { KeyValueStore } from "./host.ts";
import { asRecord } from "./mapping.ts";
import {
  CONNECTION_CHANGED_AFTER_SEND,
  sameStamp,
  type Bot,
  type GatewayStamp,
  type NameLine,
  type NameRecordChange,
  type NameSource,
  type NameWhose,
} from "./types.ts";

/** A name as long as New bot's Name field takes. */
export const MAX_BOT_NAME_CHARS = 40;
/** An IDENTITY.md longer than this is not read for a name. */
export const MAX_IDENTITY_CHARS = 16_384;
/** Lines, and bots skipped, at most: one per bot the state lists (`MAX_BOTS`). */
export const MAX_NAME_CARDS = 32;
/** Runs whose end was checked, the latest kept: a repeated end of one of them reads nothing. */
export const MAX_CHECKED_RUNS = 64;
/** A run id longer than this isn't kept: its end is checked each time it comes. */
export const MAX_CHECKED_RUN_CHARS = 256;
/** What a line says of a rename that didn't land, at most. */
export const MAX_NAME_ERROR_CHARS = 512;
/** Runs this device started, the latest kept, with the text sent (the first characters). */
export const MAX_SENT_RUNS = 64;
export const MAX_SENT_TEXT_CHARS = 4_000;
/** The record of changes: one user preference on the gateway, its bound the gateway's own. */
export const NAME_RECORD_KEY = "clawtrate.changes";
export const MAX_RECORD_BYTES = 4_096;
export const MAX_RECORD_CHANGES = 8;
export const MAX_RECORD_DECLINED = 8;
/** Bots whose renames the record counts today: one per bot the state lists (`MAX_BOTS`). */
export const MAX_RECORD_COUNTS = 32;
/** Claims on a bot's name under way at once, one per bot. */
export const MAX_RECORD_CLAIMS = 8;
/** How long Undo is offered, how long a change is kept, and how long an Undo declines its edit. */
export const UNDO_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
/** At most this many renames of one bot are applied in a UTC day. */
export const MAX_RENAMES_PER_DAY = 3;
/** A device that didn't send the run waits this long, so the one that did applies it first. */
export const CLAIM_DELAY_MS = 5_000;
/**
 * A claim older than this was abandoned: the device that took it stopped, or its answers were
 * lost. Longer than the client's own 60-second request timeout (`REQUEST_TIMEOUT_MS`), so a claim
 * whose rename is still on its way is never taken over.
 */
export const CLAIM_EXPIRY_MS = 120_000;
/**
 * A claim older than this sends nothing; it is taken again first. Its rename, answered or given up
 * within the client's 60-second request timeout, then ends before the claim could expire and be
 * settled by another device as a rename that never landed.
 */
export const CLAIM_SEND_MS = CLAIM_EXPIRY_MS - 60_000;
/** Times a record write is tried again after another device's write came first. */
export const RECORD_WRITE_ATTEMPTS = 4;
/** Times a claim is taken again because the connection changed before its rename was sent. */
export const CLAIM_ATTEMPTS = 3;
/** A change dated this far ahead of this device's clock is not believed. */
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const MAX_RECORD_BOT_CHARS = 128;
/** The host storage key the earlier card kept Not now under; removed, it no longer counts. */
export const NAME_DECLINES_KEY = "clawtrate.bot-name-declines";
/** A key of that record: a gateway's identity or address and a bot's id, each an id at most. */
export const MAX_LEGACY_KEY_CHARS = 2 * 1_024 + 1;
/** How many "Not now" answers the earlier build kept, the newest: all of them carry over. */
export const MAX_LEGACY_DECLINES = 64;

const PLACEHOLDERS = new Set(["not set yet", "pick something you like"]);
/** A picture an earlier rename's `agents.update` copied into IDENTITY.md from the config (R38). */
const PICTURE_LINE = /^- Avatar: data:[^\n]*(\n|$)/gm;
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

/** An Undo's decline: that edit (the bot, the name and the file as it was), until it expires. */
export type NameDecline = { bot: string; name: string; file: string; at: number };

/**
 * One writer's hold on a bot's name: a rename or an Undo (`undo`) of the change `run` names, by
 * the operation `op`, taken at `at`. Fresh for `CLAIM_EXPIRY_MS`. `step` as a change's: how far a
 * write of the file and then the settings got; absent in a claim of an earlier build's.
 */
export type NameClaim = {
  bot: string;
  op: string;
  run: string;
  at: number;
  undo?: true;
  step?: "file" | "settings";
};

/** A record as the gateway holds it, checked entry by entry: anything malformed is dropped. */
export type NameRecord = {
  rev: number;
  changes: NameRecordChange[];
  declined: NameDecline[];
  /** Confirmed renames per bot and UTC day, kept apart from the changes, which other bots' can push out. */
  counts: Array<{ bot: string; day: string; n: number }>;
  claims: NameClaim[];
};

/** The UTC day a time falls on, as `YYYY-MM-DD`: what the day's limit counts by. */
export const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);
/**
 * The first UTC day whose counts a record keeps when written on `day`: the day before too, which
 * a device whose clock hasn't passed midnight yet still counts on.
 */
const keptFrom = (day: string) => dayOf(Date.parse(`${day}T00:00:00Z`) - 1);

const isBot = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= MAX_RECORD_BOT_CHARS;
const isTag = (value: unknown): value is string =>
  typeof value === "string" && /^[0-9a-f]{16}$/.test(value);
/** A time a `Date` can hold: past its range, `dayOf` would throw. */
const isTime = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= 8.64e15;
const SOURCES = new Set(["web", "file", "conversation", "tool", "attachment"]);
const WHOSE = new Set(["person", "bot", "file"]);
const isStep = (value: unknown): value is "file" | "settings" =>
  value === "file" || value === "settings";

/**
 * The record read from `users.prefs`, believed only as far as each entry passes the checks a new
 * name would: any of the person's paired devices can write that store (on OpenClaw 2026.11.10
 * with read access alone), so a forged or malformed entry, a name before that a rename couldn't
 * set, one older than Undo's window or dated in the future, offers nothing.
 */
export function parseNameRecord(raw: unknown, now: number): NameRecord {
  const value = asRecord(raw);
  const rev = typeof value?.rev === "number" && Number.isSafeInteger(value.rev) ? value.rev : 0;
  const recent = (at: unknown): at is number =>
    isTime(at) && at <= now + CLOCK_SKEW_MS && now - at <= UNDO_WINDOW_MS;
  const listOf = (key: string, max: number) =>
    (Array.isArray(value?.[key]) ? (value[key] as unknown[]).slice(-max) : []).map(asRecord);
  const changes: NameRecordChange[] = [];
  for (const entry of listOf("changes", MAX_RECORD_CHANGES)) {
    if (!entry || !isBot(entry.bot) || entry.field !== "name") continue;
    if (!isPlainName(entry.from) || !isPlainName(entry.to) || entry.from === entry.to) continue;
    if (!recent(entry.at) || !isTag(entry.run) || !isTag(entry.file)) continue;
    if (typeof entry.whose !== "string" || !WHOSE.has(entry.whose)) continue;
    const { done, undone, source, step } = entry;
    if (done !== undefined && !isTime(done)) continue;
    if (undone !== undefined && !isTime(undone)) continue;
    changes.push({
      bot: entry.bot,
      field: "name",
      from: entry.from,
      to: entry.to,
      at: entry.at,
      run: entry.run,
      whose: entry.whose as NameWhose,
      source: typeof source === "string" && SOURCES.has(source) ? (source as NameSource) : null,
      file: entry.file,
      ...(done === undefined ? {} : { done }),
      ...(undone === undefined ? {} : { undone }),
      ...(isStep(step) ? { step } : {}),
    });
  }
  const declined: NameDecline[] = [];
  for (const entry of listOf("declined", MAX_RECORD_DECLINED))
    if (
      entry &&
      isBot(entry.bot) &&
      isPlainName(entry.name) &&
      isTag(entry.file) &&
      recent(entry.at)
    )
      declined.push({ bot: entry.bot, name: entry.name, file: entry.file, at: entry.at });
  const counts: NameRecord["counts"] = [];
  for (const entry of listOf("counts", MAX_RECORD_COUNTS))
    if (
      entry &&
      isBot(entry.bot) &&
      typeof entry.day === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(entry.day) &&
      typeof entry.n === "number" &&
      Number.isSafeInteger(entry.n) &&
      entry.n > 0
    )
      counts.push({ bot: entry.bot, day: entry.day, n: entry.n });
  const claims: NameClaim[] = [];
  for (const entry of listOf("claims", MAX_RECORD_CLAIMS))
    if (entry && isBot(entry.bot) && isTag(entry.op) && isTag(entry.run) && recent(entry.at))
      claims.push({
        bot: entry.bot,
        op: entry.op,
        run: entry.run,
        at: entry.at,
        ...(entry.undo === true ? { undo: true as const } : {}),
        ...(isStep(entry.step) ? { step: entry.step } : {}),
      });
  return { rev, changes, declined, counts, claims };
}

/**
 * The record cut to what the gateway keeps: the newest entries that fit in `MAX_RECORD_BYTES`.
 * Claims are never dropped; a write whose claims alone don't fit isn't made (`writeRecord`).
 */
export function fitNameRecord(record: NameRecord): NameRecord {
  const claims = record.claims.slice(-MAX_RECORD_CLAIMS);
  const next = {
    rev: record.rev,
    changes: record.changes.slice(),
    declined: record.declined.slice(-MAX_RECORD_DECLINED),
    counts: record.counts.slice(-MAX_RECORD_COUNTS),
    claims,
  };
  // The oldest change no claim holds goes first: a claim's rename keeps its entry to confirm.
  while (next.changes.length > MAX_RECORD_CHANGES) {
    const at = unheld(next.changes, claims);
    if (at === -1) break;
    next.changes.splice(at, 1);
  }
  // The counts are small and outlast the changes: the day's limit holds while history goes.
  while (utf8Length(JSON.stringify(next)) > MAX_RECORD_BYTES) {
    const at = unheld(next.changes, claims);
    if (next.declined.length > next.changes.length) next.declined.shift();
    else if (at !== -1) next.changes.splice(at, 1);
    else if (next.counts.length > 0) next.counts.shift();
    else break;
  }
  return next;
}

/** The first change no claim holds, or -1. */
function unheld(changes: readonly NameRecordChange[], claims: readonly NameClaim[]): number {
  return changes.findIndex(
    (change) => !claims.some((claim) => claim.run === change.run && claim.bot === change.bot),
  );
}

/** How many renames of a bot the record counts on a day. */
export const renamesOn = (record: NameRecord, bot: string, day: string) =>
  record.counts.find((each) => each.bot === bot && each.day === day)?.n ?? 0;

/** A claim on `bot` by another operation than `op`, taken within `CLAIM_EXPIRY_MS`. */
const otherClaim = (record: NameRecord, bot: string, op: string, now: number) =>
  record.claims.find(
    (each) => each.bot === bot && each.op !== op && now - each.at < CLAIM_EXPIRY_MS,
  );

/** Live claims reserve their destination across bots using the same compare-and-set record. */
function destinationClaimed(record: NameRecord, bot: string, name: string, now: number): boolean {
  const destination = folded(name);
  return record.claims.some((claim) => {
    if (claim.bot === bot || now - claim.at >= CLAIM_EXPIRY_MS) return false;
    const change = record.changes.find((each) => each.run === claim.run && each.bot === claim.bot);
    return change !== undefined && folded(claim.undo ? change.from : change.to) === destination;
  });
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
 * A rename half made: its file names the new name, its settings didn't take it, and no claim
 * holds it any more. Kept in the record, so it is said after a reconnect or a restart too.
 */
const halfMade = (change: NameRecordChange, bots: readonly Pick<Bot, "id" | "name">[]) =>
  change.step === "settings" &&
  change.done === undefined &&
  change.undone === undefined &&
  bots.find((bot) => bot.id === change.bot)?.name === change.from;

/**
 * The changes a bot's settings list: those that landed, or were undone. A claim whose rename was
 * never confirmed, left by a lost answer or a device that stopped, is not a rename.
 */
export const shownChanges = (changes: readonly NameRecordChange[], bots: readonly Bot[]) =>
  changes.filter((each) => each.undone !== undefined || landed(each, changes, bots));

export type BotNamesContext = {
  request: (method: string, params: unknown) => Promise<unknown>;
  bots: () => Bot[];
  /** Connected, with `operator.admin`, on a host that writes. */
  canRename: () => boolean;
  /** Where a read is made now: the gateway's identity and the host's target (`gatewayStamp`). */
  stamp: () => GatewayStamp;
  /**
   * The connection's own key, new with each connection and each socket, an automatic reconnect to
   * the same gateway included.
   */
  generation: () => string;
  /** Refuse unless `stamp` is still where the host is connected, as every bot write does. */
  sameGateway: (stamp: GatewayStamp) => Promise<void>;
  /** The host's storage: only to read the "Not now" answers the earlier card kept there. */
  storage: KeyValueStore;
  /** Take one of the client's file reads, or null when they are all in use. */
  takeRead: () => (() => void) | null;
  /**
   * Read the bot list again. Answers with every bot the gateway's reply lists, past the display's
   * cap too (for a name check, kept by no one), or null when that reply was set aside.
   */
  refreshBots: () => Promise<readonly Pick<Bot, "id" | "name">[] | null>;
  /**
   * The steps of a run in a task as the engine holds them, or null when it doesn't hold them
   * all, and whether a message other than the run's own was seen within it (a steer).
   */
  runFacts: (
    sessionKey: string,
    runId: string,
  ) => {
    steps: RunStepFacts[] | null;
    steered: boolean;
    owner: boolean;
    /** The bot's folder as the task has it from the gateway, when known. */
    workspaceRoot?: string | null;
    /** The calls the run's Code Mode cells made, from the task's last read of history. */
    nested?: NestedCall[];
  };
  /** Read a task's history now, so what it holds covers a run that just ended. Whether it did. */
  readHistory: (sessionKey: string) => Promise<boolean>;
  /** Whether an error is the gateway refusing for a missing scope (and note it). */
  missingScope: (error: unknown) => boolean;
  /** Whether an error is the gateway's own refusal, so nothing was written (`isCertainRefusal`). */
  certainRefusal: (error: unknown) => boolean;
  /** The gateway takes `expectedWorkspace` on a file save (OpenClaw 2026.11.10 and later). */
  expectedWorkspace: () => boolean;
  now: () => number;
  /** The wait of a device that didn't send the run before it applies a name (`CLAIM_DELAY_MS`). */
  waitToClaim: () => Promise<void>;
  publishLines: (lines: NameLine[]) => void;
  publishRecord: (record: { stamp: GatewayStamp; changes: NameRecordChange[] } | null) => void;
  log: (text: string) => void;
};

/**
 * Whether two stamps name the same preference store: the same verified gateway, whatever the
 * host's target, which a reconnect to the same gateway changes. Requests still go only on the
 * connection the operation began on.
 */
const sameStore = (a: GatewayStamp, b: GatewayStamp) =>
  a.gatewayId !== null && a.gatewayId === b.gatewayId;

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Where a record operation began: the gateway and the very connection it is bound to. */
type RecordOp = { stamp: GatewayStamp; generation: string };

/** What a rename's line says of whose it was, its run, and the file as it was read. */
export type RenameOrigin = { whose: NameWhose; source: NameSource; run: string; file: string };

/** A change this device applied, kept here: its own Undo prefers it to the shared record. */
type Applied = {
  gatewayId: GatewayStamp["gatewayId"];
  botId: string;
  run: string;
  from: string;
  to: string;
  file: string;
};

const NOTHING_SENT = "The connection changed, so nothing was sent.";
const OTHER_GATEWAY = "This bot was read on another gateway, so nothing was sent.";
const BOT_GONE = "This bot is no longer on the gateway, so nothing was sent.";
const BUSY = "Another change to this bot's name is under way, so nothing was sent.";
const NOT_LISTED = "Clawtrate couldn't read the bot list again, so nothing was sent.";

/** What a name field says when the bot was renamed elsewhere while the person typed. */
export const renamedElsewhere = (from: string, now: string) =>
  `${from} was renamed to ${now} elsewhere. Press Enter to use yours.`;

/** What stops a rename typed by hand, said to its field: nothing was renamed. */
export function handRefusal(reason: NonNullable<NameLine["reason"]>, name: string): string {
  switch (reason) {
    case "taken":
      return `Another bot is called ${name}.`;
    case "claimed":
      return `Another bot is taking the name ${name}.`;
    case "no-admin":
      return "Renaming a bot needs admin access.";
    case "full":
      return "Too many bots were renamed on this gateway today for Clawtrate to keep count, so nothing was sent.";
    default:
      return "Clawtrate couldn't keep the way back to this name on the gateway, so nothing was sent.";
  }
}
const NO_LONGER = "That change can no longer be undone.";
const UNCONFIRMED = "Clawtrate couldn't read the bot list again, so Undo isn't confirmed.";
const STILL = "Undo was sent, but the gateway still lists this name.";
const RENAME_UNCONFIRMED =
  "Rename was sent, but Clawtrate couldn't read the bot list again, so it isn't confirmed.";
const UNRECORDED =
  "Clawtrate couldn't save this rename to the gateway's record yet, so its Undo and count may be missing.";

/** What stopped a name's write before anything was written (`writeName`). */
export function unwrittenWords(reason: Exclude<NameWriteRefusal, "not-file-name">): string {
  switch (reason) {
    case "no-entry":
      return "This bot isn't in the gateway's settings, so it can't be renamed here.";
    case "no-revision":
      return "The gateway didn't give its settings' revision, so nothing was sent.";
    case "busy":
      return "Clawtrate is reading too many files right now, so nothing was sent.";
    case "unreadable":
      return "Clawtrate couldn't read this bot's identity file exactly as it is, so nothing was changed.";
    case "duplicate":
      return "This bot's identity file gives its name on more than one line, so Clawtrate didn't change it.";
    case "unrepresentable":
      return "The gateway wouldn't read that name back from the bot's identity file, so nothing was changed.";
    case "file-changed":
      return "The bot's identity file changed meanwhile, so nothing was changed.";
    case "settings-changed":
      return "The gateway's settings changed meanwhile, so nothing was changed.";
    case "refused":
      return "The gateway refused, so nothing was changed.";
  }
}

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

/** A bot's name in each place, read again after a write: undefined where it couldn't be read. */
export type NameReadBack = {
  /** The name the gateway reads in IDENTITY.md; null with none. */
  file: string | null | undefined;
  /** The settings' `identity.name` when both name fields agree, else what each holds. */
  saved: { name: string | null; identity: string | null } | undefined;
  /** As the bot list shows it; undefined when it couldn't be read or doesn't list the bot. */
  listed: string | undefined;
  /** The whole reply's list, for checks against other bots; null when set aside. */
  bots: readonly Pick<Bot, "id" | "name">[] | null;
};

/**
 * Whether every place names `name`; the file too unless `file` is false (a bot's own rename,
 * which leaves the file to the bot).
 */
export const allName = (seen: NameReadBack, name: string, file = true) =>
  (!file || seen.file === name) &&
  seen.saved?.name === name &&
  seen.saved.identity === name &&
  seen.listed === name;

/** What each place shows, in plain words: no method names. */
export function whatEachShows(seen: NameReadBack): string {
  const file =
    seen.file === undefined
      ? "its identity file couldn't be read"
      : seen.file === null
        ? "its identity file gives no name"
        : `its identity file names ${seen.file}`;
  const savedName =
    seen.saved === undefined
      ? null
      : seen.saved.name === seen.saved.identity
        ? seen.saved.name
        : (seen.saved.identity ?? seen.saved.name);
  const saved =
    seen.saved === undefined
      ? "its settings couldn't be read"
      : savedName === null
        ? "its settings give no name"
        : `its settings name ${savedName}`;
  const listed =
    seen.listed === undefined
      ? "the bot list couldn't be read"
      : `the gateway lists it as ${seen.listed}`;
  return `Now ${file}, ${saved}, and ${listed}.`;
}

export class BotNames {
  /** Each bot's line, and when it was set here: a later change on the gateway replaces an earlier line. */
  private lines = new Map<string, { line: NameLine; at: number }>();
  /**
   * The check under way for each bot (`MAX_NAME_CARDS` at most), by a token of its own, so only
   * that check ends it.
   */
  private readonly reading = new Map<string, object>();
  private readonly skipped = new Set<string>();
  /** Runs already checked (`MAX_CHECKED_RUNS`), so one run reads the file once. */
  private readonly checkedRuns = new Set<string>();
  /** Runs this device started, by id: their task, the text sent, its files, and a steer of its own. */
  private readonly sentRuns = new Map<
    string,
    { sessionKey: string; text: string; cut: boolean; attachments: boolean; steered: boolean }
  >();
  /** Renames this device applied (`MAX_NAME_CARDS`), by gateway and run. */
  private readonly applied = new Map<string, Applied>();
  /** Changes whose line was closed on this device (`MAX_NAME_CARDS`): not shown again here. */
  private readonly dismissed = new Set<string>();
  /**
   * Undos whose change this device couldn't mark undone on the gateway, by gateway and bot, at
   * most `MAX_NAME_CARDS` (`MAX_BOTS`): their edits count as declined here, and are written again.
   */
  private readonly unrecorded = new Map<
    string,
    { stamp: GatewayStamp; botId: string; name: string; run: string; file: string; op: string }
  >();
  /** The record as last published: the same object the state holds. */
  private published: { stamp: GatewayStamp; changes: NameRecordChange[] } | null = null;
  /** The record's declined edits as last read, with `published`. */
  private declines: NameDecline[] = [];
  /**
   * Names a bot's identity file was found to give it that a line offered (`found`), by gateway,
   * bot and name (`MAX_NAME_CARDS`): each is offered once on this device.
   */
  private readonly offered = new Set<string>();
  /**
   * The name in a run's IDENTITY.md as the run found it (`MAX_CHECKED_RUNS`), by run id: read when
   * the run started, kept only when the answer came before any write of the file in that run.
   */
  private readonly starts = new Map<string, { botId: string; name: string | null }>();
  /**
   * The "Not now" answers an earlier build kept on this device (`NAME_DECLINES_KEY`), by gateway
   * and bot, all of them (`MAX_LEGACY_DECLINES`, as many as it kept): read once, kept as they are.
   */
  private readonly legacy = new Map<string, string>();
  /** The one read of it, which every check waits for. */
  private legacyRead: Promise<void> | null = null;
  /**
   * This device's Undo claims (`MAX_NAME_CARDS`), by gateway and change, until each is let go or
   * replaced: pressing Undo again takes the same claim, never waits on its own.
   */
  private readonly heldUndos = new Map<string, string>();
  /** Moves on with every reset, so a read begun before it changes nothing after. */
  private epoch = 0;

  private readonly ctx: BotNamesContext;

  constructor(ctx: BotNamesContext) {
    this.ctx = ctx;
  }

  /** This device sent a message that starts a run: its id is that run's id (`chat.send`). */
  sent(sessionKey: string, runId: string, text: string, attachments = false): void {
    if (runId.length > MAX_CHECKED_RUN_CHARS) return;
    this.sentRuns.delete(runId);
    this.sentRuns.set(runId, {
      sessionKey,
      text: text.slice(0, MAX_SENT_TEXT_CHARS),
      cut: text.length > MAX_SENT_TEXT_CHARS,
      attachments,
      steered: false,
    });
    if (this.sentRuns.size > MAX_SENT_RUNS)
      this.sentRuns.delete(this.sentRuns.keys().next().value!);
  }

  /**
   * What this device knows of a run that ended in `sessionKey`, to judge whose ask it was
   * (`judgeAsk`): null unless its history was read through its end and the gateway stored its
   * message as the owner's (`__openclaw.senderIsOwner`). Unread or not said, nothing is judged.
   */
  async factsOf(sessionKey: string, runId: string): Promise<RunFacts | null> {
    const sent = this.sentRuns.get(runId);
    const mine = sent?.sessionKey === sessionKey;
    // History read through the run's end: a steer another device sent is in it by then. Unread,
    // nothing shows there was none.
    const read = await this.ctx.readHistory(sessionKey);
    const run = this.ctx.runFacts(sessionKey, runId);
    if (!read || !run.owner) return null;
    return {
      sentHere: mine,
      text: mine ? sent!.text : null,
      cut: mine && sent!.cut,
      attachments: mine && sent!.attachments,
      steered: (mine && sent!.steered) || run.steered,
      steps: run.steps,
      nested: run.nested ?? [],
      workspaceRoot: run.workspaceRoot ?? null,
    };
  }

  /** This device steered a message into a run: the run is no longer one message's. */
  steered(runId: string): void {
    const sent = this.sentRuns.get(runId);
    if (sent) sent.steered = true;
  }

  /**
   * A run of `botId` started in an open task: read its IDENTITY.md once, to know the name the run
   * found there. A read served after the run's own write finds the run's name, and its end then
   * changes nothing; with no read free, nor does it.
   */
  async runStarted(botId: string, runId: string): Promise<void> {
    if (runId.length > MAX_CHECKED_RUN_CHARS || this.starts.has(runId)) return;
    const bot = this.ctx.bots().find((each) => each.id === botId);
    if (!bot || bot.isDefault) return;
    const release = this.ctx.takeRead();
    if (!release) return;
    const epoch = this.epoch;
    const stamp = this.ctx.stamp();
    const generation = this.ctx.generation();
    try {
      const answer = asRecord(
        asRecord(
          await this.ctx.request("agents.files.get", { agentId: botId, name: "IDENTITY.md" }),
        )?.file,
      );
      if (
        epoch !== this.epoch ||
        !sameStamp(this.ctx.stamp(), stamp) ||
        generation !== this.ctx.generation()
      )
        return;
      const content =
        typeof answer?.content === "string" ? answer.content.replace(PICTURE_LINE, "") : null;
      if (content === null || content.length > MAX_IDENTITY_CHARS) return;
      const raw = identityName(content);
      this.starts.set(runId, { botId, name: raw === null ? null : plainName(raw) });
      if (this.starts.size > MAX_CHECKED_RUNS) this.starts.delete(this.starts.keys().next().value!);
    } catch (error) {
      this.ctx.log(`could not read ${botId}'s IDENTITY.md as its run started: ${errorText(error)}`);
    } finally {
      release();
    }
  }

  /**
   * A run of `botId` ended in an open task: read its name line once, and apply a new name, or
   * say why not. A run already checked (its end delivered twice) reads nothing again.
   */
  async afterRun(botId: string, sessionKey: string, runId?: string): Promise<void> {
    // At most `MAX_NAME_CARDS` checks under way, whatever bots have left the roster meanwhile.
    if (this.reading.has(botId) || this.skipped.has(botId) || this.reading.size >= MAX_NAME_CARDS)
      return;
    const counted = runId !== undefined && runId.length <= MAX_CHECKED_RUN_CHARS;
    if (counted && this.checkedRuns.has(runId)) return;
    const bot = this.ctx.bots().find((each) => each.id === botId);
    // The gateway's default bot takes its name in OpenClaw's own first run, which saves the config
    // too, and the gateway renames an implicit `main` only through its config (R13, R16).
    if (!bot || bot.isDefault) return;
    const release = this.ctx.takeRead();
    if (!release) return;
    // Counted only once its read has a slot: an end that found every read busy can be checked
    // when it comes again.
    if (counted) {
      this.checkedRuns.add(runId);
      if (this.checkedRuns.size > MAX_CHECKED_RUNS)
        this.checkedRuns.delete(this.checkedRuns.values().next().value!);
    }
    const epoch = this.epoch;
    const stamp = this.ctx.stamp();
    const token = {};
    this.reading.set(botId, token);
    const stale = () =>
      epoch !== this.epoch ||
      !sameStamp(this.ctx.stamp(), stamp) ||
      ["renaming", "undoing"].includes(this.lines.get(botId)?.line.status ?? "");
    try {
      const answer = asRecord(
        asRecord(
          await this.ctx
            .request("agents.files.get", { agentId: botId, name: "IDENTITY.md" })
            // The read's slot goes once it settles: the wait and the rename hold no file read.
            .finally(release),
        )?.file,
      );
      if (stale()) return;
      // A picture copied in isn't counted: a rename takes it out again.
      const content =
        typeof answer?.content === "string" ? answer.content.replace(PICTURE_LINE, "") : null;
      if (content === null) return;
      if (content.length > MAX_IDENTITY_CHARS) {
        // Read once, then left alone on this connection: a file this long isn't one to rename from.
        this.skipped.add(botId);
        if (this.skipped.size > MAX_NAME_CARDS)
          this.skipped.delete(this.skipped.values().next().value!);
        return;
      }
      const raw = identityName(content);
      const name = raw === null ? null : plainName(raw);
      const now = this.ctx.bots().find((each) => each.id === botId);
      if (!now || name === null) return;
      // A name the bot already has, longer than a line's, is not a new one cut short. Another
      // device may have applied it: the line follows the record.
      if (name === now.name || name === plainName(now.name)) {
        // The file's name went back: the line that offered another closes.
        if (this.lines.get(botId)?.line.status === "found") this.drop(botId);
        return this.reconcile();
      }
      // The file names the bot otherwise, and this run's own write of it isn't seen: one line
      // offers the rename by hand, never silence.
      const offer = () => this.offer(botId, now.name, name, stamp, epoch);
      // Only a name change this run made: the file as the run found it named the bot otherwise.
      // An edit by another run or writer, or a run whose start wasn't read here, changes nothing.
      const start = runId === undefined ? undefined : this.starts.get(runId);
      if (!start || start.botId !== botId || start.name === name) return await offer();
      const facts = runId === undefined ? null : await this.factsOf(sessionKey, runId);
      if (stale()) return;
      if (!facts) return await offer();
      // Read as the rename reads a run: a Code Mode cell's calls in the cell's place.
      const read = { ...facts, steps: withNestedCalls(facts.steps, facts.nested ?? []) };
      const judged = judgeRename(read, name);
      // The run's own write must have put this name on the `Name:` line: a write of another line
      // while someone else changed the name isn't this run's rename.
      if (!nameWritten(read.steps, name, facts.workspaceRoot ?? null)) return await offer();
      // A name the person answered "Not now" to with an earlier build stays declined, unless the
      // person asks for it now in their own words.
      if (judged.whose !== "person" && (await this.legacyDeclined(stamp, botId, name))) {
        if (stale()) return;
        return this.reconcile();
      }
      if (stale()) return;
      const origin: RenameOrigin = {
        ...judged,
        run: runTag(runId!),
        file: runTag(content),
      };
      // The device that sent the run has `CLAIM_DELAY_MS` to claim it; then any device may.
      if (!facts.sentHere) {
        await this.ctx.waitToClaim();
        if (stale()) return;
      }
      await this.apply(botId, name, origin, stamp, epoch, now.name);
    } catch (error) {
      this.ctx.log(`could not read ${botId}'s IDENTITY.md: ${errorText(error)}`);
    } finally {
      if (this.reading.get(botId) === token) this.reading.delete(botId);
      release();
    }
  }

  /**
   * Apply a bot's new name, with its line and its Undo record: the one path a rename a bot asked
   * for takes, whether the name came from its file or, later, from a tool of its own. Only one
   * writer changes a bot's name at a time: the one whose claim on that bot the record holds,
   * compared and set against the record it read. Any other device shows the change from the
   * record once the bot has the name. Holding the claim, it reads the bot's IDENTITY.md once more
   * and sends only while its Name line still names `name`; with no file read free for that,
   * nothing is sent.
   *
   * A rename the person typed (`byHand`, from `rename`) takes the same path, with three
   * differences: what stops it is thrown, for the field to say, where a bot's rename sets a line
   * or gives way; it isn't held to IDENTITY.md, which the person didn't write; and the day's limit,
   * which is for a bot renaming itself, doesn't stop it (it is counted like any rename).
   */
  async apply(
    botId: string,
    name: string,
    origin: RenameOrigin,
    stamp: GatewayStamp,
    epoch = this.epoch,
    seen?: string,
    byHand = false,
    pressed?: string,
  ): Promise<void> {
    const bot = this.ctx.bots().find((each) => each.id === botId);
    if (!bot) {
      if (byHand) throw new Error(BOT_GONE);
      return;
    }
    // Renamed by someone else since the file was read (during the wait, say): not this rename's.
    if (seen !== undefined && bot.name !== seen) {
      if (byHand) throw new Error(renamedElsewhere(seen, bot.name));
      return this.giveUp(botId);
    }
    // A bot's rename gives way or says why on its line; one typed by hand says why to its field.
    const stop = (reason: NonNullable<NameLine["reason"]>) => {
      if (byHand) throw new Error(handRefusal(reason, name));
      line({ status: "not-done", reason });
    };
    const before = this.lines.get(botId)?.line ?? null;
    const line = (patch: Partial<NameLine>) => {
      if (epoch !== this.epoch) return;
      this.setLine({
        botId,
        from: bot.name,
        to: name,
        stamp,
        run: origin.run,
        whose: origin.whose,
        source: origin.source,
        status: "renamed",
        reason: null,
        after: null,
        error: null,
        ...patch,
      });
    };
    // A rename typed by hand belongs to the connection it was pressed on (`pressed`): every step
    // is held to it, and once it has changed nothing more is sent, by this press or on its own.
    const generation = () => (byHand && pressed !== undefined ? pressed : this.ctx.generation());
    let op: RecordOp = { stamp, generation: generation() };
    const stillPressed = () => {
      if (byHand && !this.current(op)) throw new Error(NOTHING_SENT);
    };
    stillPressed();
    await this.flushDeclines(op);
    const read = await this.readRecord(op);
    if (epoch !== this.epoch) {
      if (byHand) throw new Error(NOTHING_SENT);
      return;
    }
    const record = read.record && settled(read.record, this.ctx.bots(), this.ctx.now());
    const existing = record?.changes.find((each) => each.run === origin.run && each.bot === botId);
    // Another device's, landed or undone: its line is the record's.
    if (
      record &&
      existing &&
      (existing.undone !== undefined || landed(existing, record.changes, this.ctx.bots()))
    )
      return this.reconcile();
    // Another writer's claim on this bot still stands: its line comes with the record.
    if (record && otherClaim(record, botId, "", this.ctx.now())) {
      if (byHand) throw new Error(BUSY);
      return;
    }
    if (!this.ctx.canRename()) return stop("no-admin");
    if (nameTaken(this.ctx.bots(), botId, name)) return stop("taken");
    // A name before that a rename couldn't set again would leave no real Undo.
    if (!record || !isPlainName(bot.name)) return stop("no-record");
    // Nor would a name before that another bot has too: Undo can't put a shared name back. The
    // person's own rename goes ahead, with no Undo offered (`canUndoName`).
    if (!byHand && nameTaken(this.ctx.bots(), botId, bot.name)) return stop("shared");
    const opId = runTag(`${origin.run}\n${this.ctx.now()}\n${Math.random()}`);
    const change: NameRecordChange = {
      bot: botId,
      field: "name",
      from: bot.name,
      to: name,
      at: this.ctx.now(),
      run: origin.run,
      whose: origin.whose,
      source: origin.source,
      file: origin.file,
      // A name typed by hand goes into the file, then the settings: until the file is known to
      // name it, the bot list alone doesn't say it landed. A bot's own rename never writes its
      // file (it is held to the file naming it), so its settings are its only write.
      ...(byHand ? { step: "file" as const } : {}),
    };
    const claim: NameClaim = {
      bot: botId,
      op: opId,
      run: origin.run,
      at: change.at,
      ...(byHand ? { step: "file" as const } : {}),
    };
    line({ status: "renaming" });
    try {
      let sent = false;
      // When this rename's claim was taken: the day it is counted on, wherever its confirmation
      // falls, and the time its entry carries.
      let claimAt = change.at;
      // The claim held now and when it was taken, for the attempts running out unsent.
      let heldAt: number | null = null;
      for (let attempt = 0; attempt < CLAIM_ATTEMPTS && !sent; attempt += 1) {
        op = { stamp, generation: generation() };
        stillPressed();
        let claimedAt = this.ctx.now();
        const claimed = await this.writeRecord(op, (record) => {
          const now = this.ctx.now();
          claimedAt = now;
          if (otherClaim(record, botId, opId, now)) return "busy";
          if (destinationClaimed(record, botId, name, now)) return "claimed-name";
          const same = record.changes.find((each) => each.run === origin.run && each.bot === botId);
          if (same && (same.undone !== undefined || landed(same, record.changes, this.ctx.bots())))
            return "taken";
          const day = dayOf(now);
          const confirmed = record.changes.filter(
            (each) => each.bot === botId && each.done !== undefined && dayOf(each.at) === day,
          ).length;
          if (!byHand && Math.max(confirmed, renamesOn(record, botId, day)) >= MAX_RENAMES_PER_DAY)
            return "limit";
          const next = {
            ...record,
            // The entry carries the claim's own time: the day it is counted on and listed under.
            changes: [...record.changes.filter((each) => each !== same), { ...change, at: now }],
            claims: [...record.claims.filter((each) => each.op !== opId), { ...claim, at: now }],
          };
          // Room now for what confirming it writes too. A rename is counted on the day its claim
          // was taken, whenever it is confirmed: this one's count on this day, and each other
          // rename's still under way on the day of its own claim.
          let counted: NameRecord = withCount(next, botId, day);
          for (const other of next.claims) {
            if (other.undo || other.op === opId) continue;
            const pending = next.changes.find(
              (each) => each.run === other.run && each.bot === other.bot,
            );
            if (pending && pending.done === undefined && pending.undone === undefined)
              counted = {
                ...counted,
                counts: reserved(counted.counts, other.bot, dayOf(other.at)),
              };
          }
          if (!keepsWhatItAdds(record, counted, day)) return "full";
          return next;
        });
        if (epoch !== this.epoch) {
          if (byHand) throw new Error(NOTHING_SENT);
          return;
        }
        if (claimed === "busy" || claimed === "taken") {
          if (byHand) throw new Error(BUSY);
          return this.giveUp(botId);
        }
        if (claimed === "claimed-name") return stop("claimed");
        if (claimed === "limit") return stop("limit");
        if (claimed === "full") return stop("full");
        if (claimed === "unavailable") return stop("no-record");
        claimAt = claimedAt;
        heldAt = claimedAt;
        // Holding the claim: the bot as the gateway lists it now, on the gateway the read was for.
        // A read refused sent nothing: the claim goes before the error is said.
        stillPressed();
        const listed = await this.ctx.refreshBots().catch(async (error: unknown) => {
          await this.release(op, opId, botId, origin.run, claimedAt);
          throw error;
        });
        // Nor does a gateway whose identity couldn't be checked again: the claim goes there too.
        await this.ctx.sameGateway(stamp).catch(async (error: unknown) => {
          await this.release(op, opId, botId, origin.run, claimedAt);
          throw error;
        });
        if (epoch !== this.epoch) throw new Error(NOTHING_SENT);
        const still = this.ctx.bots().find((each) => each.id === botId);
        // Renamed by someone else since the run ended, or already this name: not this rename's.
        // Typed by hand, the person is told: their name stays in the field to send again.
        if (!still || still.name !== bot.name) {
          await this.release(op, opId, botId, origin.run, claimedAt);
          if (byHand) throw new Error(still ? renamedElsewhere(bot.name, still.name) : BOT_GONE);
          return this.giveUp(botId);
        }
        // Another bot took the name meanwhile, or the one before: nothing is sent into a clash,
        // checked against every bot the reply listed, past the display's cap too. A reply set
        // aside shows nothing to check against: nothing is sent either.
        if (!listed) {
          await this.release(op, opId, botId, origin.run, claimedAt);
          if (byHand) throw new Error(NOT_LISTED);
          return this.giveUp(botId);
        }
        const clash = nameTaken(listed, botId, name)
          ? ("taken" as const)
          : !byHand && nameTaken(listed, botId, still.name)
            ? ("shared" as const)
            : null;
        if (clash) {
          await this.release(op, opId, botId, origin.run, claimedAt);
          return stop(clash);
        }
        // Nor is a name sent that another bot has taken since.
        if (nameTaken(this.ctx.bots(), botId, name)) {
          await this.release(op, opId, botId, origin.run, claimedAt);
          return stop("taken");
        }
        // Sent only on the connection that holds the claim, while the claim is young enough to
        // outlast the request; otherwise the claim is taken again.
        // Typed by hand: held to the connection it was pressed on, checked as the request leaves.
        stillPressed();
        if (!this.current(op) || this.ctx.now() - claimedAt >= CLAIM_SEND_MS) continue;
        // A bot's rename is held to its file once more: the name must still be the file's, which
        // is then left as it is. A name typed by hand goes into the file's Name line.
        const result = await this.writeHeld(botId, name, bot.name, op, opId, claimedAt, epoch, {
          heldToFile: !byHand,
          stepped: byHand,
          entry: origin.run,
        }).catch(async (error: unknown) => {
          // Thrown only before anything was written: the claim and its entry go.
          await this.release(op, opId, botId, origin.run, claimedAt);
          throw error;
        });
        if (result.kind === "unsent") continue;
        if (result.kind === "refused") {
          await this.release(op, opId, botId, origin.run, claimedAt);
          // Another writer put another name in the file meanwhile: not this rename's. With no
          // file read free, a bot's own rename gives way too, as every check of its file does.
          if (result.reason === "not-file-name" || (result.reason === "busy" && !byHand)) {
            if (epoch === this.epoch) this.giveUp(botId);
            return;
          }
          if (result.reason === "refused" && result.error !== undefined) throw result.error;
          throw new Error(unwrittenWords(result.reason));
        }
        if (result.kind === "partial") {
          // The file has the name, the settings don't: the claim goes, its entry stays, so the
          // half-made rename is said here and after a restart; nothing is sent again by itself.
          await this.release(op, opId, botId, origin.run, null);
          throw new Error(halfWords(name, bot.name, byHand ? "enter" : "rename", result.reason));
        }
        if (result.kind === "unknown")
          this.ctx.log(`no answer to ${botId}'s rename: ${errorText(result.error)}`);
        sent = true;
        // Sent: this device keeps its own copy of what it changed, for its own Undo.
        this.keepApplied({
          gatewayId: stamp.gatewayId,
          botId,
          run: origin.run,
          from: bot.name,
          to: name,
          file: origin.file,
        });
      }
      if (!sent) {
        // Each attempt's claim too old to send on: the last one goes, from the connection that
        // took it, rather than holding the bot until it expires.
        if (heldAt !== null && this.current(op))
          await this.release(op, opId, botId, origin.run, heldAt);
        throw new Error(NOTHING_SENT);
      }
      // Read back on the connection the rename was sent on (`op`): the file, the saved settings
      // and the bot list. After a lost answer this is the check: what each shows is said, and
      // nothing is sent again. After a reconnect, or with no list, its claim stays, for the
      // record to settle.
      const seen = this.current(op) ? await this.readBack(botId) : null;
      if (epoch !== this.epoch || !this.current(op)) throw new Error(CONNECTION_CHANGED_AFTER_SEND);
      if (!seen || seen.bots === null) throw new Error(RENAME_UNCONFIRMED);
      // A bot's own rename left its file to the bot: what it holds now isn't this rename's.
      if (!allName(seen, name, byHand)) {
        // Saved in the file and the settings, not yet applied: the list follows.
        if (
          (!byHand || seen.file === name) &&
          seen.saved?.name === name &&
          seen.saved.identity === name
        )
          throw new Error(`Rename was sent, but the gateway's bot list doesn't show ${name} yet.`);
        throw new Error(
          `Rename was sent, but it doesn't all show yet. ${whatEachShows(seen)} Wait a moment, then look again.`,
        );
      }
      // Confirmed by the bot list: marked done and counted, and the claim let go.
      // Settling the record does this for a claim whose rename the bot list shows; counted once.
      const done = this.ctx.now();
      const recorded = await this.writeRecord(op, (record) => {
        const entry = record.changes.find((each) => each.run === origin.run && each.bot === botId);
        const claims = record.claims.filter((each) => each.op !== opId);
        if (entry?.done !== undefined) return { ...record, claims };
        // An entry another device settled away while the rename was on its way is written again:
        // the rename landed, so it has its record, its Undo and its count.
        const changes = entry
          ? record.changes.map((each) => (each === entry ? doneAt(each, done) : each))
          : [...record.changes, doneAt({ ...change, at: claimAt }, done)];
        return withCount({ ...record, changes, claims }, botId, dayOf(claimAt));
      }).catch((error: unknown) => {
        this.ctx.log(`could not mark ${botId}'s rename done: ${errorText(error)}`);
        return "unavailable" as const;
      });
      // Renamed, but not saved to the record: said, since its Undo and count may then be missing.
      line({ status: "renamed", error: recorded === "written" ? null : UNRECORDED });
    } catch (error) {
      const said = this.ctx.missingScope(error)
        ? "The gateway refused: renaming a bot needs admin access."
        : errorText(error).slice(0, MAX_NAME_ERROR_CHARS);
      // Typed by hand: the field says it, and the conversation keeps the line it had.
      if (byHand) {
        if (epoch === this.epoch) {
          if (before) this.setLine(before);
          else this.drop(botId);
        }
        throw new Error(said, { cause: error });
      }
      line({ status: "failed", error: said });
    }
  }

  /**
   * A name the person typed for a bot, from where its name is shown (F-026, F-038): the one rename
   * path, `apply`, with its claim, its record and its Undo. `seen` is the name the field started
   * from; nothing is sent once the bot is called otherwise. Settles once the bot list shows the
   * name, and throws what stopped it, nothing renamed, or what isn't confirmed.
   */
  async rename(botId: string, typed: string, seen: string, stamp: GatewayStamp): Promise<void> {
    if (!sameStamp(this.ctx.stamp(), stamp)) throw new Error(OTHER_GATEWAY);
    const name = plainName(typed);
    if (name === null) throw new Error("A bot needs a name.");
    if (name === seen) return;
    const run = runTag(`hand\n${botId}\n${this.ctx.now()}\n${Math.random()}`);
    const origin: RenameOrigin = { whose: "person", source: null, run, file: runTag(seen) };
    await this.apply(botId, name, origin, stamp, this.epoch, seen, true, this.ctx.generation());
  }

  /**
   * Holding a claim (`opId`, taken at `claimedAt` on `op`'s connection): write `name` for the bot
   * (`writeName`), each write only while that connection, admin, the claim's age, the bot's name
   * as listed (`was`) and no other bot having `name` still hold. Once the file names it, the record says so for the claim
   * and, for a rename, its change (`entry`), before the settings are written: `step: "settings"`
   * when this write put the name in the file, and no step when the file already had it, which
   * leaves the settings the only write, settled by the bot list as before.
   */
  private writeHeld(
    botId: string,
    name: string,
    was: string,
    op: RecordOp,
    opId: string,
    claimedAt: number,
    epoch: number,
    options: { heldToFile: boolean; stepped: boolean; entry?: string },
  ): Promise<NameWriteResult> {
    return writeName(
      {
        request: (method, params) => this.ctx.request(method, params),
        mayWrite: () =>
          epoch === this.epoch &&
          this.current(op) &&
          this.ctx.canRename() &&
          this.ctx.now() - claimedAt < CLAIM_SEND_MS &&
          this.ctx.bots().find((each) => each.id === botId)?.name === was &&
          !nameTaken(this.ctx.bots(), botId, name),
        certainRefusal: (error) => this.ctx.certainRefusal(error),
        expectedWorkspace: () => this.ctx.expectedWorkspace(),
        takeRead: () => this.ctx.takeRead(),
        filed: async (written) => {
          // A claim with no step (a bot's own rename) has nothing to note.
          if (!options.stepped) return;
          const stepped = <T extends { step?: "file" | "settings" }>(each: T): T => {
            const { step: _step, ...rest } = each;
            return (written ? { ...rest, step: "settings" } : rest) as T;
          };
          const result = await this.writeRecord(op, (record) => ({
            ...record,
            changes:
              options.entry === undefined
                ? record.changes
                : record.changes.map((each) =>
                    each.run === options.entry && each.bot === botId && each.done === undefined
                      ? stepped(each)
                      : each,
                  ),
            claims: record.claims.map((each) => (each.op === opId ? stepped(each) : each)),
          })).catch(() => "unavailable" as const);
          // Not kept: the record stays at `file`, which only ever claims less than happened.
          if (result !== "written") this.ctx.log(`could not note ${botId}'s file as named`);
        },
      },
      botId,
      name,
      (raw) => raw !== null && (raw === name || plainName(raw) === name),
      options.heldToFile,
    );
  }

  /**
   * A bot's name in each place, read again: its IDENTITY.md, its saved settings and a fresh bot
   * list. Each read on its own: one that fails leaves only its own place unread.
   */
  private async readBack(botId: string): Promise<NameReadBack> {
    const bots = await this.ctx.refreshBots().catch(() => null);
    const saved = await this.ctx
      .request("config.get", {})
      .then((answer) => {
        const entry = settingsEntry(answer, botId);
        return entry.key === null ? undefined : { name: entry.name, identity: entry.identityName };
      })
      .catch(() => undefined);
    let file: string | null | undefined;
    const release = this.ctx.takeRead();
    if (release)
      try {
        const read = fileRead(
          await this.ctx.request("agents.files.get", { agentId: botId, name: IDENTITY_FILE }),
        );
        file =
          read.kind === "missing"
            ? null
            : read.kind === "file"
              ? plainName(fileName(read.content) ?? "")
              : undefined;
      } catch {
        file = undefined;
      } finally {
        release();
      }
    return { file, saved, listed: bots?.find((each) => each.id === botId)?.name, bots };
  }

  /**
   * Undo: put back the name before, only while the change is the bot's latest, the bot is still
   * called what it made it, and the name it puts back is `from`, the one the button named. This
   * device's own copy of a change it applied wins over the shared record's. It holds the bot's
   * claim, reads the bot again, sends on the claim's connection, then reads the name back: the
   * line says what the gateway lists now. The change is marked undone on the gateway, with no
   * decline entry; when that can't be written, the Undo is kept here and written before this
   * device applies another name on that gateway, and the line says so.
   */
  async undo(botId: string, run: string, from: string, stamp: GatewayStamp): Promise<void> {
    const epoch = this.epoch;
    if (!this.ctx.canRename()) throw new Error("Renaming a bot needs admin access.");
    if (!sameStamp(this.ctx.stamp(), stamp))
      throw new Error("This change was read on another gateway, so nothing was sent.");
    let op: RecordOp = { stamp, generation: this.ctx.generation() };
    await this.ctx.refreshBots();
    const { record } = await this.readRecord(op);
    const change = record?.changes.find((each) => each.run === run && each.bot === botId);
    if (!record || !change || !canUndoName(change, record.changes, this.ctx.bots(), this.ctx.now()))
      throw new Error(NO_LONGER);
    if (change.from !== from)
      throw new Error(
        `That change now puts back ${change.from}, not ${from}, so nothing was sent.`,
      );
    const restore = (patch: Partial<NameLine>) => {
      if (epoch !== this.epoch) return;
      this.setLine({
        botId,
        from: change.from,
        to: change.to,
        stamp,
        run,
        whose: change.whose,
        source: change.source,
        status: "undoing",
        reason: null,
        after: null,
        error: null,
        ...patch,
      });
    };
    // A claim of this device's own, left by an Undo whose outcome it couldn't read, is taken again.
    const held = `${stamp.gatewayId}\n${run}`;
    const opId =
      this.heldUndos.get(held) ?? runTag(`undo\n${run}\n${this.ctx.now()}\n${Math.random()}`);
    // Kept until this claim is let go or replaced: a press that fails before then takes it again.
    this.holdUndo(held, opId);
    restore({ status: "undoing" });
    try {
      let sent = false;
      for (let attempt = 0; attempt < CLAIM_ATTEMPTS && !sent; attempt += 1) {
        op = { stamp, generation: this.ctx.generation() };
        let claimedAt = this.ctx.now();
        const claimed = await this.writeRecord(op, (current) => {
          const now = this.ctx.now();
          claimedAt = now;
          if (otherClaim(current, botId, opId, now)) return "busy";
          // Still the change the button was for, and still the bot's latest: one superseded
          // since, even by a change back to the same name, isn't undone.
          const kept = current.changes.find((each) => each.run === run && each.bot === botId);
          const latest = current.changes.filter((each) => each.bot === botId).at(-1);
          if (
            !kept ||
            kept !== latest ||
            kept.undone !== undefined ||
            kept.at !== change.at ||
            kept.from !== change.from ||
            kept.to !== change.to
          )
            return "gone";
          if (destinationClaimed(current, botId, change.from, now)) return "claimed-name";
          return {
            ...current,
            claims: [
              ...current.claims.filter((each) => each.op !== opId),
              { bot: botId, op: opId, run, at: now, undo: true as const, step: "file" as const },
            ],
          };
        });
        if (claimed === "busy")
          throw new Error("Another change to this bot's name is under way, so nothing was sent.");
        if (claimed === "gone") throw new Error(NO_LONGER);
        if (claimed === "claimed-name")
          throw new Error(`Another bot is taking the name ${change.from}, so nothing was sent.`);
        if (claimed !== "written")
          throw new Error("Clawtrate couldn't hold this Undo on the gateway, so nothing was sent.");
        const listed = await this.ctx.refreshBots().catch(async (error: unknown) => {
          await this.release(op, opId, botId, run, null);
          throw error;
        });
        await this.ctx.sameGateway(stamp).catch(async (error: unknown) => {
          await this.release(op, opId, botId, run, null);
          throw error;
        });
        if (epoch !== this.epoch) throw new Error(NOTHING_SENT);
        // Exactly the name the change gave: a rename since, from anywhere, ends it here.
        if (this.ctx.bots().find((each) => each.id === botId)?.name !== change.to) {
          await this.release(op, opId, botId, run, null);
          this.reconcile();
          throw new Error(NO_LONGER);
        }
        // Another bot has the name before now, anywhere in the reply's list: nothing is sent.
        if (!listed) {
          await this.release(op, opId, botId, run, null);
          throw new Error("Clawtrate couldn't read the current bot names, so nothing was sent.");
        }
        if (nameTaken(listed, botId, change.from)) {
          await this.release(op, opId, botId, run, null);
          throw new Error(`Another bot is called ${change.from} now, so nothing was sent.`);
        }
        if (!this.current(op) || this.ctx.now() - claimedAt >= CLAIM_SEND_MS) continue;
        // The name before goes back into the file's Name line, then the settings: the same write
        // as a rename's, each step held to what was just read.
        const result = await this.writeHeld(
          botId,
          change.from,
          change.to,
          op,
          opId,
          claimedAt,
          epoch,
          { heldToFile: false, stepped: true },
        ).catch(async (error: unknown) => {
          // Thrown only before anything was written: the claim goes, so Undo can be pressed again.
          await this.release(op, opId, botId, run, null);
          throw error;
        });
        if (result.kind === "unsent") continue;
        if (result.kind === "refused") {
          await this.release(op, opId, botId, run, null);
          if (result.reason === "refused" && result.error !== undefined) throw result.error;
          if (result.reason === "not-file-name") throw new Error(NO_LONGER);
          throw new Error(unwrittenWords(result.reason));
        }
        if (result.kind === "partial") {
          // The file has the name before again, the settings don't: Undo stays offered, and
          // pressed again it finds the file done and writes only the settings.
          await this.release(op, opId, botId, run, null);
          throw new Error(halfWords(change.from, change.to, "undo", result.reason));
        }
        // An answer lost: the name may be back, which the read below settles.
        if (result.kind === "unknown")
          this.ctx.log(`no answer to ${botId}'s Undo: ${errorText(result.error)}`);
        sent = true;
      }
      if (!sent) throw new Error(NOTHING_SENT);
    } catch (error) {
      restore({ status: "renamed", error: errorText(error).slice(0, MAX_NAME_ERROR_CHARS) });
      throw error;
    }
    // Each place read again on the very connection Undo was sent on (`op`). A list that couldn't
    // be read there says nothing of Undo: its claim stays, for the record to settle.
    const seen = this.current(op) ? await this.readBack(botId) : null;
    const reread = seen?.bots ?? null;
    // A reply set aside, or none: nothing said of Undo, and its claim stays.
    if (!seen || !reread || !this.current(op)) {
      // Undo stays offered: pressed again, it takes this claim again.
      restore({ status: "renamed", error: UNCONFIRMED });
      return;
    }
    // Said as it is, from the list that reply gave.
    const after = reread.find((each) => each.id === botId)?.name ?? null;
    if (after !== change.from) {
      await this.release(op, opId, botId, run, null);
      // Still the name the change gave: Undo didn't land, and stays offered.
      if (after === change.to) return restore({ status: "renamed", error: STILL });
      restore({ status: "undone", after });
      return;
    }
    this.unrecorded.set(`${stamp.gatewayId}\n${botId}`, {
      stamp,
      botId,
      name: change.to,
      run,
      file: change.file,
      op: opId,
    });
    if (this.unrecorded.size > MAX_NAME_CARDS)
      this.unrecorded.delete(this.unrecorded.keys().next().value!);
    const kept = await this.flushDeclines({ stamp, generation: this.ctx.generation() });
    // The list shows the name back; the file and the saved settings are said when they don't.
    const elsewhere = allName(seen, change.from) ? null : whatEachShows(seen);
    const unkept = kept
      ? null
      : "Clawtrate couldn't save this Undo to the gateway's record yet, so another device may still show the rename.";
    restore({
      status: "undone",
      after,
      error: [elsewhere, unkept].filter((each) => each !== null).join(" ") || null,
    });
  }

  /**
   * Write the Undos this device couldn't record on the gateway, for that gateway only: the change
   * marked undone and its claim let go. Whether none is left for it.
   */
  private async flushDeclines(op: RecordOp): Promise<boolean> {
    const mine = [...this.unrecorded].filter(([, each]) => sameStore(each.stamp, op.stamp));
    if (mine.length === 0) return true;
    const now = this.ctx.now();
    let kept: NameRecord | null = null;
    const result = await this.writeRecord(
      op,
      (record) => ({
        ...record,
        changes: record.changes.map((each) =>
          mine.some(([, kept]) => kept.run === each.run && each.undone === undefined)
            ? { ...each, undone: now }
            : each,
        ),
        claims: record.claims.filter((each) => !mine.some(([, kept]) => kept.op === each.op)),
      }),
      (value) => (kept = value),
    ).catch((error: unknown) => {
      this.ctx.log(`could not record an undo: ${errorText(error)}`);
      return "unavailable" as const;
    });
    if (result !== "written" || kept === null) return false;
    const saved: NameRecord = kept;
    for (const [key, each] of mine) {
      // Recorded: the change is marked undone, or the record no longer holds it at all.
      const change = saved.changes.find((c) => c.run === each.run && c.bot === each.botId);
      if (change && change.undone === undefined) continue;
      // A later Undo of the bot may have taken the key meanwhile: it isn't recorded yet.
      if (this.unrecorded.get(key)?.op === each.op) this.unrecorded.delete(key);
      // Its claim went with that write.
      this.forgetHeld(each.op);
    }
    return true;
  }

  /**
   * Let go of a claim this device holds, and, for a rename not sent, take back the entry that
   * claim wrote (`entryAt`, the time both carry): a newer claim's entry for the run stays.
   */
  private async release(
    op: RecordOp,
    opId: string,
    botId: string,
    run: string,
    entryAt: number | null,
  ): Promise<void> {
    const result = await this.writeRecord(op, (record) => ({
      ...record,
      changes:
        entryAt === null ||
        !record.claims.some((claim) => claim.op === opId && claim.at === entryAt)
          ? record.changes
          : record.changes.filter(
              (each) =>
                !(
                  each.run === run &&
                  each.bot === botId &&
                  each.done === undefined &&
                  each.at === entryAt
                ),
            ),
      claims: record.claims.filter((each) => each.op !== opId),
    })).catch(() => "unavailable" as const);
    if (result !== "written") this.ctx.log(`could not let go of the claim on ${botId}'s name`);
    // Let go: an Undo pressed again takes a claim of its own.
    else this.forgetHeld(opId);
  }

  /** This device's Undo claim id, kept until that claim is let go or replaced (`heldUndos`). */
  private holdUndo(key: string, opId: string): void {
    this.heldUndos.delete(key);
    this.heldUndos.set(key, opId);
    if (this.heldUndos.size > MAX_NAME_CARDS)
      this.heldUndos.delete(this.heldUndos.keys().next().value!);
  }

  private forgetHeld(opId: string): void {
    for (const [key, held] of this.heldUndos) if (held === opId) this.heldUndos.delete(key);
  }

  /** Given up for another writer: the line here follows the record once that change lands. */
  private giveUp(botId: string): void {
    this.drop(botId);
    this.reconcile();
  }

  private keepApplied(change: Applied): void {
    const key = `${change.gatewayId}\n${change.run}`;
    this.applied.delete(key);
    this.applied.set(key, change);
    if (this.applied.size > MAX_NAME_CARDS) this.applied.delete(this.applied.keys().next().value!);
  }

  /**
   * After a run, the bot's identity file names it `name` but nothing shows the run wrote it: one
   * line, "‹from› now calls itself ‹name›.", with Rename to ‹name› (a rename by hand).
   * Once per name on this device; never for a name the person undid or declined (an Undo's
   * decline in the record, or an earlier build's Not now), nor over a change under way. It closes
   * when pressed, when the bot is renamed otherwise, or when the file's name goes back.
   */
  private async offer(
    botId: string,
    from: string,
    name: string,
    stamp: GatewayStamp,
    epoch: number,
  ): Promise<void> {
    const key = `${stamp.gatewayId}\n${botId}\n${name}`;
    // What the person undid or declined is in the record: read it first if it isn't here.
    if (!this.published || !sameStamp(this.published.stamp, stamp)) await this.loadRecord();
    const undone = (this.published?.changes ?? []).some(
      (each) => each.bot === botId && each.to === name && each.undone !== undefined,
    );
    const declined = this.declines.some((each) => each.bot === botId && each.name === name);
    if (this.offered.has(key) || undone || declined) return this.reconcile();
    if (await this.legacyDeclined(stamp, botId, name)) return this.reconcile();
    const shown = this.lines.get(botId)?.line;
    if (
      epoch !== this.epoch ||
      !sameStamp(this.ctx.stamp(), stamp) ||
      ["renaming", "undoing"].includes(shown?.status ?? "") ||
      this.ctx.bots().find((each) => each.id === botId)?.name !== from
    )
      return;
    this.offered.add(key);
    if (this.offered.size > MAX_NAME_CARDS)
      this.offered.delete(this.offered.values().next().value!);
    this.setLine({
      botId,
      from,
      to: name,
      stamp,
      run: runTag(`found\n${botId}\n${name}`),
      whose: "file",
      source: null,
      status: "found",
      reason: null,
      after: null,
      error: null,
    });
  }

  /**
   * Put a line away on this device, only while it is the line of the change `run` names, read on
   * the gateway and target `stamp` names: a newer line that replaced it meanwhile, or the same
   * change's line restored after the target changed, stays. Nothing is sent.
   */
  dismiss(botId: string, run: string, stamp: GatewayStamp): void {
    const shown = this.lines.get(botId)?.line;
    if (shown?.run !== run || !sameStamp(shown.stamp, stamp)) return;
    {
      this.dismissed.add(run);
      if (this.dismissed.size > MAX_NAME_CARDS)
        this.dismissed.delete(this.dismissed.values().next().value!);
    }
    this.drop(botId);
  }

  /** The record changed on the gateway: read it again, and let lines follow it. */
  async onPrefsChanged(keys: unknown): Promise<void> {
    if (!Array.isArray(keys) || !keys.includes(NAME_RECORD_KEY)) return;
    await this.loadRecord();
  }

  /** Read the record on connecting, for the bots' settings and their lines. */
  async loadRecord(): Promise<void> {
    await this.readRecord({ stamp: this.ctx.stamp(), generation: this.ctx.generation() }).catch(
      () => {},
    );
  }

  /** The bot list changed: a line whose bot is gone goes, and the others follow the record. */
  onBots(bots: Bot[]): void {
    for (const botId of this.lines.keys())
      if (!bots.some((bot) => bot.id === botId)) this.drop(botId);
    this.reconcile();
  }

  /** Another gateway, or none: nothing read of the last one counts. */
  reset(): void {
    this.epoch += 1;
    this.reading.clear();
    this.starts.clear();
    this.skipped.clear();
    this.checkedRuns.clear();
    this.published = null;
    this.ctx.publishRecord(null);
    if (this.lines.size === 0) return;
    this.lines = new Map();
    this.publish();
  }

  /**
   * Each bot's line against the record as last read: its latest change that landed, or was
   * undone, is shown with the classification the device that applied it recorded, replacing a
   * line this device set before that change (a refusal it no longer holds, or none at all). A line
   * for a change still under way here, or set here after it, stays; one closed here stays closed.
   */
  private reconcile(): void {
    // A line offering a name closes once the bot is renamed some other way, record read or not.
    for (const { line } of [...this.lines.values()])
      if (
        line.status === "found" &&
        this.ctx.bots().find((bot) => bot.id === line.botId)?.name !== line.from
      )
        this.drop(line.botId);
    const record = this.published;
    if (!record || !sameStamp(record.stamp, this.ctx.stamp())) return;
    const bots = this.ctx.bots();
    // Whether `run` is a change of the bot the record lists before `latest`: its line is replaced
    // by the later one's, whenever this device set it.
    const earlier = (botId: string, run: string, latest: NameRecordChange) => {
      const at = record.changes.findIndex((each) => each.bot === botId && each.run === run);
      return at !== -1 && at < record.changes.indexOf(latest);
    };
    for (const bot of bots) {
      // A rename half made, its bot's latest change: said as it is, here and after a restart.
      const last = record.changes.findLast((each) => each.bot === bot.id);
      if (last && halfMade(last, bots) && !this.dismissed.has(last.run)) {
        const shown = this.lines.get(bot.id);
        if (
          shown &&
          (["renaming", "undoing"].includes(shown.line.status) || shown.line.run === last.run)
        )
          continue;
        this.setLine({
          botId: bot.id,
          from: last.from,
          to: last.to,
          stamp: record.stamp,
          run: last.run,
          whose: last.whose,
          source: last.source,
          status: "failed",
          reason: null,
          after: null,
          error: halfWords(last.to, bot.name, "rename"),
        });
        continue;
      }
      // A later claim still under way doesn't hide the line of the change before it that landed.
      const latest = record.changes.findLast(
        (each) =>
          each.bot === bot.id && (each.undone !== undefined || landed(each, record.changes, bots)),
      );
      if (!latest || this.dismissed.has(latest.run)) continue;
      const undone = latest.undone !== undefined;
      const shown = this.lines.get(bot.id);
      if (shown && ["renaming", "undoing"].includes(shown.line.status)) continue;
      if (shown && shown.line.run === latest.run) {
        // Already this change's line; otherwise a refusal or failure it replaces, or now undone.
        const status = shown.line.status;
        if (!undone && (status === "renamed" || status === "undone")) continue;
        if (undone && status === "undone") continue;
      } else if (
        shown &&
        shown.at > (latest.undone ?? latest.done ?? latest.at) &&
        !earlier(bot.id, shown.line.run, latest)
      )
        continue;
      this.setLine({
        botId: bot.id,
        from: latest.from,
        to: latest.to,
        stamp: record.stamp,
        run: latest.run,
        whose: latest.whose,
        source: latest.source,
        status: undone ? "undone" : "renamed",
        reason: null,
        after: undone ? bot.name : null,
        error: null,
      });
    }
  }

  /**
   * A request of the record's, made only while the connection is still the one `stamp` names:
   * an operation begun on one gateway never reads or writes another's record.
   */
  private async recordRequest(op: RecordOp, method: string, params: unknown) {
    if (!this.current(op)) throw new Error(NOTHING_SENT);
    return asRecord(await this.ctx.request(method, params));
  }

  /** Whether the connection is still the one the operation began on. */
  private current(op: RecordOp): boolean {
    return sameStamp(this.ctx.stamp(), op.stamp) && this.ctx.generation() === op.generation;
  }

  /**
   * The record as the gateway holds it now, with the raw value a write compares against. Claims
   * abandoned past `CLAIM_EXPIRY_MS` are settled against the name the gateway lists, and this
   * device's own copies of its renames take the place of what the record says of them.
   */
  private async readRecord(op: RecordOp): Promise<{ record: NameRecord | null; raw: unknown }> {
    const { stamp } = op;
    const result = await this.recordRequest(op, "users.prefs.get", {
      keys: [NAME_RECORD_KEY],
    }).catch(() => null);
    const current = this.current(op);
    if (result?.status !== "ok") {
      if (current) {
        this.published = null;
        this.ctx.publishRecord(null);
      }
      return { record: null, raw: null };
    }
    const entries = asRecord(result.entries) ?? {};
    const raw = Object.hasOwn(entries, NAME_RECORD_KEY) ? entries[NAME_RECORD_KEY] : null;
    const record = this.own(stamp, parseNameRecord(raw, this.ctx.now()));
    // Shown with nothing settled by the bot list kept here, which can be older than a claim: a
    // rename a claim still holds isn't one until a write settles it from a list read after it.
    if (current) this.show(stamp, unclaimed(record));
    return { record, raw };
  }

  /** The record with this device's own copy of each rename it applied in place of the record's. */
  private own(stamp: GatewayStamp, record: NameRecord): NameRecord {
    return {
      ...record,
      changes: record.changes.map((each) => {
        const own = this.applied.get(`${stamp.gatewayId}\n${each.run}`);
        return own && own.botId === each.bot
          ? { ...each, from: own.from, to: own.to, file: own.file }
          : each;
      }),
    };
  }

  /** Publish the record's changes for the bots' settings, and let the lines follow it. */
  private show(stamp: GatewayStamp, record: NameRecord): void {
    this.published = { stamp, changes: record.changes };
    this.declines = record.declined;
    this.ctx.publishRecord(this.published);
    this.reconcile();
  }

  /**
   * One change to the record, compared and set against what was just read, and applied again to
   * the newer value when another device wrote first, each request on the operation's gateway.
   * Abandoned claims are settled in the same write. `change` may answer why not instead.
   */
  private async writeRecord<T extends string>(
    op: RecordOp,
    change: (record: NameRecord) => NameRecord | T,
    written?: (value: NameRecord) => void,
  ): Promise<"written" | "unavailable" | "full" | T> {
    for (let attempt = 0; attempt < RECORD_WRITE_ATTEMPTS; attempt += 1) {
      const { record, raw } = await this.readRecord(op);
      if (!record) return "unavailable";
      // A claim in what was just read, a rename's or an Undo's, is settled only from a list fetched
      // now, after it, on this operation's connection: an older one can show the name a rename on
      // its way will set, and settling it would free that name for another bot.
      let fresh: readonly Pick<Bot, "id" | "name">[] | null = null;
      if (record.claims.length > 0 && this.current(op)) {
        const listed = await this.ctx.refreshBots().catch(() => null);
        if (this.current(op)) fresh = listed;
      }
      const base = settled(record, fresh, this.ctx.now(), fresh);
      const next = change(base);
      if (typeof next === "string") return next;
      const value = fitNameRecord({ ...next, rev: record.rev + 1 });
      if (!keepsWhatItAdds(base, { ...next, rev: value.rev }, dayOf(this.ctx.now()))) return "full";
      // Written only by a connection that may change bots, checked before each try.
      if (!this.ctx.canRename()) return "unavailable";
      const result = await this.recordRequest(op, "users.prefs.set", {
        entries: { [NAME_RECORD_KEY]: value },
        expectedEntries: { [NAME_RECORD_KEY]: raw ?? null },
      });
      if (result?.status === "ok") {
        written?.(value);
        // Shown as a read shows it: a claim the write couldn't settle (no list fetched after it)
        // isn't shown as a rename from the bot list kept here. What was written stays as it is.
        if (this.current(op)) this.show(op.stamp, unclaimed(this.own(op.stamp, value)));
        return "written";
      }
      if (result?.status !== "conflict") return "unavailable";
    }
    throw new Error("The record of changes kept changing on another device.");
  }

  /**
   * Whether an earlier build's "Not now" (`NAME_DECLINES_KEY`, `{"<gateway>\n<bot>": name}`)
   * declined this name for this bot on this gateway. Read once and kept as it is: those answers
   * carry over as declines.
   */
  private async legacyDeclined(stamp: GatewayStamp, botId: string, name: string): Promise<boolean> {
    if (stamp.gatewayId === null) return false;
    this.legacyRead ??= (async () => {
      try {
        const parsed = asRecord(
          JSON.parse((await this.ctx.storage.get(NAME_DECLINES_KEY)) ?? "{}"),
        );
        for (const [key, value] of Object.entries(parsed ?? {}).slice(-MAX_LEGACY_DECLINES))
          if (key.length <= MAX_LEGACY_KEY_CHARS && typeof value === "string") {
            const name = plainName(value);
            if (name !== null) this.legacy.set(key, name);
          }
      } catch {
        // Unreadable: nothing declined.
      }
    })();
    await this.legacyRead;
    return this.legacy.get(`${stamp.gatewayId}\n${botId}`) === name;
  }

  private setLine(line: NameLine): void {
    if (!this.lines.has(line.botId) && this.lines.size >= MAX_NAME_CARDS) return;
    this.lines.set(line.botId, { line, at: this.ctx.now() });
    this.publish();
  }

  private drop(botId: string): void {
    if (this.lines.delete(botId)) this.publish();
  }

  private publish(): void {
    this.ctx.publishLines([...this.lines.values()].map((each) => each.line));
  }
}

/**
 * The record with its claims settled against the name the gateway lists. A claim whose change
 * the bot list shows has landed is let go whatever its age: a rename whose bot has its name is
 * marked done and counted, an Undo whose bot has the name before is marked undone, but only by
 * the bot list a reply gave after the record holding that claim was read (`fresh`): a list from
 * before could show the name before and confirm an Undo that never landed, and with no such list
 * an Undo stays unconfirmed. A write settles renames by that list too (`bots` is `fresh`), and with
 * none settles no rename by name.
 * A claim abandoned past `CLAIM_EXPIRY_MS` is let go too, and a rename it held that the list shows
 * never landed is taken back; with no list it is left as it is. Any other claim stays as it is.
 *
 * The list shows only the settings. A claim whose write of the file and then the settings hadn't
 * got past the file (`step: "file"`) is never settled as landed by the list: the file may not
 * name it. Let go when abandoned, its rename is kept unconfirmed while the list shows its name,
 * and taken back otherwise. One past the file (`settings`) that the list shows never landed is
 * kept as half made, its file naming the new name. A claim of an earlier build (no `step`) is
 * settled by the list, as it was.
 */
export function settled(
  record: NameRecord,
  bots: readonly Pick<Bot, "id" | "name">[] | null,
  now: number,
  fresh: readonly Pick<Bot, "id" | "name">[] | null = null,
): NameRecord {
  let next: NameRecord = record;
  for (const claim of record.claims) {
    const name = (claim.undo ? fresh : bots)?.find((bot) => bot.id === claim.bot)?.name;
    const entry = next.changes.find((each) => each.run === claim.run && each.bot === claim.bot);
    const stale = now - claim.at >= CLAIM_EXPIRY_MS;
    const live = !!entry && entry.undone === undefined;
    const landedHere =
      live &&
      claim.step !== "file" &&
      name !== undefined &&
      name === (claim.undo ? entry.from : entry.to);
    if (!landedHere && !stale) continue;
    next = { ...next, claims: next.claims.filter((each) => each !== claim) };
    if (!live) continue;
    if (claim.undo) {
      if (!landedHere) continue;
      next = {
        ...next,
        changes: next.changes.map((each) => (each === entry ? { ...each, undone: now } : each)),
      };
    } else if (entry.done === undefined) {
      next = landedHere
        ? withCount(
            {
              ...next,
              changes: next.changes.map((each) => (each === entry ? doneAt(each, now) : each)),
            },
            entry.bot,
            // Counted on its claim's day, as the device that took it counts it.
            dayOf(claim.at),
          )
        : bots && entry.step !== "settings" && name !== entry.to
          ? { ...next, changes: next.changes.filter((each) => each !== entry) }
          : next;
    }
  }
  return next;
}

/** A change marked done: how far its write got no longer matters. */
function doneAt(change: NameRecordChange, done: number): NameRecordChange {
  const { step: _step, ...rest } = change;
  return { ...rest, done };
}

/** The record without the renames a claim still holds: none is confirmed yet. */
const unclaimed = (record: NameRecord): NameRecord => ({
  ...record,
  changes: record.changes.filter(
    (each) =>
      each.done !== undefined ||
      !record.claims.some(
        (claim) => !claim.undo && claim.run === each.run && claim.bot === each.bot,
      ),
  ),
});

/**
 * One more confirmed rename of `bot` on `day`. Counts from before the day before go; the others
 * stay: the day before's, which a device whose clock hasn't passed midnight yet still counts on,
 * and later days', which a device whose clock already has wrote.
 */
function withCount(record: NameRecord, bot: string, day: string): NameRecord {
  return {
    ...record,
    counts: [
      ...record.counts.filter(
        (each) => each.day >= keptFrom(day) && !(each.day === day && each.bot === bot),
      ),
      { bot, day, n: renamesOn(record, bot, day) + 1 },
    ],
  };
}

/** `counts` with one more of `bot` on `day`, dropping none: room a pending rename may need. */
function reserved(counts: NameRecord["counts"], bot: string, day: string): NameRecord["counts"] {
  const at = counts.findIndex((each) => each.bot === bot && each.day === day);
  return at === -1
    ? [...counts, { bot, day, n: 1 }]
    : counts.map((each, n) => (n === at ? { ...each, n: each.n + 1 } : each));
}

/**
 * Whether `next`, cut to what the gateway keeps, still has what it adds to `before`: every count
 * from the day before `day` on, every change it adds, and every claim. A write that would lose one isn't made: the
 * day's limit would forget a bot's renames, a rename recorded nowhere would have no Undo, and a
 * claim dropped would let another writer in.
 */
function keepsWhatItAdds(before: NameRecord, next: NameRecord, day: string): boolean {
  const value = fitNameRecord(next);
  // The day before and later ones: a device on either side of midnight counts on those.
  const from = keptFrom(day);
  const today = (counts: NameRecord["counts"]) => counts.filter((each) => each.day >= from).length;
  if (today(value.counts) < today(next.counts)) return false;
  const kept = (list: NameRecordChange[], each: NameRecordChange) =>
    list.some((other) => other.run === each.run && other.bot === each.bot);
  const added = next.changes.filter((each) => !kept(before.changes, each));
  if (added.some((each) => !kept(value.changes, each))) return false;
  if (value.claims.length < next.claims.length) return false;
  return utf8Length(JSON.stringify(value)) <= MAX_RECORD_BYTES;
}

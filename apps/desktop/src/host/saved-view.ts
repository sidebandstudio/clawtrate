// The last view of a machine the app works with, kept so the app reopens on it at once: per pairing,
// a small sidebar record (the engine it last confirmed, its bots and tasks, their labels, built-in
// avatar choices and the open task), and the recent visible text of each task opened there, each in
// a record of its own. Sealed by the system's secure storage, never written without it, and only
// ever read back for the pairing, the profile and the engine that wrote it. The engine stays the
// source of every chat: a record is a copy to read while it answers, never live state.

import {
  CHAT_SERVICES,
  choiceFromPicture,
  emptyActivity,
  GATEWAY_CUT_NOTE,
  isTerminal,
  MAX_PICTURE_CHARS,
  textBlockCut,
  type Bot,
  type ChatServiceName,
  type ClawtrateState,
  type PersonShown,
  type ReadingPlace,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import type { SecretBox } from "@clawtrate/core/node";
import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

/**
 * What a record says it is: one with another version is never read, and goes. Version 2 leaves out
 * a bot's message in the person's place, which a version 1 record can't tell from theirs. A
 * folder of another version is emptied at the first use, read or not, so what is kept here is what
 * the engine says now.
 */
export const SAVED_VERSION = 3;
/** The folder's own version, beside the pairings' folders: one without it, or with another, is emptied. */
const FOLDER_VERSION = "version";
/** A chat's first window: its latest user turns with their replies, within this many encoded bytes. */
export const SAVED_TURNS = 10;
export const SAVED_WINDOW_BYTES = 1_048_576;
/** A chat kept as it grows while open stays within this many serialized JSON code units. */
export const SAVED_TASK_GUARD = 4_194_304;
/**
 * Every record of every pairing, together: past it the coldest chats go first. Enough for dozens
 * of chats at a full window, and hundreds of ordinary ones, while the folder stays a small cache.
 */
export const SAVED_TOTAL_BYTES = 32 * 1_048_576;
/** How long a change waits so the changes after it are written with it. */
export const SAVED_WRITE_MS = 1_000;
/**
 * After this many writes the records are counted at the disk again: one somebody else changed there
 * is counted wrong until then.
 */
export const SAVED_LOOK_AGAIN = 600;
/** A sidebar unchanged this long is written again, so its time says when it was last confirmed. */
const SIDEBAR_AGAIN_MS = 60_000;
/** The tasks of one bot and the bots a sidebar keeps. */
const SAVED_TASKS_PER_BOT = 100;
const SAVED_BOTS = 200;
const SIDEBAR = "sidebar";
/** A sidebar's mark that it was kept by a build that keeps drafts per engine. */
const PER_ENGINE = "per-engine";

/** Which pairing a view is of: the machine reached over SSH or the computer paired by a code, and this device's session there. */
export type Pairing = { kind: "machine" | "computer"; device: string };

/** A pairing's saved sidebar and the chat it had open, as the window draws them. */
export type SavedView = {
  /** When the engine last confirmed what is kept. */
  at: number;
  /** The engine that confirmed it. */
  engineId: string;
  /** The address its drafts are kept under. */
  url: string | null;
  /**
   * Kept by a build that keeps drafts per engine: then it proves nothing about an older build's
   * drafts. Absent from a sidebar an older build kept.
   */
  draftsPerEngine?: true;
  bots: Bot[];
  /** This person makes no bot there (`ClawtrateState.cantMakeBots`): with none, nothing else says so. */
  cantMakeBots?: true;
  tasksByBot: Record<string, Task[]>;
  /** The task open when it was kept, and its text, when that was kept too. */
  selected: string | null;
  chat: Transcript | null;
  /**
   * Where the reader was in that chat, or null at its end. One whose message the kept window lost
   * is the window's start.
   */
  place: ReadingPlace | null;
};

export interface SavedViews {
  /** The pairing's sidebar and the one chat it had open: nothing else is read. */
  load(pairing: Pairing, only?: "sidebar"): Promise<SavedView | null>;
  /** Keeps the live state of the pairing, a while later and with the changes after it. */
  keep(
    pairing: Pairing,
    state: ClawtrateState,
    selected: string | null,
    places?: ReadonlyMap<string, ReadingPlace | null>,
    /** A chat a window opened again just now, to be the last to go when room is needed. */
    opened?: string | null,
  ): void;
  /** Removes what is kept of the pairing now, and any write of it still to come; rejects when the disk refused. */
  clear(pairing: Pairing): Promise<void>;
  /** As `clear`, and nothing of the pairing is written again while the app runs. */
  forget(pairing: Pairing): Promise<void>;
  /** Waits for the writes asked for so far. */
  flush(): Promise<void>;
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);
export const pairingId = ({ kind, device }: Pairing | { kind: "local"; device: string }) =>
  hash(`${kind}\n${device}`);
const taskFile = (key: string) => `t-${hash(key)}`;

/** The text a person saw of one message: its words, whole, or the start of them, marked. */
type SavedBlock = { kind: "text"; text: string; clipped?: true };
type SavedItem = {
  id: string;
  role: "user" | "assistant";
  timestamp: number | null;
  blocks: SavedBlock[];
  /** The texts the state had cut to its bound (`blocks[i].text`), marked as the live chat marks them. */
  cut?: string[];
  /** With a team, who sent a person's message, as the live chat names them. */
  from?: PersonShown;
  /** The service a person's message came through (`TranscriptItem.via`). */
  via?: ChatServiceName;
};

/**
 * What a chat keeps of a transcript: completed messages of the person and the bot, their words
 * only. No pictures, files, attachments, links, tool calls or results, reasoning, lines the engine
 * or gateway wrote, and nothing of a run still under way.
 */
export function visibleItems(transcript: Transcript): SavedItem[] {
  const running = new Set(
    transcript.runs.filter((run) => !isTerminal(run.state)).map((run) => run.id),
  );
  const kept: SavedItem[] = [];
  // Of a chat being read back, its newest part: what is kept has nothing missing between.
  const { items, gapBefore } = transcript;
  const from = gapBefore === undefined ? 0 : items.findIndex(({ id }) => id === gapBefore);
  for (const item of from < 0 ? [] : items.slice(from)) {
    if (item.role !== "user" && item.role !== "assistant") continue;
    if (item.gatewayEvent || item.sessionNotice || item.skillNote || item.engineLine) continue;
    // A bot's message in the person's place (another bot's, a check-in's) is never kept as theirs.
    if (item.sender !== undefined) continue;
    if (item.runId !== undefined && running.has(item.runId)) continue;
    const blocks: SavedBlock[] = [];
    const cut: string[] = [];
    for (const [at, block] of item.blocks.entries()) {
      if (block.kind !== "text" || block.text === "") continue;
      // A text the state cut to its bound keeps its mark, at its place among the words kept.
      if (!block.clipped && textBlockCut(item, at)) cut.push(`blocks[${blocks.length}].text`);
      blocks.push(
        block.clipped
          ? { kind: "text", text: block.text, clipped: true }
          : { kind: "text", text: block.text },
      );
    }
    if (blocks.length > 0)
      kept.push({
        id: item.id,
        role: item.role,
        timestamp: item.timestamp,
        blocks,
        ...(cut.length > 0 ? { cut } : {}),
        ...(item.from ? { from: item.from } : {}),
        ...(item.via ? { via: item.via } : {}),
      });
  }
  return kept;
}

const encoded = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/** A text's words without the mark of a cut. */
const bodyOf = (block: SavedBlock) =>
  block.clipped ? block.text.slice(0, -GATEWAY_CUT_NOTE.length) : block.text;

/**
 * Cuts the longest text, when longer than `above` characters, to half, on a character, and marks it
 * as the start of the message. The same items when none is.
 */
function halveLongest(items: SavedItem[], above: number): SavedItem[] {
  let [i, j, longest] = [-1, -1, above];
  for (const [itemAt, item] of items.entries())
    for (const [blockAt, block] of item.blocks.entries()) {
      const length = bodyOf(block).length;
      if (length > longest) [i, j, longest] = [itemAt, blockAt, length];
    }
  if (i < 0) return items;
  const body = bodyOf(items[i]!.blocks[j]!);
  let cut = body.slice(0, Math.floor(body.length / 2));
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  const next = items.map((item) => ({ ...item, blocks: [...item.blocks] }));
  next[i]!.blocks[j] = { kind: "text", text: cut + GATEWAY_CUT_NOTE, clipped: true };
  return next;
}

/**
 * A chat's first window: its latest `SAVED_TURNS` user turns with their replies, the oldest whole
 * turns left out while they pass `SAVED_WINDOW_BYTES`. A last turn larger than that alone keeps the
 * start of its long messages, each marked as such; then, still over, its oldest messages are left
 * out, whole; a last message larger than the window alone keeps its start. Never a message cut
 * without its mark, and every step ends.
 */
export function recentWindow(items: SavedItem[]): SavedItem[] {
  const starts = items.flatMap((item, at) => (item.role === "user" ? [at] : []));
  let turn = Math.max(0, starts.length - SAVED_TURNS);
  let kept = items.slice(starts.length > SAVED_TURNS ? starts[turn]! : 0);
  while (encoded(kept) > SAVED_WINDOW_BYTES && turn + 1 < starts.length) {
    turn += 1;
    kept = items.slice(starts[turn]!);
  }
  const trim = (above: number) => {
    while (encoded(kept) > SAVED_WINDOW_BYTES) {
      const next = halveLongest(kept, above);
      if (next === kept) return;
      kept = next;
    }
  };
  // A message that is a large share of the window keeps its start.
  trim(SAVED_WINDOW_BYTES / 4);
  if (encoded(kept) > SAVED_WINDOW_BYTES) {
    const sizes = kept.map(encoded);
    let total = encoded(kept);
    let first = 0;
    for (; total > SAVED_WINDOW_BYTES && first < kept.length - 1; first++)
      total -= sizes[first]! + 1;
    kept = kept.slice(first);
  }
  trim(0);
  return kept;
}

/**
 * What a chat open for a while keeps: from `from` (where its first window began, or a reader's place
 * further back), with what came since, while that stays within `SAVED_TASK_GUARD`; else its recent
 * window. History read by scrolling up is written only back to a place the reader stopped at; read
 * and scrolled past, it never is.
 */
export function chatItems(items: SavedItem[], from: string | undefined): SavedItem[] {
  const window = recentWindow(items);
  const start = from === undefined ? -1 : items.findIndex((item) => item.id === from);
  if (start < 0 || items.length - start <= window.length) return window;
  const grown = items.slice(start);
  return JSON.stringify(grown).length <= SAVED_TASK_GUARD ? grown : window;
}

/** A bot as the sidebar keeps it: its name, label and built-in avatar, never a picture of its own. */
export const savedBot = (bot: Bot): Bot => ({
  id: bot.id,
  name: bot.name,
  emoji: null,
  avatarUrl:
    bot.avatarUrl !== null &&
    bot.avatarUrl.length <= MAX_PICTURE_CHARS &&
    choiceFromPicture(bot.avatarUrl) !== null
      ? bot.avatarUrl
      : null,
  theme: bot.theme,
  model: null,
  isDefault: bot.isDefault,
  ...(bot.cantStartMain === true ? { cantStartMain: true } : {}),
  ...(bot.cantChat === true ? { cantChat: true } : {}),
});

/** A task as the sidebar keeps it: its place and title; no status, unread mark or preview. */
export const savedTask = (task: Task): Task => ({
  key: task.key,
  botId: task.botId,
  sessionId: null,
  title: task.title,
  preview: null,
  updatedAt: task.updatedAt,
  status: "idle",
  unread: false,
  ...(task.isMain ? { isMain: true } : {}),
  ...(task.pinned ? { pinned: true } : {}),
});

/** A saved chat as the window draws it: ready, with nothing live, pending or to act on. */
export const savedTranscript = (key: string, items: SavedItem[]): Transcript => ({
  ...emptyActivity,
  sessionKey: key,
  status: "ready",
  items: items.map((item): TranscriptItem => ({
    ...item,
    model: null,
    blocks: item.blocks.map((block) => ({ ...block })),
  })),
  error: null,
  hasMore: false,
  live: null,
  linkedRuns: {},
  interSession: [],
  mcpTools: {},
  loadedAt: null,
});

// Reading a record back: every field checked, nothing else taken.
type Json = Record<string, unknown>;
const isObject = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isTime = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isFinite(value));

function readBot(value: unknown): Bot | null {
  if (!isObject(value) || !isText(value.id) || !isText(value.name)) return null;
  const { theme, avatarUrl } = value;
  if (theme !== null && !isText(theme)) return null;
  if (avatarUrl !== null && !(isText(avatarUrl) && choiceFromPicture(avatarUrl) !== null))
    return null;
  return savedBot({
    ...(value as unknown as Bot),
    theme,
    avatarUrl,
    isDefault: value.isDefault === true,
  });
}

function readTask(value: unknown, botId: string): Task | null {
  if (!isObject(value) || !isText(value.key) || value.botId !== botId || !isText(value.title))
    return null;
  if (!isTime(value.updatedAt)) return null;
  return savedTask({
    ...(value as unknown as Task),
    isMain: value.isMain === true,
    pinned: value.pinned === true,
  });
}

const readPerson = ({ name, owner, you, unknown }: Json): PersonShown => ({
  ...(isText(name) ? { name } : {}),
  ...(owner === true ? { owner } : {}),
  ...(you === true ? { you } : {}),
  ...(unknown === true ? { unknown } : {}),
});

function readItem(value: unknown): SavedItem | null {
  if (!isObject(value) || !isText(value.id) || !isTime(value.timestamp)) return null;
  if (value.role !== "user" && value.role !== "assistant") return null;
  if (!Array.isArray(value.blocks) || value.blocks.length === 0) return null;
  const blocks: SavedBlock[] = [];
  for (const block of value.blocks) {
    if (!isObject(block) || block.kind !== "text" || !isText(block.text)) return null;
    blocks.push(
      block.clipped === true
        ? { kind: "text", text: block.text, clipped: true }
        : { kind: "text", text: block.text },
    );
  }
  const cut = value.cut;
  if (
    cut !== undefined &&
    !(
      Array.isArray(cut) &&
      cut.every((path) => isText(path) && /^blocks\[(\d+)\]\.text$/.test(path))
    )
  )
    return null;
  const via = CHAT_SERVICES.find((each) => each === value.via);
  return {
    id: value.id,
    role: value.role,
    timestamp: value.timestamp,
    blocks,
    ...(cut === undefined ? {} : { cut: [...(cut as string[])] }),
    ...(isObject(value.from) ? { from: readPerson(value.from) } : {}),
    ...(via === undefined ? {} : { via }),
  };
}

/** `place` on a kept message: its own, else the nearest kept one at or above it, else below. */
function keptPlace(
  place: ReadingPlace | null,
  items: readonly TranscriptItem[],
  visible: readonly SavedItem[],
): ReadingPlace | null {
  if (place === null) return null;
  const ids = new Set(visible.map((item) => item.id));
  if (ids.has(place.item)) return place;
  const at = items.findIndex((item) => item.id === place.item);
  if (at < 0) return place;
  const above = items.slice(0, at).findLast((item) => ids.has(item.id));
  const below = items.slice(at + 1).find((item) => ids.has(item.id));
  const near = above ?? below;
  return near === undefined ? null : { item: near.id, offset: 0 };
}

/** A reader's place as a record keeps it; null at the end, or when it isn't one. */
const readPlace = (value: unknown): ReadingPlace | null =>
  isObject(value) &&
  isText(value.item) &&
  typeof value.offset === "number" &&
  Number.isFinite(value.offset)
    ? { item: value.item, offset: value.offset }
    : null;

/** Every one of `values` read, or null when any is not. */
function all<T>(values: unknown, read: (value: unknown) => T | null): T[] | null {
  if (!Array.isArray(values)) return null;
  const read$ = values.map(read);
  return read$.every((value) => value !== null) ? (read$ as T[]) : null;
}

export type SavedViewsOptions = {
  writeMs?: number;
  totalBytes?: number;
  now?: () => number;
};

/**
 * The saved views, sealed by `box` in a folder of their own in the app's data folder, a folder per
 * pairing and a file per record. Without secure storage nothing is written or read.
 */
export function savedViews(
  dir: string,
  box: SecretBox | null,
  options: SavedViewsOptions = {},
): SavedViews {
  const writeMs = options.writeMs ?? SAVED_WRITE_MS;
  const totalBytes = options.totalBytes ?? SAVED_TOTAL_BYTES;
  const now = options.now ?? Date.now;
  /** The profile a record belongs to: this data folder, so one copied into another is refused. */
  const profile = hash(resolve(dir));
  const sealed = async () => box !== null && (await box.available().catch(() => false));
  const mark = join(dir, FOLDER_VERSION);
  /** Whether the folder says this version: written once, before the first record in it. */
  let marked = false;
  /** Everything of another version goes before anything is read or written. */
  const emptied = (async () => {
    marked = (await readFile(mark, "utf8").catch(() => "")) === String(SAVED_VERSION);
    if (marked) return;
    for (const name of await readdir(dir).catch(() => [] as string[]))
      await rm(join(dir, name), { recursive: true, force: true });
  })().catch(() => {});
  /** Writes, removals and eviction, one at a time in the order asked. */
  let chain: Promise<void> = emptied;
  /** The job's own outcome; the queue goes on after a failure. */
  const queue = (job: () => Promise<void>) => {
    const done = chain.then(job);
    chain = done.catch(() => {});
    return done;
  };
  /** Each pairing's state to keep next, a write for it pending; and its count of removals. */
  const pending = new Map<
    string,
    {
      state: ClawtrateState;
      selected: string | null;
      places: ReadonlyMap<string, ReadingPlace | null>;
      opened: string | null;
      removed: number;
    }
  >();
  const removals = new Map<string, number>();
  const gone = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** What was last written to each file, and when a sidebar was; and where each chat's record began. */
  const written = new Map<string, string>();
  const sidebarAt = new Map<string, number>();
  const from = new Map<string, string>();
  /** The `wordsRemoved` each pairing's engine had said as its records were written; null for none. */
  const heard = new Map<string, number | null>();
  /** The size of each file kept, of every pairing; null until they were counted (`look`). */
  let sizes: Map<string, number> | null = null;
  let sinceLook = 0;
  /** A pairing's folder is gone, and its files with it. */
  const uncount = (folder: string) => {
    for (const path of [...(sizes?.keys() ?? [])]) if (path.startsWith(folder)) sizes!.delete(path);
  };

  const seal = async (path: string, record: Json) => {
    const next = `${path}.next`;
    const bytes = await box!.encrypt(JSON.stringify(record));
    // Counted from here on: a write that fails can leave it.
    sizes?.set(next, bytes.length);
    await writeFile(next, bytes, { mode: 0o600 });
    await rename(next, path);
    sizes?.delete(next);
    sizes?.set(path, bytes.length);
  };
  /** A record's fields, when it is this version's, this profile's and this pairing's; else null. */
  const unseal = async (
    path: string,
    id: string,
    kind: string,
  ): Promise<Json | null | "missing"> => {
    let bytes: Buffer;
    try {
      bytes = await readFile(path);
    } catch {
      return "missing";
    }
    try {
      const record: unknown = JSON.parse(await box!.decrypt(bytes));
      return isObject(record) &&
        record.v === SAVED_VERSION &&
        record.kind === kind &&
        record.profile === profile &&
        record.pairing === id &&
        isText(record.engine) &&
        record.engine !== "" &&
        typeof record.at === "number"
        ? record
        : null;
    } catch {
      return null;
    }
  };

  const write = async (
    id: string,
    state: ClawtrateState,
    selected: string | null,
    places: ReadonlyMap<string, ReadingPlace | null>,
    opened: string | null,
    removed: number,
  ) => {
    const stale = () => gone.has(id) || (removals.get(id) ?? 0) !== removed;
    if (stale() || !(await sealed())) return;
    const { connection } = state;
    const engine = connection.gatewayId!;
    const folder = join(dir, id);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    // Failed, no record is written: the next start would empty the folder. The next write tries again.
    if (!marked) {
      await writeFile(mark, String(SAVED_VERSION), { mode: 0o600 });
      marked = true;
    }
    // Its engine says another `wordsRemoved` since: the chats kept go, but for those open here, which
    // are written as they are now. Once, and never for an update alone.
    const { wordsRemoved } = connection;
    if (wordsRemoved !== undefined && !heard.has(id)) {
      const kept = await unseal(join(folder, SIDEBAR), id, SIDEBAR);
      const said = isObject(kept) ? kept.wordsRemoved : undefined;
      heard.set(id, typeof said === "number" ? said : null);
    }
    const since = wordsRemoved !== undefined && heard.get(id) !== wordsRemoved;
    const current = new Set<string>([SIDEBAR]);
    const base = { v: SAVED_VERSION, profile, pairing: id, engine, at: now() };
    const listed = new Set(
      Object.values(state.tasksByBot).flatMap((tasks) => tasks.map((task) => task.key)),
    );
    // A chat of a task still listed stays, opened now or before; one no longer listed goes.
    const files = new Set<string>([SIDEBAR, ...[...listed].map(taskFile)]);
    // The chats of the tasks open here, as far as they were read.
    for (const [key, transcript] of Object.entries(state.transcripts)) {
      if (!listed.has(key) || transcript.status !== "ready") continue;
      const visible = visibleItems(transcript);
      // Where the reader is: a place older than where the chat's record begins is kept with it,
      // while that stays within the guard.
      // A place on a message that isn't kept (a tool's, the bot's thinking, a line) is the nearest
      // kept message at or above it.
      const place = keptPlace(places.get(key) ?? null, transcript.items, visible);
      const begun = from.get(`${id}\n${key}`);
      const at = (item: string | undefined) => visible.findIndex((each) => each.id === item);
      const placeAt = place === null ? -1 : at(place.item);
      const start =
        placeAt >= 0 && (begun === undefined || placeAt < at(begun)) ? place!.item : begun;
      const items = chatItems(visible, start);
      if (items.length === 0 || stale()) continue;
      const name = taskFile(key);
      const content = JSON.stringify({ engine, items, place });
      const path = join(folder, name);
      current.add(name);
      if (written.get(path) === content) {
        // Opened again as it was: the last chat to go when room is needed.
        if (key === opened) await utimes(path, new Date(now()), new Date(now())).catch(() => {});
        continue;
      }
      await seal(path, { ...base, kind: "chat", task: key, items, place });
      // Where the record begins, once it does.
      from.set(`${id}\n${key}`, items[0]!.id);
      written.set(path, content);
    }
    // The sidebar, its tasks bounded, then each bot's fewer while it would pass the guard.
    // The task open last, and its bot, are kept within the bounds: in place of the last row.
    let perBot = SAVED_TASKS_PER_BOT;
    const open = Object.values(state.tasksByBot)
      .flat()
      .find((task) => task.key === selected);
    const kept = state.bots.slice(0, SAVED_BOTS);
    const openBot = open && state.bots.find((bot) => bot.id === open.botId);
    if (openBot && !kept.includes(openBot)) kept[kept.length - 1] = openBot;
    const bots = kept.map(savedBot);
    const tasksOf = (count: number) =>
      Object.fromEntries(
        bots.map((bot) => {
          const rows = (state.tasksByBot[bot.id] ?? []).slice(0, count);
          if (open?.botId === bot.id && !rows.includes(open)) rows[rows.length - 1] = open;
          return [bot.id, rows.map(savedTask)];
        }),
      );
    let tasksByBot = tasksOf(perBot);
    const sidebar = () => ({
      ...{ engine, url: connection.gatewayUrl, bots, tasksByBot, selected },
      ...(state.cantMakeBots && { cantMakeBots: true }),
      ...(wordsRemoved !== undefined && { wordsRemoved }),
    });
    while (JSON.stringify(sidebar()).length > SAVED_TASK_GUARD && perBot > 1)
      tasksByBot = tasksOf((perBot = Math.floor(perBot / 2)));
    // Before the sidebar says what was heard: ended in between, the next write takes them.
    // A task no longer listed there was deleted there: its chat goes.
    for (const name of await readdir(folder).catch(() => [] as string[])) {
      if (since ? current.has(name) : files.has(name)) continue;
      await rm(join(folder, name), { force: true });
      sizes?.delete(join(folder, name));
      // Gone, so written afresh if it is listed and opened again.
      written.delete(join(folder, name));
      for (const key of [...from.keys()])
        if (key.startsWith(`${id}\n`) && taskFile(key.slice(id.length + 1)) === name)
          from.delete(key);
    }
    const path = join(folder, SIDEBAR);
    const content = JSON.stringify(sidebar());
    if (
      !stale() &&
      (written.get(path) !== content || now() - (sidebarAt.get(path) ?? 0) >= SIDEBAR_AGAIN_MS)
    ) {
      // Kept by a build that keeps drafts per engine: never proof of whose an older build's draft
      // was (`withSaved`).
      await seal(path, { ...base, kind: SIDEBAR, ...sidebar(), drafts: PER_ENGINE });
      written.set(path, content);
      sidebarAt.set(path, now());
    }
    if (wordsRemoved !== undefined) heard.set(id, wordsRemoved);
    // Something removed it meanwhile: nothing written stays.
    if (stale()) {
      await rm(folder, { recursive: true, force: true });
      uncount(folder);
    }
  };

  /** Looks at every file kept, and counts them. */
  const look = async () => {
    const entries: { path: string; folder: string; size: number; at: number; sidebar: boolean }[] =
      [];
    for (const id of await readdir(dir).catch(() => [] as string[])) {
      const folder = join(dir, id);
      for (const name of await readdir(folder).catch(() => [] as string[])) {
        const path = join(folder, name);
        const facts = await stat(path).catch(() => null);
        if (facts?.isFile())
          entries.push({
            path,
            folder,
            size: facts.size,
            at: facts.mtimeMs,
            sidebar: name === SIDEBAR,
          });
      }
    }
    sizes = new Map(entries.map(({ path, size }) => [path, size]));
    sinceLook = 0;
    return entries;
  };

  /**
   * Past the total, the chats used least recently go first, then the oldest sidebars. The disk is
   * looked at only then: within it, the sizes counted so far say so.
   */
  const evict = async () => {
    const counted = [...(sizes?.values() ?? [])].reduce((sum, size) => sum + size, 0);
    if (counted <= totalBytes) return;
    const entries = await look();
    let total = entries.reduce((sum, entry) => sum + entry.size, 0);
    entries.sort((a, b) => Number(a.sidebar) - Number(b.sidebar) || a.at - b.at);
    for (const entry of entries) {
      if (total <= totalBytes) break;
      if (entry.sidebar) {
        await rm(entry.folder, { recursive: true, force: true });
        uncount(entry.folder);
      } else await rm(entry.path, { force: true });
      sizes?.delete(entry.path);
      written.delete(entry.path);
      total -= entry.size;
    }
  };

  /** A write waits its turn. It takes what is newest by then, so another never waits behind it. */
  let waits = false;
  const writePending = () => {
    timer = undefined;
    if (waits) return;
    waits = true;
    void queue(async () => {
      waits = false;
      const batch = [...pending.entries()];
      pending.clear();
      if (sizes === null || ++sinceLook >= SAVED_LOOK_AGAIN) await look();
      for (const [id, { state, selected, places, opened, removed }] of batch)
        await write(id, state, selected, places, opened, removed).catch(() => {});
      await evict().catch(() => {});
    }).catch(() => {});
  };

  const remove = (pairing: Pairing, final: boolean) => {
    const id = pairingId(pairing);
    if (final) gone.add(id);
    removals.set(id, (removals.get(id) ?? 0) + 1);
    pending.delete(id);
    for (const path of [...written.keys()])
      if (path.startsWith(join(dir, id))) written.delete(path);
    for (const key of [...from.keys()]) if (key.startsWith(`${id}\n`)) from.delete(key);
    return queue(async () => {
      // Here, after a write under way: it notes it again at its end.
      heard.delete(id);
      await rm(join(dir, id), { recursive: true, force: true });
      uncount(join(dir, id));
    });
  };

  return {
    async load(pairing, only) {
      await emptied;
      if (!(await sealed())) return null;
      const id = pairingId(pairing);
      if (gone.has(id)) return null;
      const folder = join(dir, id);
      const kept = await unseal(join(folder, SIDEBAR), id, SIDEBAR);
      if (kept === "missing") return null;
      const bots = kept && all(kept.bots, readBot);
      const tasks = kept && isObject(kept.tasksByBot) ? kept.tasksByBot : null;
      const tasksByBot: Record<string, Task[]> = {};
      let rows = true;
      for (const bot of bots ?? []) {
        const listed = all(tasks?.[bot.id] ?? [], (value) => readTask(value, bot.id));
        if (listed === null) rows = false;
        else tasksByBot[bot.id] = listed;
      }
      const selected = kept?.selected;
      if (
        kept === null ||
        bots === null ||
        tasks === null ||
        !rows ||
        !(selected === null || isText(selected)) ||
        !(kept.url === null || isText(kept.url))
      ) {
        // Damaged, another profile's or pairing's, or another version's: never shown, and gone.
        await remove(pairing, false).catch(() => {});
        return null;
      }
      const engineId = kept.engine as string;
      let chat: Transcript | null = null;
      let place: ReadingPlace | null = null;
      if (selected !== null && only !== "sidebar") {
        const path = join(folder, taskFile(selected));
        const record = await unseal(path, id, "chat");
        const items =
          record !== null &&
          record !== "missing" &&
          record.engine === engineId &&
          record.task === selected
            ? all(record.items, readItem)
            : null;
        if (items !== null && items.length > 0) {
          chat = savedTranscript(selected, items);
          // A place whose message the window no longer holds opens at the window's start.
          const kept = isObject(record) ? readPlace(record.place) : null;
          place =
            kept === null || items.some((item) => item.id === kept.item)
              ? kept
              : { item: items[0]!.id, offset: 0 };
          // Opened: the last chat to go when room is needed.
          const at = new Date(now());
          await utimes(path, at, at).catch(() => {});
        } else if (record !== "missing") {
          await rm(path, { force: true });
          sizes?.delete(path);
        }
      }
      return {
        at: kept.at as number,
        engineId,
        url: (kept.url as string | null) ?? null,
        ...(kept.drafts === PER_ENGINE ? { draftsPerEngine: true as const } : {}),
        bots,
        ...(kept.cantMakeBots === true && { cantMakeBots: true as const }),
        tasksByBot,
        selected,
        chat,
        place,
      };
    },
    keep(pairing, state, selected, places = new Map(), opened = null) {
      const id = pairingId(pairing);
      const { status, gatewayId } = state.connection;
      if (gone.has(id) || status !== "connected" || !gatewayId || !state.discovery.botsRead) return;
      // A chat opened again is touched with the next write, whatever comes before it.
      const before = pending.get(id)?.opened ?? null;
      pending.set(id, {
        state,
        selected,
        places,
        opened: opened ?? before,
        removed: removals.get(id) ?? 0,
      });
      timer ??= setTimeout(writePending, writeMs);
    },
    clear: (pairing) => remove(pairing, false),
    forget: (pairing) => remove(pairing, true),
    async flush() {
      if (timer !== undefined) {
        clearTimeout(timer);
        writePending();
      }
      await chain;
    },
  };
}

// Chats an older OpenClaw kept as files, before its Doctor moved them into the bot's database:
// `agents/<id>/sessions/sessions.json`, an object of chat key to entry, and one JSON-lines
// transcript a chat beside it, named by the entry's `sessionFile` or `<sessionId>.jsonl`. A
// transcript starts with a `{type:"session"}` header; each line after is an event in the
// envelope the database keeps. Paths and names follow OpenClaw's src/config/sessions/paths.ts,
// legacy-store-inspection.ts and transcript-file-names.ts (MIT, commit 82cdef4); unlike
// OpenClaw, only plain files directly in the bot's own folder are read, by a name OpenClaw allows.
import { hash } from "node:crypto";
import { closeSync, createReadStream, fstatSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  Newest,
  activePath,
  messages,
  newBudget,
  parseEvent,
  reportOver,
  shownPath,
  type DatabaseIds,
} from "./chats.ts";
import { WHY, entriesOrNone, entryId, findInside, isDir } from "./files.ts";
import { record, text, time, toMessage, type SaidMessage } from "./message.ts";
import { isSafeSessionId, storeKey } from "./session-key.ts";
import { Forward, Refused, failedRead, lines, openInside, readStart, whyOf } from "./streams.ts";
import { treeRecordOf, type TreeRecord } from "./transcript-tree.ts";
import type { OpenClawChat, Skipped } from "./types.ts";
import { withWriters } from "./writers.ts";

const MAX_INDEX_BYTES = 64 * 1024 * 1024;
/** Where a transcript's header must be. */
const HEADER_BYTES = 64 * 1024;
/** OpenClaw's CURRENT_SESSION_VERSION: a transcript header the reader knows. */
const KNOWN_VERSION = 4;
const PAGE = 200;
const CHECKPOINT = /\.checkpoint\.[0-9a-f-]{36}\.jsonl$/i;

type Owner = { home: string; agent: string };

/** A file OpenClaw counts as a chat's transcript. */
const isTranscript = (name: string) =>
  name.endsWith(".jsonl") && !name.endsWith(".trajectory.jsonl") && !CHECKPOINT.test(name);

/** A transcript file name the reader opens: one OpenClaw could have written for a session id. */
const isSafeName = (name: string) =>
  isTranscript(name) && isSafeSessionId(name.slice(0, -".jsonl".length));

/**
 * The file chats of bot `owner.agent`. A chat whose key or id is among the database's (`ids`)
 * is already there: it is reported, not read twice.
 */
export function readFileChats(
  root: string,
  owner: Owner,
  ids: DatabaseIds,
  skipped: Skipped[],
): OpenClawChat[] {
  const dir = `agents/${owner.agent}/sessions`;
  const folder = findInside(root, dir);
  if (!isDir(folder)) {
    const why = "why" in folder ? folder.why : WHY.notFile;
    if (why !== WHY.missing)
      skipped.push({
        what: "chats",
        where: join(root, dir),
        why,
        left: "unreadableStores",
        count: 1,
      });
    return [];
  }
  const chats: OpenClawChat[] = [];
  const listed = new Set<string>();
  const indexPath = join(folder.path, "sessions.json");
  const index = readIndex(root, `${dir}/sessions.json`);
  if ("why" in index) {
    if (index.why !== WHY.missing)
      skipped.push({
        what: "chats",
        where: indexPath,
        why: index.why,
        left: "unreadableStores",
        count: 1,
      });
  } else {
    // One chat a key, as OpenClaw stores it, and one a transcript file.
    const keys = new Set<string>();
    const files = new Set<string>();
    for (const [key, value] of Object.entries(index.entries)) {
      const entry = record(value);
      const where = `${indexPath} (${key})`;
      const unreadable = (why: string) =>
        skipped.push({ what: "chat", where, why, left: "unreadableChats", count: 1 });
      const id = typeof entry.sessionId === "string" ? entry.sessionId : "";
      if (!isSafeSessionId(id)) {
        unreadable(WHY.badName);
        continue;
      }
      const file = typeof entry.sessionFile === "string" ? entry.sessionFile.trim() : "";
      const names = [
        ...(file && isSafeName(basename(file)) ? [basename(file)] : []),
        `${id}.jsonl`,
      ];
      for (const name of names) listed.add(name);
      const canonical = storeKey(owner.agent, key);
      // A `sqlite:` marker: Doctor has moved this chat into the database.
      if (file.startsWith("sqlite:") || ids.keys.has(canonical) || ids.windows.has(id)) {
        skipped.push({ what: "chat", where, why: WHY.inDatabase });
        continue;
      }
      const found = names
        .map((name) => ({ name, found: findInside(root, `${dir}/${name}`) }))
        .find((each) => !("why" in each.found && each.found.why === WHY.missing));
      if (!found) {
        unreadable(WHY.missing);
        continue;
      }
      if (keys.has(canonical) || files.has(found.name)) {
        skipped.push({ what: "chat", where, why: "a second entry for this chat" });
        continue;
      }
      keys.add(canonical);
      files.add(found.name);
      const rel = `${dir}/${found.name}`;
      const header = checkHeader(root, rel, folder.path);
      if (header) {
        unreadable(header);
        continue;
      }
      const title = text(entry.label) ?? text(entry.displayName) ?? text(entry.subject);
      const startedAt = time(entry.sessionStartedAt) ?? time(entry.createdAt);
      const updatedAt = time(entry.updatedAt);
      const reading = {
        rel,
        where: join(folder.path, found.name),
        root,
        owner,
        id,
        at: startedAt ?? 0,
      };
      const chat: OpenClawChat = {
        source: { ...owner, session: key },
        from: "file",
        key,
        ...(title === undefined ? {} : { title }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
        messages: () =>
          withWriters(key, entry.chatType, readFileMessages({ ...reading, skipped: chat.skipped })),
        skipped: [],
      };
      chats.push(chat);
    }
  }
  for (const entry of entriesOrNone(folder.path)) {
    if (entry.isFile() && isTranscript(entry.name) && !listed.has(entry.name))
      skipped.push({
        what: "chat file",
        where: join(folder.path, entry.name),
        why: "not in the chat list",
      });
  }
  return chats;
}

/**
 * Why the transcript at `rel` can't be read: not a plain file directly in `folder`, or a header
 * a newer OpenClaw wrote. Undefined when it can.
 */
function checkHeader(root: string, rel: string, folder: string): string | undefined {
  const opened = openInside(root, rel);
  if ("why" in opened) return opened.why;
  try {
    if (dirname(opened.path) !== folder) return WHY.outside;
    const start = readStart(opened.fd, HEADER_BYTES).toString("utf8");
    const first = start.split("\n").find((line) => line.trim());
    const decoded = first === undefined ? undefined : parseEvent(first);
    const header = decoded && "event" in decoded ? decoded.event : undefined;
    const version = header?.type === "session" ? header.version : undefined;
    return typeof version === "number" && version > KNOWN_VERSION ? WHY.newer : undefined;
  } catch {
    return WHY.unreadable;
  } finally {
    closeSync(opened.fd);
  }
}

function readIndex(
  root: string,
  rel: string,
): { entries: Record<string, unknown> } | { why: string } {
  const opened = openInside(root, rel);
  if ("why" in opened) return opened;
  try {
    if (opened.size > MAX_INDEX_BYTES) return { why: WHY.tooLarge };
    const decoded = parseEvent(readStart(opened.fd, opened.size).toString("utf8"));
    return "event" in decoded ? { entries: decoded.event } : decoded;
  } catch {
    return { why: WHY.unreadable };
  } finally {
    closeSync(opened.fd);
  }
}

type Reading = {
  root: string;
  rel: string;
  where: string;
  owner: Owner;
  id: string;
  at: number;
  skipped: Skipped[];
};

type ReadEnd = { id: string; bytes: number };

/** New replies can replace one another or point back to a branch in the original file. */
async function addedSince(reading: Reading, end: ReadEnd, steps: { record: TreeRecord }[]) {
  const { root, rel, where, skipped } = reading;
  const found = findInside(root, rel);
  if (!("stat" in found) || found.stat.size <= end.bytes) return;
  const opened = openInside(root, rel);
  if ("why" in opened) throw new Refused(opened.why);
  let stream: ReturnType<typeof createReadStream> | undefined;
  try {
    if (opened.size <= end.bytes || entryId(fstatSync(opened.fd, { bigint: true })) !== end.id)
      return;
    stream = createReadStream("", { fd: opened.fd, start: end.bytes, end: opened.size - 1 });
    const current = new Newest<{ record: TreeRecord; added?: boolean }>(newBudget());
    for (const step of steps) current.push(step);
    for await (const [, json] of lines(stream)) {
      const decoded = parseEvent(json);
      const event = "event" in decoded ? decoded.event : undefined;
      current.push({
        record: event ? treeRecordOf(event) : {},
        added: !!event && toMessage(event, reading.owner, reading.at) !== undefined,
      });
    }
    const latest = current.close();
    const path = activePath(latest.map((step) => step.record));
    const count = path.filter((index) => latest[index]?.added).length;
    if (count > 0)
      skipped.push({
        what: messages(count),
        where,
        why: WHY.writtenWhileRead,
        left: "messagesNotReadYet",
        count,
      });
  } finally {
    if (stream) stream.destroy();
    else closeSync(opened.fd);
  }
}

/** The transcript's nonblank lines with their original line numbers. */
async function* events(root: string, rel: string, end?: ReadEnd): AsyncGenerator<[number, string]> {
  const opened = openInside(root, rel);
  if ("why" in opened) throw new Refused(opened.why);
  const source = createReadStream("", { fd: opened.fd, start: 0 });
  try {
    if (end) end.id = entryId(fstatSync(opened.fd, { bigint: true }));
    yield* lines(source);
    if (end) end.bytes = source.bytesRead;
  } finally {
    source.destroy();
  }
}

/**
 * The chat as OpenClaw shows it: one pass for navigation, keeping the newest events the budget
 * allows, then the lines on the path, a page at a time. A file that can't be read (a line over the
 * limit, a link, a second name) would fail the same way on every read: it is counted under
 * `unreadableChats` and the chat ends with what was read (`failedRead`).
 */
async function* readFileMessages(reading: Reading): AsyncGenerator<SaidMessage> {
  const { root, rel, where, skipped } = reading;
  const fail = (error: unknown) => failedRead(skipped, where, whyOf(error));
  const end = { id: "", bytes: 0 };
  const budget = newBudget();
  const kept = new Newest<{
    line: number;
    record: TreeRecord;
    digest: string | undefined;
    unreadable?: string;
  }>(budget);
  try {
    for await (const [line, json] of events(root, rel, end)) {
      const decoded = parseEvent(json);
      const event = "event" in decoded ? decoded.event : undefined;
      kept.push({
        line,
        ...("why" in decoded && { unreadable: decoded.why }),
        record: event ? treeRecordOf(event) : {},
        digest: event?.type === "message" ? hash("sha256", json) : undefined,
      });
    }
  } catch (error) {
    fail(error);
    return;
  }
  const steps = kept.close();
  // Older entries outside the budget are already counted under eventsOverLimit.
  for (const { line, unreadable } of steps)
    if (unreadable !== undefined)
      skipped.push({
        what: "message",
        where: `${where} #${line}`,
        why: unreadable,
        left: "unreadableEvents",
      });
  const isMessage = steps.map((step) => step.digest !== undefined);
  const selected = shownPath(
    steps.map((step) => step.record),
    isMessage,
    skipped,
    where,
  ).filter((index) => isMessage[index]);
  const reader = new Forward(() => events(root, rel));
  try {
    for (let start = 0; start < selected.length; start += PAGE) {
      const page = selected.slice(start, start + PAGE).map((index) => steps[index]!);
      const found = await reader.take(page.map((step) => step.line));
      for (const [offset, { line, digest }] of page.entries()) {
        const json = found.get(line);
        // A rewrite can put a discarded reply on a line the first pass chose. Leave the
        // rest for the next import too, so later messages never land ahead of this one.
        if (json === undefined || hash("sha256", json) !== digest) {
          const count = selected.length - start - offset;
          skipped.push({
            what: messages(count),
            where,
            why: WHY.changed,
            interrupted: true,
            left: "messagesNotReadYet",
            count,
          });
          // The old byte offset may now be inside the rewritten chat, not the start of an append.
          return;
        }
        const decoded = parseEvent(json);
        const message =
          "event" in decoded &&
          toMessage(
            decoded.event,
            { ...reading.owner, session: reading.id, seq: line },
            reading.at,
          );
        if (message) yield message;
      }
    }
    await addedSince(reading, end, steps);
  } catch (error) {
    fail(error);
  } finally {
    await reader.close();
    reportOver(budget, skipped, where);
  }
}

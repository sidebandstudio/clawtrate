// Chats an older OpenClaw kept as files, before its Doctor moved them into the bot's database:
// `agents/<id>/sessions/sessions.json`, an object of chat key to entry, and one JSON-lines
// transcript a chat beside it, named by the entry's `sessionFile` or `<sessionId>.jsonl`. A
// transcript starts with a `{type:"session"}` header; each line after is an event in the
// envelope the database keeps. Paths and names follow OpenClaw's src/config/sessions/paths.ts,
// legacy-store-inspection.ts and transcript-file-names.ts (MIT, commit 82cdef4); unlike
// OpenClaw, only files directly in the bot's own folder are read.
import { createReadStream } from "node:fs";
import { basename, join } from "node:path";
import { Refused } from "./cold-archive.ts";
import { shownPath } from "./chats.ts";
import { WHY, entries, findInside, isDir, isFile, readText } from "./files.ts";
import { record, text, time, toMessage } from "./message.ts";
import { Forward, lines, openInside } from "./streams.ts";
import { treeRecordOf, type TreeRecord } from "./transcript-tree.ts";
import type { OpenClawChat, OpenClawMessage, Skipped } from "./types.ts";

const MAX_INDEX_BYTES = 64 * 1024 * 1024;
const PAGE = 200;
const CHECKPOINT = /\.checkpoint\.[0-9a-f-]{36}\.jsonl$/i;

type Owner = { home: string; agent: string };

/** A file OpenClaw counts as a chat's transcript. */
const isTranscript = (name: string) =>
  name.endsWith(".jsonl") && !name.endsWith(".trajectory.jsonl") && !CHECKPOINT.test(name);

/**
 * The file chats of bot `owner.agent`. A chat whose key or id is in `ids` (the database's chat
 * keys and window ids) is already in the database: it is reported, not read twice.
 */
export function readFileChats(
  root: string,
  owner: Owner,
  ids: Set<string>,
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
    for (const [key, value] of Object.entries(index.entries)) {
      const entry = record(value);
      const where = `${indexPath} (${key})`;
      const id = text(entry.sessionId);
      const file = typeof entry.sessionFile === "string" ? entry.sessionFile.trim() : "";
      // A `sqlite:` marker: Doctor has moved this chat into the database.
      if (file.startsWith("sqlite:") || ids.has(key) || (id !== undefined && ids.has(id))) {
        skipped.push({ what: "chat", where, why: WHY.inDatabase });
        continue;
      }
      const names = [
        ...(file && isTranscript(basename(file)) ? [basename(file)] : []),
        ...(id === undefined ? [] : [`${id}.jsonl`]),
      ];
      for (const name of names) listed.add(name);
      const found = names
        .map((name) => ({ name, found: findInside(root, `${dir}/${name}`) }))
        .find((each) => !("why" in each.found && each.found.why === WHY.missing));
      if (!found || !isFile(found.found)) {
        const why = !found ? WHY.missing : "why" in found.found ? found.found.why : WHY.notFile;
        skipped.push({ what: "chat", where, why, left: "unreadableChats", count: 1 });
        continue;
      }
      const title = text(entry.label) ?? text(entry.displayName) ?? text(entry.subject);
      const startedAt = time(entry.sessionStartedAt) ?? time(entry.createdAt);
      const updatedAt = time(entry.updatedAt);
      const reading = {
        rel: `${dir}/${found.name}`,
        where: found.found.path,
        root,
        owner,
        key,
        at: startedAt ?? 0,
      };
      const chat: OpenClawChat = {
        source: { ...owner, session: key },
        from: "file",
        key,
        ...(title === undefined ? {} : { title }),
        ...(startedAt === undefined ? {} : { startedAt }),
        ...(updatedAt === undefined ? {} : { updatedAt }),
        messages: () => readFileMessages({ ...reading, skipped: chat.skipped }),
        skipped: [],
      };
      chats.push(chat);
    }
  }
  for (const entry of entries(folder.path)) {
    if (entry.isFile() && isTranscript(entry.name) && !listed.has(entry.name))
      skipped.push({
        what: "chat file",
        where: join(folder.path, entry.name),
        why: "not in the chat list",
      });
  }
  return chats;
}

function readIndex(
  root: string,
  rel: string,
): { entries: Record<string, unknown> } | { why: string } {
  const found = findInside(root, rel);
  if (!isFile(found)) return { why: "why" in found ? found.why : WHY.notFile };
  const raw = readText(root, rel, MAX_INDEX_BYTES);
  try {
    const parsed: unknown = raw === undefined ? undefined : JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      return { entries: parsed as Record<string, unknown> };
  } catch {
    // Reported below.
  }
  return { why: WHY.unreadable };
}

type Reading = {
  root: string;
  rel: string;
  where: string;
  owner: Owner;
  key: string;
  at: number;
  skipped: Skipped[];
};

/** The transcript's events by line number, as the file is read; an unreadable line is undefined. */
async function* events(
  root: string,
  rel: string,
): AsyncGenerator<[number, Record<string, unknown> | undefined]> {
  const opened = openInside(root, rel);
  if ("why" in opened) throw new Refused(opened.why);
  const source = createReadStream("", { fd: opened.fd, start: 0 });
  try {
    let line = 0;
    for await (const each of lines(source)) {
      line += 1;
      if (!each.trim()) continue;
      try {
        yield [line, record(JSON.parse(each))];
      } catch {
        yield [line, undefined];
      }
    }
  } finally {
    source.destroy();
  }
}

/** The chat as OpenClaw shows it: one pass for navigation, then the lines on the path, a page at a time. */
async function* readFileMessages(reading: Reading): AsyncGenerator<OpenClawMessage> {
  const { root, rel, where, skipped } = reading;
  const fail = (error: unknown) =>
    skipped.push({
      what: "messages",
      where,
      why: error instanceof Refused ? error.why : WHY.unreadable,
    });
  const lineOf: number[] = [];
  const records: TreeRecord[] = [];
  const isMessage: boolean[] = [];
  try {
    for await (const [line, event] of events(root, rel)) {
      if (!event)
        skipped.push({ what: "message", where: `${where} #${line}`, why: WHY.unreadable });
      lineOf.push(line);
      records.push(event ? treeRecordOf(event) : {});
      isMessage.push(event?.type === "message");
    }
  } catch (error) {
    fail(error);
    return;
  }
  const selected = shownPath(records, isMessage, skipped, where);
  const reader = new Forward(() => events(root, rel));
  try {
    for (let start = 0; start < selected.length; start += PAGE) {
      const wanted = selected.slice(start, start + PAGE).map((index) => lineOf[index] as number);
      const found = await reader.take(wanted);
      for (const line of wanted) {
        const event = found.get(line);
        const message =
          event &&
          toMessage(event, { ...reading.owner, session: reading.key, seq: line }, reading.at);
        if (message) yield message;
      }
    }
  } catch (error) {
    fail(error);
  } finally {
    await reader.close();
  }
}

// Chats an older OpenClaw kept as files, before its Doctor moved them into the bot's database:
// `agents/<id>/sessions/sessions.json`, an object of chat key to entry, and one JSON-lines
// transcript a chat beside it, named by the entry's `sessionFile` or `<sessionId>.jsonl`. A
// transcript starts with a `{type:"session"}` header; each line after is an event in the
// envelope the database keeps. Paths and names follow OpenClaw's src/config/sessions/paths.ts,
// legacy-store-inspection.ts and transcript-file-names.ts (MIT, commit 82cdef4); unlike
// OpenClaw, only plain files directly in the bot's own folder are read, by a name OpenClaw allows.
import { closeSync, createReadStream } from "node:fs";
import { basename, dirname, join } from "node:path";
import { Newest, newBudget, parseEvent, reportOver, shownPath, type DatabaseIds } from "./chats.ts";
import { WHY, findInside, isFile, listInside } from "./files.ts";
import { record, text, time, toMessage } from "./message.ts";
import { isSafeSessionId, storeKey } from "./session-key.ts";
import { Forward, Refused, failedRead, lines, openInside, readStart, whyOf } from "./streams.ts";
import { treeRecordOf, type TreeRecord } from "./transcript-tree.ts";
import type { OpenClawChat, OpenClawMessage, RootSeen, Skipped } from "./types.ts";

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
 * The file chats of bot `owner.agent` in the home `root`, seen as `seen`: its folder is listed, and
 * each file opened, now and when a chat's messages are read, only while the home still leads where
 * it was seen (`listInside`, `openInside`). A chat whose key or id is among the database's (`ids`)
 * is already there: it is reported, not read twice.
 */
export function readFileChats(
  root: string,
  seen: RootSeen,
  owner: Owner,
  ids: DatabaseIds,
  skipped: Skipped[],
): OpenClawChat[] {
  const dir = `agents/${owner.agent}/sessions`;
  const folder = join(root, dir);
  const inFolder = listInside(root, seen, dir);
  if (!Array.isArray(inFolder)) {
    const why = "why" in inFolder ? inFolder.why : WHY.notFile;
    if (why !== WHY.missing)
      skipped.push({
        what: "chats",
        where: folder,
        why,
        left: "unreadableStores",
        count: 1,
      });
    return [];
  }
  const chats: OpenClawChat[] = [];
  const listed = new Set<string>();
  const indexPath = join(folder, "sessions.json");
  const index = readIndex(root, seen, `${dir}/sessions.json`);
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
      if (!isFile(found.found)) {
        unreadable("why" in found.found ? found.found.why : WHY.notFile);
        continue;
      }
      const { path, fileId } = found.found;
      const transcript = { ...seen, child: { path, id: fileId } };
      const header = checkHeader(root, transcript, rel, folder);
      if (header) {
        unreadable(header);
        continue;
      }
      const title = text(entry.label) ?? text(entry.displayName) ?? text(entry.subject);
      const startedAt = time(entry.sessionStartedAt) ?? time(entry.createdAt);
      const updatedAt = time(entry.updatedAt);
      const reading = {
        rel,
        where: join(folder, found.name),
        root,
        seen: transcript,
        owner,
        key,
        at: startedAt ?? 0,
      };
      const chat: OpenClawChat = {
        source: { ...owner, session: key },
        sourceFile: transcript.child,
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
  for (const entry of inFolder) {
    if (entry.isFile() && isTranscript(entry.name) && !listed.has(entry.name))
      skipped.push({
        what: "chat file",
        where: join(folder, entry.name),
        why: "not in the chat list",
      });
  }
  return chats;
}

/**
 * Why the transcript at `rel` can't be read: not a plain file directly in `folder`, or a header
 * a newer OpenClaw wrote. Undefined when it can.
 */
function checkHeader(
  root: string,
  seen: RootSeen,
  rel: string,
  folder: string,
): string | undefined {
  const opened = openInside(root, seen, rel);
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
  seen: RootSeen,
  rel: string,
): { entries: Record<string, unknown> } | { why: string } {
  const opened = openInside(root, seen, rel);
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
  seen: RootSeen;
  rel: string;
  where: string;
  owner: Owner;
  key: string;
  at: number;
  skipped: Skipped[];
};

/** The transcript's events by line number, as the file is read; a line that is not an object is a reason. */
async function* events(
  root: string,
  seen: RootSeen,
  rel: string,
): AsyncGenerator<[number, ReturnType<typeof parseEvent>]> {
  const opened = openInside(root, seen, rel);
  if ("why" in opened) throw new Refused(opened.why);
  const source = createReadStream("", { fd: opened.fd, start: 0 });
  try {
    for await (const [line, each] of lines(source)) yield [line, parseEvent(each)];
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
async function* readFileMessages(reading: Reading): AsyncGenerator<OpenClawMessage> {
  const { root, seen, rel, where, skipped } = reading;
  const fail = (error: unknown) => failedRead(skipped, where, whyOf(error));
  const budget = newBudget();
  const kept = new Newest<{ line: number; record: TreeRecord; isMessage: boolean }>(budget);
  try {
    for await (const [line, decoded] of events(root, seen, rel)) {
      if ("why" in decoded)
        skipped.push({ what: "message", where: `${where} #${line}`, why: decoded.why });
      const event = "event" in decoded ? decoded.event : undefined;
      kept.push({
        line,
        record: event ? treeRecordOf(event) : {},
        isMessage: event?.type === "message",
      });
    }
  } catch (error) {
    fail(error);
    return;
  }
  const steps = kept.close();
  const lineOf = steps.map((step) => step.line);
  const isMessage = steps.map((step) => step.isMessage);
  const selected = shownPath(
    steps.map((step) => step.record),
    isMessage,
    skipped,
    where,
  );
  const reader = new Forward(() => events(root, seen, rel));
  try {
    for (let start = 0; start < selected.length; start += PAGE) {
      const wanted = selected.slice(start, start + PAGE).map((index) => lineOf[index] as number);
      const found = await reader.take(wanted);
      for (const line of wanted) {
        const decoded = found.get(line);
        const message =
          decoded &&
          "event" in decoded &&
          toMessage(
            decoded.event,
            { ...reading.owner, session: reading.key, seq: line },
            reading.at,
          );
        if (message) yield message;
      }
    }
  } catch (error) {
    fail(error);
  } finally {
    await reader.close();
  }
  reportOver(budget, skipped, where);
}

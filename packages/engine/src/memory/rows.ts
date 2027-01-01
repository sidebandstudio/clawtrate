// Who saved each item of a memory file and when, beside the hash the file had when the engine last
// looked. No command or event touches them: the files stay the truth, and these follow them.
import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { memoryItems, memoryItemSource } from "./items.ts";
import { hashText } from "../bots/files.ts";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import type { MemorySource } from "../wire/frames.ts";

export interface KeptItem {
  source: MemorySource;
  updatedAt: number;
  /**
   * What names this one item for as long as it lives (#6687): new and random for each item saved,
   * though another read the same before it, and kept through each edit, Forget and Undo. Kept with the
   * source, so it needs no column. Undefined only for one from before ids, until it is looked at.
   */
  entryId?: string;
}

/** The call of `remember` a chat's row is of. */
export interface RememberCall {
  botId: string;
  taskId: string;
  turnId: string;
  /** The call's work item. */
  itemId: string;
}

/** What a call of `remember` saved: the item's lasting id, its file's key and its text's hash then. */
export interface RememberedItem {
  entryId: string;
  file: string;
  words: string;
}
const REMEMBERED = "remembered:";
const rememberedKey = ({ botId, taskId, turnId, itemId }: RememberCall) =>
  `${REMEMBERED}${botId}/${taskId}/${turnId}/${itemId}`;

/** What is left to remove after a confirmed task deletion. */
export type NotesRemoval = { identity: string; hash: string | null } | "archive";
const removalKey = (file: string) => `remove-notes:${file}`;

export interface MemoryRows {
  /**
   * Takes in what `file` holds now. An item it held when last looked at keeps who saved it; a new
   * one is `by`'s. On the first look at a file, or with no `by`, a new item is "earlier", at
   * `fileTime`. A file unchanged since the last look changes nothing. With `entryId`, the new item is
   * the one of that id; any other new item gets one of its own. Once which item one was can't be told,
   * as after a line was reworded in the file itself or while two read the same, the call that saved it
   * is no longer known to be of any.
   */
  seen(
    file: string,
    content: string,
    fileTime: number,
    by?: {
      source: MemorySource;
      at: number;
      entryId?: string | undefined;
      sources?: ReadonlyMap<string, MemorySource> | undefined;
    },
    notesIdentity?: string,
  ): void;
  /** `file`'s item `text`, as last looked at, is `source`'s now, saved at `at`. */
  label(file: string, text: string, source: MemorySource, at: number): void;
  /** Who saved each item of `file` and when, by its text, as last looked at. */
  kept(file: string): Map<string, KeptItem>;
  /**
   * The lasting id of `file`'s item `text` whose source is `source`: of two that read the same, such as
   * two links with one name, each has its own (#6556). Two with one source share an id that is good
   * for this version of the file alone.
   */
  entryIdOf(file: string, text: string, source: string): string | undefined;
  /** The hash of each note's source by lasting id, including links that read the same. */
  entrySources(file: string): Map<string, string>;
  /** Keeps which item the call saved. */
  keepRemembered(call: RememberCall, saved: RememberedItem): void;
  /** Which item the call saved; undefined for one from before ids, or whose item lost its own. */
  remembered(call: RememberCall): RememberedItem | undefined;
  /** Forgets what the calls in a deleted chat saved, or in every chat of a purged bot. */
  forgetRemembered(botId: string, taskId?: string): void;
  /** Gives each item of `file` kept from before ids one of its own. */
  identify(file: string): void;
  /** The key of every file looked at. */
  files(): string[];
  /** A failed removal or the matching deletion event, never just a file with no task. */
  removal(file: string, botId: string, taskId: string): NotesRemoval | undefined;
  /** Keeps the remaining step even after the event expires. */
  keepForRemoval(file: string, botId: string, step: NotesRemoval | undefined): void;
  /** A file written in place of deleted notes no longer belongs to the deleted chat. */
  replacedNotes(file: string): void;
  /** Forgets one file, or a whole bot's files for a key ending in a slash. */
  forget(key: string): void;
}

const EARLIER: MemorySource = { by: "earlier" };

/** The lasting id of each item that shares a row, by the hash of its source. */
type Apart = Record<string, string>;
type Row = KeptItem & { apart?: Apart };

/** Who saved an item, and its lasting id, as `source_json` holds them: null for neither. */
const sourceJson = (source: MemorySource, entryId?: string, apart?: Apart): string | null =>
  source.by === "earlier" && entryId === undefined
    ? null
    : JSON.stringify({ ...source, entryId, apart });

function readSource(json: unknown): Pick<Row, "source" | "entryId" | "apart"> {
  if (json == null) return { source: EARLIER };
  const { entryId, apart, ...source } = JSON.parse(String(json)) as MemorySource &
    Pick<Row, "entryId" | "apart">;
  return {
    source,
    ...(entryId === undefined ? {} : { entryId }),
    ...(apart === undefined ? {} : { apart }),
  };
}

/**
 * The ids of the items in one row whose sources hash to `here`: each keeps the one it had, and the
 * only new one gets `entryId`. None for two with one source, which nothing tells apart.
 */
function apartIn(here: readonly string[], had: Apart = {}, entryId?: string): Apart {
  const once = here.filter((each) => here.indexOf(each) === here.lastIndexOf(each));
  const isNew = once.filter((each) => had[each] === undefined);
  const id = (isNew.length === 1 ? entryId : undefined) ?? randomUUID();
  return Object.fromEntries(
    once.map((each) => [each, had[each] ?? (each === isNew[0] ? id : randomUUID())]),
  );
}

/** The id of the one item in a row, whose source hashes to `own`, after `row` was last kept. */
function idOfOne({ entryId, apart }: Row, own: string): string {
  // Its link changed in place, or it is one of several that shared the row.
  const [only, ...others] = Object.values(apart ?? {});
  const wasOne = apart === undefined || (others.length === 0 && only === entryId);
  return apart?.[own] ?? (wasOne ? entryId : undefined) ?? randomUUID();
}

/** `changed` is told the key of each file that no longer reads as it did when last looked at. */
export function memoryRows(db: DatabaseSync, changed: (file: string) => void): MemoryRows {
  // A bot id can be reused. The sequence of its creation stays put even if the clock moves.
  const botSequence = (botId: string) =>
    db.prepare("SELECT bot_sequence FROM bots WHERE id = ?").get(botId)?.bot_sequence;
  // A plain content hash left by an older build identifies no particular file.
  const lastNotes = (file: string): NotesRemoval => {
    const row = db.prepare("SELECT hash FROM memory_files WHERE file = ?").get(file);
    const [identity, hash] = String(row?.hash).split(":");
    return identity && hash ? { identity, hash } : "archive";
  };
  const items = (file: string): Map<string, Row> => {
    const rows = db
      .prepare("SELECT text, source_json, updated_at FROM memory_items WHERE file = ?")
      .all(file);
    return new Map(
      rows.map((row) => [
        String(row.text),
        { ...readSource(row.source_json), updatedAt: Number(row.updated_at) },
      ]),
    );
  };
  const setSource = (file: string, text: string, json: string | null) =>
    db
      .prepare("UPDATE memory_items SET source_json = ? WHERE file = ? AND text = ?")
      .run(json, file, text);
  /** Gives each item kept from before ids one of its own, and says whether any was. */
  const identify = (file: string): boolean => {
    const before = [...items(file)].filter(([, { entryId }]) => entryId === undefined);
    for (const [text, { source }] of before)
      setSource(file, text, sourceJson(source, randomUUID()));
    return before.length > 0;
  };
  /** These are no longer told apart from others, so no call's row is of one any more. */
  const lose = (entryIds: ReadonlySet<string>) => {
    if (entryIds.size === 0) return;
    const calls = db
      .prepare(`SELECT key, value FROM meta WHERE substr(key, 1, ${REMEMBERED.length}) = ?`)
      .all(REMEMBERED);
    for (const { key, value } of calls)
      if (entryIds.has((JSON.parse(String(value)) as RememberedItem).entryId))
        db.prepare("DELETE FROM meta WHERE key = ?").run(String(key));
  };
  return {
    seen(file, content, fileTime, by, notesIdentity) {
      transaction(db, () => {
        const digest = hashText(content);
        const hash = notesIdentity === undefined ? digest : `${notesIdentity}:${digest}`;
        const last = db.prepare("SELECT hash FROM memory_files WHERE file = ?").get(file);
        // Those from before ids are told apart by their sources once, also in an unchanged file.
        const identified = identify(file);
        const kept = items(file);
        // Notes with a `§` between them were kept as one before it parted them. Each keeps what is
        // known of that one, and an unchanged file is looked at again for them.
        const joined = [...kept].filter(([text]) => /^§$/mu.test(text));
        if (!identified && last?.hash === hash && joined.length === 0) return;
        const texts = new Map<string, string[]>();
        for (const item of memoryItems(content)) {
          const source = hashText(memoryItemSource(content, item));
          texts.set(item.text, [...(texts.get(item.text) ?? []), source]);
        }
        // One that still reads so, as in a fenced block, is one note and stays it.
        const parted = new Map(
          joined
            .filter(([text]) => !texts.has(text))
            .flatMap(([text, row]) =>
              text.split(/^§$/mu).map((part) => [part.trim(), row] as const),
            ),
        );
        if (!identified && last?.hash === hash && parted.size === 0) return;
        if (last !== undefined && (last.hash !== hash || parted.size > 0)) changed(file);
        const added = [...texts.keys()].filter((text) => !kept.has(text));
        // An item whose source is its text needs no more than its id, until another reads the same.
        const oneJson = (
          source: MemorySource,
          id: string,
          text: string,
          own: string,
          had?: Apart,
        ) => sourceJson(source, id, had || own !== hashText(text) ? { [own]: id } : undefined);
        // Whose id nothing can be told by any more, unless it is found below.
        const lost = new Set(by?.entryId === undefined ? [] : [by.entryId]);
        const drop = db.prepare("DELETE FROM memory_items WHERE file = ? AND text = ?");
        let taken = false;
        for (const [text, row] of kept) {
          const { source, entryId, apart } = row;
          const here = texts.get(text);
          if (here === undefined) {
            drop.run(file, text);
            // One of the new items can be this one, reworded in the file itself.
            if (entryId !== undefined && added.length > 0) lost.add(entryId);
          } else if (here.length > 1) {
            // Two share this row, so its id is good for this version of the file alone.
            const ids = apartIn(here, apart, added.length === 0 ? by?.entryId : undefined);
            setSource(file, text, sourceJson(source, randomUUID(), ids));
            if (entryId !== undefined) lost.add(entryId);
          } else {
            const own = here[0]!;
            const id = idOfOne(row, own);
            const json = oneJson(source, id, text, own, apart);
            if (json !== sourceJson(source, entryId, apart)) setSource(file, text, json);
            if (id === by?.entryId) taken = true;
          }
        }
        // The new item is the one named only while it is the only new one, and no other is it.
        const [only, ...others] = added;
        const named =
          !taken && others.length === 0 && only !== undefined && texts.get(only)?.length === 1
            ? by?.entryId
            : undefined;
        for (const found of [named, taken ? by?.entryId : undefined])
          if (found !== undefined) lost.delete(found);
        lose(lost);
        const { source, at } =
          last !== undefined && by !== undefined ? by : { source: EARLIER, at: fileTime };
        const add = db.prepare(
          "INSERT INTO memory_items (file, text, source_json, updated_at) VALUES (?, ?, ?, ?)",
        );
        for (const text of added) {
          const here = texts.get(text)!;
          const id = named ?? randomUUID();
          const was = parted.get(text);
          const from = was?.source ?? source;
          const json =
            here.length > 1
              ? sourceJson(from, id, apartIn(here))
              : oneJson(was?.source ?? by?.sources?.get(text) ?? source, id, text, here[0]!);
          add.run(file, text, json, Math.floor(was?.updatedAt ?? at));
        }
        db.prepare(
          `INSERT INTO memory_files (file, hash) VALUES (?, ?)
           ON CONFLICT (file) DO UPDATE SET hash = excluded.hash`,
        ).run(file, hash);
      });
    },
    label(file, text, source, at) {
      const row = db
        .prepare("SELECT source_json FROM memory_items WHERE file = ? AND text = ?")
        .get(file, text);
      const { entryId, apart } = readSource(row?.source_json);
      db.prepare(
        "UPDATE memory_items SET source_json = ?, updated_at = ? WHERE file = ? AND text = ?",
      ).run(sourceJson(source, entryId, apart), Math.floor(at), file, text);
      changed(file);
    },
    kept: (file) =>
      new Map([...items(file)].map(([text, { apart: _apart, ...kept }]) => [text, kept])),
    entryIdOf(file, text, source) {
      const row = items(file).get(text);
      return row?.apart?.[hashText(source)] ?? row?.entryId;
    },
    entrySources(file) {
      const sources = new Map<string, string>();
      for (const [text, { entryId, apart }] of items(file)) {
        // A plain note has no separate source. A shared row also has a temporary id
        // for copies that even their sources cannot tell apart.
        if (entryId !== undefined) sources.set(entryId, hashText(text));
        for (const [hash, id] of Object.entries(apart ?? {})) sources.set(id, hash);
      }
      return sources;
    },
    identify: (file) => transaction(db, () => identify(file)),
    keepRemembered(call, { entryId, file, words }) {
      writeMeta(db, rememberedKey(call), JSON.stringify({ entryId, file, words }));
    },
    remembered(call) {
      const kept = readMeta(db, rememberedKey(call));
      return kept === undefined ? undefined : (JSON.parse(kept) as RememberedItem);
    },
    forgetRemembered(botId, taskId) {
      const calls = `${REMEMBERED}${botId}/${taskId === undefined ? "" : `${taskId}/`}`;
      db.prepare("DELETE FROM meta WHERE substr(key, 1, length(?1)) = ?1").run(calls);
    },
    files() {
      return db
        .prepare("SELECT file FROM memory_files")
        .all()
        .map((row) => String(row.file));
    },
    removal(file, botId, taskId) {
      const sequence = botSequence(botId);
      if (typeof sequence !== "number") return undefined;
      const step = readMeta(db, removalKey(file));
      if (step !== undefined) {
        const [owner, kind, identity, hash] = step.split(":");
        if (owner !== String(sequence)) return undefined;
        return kind === "notes" && identity && hash !== undefined
          ? { identity, hash: hash || null }
          : "archive";
      }
      // After a stop between the deletion and its notification we need both the event
      // for this bot and the identity recorded while the chat still existed.
      const deleted = db
        .prepare(
          `SELECT 1 FROM events WHERE task_id = ? AND kind = 'task.deleted'
           AND json_extract(payload_json, '$.botId') = ? AND sequence > ?`,
        )
        .get(taskId, botId, sequence);
      return deleted === undefined ? undefined : lastNotes(file);
    },
    keepForRemoval(file, botId, step) {
      transaction(db, () => {
        const sequence = botSequence(botId);
        if (typeof sequence !== "number") return;
        // If the folder itself was inaccessible, only a prior sighting can identify the file.
        const left = step ?? lastNotes(file);
        db.prepare("INSERT OR IGNORE INTO memory_files (file, hash) VALUES (?, ?)").run(
          file,
          hashText(""),
        );
        const pending =
          left === "archive" ? "archive" : `notes:${left.identity}:${left.hash ?? ""}`;
        writeMeta(db, removalKey(file), `${sequence}:${pending}`);
      });
    },
    replacedNotes(file) {
      const [owner, kind] = readMeta(db, removalKey(file))?.split(":") ?? [];
      if (kind === "notes") writeMeta(db, removalKey(file), `${owner}:archive`);
    },
    forget(key) {
      transaction(db, () => {
        const match = (column: string) =>
          key.endsWith("/") ? `substr(${column}, 1, length(?1)) = ?1` : `${column} = ?1`;
        db.prepare(`DELETE FROM meta WHERE ${match("key")}`).run(removalKey(key));
        for (const table of ["memory_items", "memory_files"]) {
          db.prepare(`DELETE FROM ${table} WHERE ${match("file")}`).run(key);
        }
        changed(key);
      });
    },
  };
}

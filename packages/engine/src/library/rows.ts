// The record of the skills bots share (migration `LIBRARY_MIGRATION`): each skill, every version of
// it, which bots it is switched on for, and who did each. A version's files are rows naming the hash
// of their bytes, which `library.ts` keeps in the engine's own `library/` folder before any row
// names them. No command or event touches these tables, and no client is sent them unasked: only
// the `library.*` reads and calls of an app that asks answer from them.
//
// One rule drops old text (`clean`): the files rows of a version that is neither a skill's current
// one nor in any bot's folder go 30 days after it stopped being current, and a deleted skill's
// current one 30 days after it was deleted. When the next change would put the library past 1 GB,
// the same versions go early, the oldest first. The version rows stay, with their name, who and when.
import { randomUUID } from "node:crypto";
import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { localPerson } from "../connections/record.ts";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import { folded } from "../bots/skills.ts";
import { skillHash } from "../bots/skill-files.ts";
import type { From } from "../turns/speaker.ts";
import { libraryLeftKey, libraryOwnKey } from "./forget.ts";

/** How many skills the library holds, deleted ones aside. */
export const LIBRARY_SKILLS_MAX = 200;
/** How many files a shared skill holds; its bytes are held to `SKILL_MAX_BYTES`, as a bot's are. */
export const LIBRARY_SKILL_FILES_MAX = 100;
/** How many bytes the library keeps, each content once, whatever holds it. */
export const LIBRARY_BYTES_MAX = 1024 ** 3;
/** How long the text of a version nothing uses is kept once it stopped being current. */
export const LIBRARY_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** How many of a skill's changes and switches its history answers, the newest. */
export const LIBRARY_HISTORY_MAX = 500;

export const LIBRARY_FULL = `The library holds ${LIBRARY_SKILLS_MAX} skills at most. Delete one to share another.`;
export const LIBRARY_NO_ROOM =
  "The library's 1 GB is full of skills that are in use. Delete a skill to make room.";
export const libraryNameTaken = (name: string): string =>
  `The library already has a skill named ${name}. Choose another name.`;
export const libraryNameBack = (name: string): string =>
  `The library has another skill named ${name} now. Rename or delete that one first.`;
export const LIBRARY_STALE =
  "This skill changed since it was opened. Open it again to see the change.";
export const LIBRARY_TEXT_GONE =
  "This skill's files are no longer kept, so it can't be brought back.";
export const NO_SUCH_SKILL = "No such skill.";
export const SKILL_DELETED = "This skill was deleted.";
export const LIBRARY_NOTHING_TO_UNDO = "There is nothing to undo.";
export const LIBRARY_COPY_GONE =
  "Turn this skill on for that bot and send it a message first, then undo.";
export const LIBRARY_SHARE_CHANGED =
  "This skill changed after it was shared, so Undo would lose that. It was left as it is.";

/** A person's sentence for refusing a change; nothing of it is written. */
export class LibraryRefusal extends Error {}

export type LibraryChange = "made" | "shared" | "edited" | "renamed" | "deleted" | "restored";

/** A version's file: its path in the skill, the hash and size of its bytes, and whether it runs. */
export interface LibraryFile {
  path: string;
  hash: string;
  size: number;
  executable: boolean;
}

/** Who did a change: a person's reference, for now only the original owner's, and their right. */
interface Who {
  person: string | null;
  allowed: string | null;
}

const whoOf = (db: DatabaseSync, from: From | undefined): Who => ({
  person: from?.owner === true ? localPerson(db) : null,
  allowed: from?.allowed ?? null,
});

/** Who did it, as an answer says it: `owner` for the original owner, nothing when unknown. */
const byOf = (db: DatabaseSync, row: Record<string, unknown>) => ({
  ...(row.person_id !== null && row.person_id === localPerson(db) && { owner: true }),
  ...(row.allowed !== null && { allowed: String(row.allowed) }),
});

/** One hash of a version: every file's path, bytes and whether it runs. */
export const versionHash = (files: readonly LibraryFile[]): string =>
  skillHash(files.map((file) => [file.path, `${file.executable ? 1 : 0}:${file.hash}`] as const));

export interface ShareSkill {
  name: string;
  files: LibraryFile[];
  /** The bot whose own skill it was, switched on with the rest. */
  fromBotId?: string;
  /** The bots it is switched on for. */
  botIds: readonly string[];
  /** Those of them whose own skill of that name gives way. */
  gives?: readonly string[];
  from?: From;
  at: number;
}

/** A bot's changed copy, for the version `versionId` of the skill. */
export interface TakeCopy {
  skillId: string;
  versionId: string;
  botId: string;
  name: string;
  files: readonly LibraryFile[];
  main?: LibraryFile;
  from?: From;
  at: number;
}

/**
 * What stands aside in a bot's archive for a shared skill, kept in `meta` for the bot. One rule, for
 * each folder by its own name (`staysAside`): it stands aside only while the shared one is on for the
 * bot under that name. Off, deleted, renamed or undone, it goes back to exactly where it was, and
 * leaves this record only once it has. A changed copy of the shared skill goes back by Undo alone.
 */
export interface OwnMove {
  /**
   * `out`: a person agreed, and the bot's next run moves it. `away`: that run did. `back`: undone
   * by the person. When the skill stays on, only what gave way last goes back.
   */
  move: "out" | "away" | "back";
  /** The shared skill's name as a person last agreed: only a skill of that name gives way. */
  name: string;
  /** The skill was on already then, so Undo leaves it on. */
  wasOn: boolean;
  /** Whether the bot had the shared one under that name before what gave way last did. */
  had?: boolean;
  entries: OwnAside[];
  /** Where each of them stood, those that went back since too, until all have. */
  places: string[];
}
/** One folder that stands aside, written before it moves. */
export interface OwnAside {
  /** Where it was in the bot's folder. */
  at: string;
  /** Its name in `archive/skills`. */
  as: string;
  /** For a changed copy of the shared skill: the version it was a copy of. */
  copy?: string;
  /** It gave way as a person last agreed: what Undo puts back. */
  last?: true;
}

/** A version as a bot's copy is held to it: the name of its folder and its `versionHash`. */
export interface CopyVersion {
  id: string;
  name: string;
  hash: string;
}

/** How a shared skill stands with one bot (`library_copies`). */
export interface BotCopy {
  skillId: string;
  /** The skill isn't deleted and is switched on for the bot. */
  on: boolean;
  now: CopyVersion;
  /** The version the bot's folder was last given, and one on its way there. */
  has: CopyVersion | null;
  placing: CopyVersion | null;
}

/** Whether what a person agreed to was for the name the shared skill has now. */
export const agreedNow = (own: OwnMove, { now }: Pick<BotCopy, "now">): boolean =>
  folded(own.name) === folded(now.name);
/** Whether the bot's next run moves what a person agreed gives way. */
export const givesWay = (own: OwnMove | undefined, copy: Pick<BotCopy, "on" | "now">): boolean =>
  own?.move === "out" && copy.on && (own.wasOn || agreedNow(own, copy));
/** What an Undo that leaves the skill on puts back at the bot's next run. */
export const comingBack = (own: OwnMove | undefined): OwnAside[] =>
  own?.move === "back" && own.wasOn ? own.entries.filter((entry) => entry.last) : [];
/** Whether one that stands aside does so as the skill is now. */
export const staysAside = (
  own: OwnMove,
  entry: OwnAside,
  { on, now }: Pick<BotCopy, "on" | "now">,
): boolean =>
  on &&
  !comingBack(own).includes(entry) &&
  (entry.copy !== undefined || folded(basename(entry.at)) === folded(now.name));

/** What a run began with of a skill: the version in the folder, and whether the copy differs from it. */
export interface CopyRan {
  skillId: string;
  versionId: string | null;
  /** Null when that can't be told. */
  changed: boolean | null;
}

export interface ListedSkill {
  id: string;
  name: string;
  versionId: string;
  /** Its `versionHash`. */
  hash: string;
  size: number;
  changedAt: number;
  files: LibraryFile[];
}

export interface LibraryRows {
  share(skill: ShareSkill): { skillId: string; versionId: string };
  /** A new version with `change(files)` as its files and `name` as its name, from `versionId`. */
  change(
    skillId: string,
    versionId: string,
    change: "edited" | "renamed",
    next: { name: string; files: (now: LibraryFile[]) => LibraryFile[] },
    from: From | undefined,
    at: number,
  ): { versionId: string };
  /**
   * The skill as the bot `botId` changed its copy: `files`, every one of them, under `name` as its
   * folder has it, and `main` with the skill's own name where that is another by now.
   */
  take(taken: TakeCopy): { versionId: string };
  /**
   * Undoes that: the skill is as it was before `versionId`, and the bot's copy its own again. Refused
   * while the record names no such copy for the bot, which would lose what the bot had changed.
   */
  undoTake(skillId: string, versionId: string, from: From | undefined, at: number): void;
  switchBot(
    skillId: string,
    botId: string,
    on: boolean,
    from: From | undefined,
    at: number,
    gives?: boolean,
  ): void;
  /** Undoes a switch for which the bot's own skill gave way: both are as they were. */
  undoSwitch(skillId: string, botId: string, from: From | undefined, at: number): void;
  /** Undoes a share of a bot's own skill nothing was done with since: each bot has its own again. */
  undoShare(skillId: string, from: From | undefined, at: number): void;
  remove(skillId: string, from: From | undefined, at: number, versionId?: string): void;
  restore(skillId: string, from: From | undefined, at: number): void;
  /** The current files of a skill that isn't deleted, with its name and version. */
  current(skillId: string): { name: string; versionId: string; files: LibraryFile[] };
  /** Each skill with its current version; the deleted ones, but for a share that was undone. */
  list(deleted: boolean): ListedSkill[];
  /** The bots each skill is on for by the newest switch of each, or was when it was deleted. */
  switchedOn(): Map<string, string[]>;
  /** The names in the bot's `skills/` that are shared skills' copies, or on their way there. */
  copyNames(botId: string): string[];
  skill(skillId: string, versionId?: string): Record<string, unknown>;
  history(skillId: string): Record<string, unknown>[];
  /** Runs the one rule for old text; true when `adding` fits in `LIBRARY_BYTES_MAX` after it. */
  clean(now: number, adding?: readonly LibraryFile[]): boolean;
  /** Whether a version's files hold the bytes with this hash. */
  used(hash: string): boolean;
  /** What stands aside in the bot's archive, by the id of the shared skill. */
  owns(botId: string): Record<string, OwnMove>;
  /** Keeps how it stands now, or undefined once nothing stands aside. */
  setOwn(skillId: string, botId: string, own: OwnMove | undefined): void;
  /**
   * The skills on for the bot, with a copy in its folder or with one of its own standing aside,
   * those that leave it first.
   */
  copyIds(botId: string): string[];
  copy(skillId: string, botId: string): BotCopy;
  files(versionId: string): LibraryFile[];
  /** Whether any version's files are the ones with this `versionHash`. */
  isVersion(hash: string): boolean;
  /** The version on its way to the bot's folder, or null for none any more. */
  placing(skillId: string, botId: string, versionId: string | null): void;
  /** The bot's folder holds the version, whole. */
  placed(skillId: string, botId: string, versionId: string): void;
  /** A changed copy is about to move to the bot's archive under this name. */
  archiving(skillId: string, botId: string, archivedAs: string): void;
  /** The new bot `botId` was made with the folder of the one these are of: it shares the same. */
  duplicated(
    botId: string,
    copies: readonly (BotCopy & { own: OwnMove | undefined })[],
    from: From | undefined,
    at: number,
  ): void;
  /** The bot's folder holds no copy; where a changed one went stays. */
  gone(skillId: string, botId: string): void;
  /** A person took the copy out of the bot's folder: off for the bot, `archivedAs` what puts it back. */
  takenOut(skillId: string, botId: string, archivedAs: string, from?: From, at?: number): void;
  /** The skill whose copy was taken out as `archivedAs`. */
  takenOutAs(botId: string, archivedAs: string): string | undefined;
  /** What was taken out is back, as the bot's own. */
  backAsOwn(skillId: string, botId: string): void;
  /**
   * Whether why a skill isn't as it should be is kept for the bot.
   */
  hasLeft(botId: string): boolean;
  /** Reasons from the last run, by version for updates and by skill for failed removals. */
  leftFor(botId: string): Record<string, string>;
  /**
   * What the run `turnId` began with; `left` is why each skill that isn't as it should be isn't, by
   * version for a copy that did not come and by skill for one that did not leave. Without it what
   * an earlier run left stands.
   */
  ran(botId: string, turnId: string, at: number, ran: CopyRan[], left?: Map<string, string>): void;
}

/**
 * Each version not current and in no bot's folder that still has files, oldest out first. A copy the
 * bot or a person changed is no version's any more.
 */
function leftVersions(db: DatabaseSync): { id: string; leftAt: number }[] {
  const rows = db
    .prepare(
      `SELECT v.id, COALESCE(
         (SELECT n.at FROM library_versions n WHERE n.skill_id = v.skill_id
           AND n.sequence > v.sequence ORDER BY n.sequence LIMIT 1),
         CASE WHEN s.deleted = 1 AND s.version_id = v.id THEN v.at END) AS left_at
       FROM library_versions v JOIN library_skills s ON s.id = v.skill_id
       WHERE EXISTS (SELECT 1 FROM library_files f WHERE f.version_id = v.id)
         AND NOT (s.deleted = 0 AND s.version_id = v.id)
         AND v.id NOT IN (
           SELECT version_id FROM library_copies
             WHERE version_id IS NOT NULL AND ran_changed IS NOT 1
           UNION SELECT placing_id FROM library_copies WHERE placing_id IS NOT NULL)
       ORDER BY left_at, v.at, v.sequence`,
    )
    .all();
  return rows
    .filter((row) => row.left_at !== null)
    .map((row) => ({ id: String(row.id), leftAt: Number(row.left_at) }));
}

/** The bytes kept, each content once. */
const keptBytes = (db: DatabaseSync): number =>
  Number(
    db
      .prepare(
        "SELECT COALESCE(SUM(size), 0) AS total FROM (SELECT MAX(size) AS size FROM library_files GROUP BY hash)",
      )
      .get()!.total,
  );

/** The bytes `files` would add: each content no version holds yet, once. */
function addedBytes(db: DatabaseSync, files: readonly LibraryFile[]): number {
  const held = db.prepare("SELECT 1 FROM library_files WHERE hash = ? LIMIT 1");
  const fresh = new Map<string, number>();
  for (const file of files) if (held.get(file.hash) === undefined) fresh.set(file.hash, file.size);
  return [...fresh.values()].reduce((sum, size) => sum + size, 0);
}

export function libraryRows(db: DatabaseSync): LibraryRows {
  const skillRow = (skillId: string) => {
    const row = db.prepare("SELECT * FROM library_skills WHERE id = ?").get(skillId);
    if (row === undefined) throw new LibraryRefusal(NO_SUCH_SKILL);
    return {
      name: String(row.name),
      versionId: String(row.version_id),
      deleted: row.deleted === 1,
    };
  };
  const filesOf = (versionId: string): LibraryFile[] =>
    db
      .prepare("SELECT * FROM library_files WHERE version_id = ? ORDER BY path")
      .all(versionId)
      .map((row) => ({
        path: String(row.path),
        hash: String(row.hash),
        size: Number(row.size),
        executable: row.executable === 1,
      }));
  /** The next number of the skill's one count of versions and switches. */
  const nextSequence = (skillId: string): number =>
    Number(
      db
        .prepare(
          `SELECT MAX(COALESCE((SELECT MAX(sequence) FROM library_versions WHERE skill_id = ?), 0),
             COALESCE((SELECT MAX(sequence) FROM library_switches WHERE skill_id = ?), 0)) + 1 AS n`,
        )
        .get(skillId, skillId)!.n,
    );
  /** Refuses a name another skill that isn't deleted has, in any case or form. */
  const nameFree = (name: string, except: string | null, words: (name: string) => string) => {
    const names = db
      .prepare("SELECT id, name FROM library_skills WHERE deleted = 0")
      .all()
      .filter((row) => row.id !== except)
      .map((row) => folded(String(row.name)));
    if (names.includes(folded(name))) throw new LibraryRefusal(words(name));
  };
  const roomFor = (skills: number) => {
    const count = Number(
      db.prepare("SELECT COUNT(*) AS n FROM library_skills WHERE deleted = 0").get()!.n,
    );
    if (count + skills > LIBRARY_SKILLS_MAX) throw new LibraryRefusal(LIBRARY_FULL);
  };
  const clean = (now: number, adding: readonly LibraryFile[] = []): boolean => {
    const over = () => keptBytes(db) + addedBytes(db, adding) > LIBRARY_BYTES_MAX;
    for (const { id, leftAt } of leftVersions(db)) {
      if (leftAt > now - LIBRARY_KEEP_MS && !over()) break;
      db.prepare("DELETE FROM library_files WHERE version_id = ?").run(id);
    }
    return !over();
  };
  const addVersion = (
    skillId: string,
    change: LibraryChange,
    name: string,
    files: readonly LibraryFile[],
    who: Who,
    at: number,
    fromBotId: string | null = null,
  ): string => {
    if (!clean(at, files)) throw new LibraryRefusal(LIBRARY_NO_ROOM);
    const id = randomUUID();
    const size = files.reduce((sum, file) => sum + file.size, 0);
    db.prepare(
      `INSERT INTO library_versions (id, skill_id, sequence, change, name, hash, size, person_id,
         allowed, from_bot_id, from_turn_id, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
    ).run(
      id,
      skillId,
      nextSequence(skillId),
      change,
      name,
      versionHash(files),
      size,
      who.person,
      who.allowed,
      fromBotId,
      at,
    );
    const add = db.prepare(
      "INSERT INTO library_files (version_id, path, hash, size, executable) VALUES (?, ?, ?, ?, ?)",
    );
    for (const file of files) add.run(id, file.path, file.hash, file.size, file.executable ? 1 : 0);
    db.prepare("UPDATE library_skills SET name = ?, version_id = ? WHERE id = ?").run(
      name,
      id,
      skillId,
    );
    return id;
  };
  const isOn = (skillId: string, botId: string): boolean =>
    db
      .prepare(
        "SELECT is_on FROM library_switches WHERE skill_id = ? AND bot_id = ? ORDER BY sequence DESC LIMIT 1",
      )
      .get(skillId, botId)?.is_on === 1;
  const addSwitch = (skillId: string, botId: string, on: boolean, who: Who, at: number) => {
    db.prepare(
      `INSERT INTO library_switches (skill_id, bot_id, sequence, is_on, person_id, allowed, at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(skillId, botId, nextSequence(skillId), on ? 1 : 0, who.person, who.allowed, at);
  };
  const ownsOf = (botId: string): Record<string, OwnMove> =>
    JSON.parse(readMeta(db, libraryOwnKey(botId)) ?? "{}");
  const setOwn = (skillId: string, botId: string, own: OwnMove | undefined) => {
    const owns = ownsOf(botId);
    if (own === undefined && owns[skillId] === undefined) return;
    if (own === undefined) delete owns[skillId];
    else owns[skillId] = own;
    const key = libraryOwnKey(botId);
    if (Object.keys(owns).length > 0) writeMeta(db, key, JSON.stringify(owns));
    else db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  };
  // An explicit Off or Delete supersedes a waiting Undo, even if its switch was already off.
  const cancelUndo = (skillId: string, botId: string) => {
    const own = ownsOf(botId)[skillId];
    if (own?.move === "back") setOwn(skillId, botId, { ...own, move: "away" });
  };
  const setCopy = (skillId: string, botId: string, versionId: string) =>
    db
      .prepare(
        `INSERT INTO library_copies (skill_id, bot_id, version_id) VALUES (?, ?, ?)
         ON CONFLICT (skill_id, bot_id) DO UPDATE SET version_id = excluded.version_id,
           placing_id = NULL, archived_as = NULL, ran_changed = NULL`,
      )
      .run(skillId, botId, versionId);
  /** A person agreed that what the bot has at the name gives way, at its next run. */
  const giveWay = (skillId: string, botId: string, name: string, wasOn: boolean) => {
    const own = ownsOf(botId)[skillId];
    // Agreed again before a run did or undid the last one: still that one, to undo as a whole.
    const { had, entries = [], places = [] } = own ?? {};
    const again = own !== undefined && own.move !== "away";
    setOwn(skillId, botId, {
      move: "out",
      name,
      wasOn: wasOn && (own?.move !== "out" || own.wasOn),
      ...(again && had !== undefined && { had }),
      // Undo is of the last one: an earlier changed copy stays in the archive for good.
      entries: again
        ? entries
        : entries.filter((each) => !each.copy).map(({ at, as }) => ({ at, as })),
      places,
    });
  };
  const live = (skillId: string) => {
    const skill = skillRow(skillId);
    if (skill.deleted) throw new LibraryRefusal(SKILL_DELETED);
    return skill;
  };
  const versionOf = (id: unknown): CopyVersion | null => {
    if (id == null) return null;
    const row = db.prepare("SELECT name, hash FROM library_versions WHERE id = ?").get(String(id))!;
    return { id: String(id), name: String(row.name), hash: String(row.hash) };
  };
  /** A copy's row that says nothing any more goes. */
  const dropEmpty = (skillId: string, botId: string) =>
    db
      .prepare(
        `DELETE FROM library_copies WHERE skill_id = ? AND bot_id = ? AND version_id IS NULL
           AND placing_id IS NULL AND archived_as IS NULL`,
      )
      .run(skillId, botId);
  const gone = (skillId: string, botId: string) => {
    db.prepare(
      `UPDATE library_copies SET version_id = NULL, placing_id = NULL, ran_version_id = NULL,
         ran_changed = NULL, ran_turn_id = NULL, ran_at = NULL WHERE skill_id = ? AND bot_id = ?`,
    ).run(skillId, botId);
    dropEmpty(skillId, botId);
  };
  return {
    share({ name, files, fromBotId, botIds, gives, from, at }) {
      return transaction(db, () => {
        roomFor(1);
        nameFree(name, null, libraryNameTaken);
        const skillId = randomUUID();
        db.prepare("INSERT INTO library_skills (id, name, version_id) VALUES (?, ?, '')").run(
          skillId,
          name,
        );
        const who = whoOf(db, from);
        const change = fromBotId === undefined ? "made" : "shared";
        const versionId = addVersion(skillId, change, name, files, who, at, fromBotId ?? null);
        const on = new Set([...(fromBotId === undefined ? [] : [fromBotId]), ...botIds]);
        for (const botId of on) {
          addSwitch(skillId, botId, true, who, at);
          if (gives?.includes(botId)) giveWay(skillId, botId, name, false);
        }
        // The bot it came from holds this version already, in its own folder.
        if (fromBotId !== undefined) {
          // A deleted skill of that name may have left it there: it is this one's copy now.
          const others = db
            .prepare(
              `SELECT DISTINCT c.skill_id FROM library_copies c
               JOIN library_versions v ON v.id IN (c.version_id, c.placing_id)
               WHERE c.bot_id = ? AND v.name = ?`,
            )
            .all(fromBotId, name);
          for (const other of others) gone(String(other.skill_id), fromBotId);
          db.prepare(
            "INSERT INTO library_copies (skill_id, bot_id, version_id) VALUES (?, ?, ?)",
          ).run(skillId, fromBotId, versionId);
        }
        return { skillId, versionId };
      });
    },
    change(skillId, versionId, change, next, from, at) {
      return transaction(db, () => {
        const skill = live(skillId);
        if (skill.versionId !== versionId) throw new LibraryRefusal(LIBRARY_STALE);
        if (next.name !== skill.name) nameFree(next.name, skillId, libraryNameTaken);
        const files = next.files(filesOf(versionId));
        const same =
          next.name === skill.name && versionHash(files) === versionHash(filesOf(versionId));
        if (same) return { versionId };
        const made = addVersion(skillId, change, next.name, files, whoOf(db, from), at);
        return { versionId: made };
      });
    },
    take({ skillId, versionId, botId, name, files, main, from, at }) {
      return transaction(db, () => {
        const skill = live(skillId);
        if (skill.versionId !== versionId) throw new LibraryRefusal(LIBRARY_STALE);
        const who = whoOf(db, from);
        // The bot's folder holds this one as it is, which its next run brings to the next if any.
        let made = addVersion(skillId, "edited", name, files, who, at, botId);
        setCopy(skillId, botId, made);
        if (main !== undefined) {
          const next = files.map((file) => (file.path === main.path ? main : file));
          made = addVersion(skillId, "renamed", skill.name, next, who, at, botId);
        }
        return { versionId: made };
      });
    },
    undoTake(skillId, versionId, from, at) {
      transaction(db, () => {
        if (live(skillId).versionId !== versionId) throw new LibraryRefusal(LIBRARY_STALE);
        const [made, ...earlier] = db
          .prepare("SELECT * FROM library_versions WHERE skill_id = ? ORDER BY sequence DESC")
          .all(skillId);
        const isTaken = made!.change === "edited" || made!.change === "renamed";
        if (!made!.from_bot_id || !isTaken) throw new LibraryRefusal(LIBRARY_NOTHING_TO_UNDO);
        const botId = String(made!.from_bot_id);
        const taken = [made!, ...(made!.change === "renamed" ? earlier.splice(0, 1) : [])];
        const before = earlier[0]!;
        const files = filesOf(String(before.id));
        if (files.length === 0) throw new LibraryRefusal(LIBRARY_TEXT_GONE);
        const copy = db
          .prepare("SELECT version_id FROM library_copies WHERE skill_id = ? AND bot_id = ?")
          .get(skillId, botId);
        const has = taken.find((version) => version.id === copy?.version_id);
        if (has === undefined) throw new LibraryRefusal(LIBRARY_COPY_GONE);
        addVersion(skillId, "edited", String(before.name), files, whoOf(db, from), at);
        // Held to one it isn't, under its folder's name: a copy the bot changed, as it was.
        const given = earlier.find((version) => version.name === has.name) ?? before;
        setCopy(skillId, botId, String(given.id));
      });
    },
    switchBot(skillId, botId, on, from, at, gives) {
      transaction(db, () => {
        const skill = live(skillId);
        const wasOn = isOn(skillId, botId);
        if (gives) giveWay(skillId, botId, skill.name, wasOn);
        else if (!on || !wasOn) cancelUndo(skillId, botId);
        if (wasOn !== on) addSwitch(skillId, botId, on, whoOf(db, from), at);
      });
    },
    undoSwitch(skillId, botId, from, at) {
      transaction(db, () => {
        live(skillId);
        const own = ownsOf(botId)[skillId];
        const on = isOn(skillId, botId);
        const some = own?.wasOn
          ? on && (own.move === "out" || own.entries.some((entry) => entry.last))
          : own !== undefined;
        if (own === undefined || !some) throw new LibraryRefusal(LIBRARY_NOTHING_TO_UNDO);
        setOwn(skillId, botId, { ...own, move: "back" });
        if (!own.wasOn && on) addSwitch(skillId, botId, false, whoOf(db, from), at);
      });
    },
    undoShare(skillId, from, at) {
      transaction(db, () => {
        const { name, versionId } = live(skillId);
        const made = db.prepare("SELECT * FROM library_versions WHERE id = ?").get(versionId)!;
        if (made.change !== "shared" || made.from_bot_id === null)
          throw new LibraryRefusal(LIBRARY_SHARE_CHANGED);
        const switches = db
          .prepare("SELECT at, bot_id FROM library_switches WHERE skill_id = ?")
          .all(skillId);
        if (switches.some((row) => row.at !== made.at))
          throw new LibraryRefusal(LIBRARY_SHARE_CHANGED);
        const fromBotId = String(made.from_bot_id);
        // The bot it came from keeps its folder, as its own again; the others get theirs back, as
        // from any skill that is deleted.
        gone(skillId, fromBotId);
        for (const { bot_id } of switches) {
          if (typeof bot_id !== "string") continue;
          const own = ownsOf(bot_id)[skillId];
          if (own) setOwn(skillId, bot_id, { ...own, move: "back" });
        }
        const files = filesOf(versionId);
        addVersion(skillId, "deleted", name, files, whoOf(db, from), at, fromBotId);
        db.prepare("UPDATE library_skills SET deleted = 1 WHERE id = ?").run(skillId);
      });
    },
    remove(skillId, from, at, versionId) {
      transaction(db, () => {
        const skill = live(skillId);
        if (versionId !== undefined && skill.versionId !== versionId)
          throw new LibraryRefusal(LIBRARY_STALE);
        const files = filesOf(skill.versionId);
        const bots = db
          .prepare("SELECT DISTINCT bot_id FROM library_switches WHERE skill_id = ?")
          .all(skillId);
        for (const { bot_id } of bots) if (typeof bot_id === "string") cancelUndo(skillId, bot_id);
        addVersion(skillId, "deleted", skill.name, files, whoOf(db, from), at);
        db.prepare("UPDATE library_skills SET deleted = 1 WHERE id = ?").run(skillId);
      });
    },
    restore(skillId, from, at) {
      transaction(db, () => {
        const skill = skillRow(skillId);
        if (!skill.deleted) return;
        clean(at);
        const files = filesOf(skill.versionId);
        if (files.length === 0) throw new LibraryRefusal(LIBRARY_TEXT_GONE);
        roomFor(1);
        nameFree(skill.name, skillId, libraryNameBack);
        addVersion(skillId, "restored", skill.name, files, whoOf(db, from), at);
        db.prepare("UPDATE library_skills SET deleted = 0 WHERE id = ?").run(skillId);
      });
    },
    current(skillId) {
      return transaction(
        db,
        () => {
          const skill = live(skillId);
          return { name: skill.name, versionId: skill.versionId, files: filesOf(skill.versionId) };
        },
        "DEFERRED",
      );
    },
    list(deleted) {
      return transaction(
        db,
        () =>
          db
            .prepare(
              // Deleted back to the bot it came from is a share undone: nothing to bring back.
              `SELECT s.id, s.name, s.version_id, v.at, v.size, v.hash FROM library_skills s
               JOIN library_versions v ON v.id = s.version_id
               WHERE s.deleted = ? AND NOT (s.deleted = 1 AND v.from_bot_id IS NOT NULL)
               ORDER BY s.name`,
            )
            .all(deleted ? 1 : 0)
            .map((row) => ({
              id: String(row.id),
              name: String(row.name),
              versionId: String(row.version_id),
              hash: String(row.hash),
              size: Number(row.size),
              changedAt: Number(row.at),
              files: filesOf(String(row.version_id)),
            })),
        "DEFERRED",
      );
    },
    switchedOn() {
      const on = new Map<string, string[]>();
      const rows = db
        .prepare(
          `SELECT w.skill_id, w.bot_id FROM library_switches w
           WHERE w.is_on = 1 AND w.bot_id IS NOT NULL AND w.sequence = (SELECT MAX(sequence)
             FROM library_switches l WHERE l.skill_id = w.skill_id AND l.bot_id = w.bot_id)
           ORDER BY w.bot_id`,
        )
        .all();
      for (const row of rows) {
        const id = String(row.skill_id);
        on.set(id, [...(on.get(id) ?? []), String(row.bot_id)]);
      }
      return on;
    },
    copyNames: (botId) =>
      db
        .prepare(
          `SELECT DISTINCT v.name FROM library_copies c
           JOIN library_versions v ON v.id IN (c.version_id, c.placing_id) WHERE c.bot_id = ?`,
        )
        .all(botId)
        .map((row) => String(row.name)),
    skill(skillId, versionId) {
      return transaction(
        db,
        () => {
          const skill = skillRow(skillId);
          const id = versionId ?? skill.versionId;
          const row = db
            .prepare("SELECT * FROM library_versions WHERE id = ? AND skill_id = ?")
            .get(id, skillId);
          if (row === undefined) throw new LibraryRefusal(NO_SUCH_SKILL);
          return {
            id: skillId,
            name: skill.name,
            versionId: id,
            current: id === skill.versionId,
            deleted: skill.deleted,
            files: filesOf(id),
          };
        },
        "DEFERRED",
      );
    },
    history(skillId) {
      return transaction(
        db,
        () => {
          skillRow(skillId);
          const versions = db
            .prepare(
              `SELECT v.*, EXISTS (SELECT 1 FROM library_files f WHERE f.version_id = v.id) AS kept
               FROM library_versions v WHERE skill_id = ? ORDER BY sequence DESC LIMIT ?`,
            )
            .all(skillId, LIBRARY_HISTORY_MAX)
            .map((row) => ({
              sequence: Number(row.sequence),
              change: String(row.change),
              versionId: String(row.id),
              name: String(row.name),
              size: Number(row.size),
              textKept: row.kept === 1,
              // Empty for a bot deleted since, of a share undone (`forgetLibraryBot`).
              ...(row.from_bot_id && { fromBotId: String(row.from_bot_id) }),
              ...byOf(db, row),
              at: Number(row.at),
            }));
          const switches = db
            .prepare(
              "SELECT * FROM library_switches WHERE skill_id = ? ORDER BY sequence DESC LIMIT ?",
            )
            .all(skillId, LIBRARY_HISTORY_MAX)
            .map((row) => ({
              sequence: Number(row.sequence),
              change: row.is_on === 1 ? "on" : "off",
              // A bot deleted since is no bot: a bot made later under its id is another.
              botId: row.bot_id === null ? null : String(row.bot_id),
              ...byOf(db, row),
              at: Number(row.at),
            }));
          return [...versions, ...switches]
            .sort((a, b) => b.sequence - a.sequence)
            .slice(0, LIBRARY_HISTORY_MAX);
        },
        "DEFERRED",
      );
    },
    clean: (now, adding) => transaction(db, () => clean(now, adding)),
    used: (hash) =>
      db.prepare("SELECT 1 FROM library_files WHERE hash = ? LIMIT 1").get(hash) !== undefined,
    copyIds: (botId) =>
      db
        .prepare(
          `SELECT id FROM (SELECT s.id, s.name, s.deleted = 0 AND COALESCE((SELECT w.is_on
               FROM library_switches w WHERE w.skill_id = s.id AND w.bot_id = ?1
               ORDER BY w.sequence DESC LIMIT 1), 0) AS is_on,
             EXISTS (SELECT 1 FROM library_copies c WHERE c.skill_id = s.id AND c.bot_id = ?1
               AND (c.version_id IS NOT NULL OR c.placing_id IS NOT NULL)) AS held
             FROM library_skills s)
           WHERE is_on = 1 OR held = 1 OR id IN (SELECT value FROM json_each(?2))
           ORDER BY is_on, name`,
        )
        .all(botId, JSON.stringify(Object.keys(ownsOf(botId))))
        .map((row) => String(row.id)),
    owns: ownsOf,
    setOwn: (skillId, botId, own) => transaction(db, () => setOwn(skillId, botId, own)),
    copy(skillId, botId) {
      const skill = skillRow(skillId);
      const row = db
        .prepare("SELECT * FROM library_copies WHERE skill_id = ? AND bot_id = ?")
        .get(skillId, botId);
      return {
        skillId,
        on: !skill.deleted && isOn(skillId, botId),
        now: versionOf(skill.versionId)!,
        has: versionOf(row?.version_id),
        placing: versionOf(row?.placing_id),
      };
    },
    files: filesOf,
    isVersion: (hash) =>
      db.prepare("SELECT 1 FROM library_versions WHERE hash = ? LIMIT 1").get(hash) !== undefined,
    placing(skillId, botId, versionId) {
      transaction(db, () => {
        db.prepare(
          `INSERT INTO library_copies (skill_id, bot_id, placing_id) VALUES (?, ?, ?)
           ON CONFLICT (skill_id, bot_id) DO UPDATE SET placing_id = excluded.placing_id`,
        ).run(skillId, botId, versionId);
        dropEmpty(skillId, botId);
      });
    },
    placed(skillId, botId, versionId) {
      transaction(db, () => {
        setCopy(skillId, botId, versionId);
        const own = ownsOf(botId)[skillId];
        if (own?.move === "out") setOwn(skillId, botId, { ...own, move: "away" });
      });
    },
    duplicated(botId, copies, from, at) {
      transaction(db, () => {
        for (const copy of copies) {
          const { skillId, on, has, placing, own } = copy;
          if (has !== null || placing !== null)
            db.prepare(
              `INSERT INTO library_copies (skill_id, bot_id, version_id, placing_id)
               VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
            ).run(skillId, botId, has?.id ?? null, placing?.id ?? null);
          // Made again after a stop, it is on already.
          if (on && !isOn(skillId, botId)) addSwitch(skillId, botId, true, whoOf(db, from), at);
          // It has the source's own skill too, which a person agreed gives way at the next run.
          if (own !== undefined && givesWay(own, copy))
            giveWay(skillId, botId, own.name, own.wasOn);
        }
      });
    },
    archiving(skillId, botId, archivedAs) {
      db.prepare("UPDATE library_copies SET archived_as = ? WHERE skill_id = ? AND bot_id = ?").run(
        archivedAs,
        skillId,
        botId,
      );
    },
    gone: (skillId, botId) => transaction(db, () => gone(skillId, botId)),
    takenOut(skillId, botId, archivedAs, from, at = 0) {
      transaction(db, () => {
        if (isOn(skillId, botId)) addSwitch(skillId, botId, false, whoOf(db, from), at);
        db.prepare(
          "UPDATE library_copies SET archived_as = ? WHERE skill_id = ? AND bot_id = ?",
        ).run(archivedAs, skillId, botId);
        gone(skillId, botId);
      });
    },
    takenOutAs(botId, archivedAs) {
      const row = db
        .prepare("SELECT skill_id FROM library_copies WHERE bot_id = ? AND archived_as = ?")
        .get(botId, archivedAs);
      return row === undefined ? undefined : String(row.skill_id);
    },
    backAsOwn(skillId, botId) {
      transaction(db, () => {
        db.prepare(
          "UPDATE library_copies SET archived_as = NULL WHERE skill_id = ? AND bot_id = ?",
        ).run(skillId, botId);
        dropEmpty(skillId, botId);
      });
    },
    hasLeft: (botId) => readMeta(db, libraryLeftKey(botId)) !== undefined,
    leftFor: (botId) => JSON.parse(readMeta(db, libraryLeftKey(botId)) ?? "{}"),
    ran(botId, turnId, at, ran, left) {
      transaction(db, () => {
        const set = db.prepare(
          `UPDATE library_copies SET ran_version_id = ?, ran_changed = ?, ran_turn_id = ?, ran_at = ?
           WHERE skill_id = ? AND bot_id = ?`,
        );
        for (const { skillId, versionId, changed } of ran) {
          set.run(versionId, changed === null ? null : Number(changed), turnId, at, skillId, botId);
        }
        if (left === undefined) return;
        const key = libraryLeftKey(botId);
        const words = JSON.stringify(Object.fromEntries(left));
        if (left.size === 0) db.prepare("DELETE FROM meta WHERE key = ?").run(key);
        else if (readMeta(db, key) !== words) writeMeta(db, key, words);
      });
    },
  };
}

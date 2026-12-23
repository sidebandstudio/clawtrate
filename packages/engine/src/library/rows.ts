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
import type { DatabaseSync } from "node:sqlite";
import { localPerson } from "../connections/record.ts";
import { readMeta, transaction, writeMeta } from "../schema.ts";
import { folded } from "../bots/skills.ts";
import { skillHash } from "../bots/skill-files.ts";
import type { From } from "../turns/speaker.ts";
import { libraryLeftKey } from "./forget.ts";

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
  from?: From;
  at: number;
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
  switchBot(skillId: string, botId: string, on: boolean, from: From | undefined, at: number): void;
  remove(skillId: string, from: From | undefined, at: number): void;
  restore(skillId: string, from: From | undefined, at: number): void;
  /** The current files of a skill that isn't deleted, with its name and version. */
  current(skillId: string): { name: string; versionId: string; files: LibraryFile[] };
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
  /** The skills on for the bot or with a copy in its folder, those that leave it first. */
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
  /**
   * What the run `turnId` began with; `left` is why each skill that isn't as it should be isn't, by
   * skill id, and without it what an earlier run left stands.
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
    share({ name, files, fromBotId, botIds, from, at }) {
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
        for (const botId of on) addSwitch(skillId, botId, true, who, at);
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
    switchBot(skillId, botId, on, from, at) {
      transaction(db, () => {
        live(skillId);
        if (isOn(skillId, botId) !== on) addSwitch(skillId, botId, on, whoOf(db, from), at);
      });
    },
    remove(skillId, from, at) {
      transaction(db, () => {
        const skill = live(skillId);
        const files = filesOf(skill.versionId);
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
              `SELECT s.id, s.name, s.version_id, v.at, v.size, v.hash FROM library_skills s
               JOIN library_versions v ON v.id = s.version_id WHERE s.deleted = ? ORDER BY s.name`,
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
              ...(row.from_bot_id !== null && { fromBotId: String(row.from_bot_id) }),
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
             FROM library_skills s) WHERE is_on = 1 OR held = 1 ORDER BY is_on, name`,
        )
        .all(botId)
        .map((row) => String(row.id)),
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
      db.prepare(
        `INSERT INTO library_copies (skill_id, bot_id, version_id) VALUES (?, ?, ?)
         ON CONFLICT (skill_id, bot_id) DO UPDATE SET version_id = excluded.version_id,
           placing_id = NULL, archived_as = NULL, ran_changed = NULL`,
      ).run(skillId, botId, versionId);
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

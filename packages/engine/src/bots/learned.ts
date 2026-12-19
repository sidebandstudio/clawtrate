// Skills a bot learns as it works. Its own skills (`listBotFiles`: `skills/<name>/SKILL.md`, or one
// its agent wrote as a folder of its own where its program looks) are read as a turn begins and
// again as it ends; one made or changed between is that turn's, whatever wrote it, and gets a line
// in the task (`skill-learned`) with Undo. The earlier text of a changed skill is kept in the record
// (`skill_changes`), never sent. Undo (`bot.skill.undo`) archives and never deletes: a new skill's
// folder moves to `archive/skills/<name>-<time>` and the engine's links to it go from where the
// agents' programs look; a changed skill gets its earlier text back, and the text it replaces goes
// to `archive/skills/<name>-<time>/SKILL.md`. Undo is refused once the skill changed again.
import { renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { asMessage, BotError, entryAt, PLAIN_NAME, walk, writeFile } from "./files.ts";
import { isEngineSkillEntry, SKILL_PLACES } from "./skills.ts";
import { listBotFiles, readBotFile } from "./index.ts";
import type { Decider, Payload, Projector, Reader } from "../types.ts";

/** Why Undo is refused when the skill is not as the turn left it. */
export const SKILL_CHANGED_SINCE =
  "That skill changed after this, so Undo would lose the newer text. It was left as it is.";
/** Why Undo is refused for a change already undone, or one the record no longer has. */
export const SKILL_NOTHING_TO_UNDO = "There is nothing to undo.";

/** A skill as read: the file its text is in, in the bot's folder, the text and its hash. */
export interface SeenSkill {
  path: string;
  text: string;
  hash: string;
}

/** A skill a turn made or changed; `before` is the earlier text of a changed one. */
export interface LearnedSkill {
  name: string;
  path: string;
  change: "made" | "changed";
  hash: string;
  before: string | null;
}

const SKILL_FILE = /^(?:skills|\.claude\/skills|\.agents\/skills)\/([^/]+)\/SKILL\.md$/;

/** The bot's own skills now, by name; the first place that has one, as `listBotFiles` orders them. */
export function readSkills(root: string, id: string): Map<string, SeenSkill> {
  const seen = new Map<string, SeenSkill>();
  for (const { name: path, hash } of listBotFiles(root, id)) {
    const name = SKILL_FILE.exec(path)?.[1];
    // A skill too large to read is never kept, so never undone.
    if (name === undefined || hash === null || seen.has(name)) continue;
    const read = readBotFile(root, id, path);
    if (read.hash !== null) seen.set(name, { path, text: read.text, hash: read.hash });
  }
  return seen;
}

/** What a turn made or changed, from the skills as it began and as it ended. One it removed is not. */
export function learnedSkills(
  before: ReadonlyMap<string, SeenSkill>,
  after: ReadonlyMap<string, SeenSkill>,
): LearnedSkill[] {
  return [...after].flatMap(([name, now]): LearnedSkill[] => {
    const was = before.get(name);
    if (was?.hash === now.hash) return [];
    const { path, hash } = now;
    return [
      was === undefined
        ? { name, path, change: "made", hash, before: null }
        : { name, path, change: "changed", hash, before: was.text },
    ];
  });
}

/** The parts of a skill's file in the bot's folder, or a refusal for any other path. */
function partsOf(name: string, path: string): string[] {
  const parts = path.split("/");
  if (SKILL_FILE.exec(path)?.[1] !== name || !PLAIN_NAME.test(name)) {
    throw new BotError("invalid", "not a skill's file");
  }
  return parts;
}

/**
 * Undoes `change` in the bot's folder at `at`: archives a made skill, or puts a changed one's
 * earlier text back and archives the text it replaces. Refused, with nothing changed, unless the
 * skill's file is as the turn left it.
 */
export function undoLearned(root: string, id: string, change: LearnedSkill, at: number): void {
  const parts = partsOf(change.name, change.path);
  const unchanged = () => {
    if (readBotFile(root, id, change.path).hash !== change.hash) {
      throw new BotError("invalid", asMessage(SKILL_CHANGED_SINCE));
    }
  };
  unchanged();
  const folder = join(root, id);
  const archive = walk(folder, ["archive", "skills"], true)!;
  const kept = `${change.name}-${Math.floor(at)}`;
  if (entryAt(join(archive.at(-1)!.path, kept)) !== undefined) {
    throw new BotError("invalid", "that skill was just archived");
  }
  const skill = walk(folder, parts.slice(0, -1), false);
  if (skill === undefined) throw new BotError("invalid", asMessage(SKILL_CHANGED_SINCE));
  if (change.before === null) {
    unchanged();
    renameSync(skill.at(-1)!.path, join(archive.at(-1)!.path, kept));
    // The links the engine made to it, where the agents' programs look, go with it.
    for (const place of SKILL_PLACES) {
      const at = join(folder, ...place);
      if (isEngineSkillEntry(at, place, change.name)) unlinkSync(join(at, change.name));
    }
    return;
  }
  const replaced = readBotFile(root, id, change.path).text;
  writeFile(walk(folder, ["archive", "skills", kept], true)!, "SKILL.md", replaced);
  writeFile(skill, "SKILL.md", change.before, unchanged);
}

const text = (payload: Payload, key: string): string | undefined => {
  const value = payload[key];
  return typeof value === "string" && value !== "" ? value : undefined;
};

/** What a line says of a learned skill, as the task's text holds it. */
export const learnedText = (name: string, change: "made" | "changed"): string =>
  change === "made" ? `Learned a skill: ${name}` : `Updated the skill ${name}`;

export const LEARNED_DECIDERS: Record<string, Decider> = {
  /** The runner's, at a turn's end: a skill the turn made or changed, said in a line in its task. */
  "turn.skill.learned"(state, command, newId) {
    const { payload } = command;
    const [taskId, turnId, botId, name, path, hash] = [
      "taskId",
      "turnId",
      "botId",
      "name",
      "path",
      "hash",
    ].map((key) => text(payload, key));
    const { change, before } = payload;
    const task = taskId === undefined ? undefined : state.task(taskId);
    const valid =
      task !== undefined &&
      task.botId === botId &&
      turnId !== undefined &&
      name !== undefined &&
      PLAIN_NAME.test(name) &&
      path !== undefined &&
      SKILL_FILE.exec(path)?.[1] === name &&
      hash !== undefined &&
      ((change === "made" && before === null) ||
        (change === "changed" && typeof before === "string"));
    if (!valid) return { events: [], effects: [] };
    const changeId = newId();
    const messageId = newId();
    const line = { kind: "skill-learned", botId, turnId, changeId, name, change, undone: false };
    return {
      events: [
        // No task: what it keeps, the earlier text among it, is never sent to an app.
        {
          kind: "skill.learned",
          payload: { changeId, botId, taskId, turnId, messageId, name, path, change, hash, before },
        },
        {
          kind: "message.sent",
          taskId: task.id,
          payload: {
            messageId,
            role: "system",
            text: learnedText(name, change),
            status: "whole",
            ordinal: (state.messages(task.id).at(-1)?.ordinal ?? 0) + 1,
            line,
          },
        },
      ],
      effects: [],
    };
  },

  /** The engine's, once `bot.skill.undo` archived the change: its line says so. */
  "skill.undo"(state, command) {
    const { changeId, messageId } = command.payload;
    const message = typeof messageId === "string" ? state.message(messageId) : undefined;
    const line = message?.line;
    if (line?.kind !== "skill-learned" || line.changeId !== changeId || line.undone) {
      return { refused: SKILL_NOTHING_TO_UNDO };
    }
    return {
      events: [{ kind: "skill.undone", taskId: message!.taskId, payload: { changeId, messageId } }],
      effects: [],
    };
  },
};

export const LEARNED_PROJECTORS: Record<string, Projector> = {
  "skill.learned"(db, event) {
    const p = event.payload;
    db.prepare(
      `INSERT INTO skill_changes (id, bot_id, task_id, turn_id, message_id, name, path, change,
         hash, before_text, changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      String(p.changeId),
      String(p.botId),
      String(p.taskId),
      String(p.turnId),
      String(p.messageId),
      String(p.name),
      String(p.path),
      String(p.change),
      String(p.hash),
      typeof p.before === "string" ? p.before : null,
      event.occurredAt,
    );
  },
  "skill.undone"(db, event) {
    db.prepare(
      "UPDATE messages SET line_json = json_set(line_json, '$.undone', json('true')) WHERE id = ?",
    ).run(String(event.payload.messageId));
    db.prepare("UPDATE skill_changes SET undone = 1 WHERE id = ?").run(
      String(event.payload.changeId),
    );
    db.prepare("UPDATE tasks SET updated_at = ?, last_sequence = ? WHERE id = ?").run(
      event.occurredAt,
      event.sequence,
      event.taskId,
    );
  },
};

export const LEARNED_READERS: Record<string, Reader> = {
  /** One learned skill's change as the record keeps it, while it can be undone. */
  "skill.change"(db, payload) {
    const row = db
      .prepare("SELECT * FROM skill_changes WHERE id = ? AND undone = 0")
      .get(String(payload.changeId));
    if (row === undefined) return { refused: SKILL_NOTHING_TO_UNDO };
    return {
      value: {
        botId: String(row.bot_id),
        taskId: String(row.task_id),
        messageId: String(row.message_id),
        change: {
          name: String(row.name),
          path: String(row.path),
          change: String(row.change) as LearnedSkill["change"],
          hash: String(row.hash),
          before: row.before_text == null ? null : String(row.before_text),
        } satisfies LearnedSkill,
      },
    };
  },
};

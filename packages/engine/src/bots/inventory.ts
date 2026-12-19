// A read of the connected home. No snapshot survives the request. Rechecking the bounded
// inventory on a continuation catches external file changes even without a new shell sequence.
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { COMMANDS_MAX, type AgentCommand } from "@clawtrate/agents";
import { headSequence } from "../log.ts";
import {
  BOT_FILE_MAX_BYTES,
  isOffered,
  type InventoryBot,
  type InventorySkill,
  type Payload,
  type SkillInventory,
} from "../wire/frames.ts";
import { BotError, confirmFolders, entryAt, fileVersionHash, hashText, walk } from "./files.ts";
import { underOf } from "./agent-commands.ts";
import { readBot } from "./index.ts";
import {
  folded,
  isEngineSkillEntry,
  isSkillName,
  listUpTo,
  PLACE_ENTRIES_MAX,
  SKILL_PLACES,
} from "./skills.ts";

const PAGE = 100;
const BOTS = 256;
const ENTRIES = 4096;
const SKILLS = 4096;

export interface InventoryAccess {
  key: string;
  kinds: ReadonlySet<string>;
  manage: boolean;
  connected(id: string): boolean;
}

type Local = Pick<InventorySkill, "name" | "fileHash"> & {
  place: NonNullable<InventorySkill["place"]>;
};
interface Scan {
  status: InventoryBot["scan"];
  files: Local[];
  /** All spellings count, even when a name cannot be used as a path. */
  occupied: Map<string, number>;
}

function scanFolder(
  root: string,
  botId: string,
  createdAt: number,
  budget: { left: number },
): Scan {
  const scan: Scan = { status: "complete", files: [], occupied: new Map() };
  try {
    if (readBot(root, botId).createdAt !== createdAt) return { ...scan, status: "unavailable" };
  } catch (error) {
    return {
      ...scan,
      status: error instanceof BotError && error.code === "not-found" ? "missing" : "unavailable",
    };
  }
  const folder = join(root, botId);
  for (const parts of [["skills"], ...SKILL_PLACES] as const) {
    const place = parts.join("/") as Local["place"];
    try {
      const folders = walk(folder, parts, false);
      if (!folders) continue;
      const at = folders.at(-1)!.path;
      const max = Math.min(PLACE_ENTRIES_MAX, budget.left);
      const names = listUpTo(at, max + 1);
      confirmFolders(folders);
      if (names.length > max) {
        names.pop();
        scan.status = "partial";
      }
      budget.left -= names.length;
      for (const name of names.sort()) {
        if (place !== "skills" && isSkillName(name) && isEngineSkillEntry(at, parts, name))
          continue;
        const key = folded(name);
        scan.occupied.set(key, (scan.occupied.get(key) ?? 0) + 1);
        if (!isSkillName(name)) continue;
        try {
          const entry = entryAt(join(at, name));
          if (!entry?.isDirectory()) {
            if (entry?.isSymbolicLink()) scan.status = "partial";
            continue;
          }
          const path = walk(folder, [...parts, name], false);
          if (!path) {
            scan.status = "partial";
            continue;
          }
          const fileHash = fileVersionHash(path, "SKILL.md", BOT_FILE_MAX_BYTES);
          if (fileHash !== undefined) scan.files.push({ name, place, fileHash });
        } catch {
          scan.files.push({ name, place, fileHash: null });
          scan.status = "partial";
        }
      }
      confirmFolders(folders);
    } catch {
      scan.status = "partial";
    }
  }
  return scan;
}

const digest = (parts: unknown[]) => hashText(JSON.stringify(parts));

/** Only an unambiguous exact name can carry both pieces of evidence. */
function associations(
  identity: { engineId: string; botId: string; createdAt: number; under: string },
  scan: Scan,
  commands: AgentCommand[],
  canEdit: boolean,
  completeReport: boolean,
): InventorySkill[] {
  const { engineId, botId, createdAt, under } = identity;
  const reports = new Map<string, AgentCommand>();
  const spellings = new Map<string, number>();
  for (const command of commands) {
    const key = folded(command.name);
    spellings.set(key, (spellings.get(key) ?? 0) + 1);
    if (command.kind === "skill") reports.set(command.name, command);
  }
  const rows: InventorySkill[] = [];
  for (const { name, place, fileHash } of scan.files) {
    const report = reports.get(name);
    const key = folded(name);
    const conflict =
      (scan.occupied.get(key) ?? 0) > 1 || (spellings.get(key) ?? 0) > (report ? 1 : 0);
    const matched = conflict ? undefined : report;
    if (matched) reports.delete(name);
    rows.push({
      id: digest([engineId, botId, createdAt, place, name]),
      botId,
      name,
      place,
      fileHash,
      source: conflict ? "conflict" : fileHash === null ? "unreadable" : matched ? "both" : "local",
      reported: matched ? true : conflict || !completeReport ? null : false,
      description: matched?.description ?? null,
      editable:
        canEdit &&
        place === "skills" &&
        fileHash !== null &&
        !conflict &&
        scan.status === "complete",
    });
  }
  for (const { name, description } of reports.values()) {
    const key = folded(name);
    const conflict = scan.occupied.has(key) || (spellings.get(key) ?? 0) > 1;
    rows.push({
      id: digest([engineId, botId, createdAt, null, under, name]),
      botId,
      name,
      place: null,
      fileHash: null,
      source: conflict ? "conflict" : "reported",
      reported: true,
      description: description ?? null,
      editable: false,
    });
  }
  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

export function skillInventory(
  db: DatabaseSync,
  root: string,
  engineId: string,
  payload: Payload,
  access: InventoryAccess,
): { value: SkillInventory } | { refused: string } {
  const { limit = PAGE, after = null } = payload;
  if (
    typeof limit !== "number" ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > PAGE ||
    (after !== null && (typeof after !== "string" || !/^[1-9]\d{0,3}\.[a-f0-9]{64}$/.test(after)))
  )
    return { refused: "Invalid inventory page." };

  const sequence = headSequence(db);
  const bots: InventoryBot[] = [];
  const skills: InventorySkill[] = [];
  const budget = { left: ENTRIES };
  let partial = false;
  // Limit the bot rows before reading any command lists. Each list is itself bounded at ingestion.
  const kinds = [...access.kinds];
  const rows = db
    .prepare(`SELECT id, created_at, agent, subscription, status, failure, works_on, commands_at, commands_under
    FROM bots WHERE status <> 'removed' AND agent IN (${kinds.map(() => "?").join(",")})
    ORDER BY id LIMIT ?`)
    .all(...kinds, BOTS + 1);
  const report = db.prepare("SELECT commands_json FROM bots WHERE id = ?");
  for (const row of rows) {
    if (bots.length === BOTS || skills.length === SKILLS) {
      partial = true;
      break;
    }
    const botId = String(row.id);
    const createdAt = Number(row.created_at);
    const under = underOf(String(row.agent), String(row.subscription ?? row.agent));
    const reportedAt =
      row.commands_at === null || row.commands_under !== under ? null : Number(row.commands_at);
    const commands: AgentCommand[] =
      reportedAt === null ? [] : JSON.parse(String(report.get(botId)?.commands_json));
    const scan: Scan =
      row.status === "ready"
        ? scanFolder(root, botId, createdAt, budget)
        : {
            status: row.failure === "missing" ? "missing" : "unavailable",
            files: [],
            occupied: new Map(),
          };
    const machine: InventoryBot["machine"] =
      row.works_on === null
        ? { kind: "home" }
        : !access.manage
          ? { kind: "hidden" }
          : {
              kind: "worker",
              id: String(row.works_on),
              connected: access.connected(String(row.works_on)),
            };
    const room = SKILLS - skills.length;
    if (commands.length === COMMANDS_MAX && scan.status === "complete") scan.status = "partial";
    const found = associations(
      { engineId, botId, createdAt, under },
      scan,
      commands,
      access.manage && isOffered(row.agent),
      reportedAt !== null && commands.length < COMMANDS_MAX,
    );
    if (found.length > room) {
      if (scan.status === "complete") scan.status = "partial";
      for (const skill of found) skill.editable = false;
    }
    if (scan.status !== "complete") partial = true;
    bots.push({ botId, reportedAt, scan: scan.status, machine });
    skills.push(...found.slice(0, room));
  }
  const revision = digest([engineId, partial, bots, skills]);
  const cursor = (at: number) => at + "." + digest([access.key, revision, at]);
  const offset = after === null ? 0 : Number(after.split(".")[0]);
  const size = bots.length + skills.length;
  if (after !== null && (offset >= size || cursor(offset) !== after))
    return { refused: "The skill inventory changed. Start again." };
  const end = offset + limit;
  return {
    value: {
      engineId,
      sequence,
      revision,
      offset,
      partial,
      next: end < size ? cursor(end) : null,
      bots: bots.slice(offset, end),
      skills: skills.slice(Math.max(0, offset - bots.length), Math.max(0, end - bots.length)),
    },
  };
}

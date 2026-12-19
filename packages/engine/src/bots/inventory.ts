// A read of the connected home. No snapshot survives the request. Rechecking the bounded
// inventory on a continuation catches external file changes even without a new shell sequence.
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  opendirSync,
  openSync,
  type BigIntStats,
} from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { COMMANDS_MAX, type AgentCommand } from "@clawtrate/agents";
import { headSequence } from "../log.ts";
import {
  BOT_FILE_MAX_BYTES,
  isOffered,
  KNOWN_AGENTS,
  type InventoryBot,
  type InventorySkill,
  type Payload,
  type SkillInventory,
} from "../wire/frames.ts";
import { entryAt, hashText, isDeviceName, readFile, seeFolder } from "./files.ts";
import { BOT_FOLDER, parseBot } from "./bot.ts";
import { underOf } from "./agent-commands.ts";
import { BOT_JSON_MAX_BYTES } from "./index.ts";
import {
  folded,
  isEngineSkillEntry,
  isSkillName,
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

type Local = Pick<InventorySkill, "name" | "fileVersion"> & {
  place: NonNullable<InventorySkill["place"]>;
};
interface Scan {
  status: InventoryBot["scan"];
  files: Local[];
  /** All spellings count, even when a name cannot be used as a path. */
  occupied: Map<string, number>;
}

type Budget = { left: number };

const sameDirectory = (a: BigIntStats, b: BigIntStats) =>
  b.isDirectory() && a.dev === b.dev && a.ino === b.ino;

/**
 * Each path after the trusted bots root is exactly one name under a held directory.
 * Linux exposes the descriptor itself. macOS exposes the volume and file id, kept live
 * by the descriptor. Verify that reference before using it, with no path-based fallback.
 * Publish the result only while the same directory still occupies its original name.
 */
function inDirectory<T>(path: string, use: (held: string) => T): T | undefined {
  if (process.platform !== "linux" && process.platform !== "darwin")
    throw new Error("No directory reference");
  const entry = lstatSync(path, { bigint: true, throwIfNoEntry: false });
  if (!entry) return undefined;
  if (!entry.isDirectory()) throw new Error("Not a directory");
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const opened = fstatSync(fd, { bigint: true });
    const held =
      process.platform === "linux"
        ? `/proc/self/fd/${fd}/.`
        : `/.vol/${opened.dev}/${opened.ino}/.`;
    if (!sameDirectory(entry, opened) || !sameDirectory(opened, lstatSync(held, { bigint: true })))
      throw new Error("Directory reference changed");
    const result = use(held);
    if (!sameDirectory(opened, lstatSync(path, { bigint: true })))
      throw new Error("Directory changed");
    return result;
  } finally {
    closeSync(fd);
  }
}

/** Charge each name immediately, including lookahead, even if a later check discards the root. */
function listRoot(held: string, budget: Budget): { names: string[]; partial: boolean } {
  const names: string[] = [];
  const dir = opendirSync(held, { bufferSize: 1 });
  try {
    while (budget.left > 0) {
      const entry = dir.readSync();
      if (!entry) return { names, partial: false };
      budget.left--;
      if (names.length === PLACE_ENTRIES_MAX) break;
      names.push(entry.name);
    }
    return { names, partial: true };
  } finally {
    dir.closeSync();
  }
}

const metadataVersion = (stat: BigIntStats) =>
  "stat-" + hashText([stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":"));

/** The owner's mode takes precedence even when the owner is also in the file's group. */
function hasReadBit(stat: BigIntStats): boolean {
  const uid = process.geteuid?.();
  if (uid === undefined) return false;
  if (uid === Number(stat.uid)) return (stat.mode & 0o400n) !== 0n;
  const gid = Number(stat.gid);
  const group = gid === process.getegid?.() || process.getgroups?.().includes(gid);
  return (stat.mode & (group ? 0o040n : 0o004n)) !== 0n;
}

/** Never open the skill, even to check a hard link. */
function skillVersion(held: string): string | null | undefined {
  try {
    const stat = lstatSync(join(held, "SKILL.md"), { bigint: true, throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > BOT_FILE_MAX_BYTES || !hasReadBit(stat))
      return null;
    return metadataVersion(stat);
  } catch {
    return null;
  }
}

function scanRoot(held: string, parts: readonly string[], budget: Budget): Scan {
  const { names, partial } = listRoot(held, budget);
  const result: Scan = { status: partial ? "partial" : "complete", files: [], occupied: new Map() };
  const place = parts.join("/") as Local["place"];
  for (const name of names.sort()) {
    if (place !== "skills" && isSkillName(name) && isEngineSkillEntry(held, parts, name)) continue;
    const key = folded(name);
    result.occupied.set(key, (result.occupied.get(key) ?? 0) + 1);
    if (!isSkillName(name)) continue;
    const path = join(held, name);
    try {
      const entry = entryAt(path);
      if (!entry || entry.isSymbolicLink()) {
        result.status = "partial";
        continue;
      }
      if (!entry.isDirectory()) continue;
      const fileVersion = inDirectory(path, skillVersion);
      if (fileVersion === null) result.status = "partial";
      if (fileVersion !== undefined) result.files.push({ name, place, fileVersion });
    } catch {
      // The root is still held and checked after the scan. Omit only the uncertain child.
      result.status = "partial";
    }
  }
  return result;
}

function scanBot(held: string, botId: string, createdAt: number, budget: Budget): Scan {
  const identityVersion = () =>
    metadataVersion(lstatSync(join(held, "bot.json"), { bigint: true }));
  const before = identityVersion();
  const folder = seeFolder(held);
  const identity = folder && readFile([folder], "bot.json", BOT_JSON_MAX_BYTES);
  if (!identity || parseBot(identity.text, botId, KNOWN_AGENTS)?.createdAt !== createdAt)
    throw new Error("Bot identity changed");
  const scan: Scan = { status: "complete", files: [], occupied: new Map() };
  for (const parts of [["skills"], ...SKILL_PLACES] as const) {
    if (!budget.left) {
      scan.status = "partial";
      break;
    }
    try {
      const inspect = (dir: string) => scanRoot(dir, parts, budget);
      const found =
        parts.length === 1
          ? inDirectory(join(held, parts[0]), inspect)
          : inDirectory(join(held, parts[0]), (parent) =>
              inDirectory(join(parent, parts[1]), inspect),
            );
      if (!found) continue;
      if (found.status !== "complete") scan.status = "partial";
      scan.files.push(...found.files);
      for (const [key, count] of found.occupied)
        scan.occupied.set(key, (scan.occupied.get(key) ?? 0) + count);
    } catch {
      scan.status = "partial";
    }
  }
  if (identityVersion() !== before) throw new Error("Bot identity changed");
  return scan;
}

function scanFolder(root: string, botId: string, createdAt: number, budget: Budget): Scan {
  const empty: Scan = { status: "unavailable", files: [], occupied: new Map() };
  if (!BOT_FOLDER.test(botId) || isDeviceName(botId)) return empty;
  if (!budget.left) return { ...empty, status: "partial" };
  try {
    return (
      inDirectory(root, (base) =>
        inDirectory(join(base, botId), (held) => scanBot(held, botId, createdAt, budget)),
      ) ?? { ...empty, status: "missing" }
    );
  } catch {
    return empty;
  }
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
  const localNames = new Set(scan.files.map((file) => file.name));
  for (const { name, place, fileVersion } of scan.files) {
    const report = reports.get(name);
    const key = folded(name);
    const conflict =
      (scan.occupied.get(key) ?? 0) > 1 || (spellings.get(key) ?? 0) > (report ? 1 : 0);
    const matched = !conflict && scan.status === "complete" ? report : undefined;
    if (matched) reports.delete(name);
    rows.push({
      id: digest([engineId, botId, createdAt, place, name]),
      botId,
      name,
      place,
      fileVersion,
      source: conflict
        ? "conflict"
        : fileVersion === null
          ? "unreadable"
          : matched
            ? "both"
            : "local",
      reported: matched
        ? true
        : conflict || scan.status !== "complete" || !completeReport
          ? null
          : false,
      description: matched?.description ?? null,
      editable:
        canEdit &&
        place === "skills" &&
        fileVersion !== null &&
        !conflict &&
        scan.status === "complete",
    });
  }
  for (const { name, description } of reports.values()) {
    const key = folded(name);
    const occupied = scan.occupied.get(key) ?? 0;
    const conflict =
      occupied > 1 || (occupied === 1 && !localNames.has(name)) || (spellings.get(key) ?? 0) > 1;
    rows.push({
      id: digest([engineId, botId, createdAt, null, under, name]),
      botId,
      name,
      place: null,
      fileVersion: null,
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
    const collect = () =>
      associations(
        { engineId, botId, createdAt, under },
        scan,
        commands,
        access.manage && isOffered(row.agent),
        reportedAt !== null && commands.length < COMMANDS_MAX,
      );
    let found = collect();
    // A cut bot must carry the same uncertainty as a cut directory, including on earlier rows.
    if (found.length > room && scan.status === "complete") {
      scan.status = "partial";
      found = collect();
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

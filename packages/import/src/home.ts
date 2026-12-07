import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { normalizeAgentId } from "./agent-id.ts";
import { countChats, readChats } from "./chats.ts";
import { readConfig, type AgentEntry, type HomeConfig } from "./config.ts";
import { withDatabase } from "./database.ts";
import { WHY, entries, findInside, isDir, readText } from "./files.ts";
import { parseIdentity } from "./identity.ts";
import { builtRoot, checkRoot, homePolicy, type HomePolicy, type Root } from "./roots.ts";
import { readSchedules } from "./schedules.ts";
import { readSkills } from "./skills.ts";
import type { OpenClawBot, OpenClawHome, Skipped } from "./types.ts";
import { readPicture, readWorkspaceFiles } from "./workspace.ts";

const MAX_IDENTITY_BYTES = 4 * 1024 * 1024;
const STATE_DB = "state/openclaw.sqlite";
const agentDb = (id: string) => `agents/${id}/agent/openclaw-agent.sqlite`;

export type ReadOptions = {
  /** The person's home folder, for settings that name a folder with `~`. Without it, such a folder is skipped. */
  home?: string;
};

type Context = {
  dir: string;
  homeId: string;
  policy: HomePolicy;
  options: ReadOptions;
  skipped: Skipped[];
};

/**
 * Reads the OpenClaw home at `dir` without changing it: its bots, their files, skills and past
 * chats, and its schedules, with everything it left behind in `skipped`.
 */
export function readOpenClawHome(dir: string, options: ReadOptions = {}): OpenClawHome {
  const skipped: Skipped[] = [];
  const homeId = createHash("sha256").update(realpathSync(dir)).digest("hex").slice(0, 16);
  const context: Context = { dir, homeId, policy: homePolicy(dir), options, skipped };
  const config = readConfig(dir, skipped);
  const bots = config ? readBots(context, config) : [];
  const read = withDatabase(dir, STATE_DB, "state", (db, path) =>
    readSchedules(
      db,
      dir,
      homeId,
      path,
      {
        ...(config?.cronStore === undefined ? {} : { configured: config.cronStore }),
        ...(options.home === undefined ? {} : { userHome: options.home }),
      },
      skipped,
    ),
  );
  if ("why" in read && read.why !== WHY.missing) {
    skipped.push({ what: "database", where: join(dir, STATE_DB), why: read.why });
  }
  const schedules = "why" in read ? [] : read;
  return {
    dir,
    id: homeId,
    ...(config?.version === undefined ? {} : { version: config.version }),
    bots,
    schedules,
    skipped,
  };
}

function readBots(context: Context, config: HomeConfig): OpenClawBot[] {
  const { skipped } = context;
  // No roster at all: OpenClaw's one implied bot, `main`.
  const listed: AgentEntry[] = config.entries ?? [{ id: "main", identity: {}, isDefault: false }];
  const roster = new Map<string, AgentEntry>();
  for (const entry of listed) {
    const id = normalizeAgentId(entry.id);
    if (roster.has(id))
      skipped.push({ what: "bot", where: id, why: "a second entry for this bot" });
    else roster.set(id, entry);
  }
  const marked = config.explicitOwnership ? [] : listed.filter((entry) => entry.isDefault);
  const defaultId =
    marked.length === 1
      ? normalizeAgentId(marked[0]?.id)
      : roster.size === 1
        ? [...roster.keys()][0]
        : undefined;
  const bots: OpenClawBot[] = [];
  for (const [id, entry] of roster) {
    const workspace = workspaceOf(context, id, entry, config, id === defaultId);
    if ("why" in workspace) {
      skipped.push({ what: "bot workspace", where: workspace.where, why: workspace.why });
      continue;
    }
    bots.push(readBot(context, id, entry, workspace));
  }
  reportRemovedBots(context, roster);
  return bots;
}

/** Folders under `agents/` with chats but no bot in the settings. */
function reportRemovedBots(context: Context, roster: Map<string, AgentEntry>): void {
  const agents = findInside(context.dir, "agents");
  if (!isDir(agents)) return;
  for (const entry of entries(agents.path)) {
    if (!entry.isDirectory() || roster.has(entry.name)) continue;
    const chats = countChats(context.dir, agentDb(entry.name));
    if (typeof chats === "object" && chats.why === WHY.missing) continue;
    const why =
      typeof chats === "number"
        ? `removed from the settings, with ${chats} ${chats === 1 ? "chat" : "chats"}`
        : chats.why;
    context.skipped.push({ what: "bot", where: join(agents.path, entry.name), why });
  }
}

function readBot(
  context: Context,
  id: string,
  entry: AgentEntry,
  workspace: { path: string; outside: boolean },
): OpenClawBot {
  const { dir, skipped } = context;
  const identityText = readText(workspace.path, "IDENTITY.md", MAX_IDENTITY_BYTES);
  const file = identityText === undefined ? {} : parseIdentity(identityText);
  const configured = entry.identity;
  const emoji = configured.emoji ?? file.emoji;
  const theme = configured.theme ?? file.theme;
  const picture = readPicture(configured.avatar ?? file.avatar, workspace.path, skipped);
  const agentDir = entry.agentDir
    ? named(context, entry.agentDir)
    : builtRoot(context.policy, dir, `agents/${id}/agent`);
  if ("why" in agentDir && agentDir.why !== WHY.missing) {
    skipped.push({ what: "agent folder", where: id, why: agentDir.why });
  }
  const skills = readSkills(
    [
      { from: "workspace", root: workspace.path, rel: "skills" },
      { from: "project", root: workspace.path, rel: ".agents/skills" },
      ...("path" in agentDir
        ? [{ from: "agent" as const, root: agentDir.path, rel: "skills" }]
        : []),
      { from: "home", root: dir, rel: "skills" },
    ],
    skipped,
  );
  const legacy = findInside(dir, `agents/${id}/sessions`);
  if ("stat" in legacy)
    skipped.push({ what: "older chat files", where: legacy.path, why: WHY.notTaken });
  const owner = { home: context.homeId, agent: id };
  return {
    source: owner,
    id,
    name: configured.name ?? file.name ?? entry.name ?? id,
    ...(emoji === undefined ? {} : { emoji }),
    ...(theme === undefined ? {} : { theme }),
    ...(picture === undefined ? {} : { picture }),
    workspace: workspace.path,
    ...("path" in agentDir ? { agentDir: agentDir.path } : {}),
    files: readWorkspaceFiles(workspace.path, skipped, workspace.outside),
    skills,
    chats: readChats(dir, agentDb(id), owner, skipped),
  };
}

type Placed = { path: string; outside: boolean } | { why: string; where: string };

/** OpenClaw's order: the entry's own; the default bot's shared one; else one per bot beside it. */
function workspaceOf(
  context: Context,
  id: string,
  entry: AgentEntry,
  config: HomeConfig,
  isDefault: boolean,
): Placed {
  const { dir, policy } = context;
  const place = (root: Root, where: string): Placed =>
    "why" in root ? { why: root.why, where } : root;
  if (entry.workspace) return place(named(context, entry.workspace), entry.workspace);
  const shared = config.defaultWorkspace;
  if (isDefault) {
    return shared
      ? place(named(context, shared), shared)
      : place(builtRoot(policy, dir, "workspace"), join(dir, "workspace"));
  }
  if (!shared)
    return place(builtRoot(policy, dir, `workspace-${id}`), join(dir, `workspace-${id}`));
  const base = named(context, shared);
  return "why" in base
    ? { why: base.why, where: shared }
    : place(builtRoot(policy, base.path, id), join(base.path, id));
}

/**
 * A folder the settings name. It may be anywhere on the disk, because the person's settings put
 * it there; it is still refused when it is, or is inside, a folder the reader never opens.
 */
function named(context: Context, path: string): Root {
  if (path === "~" || path.startsWith("~/")) {
    if (context.options.home === undefined) return { why: "a folder under the home folder" };
    return checkRoot(context.policy, join(context.options.home, path.slice(1)));
  }
  return isAbsolute(path) ? checkRoot(context.policy, path) : { why: "a relative folder" };
}

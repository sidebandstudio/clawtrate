import { createHash } from "node:crypto";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { readChats } from "./chats.ts";
import { readConfig, type AgentEntry, type HomeConfig } from "./config.ts";
import { openDatabase } from "./database.ts";
import { WHY, findInside, readText, skipUnlessMissing } from "./files.ts";
import { parseIdentity } from "./identity.ts";
import { readSchedules } from "./schedules.ts";
import { readSkills } from "./skills.ts";
import type { OpenClawBot, OpenClawHome, Skipped } from "./types.ts";
import { readPicture, readWorkspaceFiles } from "./workspace.ts";

const MAX_IDENTITY_BYTES = 4 * 1024 * 1024;
/** An agent id is a folder name in the home. */
const AGENT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

export type ReadOptions = {
  /** The person's home folder, for settings that name a folder with `~`. Without it, such a folder is skipped. */
  home?: string;
};

/**
 * Reads the OpenClaw home at `dir` without changing it: its bots, their files, skills and past
 * chats, and its schedules, with everything it left behind in `skipped`.
 */
export function readOpenClawHome(dir: string, options: ReadOptions = {}): OpenClawHome {
  const skipped: Skipped[] = [];
  const id = createHash("sha256").update(realpathSync(dir)).digest("hex").slice(0, 16);
  const config = readConfig(dir, skipped);
  const bots = config ? readBots(dir, id, config, options, skipped) : [];
  const state = openDatabase(dir, "state/openclaw.sqlite", "state", skipped);
  let schedules: OpenClawHome["schedules"] = [];
  if (state) {
    try {
      schedules = readSchedules(state, id, join(dir, "state/openclaw.sqlite"), skipped);
    } finally {
      state.close();
    }
  }
  return {
    dir,
    id,
    ...(config?.version === undefined ? {} : { version: config.version }),
    bots,
    schedules,
    skipped,
  };
}

function readBots(
  dir: string,
  home: string,
  config: HomeConfig,
  options: ReadOptions,
  skipped: Skipped[],
): OpenClawBot[] {
  const entries: [string, AgentEntry | undefined][] = config.entries.size
    ? [...config.entries]
    : [["main", undefined]];
  const marked = config.explicitOwnership ? [] : entries.filter(([, entry]) => entry?.isDefault);
  const defaultId =
    marked.length === 1 ? marked[0]?.[0] : entries.length === 1 ? entries[0]?.[0] : undefined;
  const bots: OpenClawBot[] = [];
  for (const [id, entry] of entries) {
    if (!AGENT_ID.test(id)) {
      skipped.push({
        what: "bot",
        where: join(dir, "openclaw.json"),
        why: "an agent id that is not a folder name",
      });
      continue;
    }
    const workspace = workspaceOf(dir, id, entry, config, id === defaultId, options);
    const agentDir = entry?.agentDir
      ? userPath(entry.agentDir, options)
      : join(dir, "agents", id, "agent");
    if (
      typeof workspace !== "string" ||
      !statSync(workspace, { throwIfNoEntry: false })?.isDirectory()
    ) {
      const why = typeof workspace === "string" ? WHY.missing : workspace.why;
      skipped.push({
        what: "bot workspace",
        where: typeof workspace === "string" ? workspace : id,
        why,
      });
      continue;
    }
    bots.push(readBot(dir, home, id, entry, workspace, agentDir, skipped));
  }
  return bots;
}

function readBot(
  dir: string,
  home: string,
  id: string,
  entry: AgentEntry | undefined,
  workspace: string,
  agentDir: string | { why: string },
  skipped: Skipped[],
): OpenClawBot {
  const identityText = readText(workspace, "IDENTITY.md", MAX_IDENTITY_BYTES);
  const file = identityText === undefined ? {} : parseIdentity(identityText);
  const configured = entry?.identity ?? {};
  const emoji = configured.emoji ?? file.emoji;
  const theme = configured.theme ?? file.theme;
  const picture = readPicture(configured.avatar ?? file.avatar, workspace, skipped);
  if (typeof agentDir !== "string")
    skipped.push({ what: "agent folder", where: id, why: agentDir.why });
  const skills = readSkills(
    [
      { from: "workspace", root: workspace, rel: "skills" },
      { from: "project", root: workspace, rel: ".agents/skills" },
      ...(typeof agentDir === "string"
        ? [{ from: "agent" as const, root: agentDir, rel: "skills" }]
        : []),
      { from: "home", root: dir, rel: "skills" },
    ],
    skipped,
  );
  const legacy = findInside(dir, `agents/${id}/sessions`);
  if ("stat" in legacy)
    skipped.push({ what: "older chat files", where: legacy.path, why: WHY.notTaken });
  else skipUnlessMissing(skipped, "older chat files", join(dir, "agents", id, "sessions"), legacy);
  const owner = { home, agent: id };
  const rel = `agents/${id}/agent/openclaw-agent.sqlite`;
  const db = openDatabase(dir, rel, "agent", skipped);
  let chats: OpenClawBot["chats"] = [];
  if (db) {
    try {
      chats = readChats(db, join(dir, rel), owner, skipped);
    } finally {
      db.close();
    }
  }
  return {
    source: owner,
    id,
    name: configured.name ?? file.name ?? entry?.name ?? id,
    ...(emoji === undefined ? {} : { emoji }),
    ...(theme === undefined ? {} : { theme }),
    ...(picture === undefined ? {} : { picture }),
    workspace,
    ...(typeof agentDir === "string" ? { agentDir } : {}),
    files: readWorkspaceFiles(workspace, skipped),
    skills,
    chats,
  };
}

/** OpenClaw's order: the entry's own; the default bot's shared one; else one per bot beside it. */
function workspaceOf(
  dir: string,
  id: string,
  entry: AgentEntry | undefined,
  config: HomeConfig,
  isDefault: boolean,
  options: ReadOptions,
): string | { why: string } {
  if (entry?.workspace) return userPath(entry.workspace, options);
  const shared =
    config.defaultWorkspace === undefined ? undefined : userPath(config.defaultWorkspace, options);
  if (typeof shared === "object") return shared;
  if (isDefault) return shared ?? join(dir, "workspace");
  return shared === undefined ? join(dir, `workspace-${id}`) : join(shared, id);
}

/** A folder named in the settings: absolute, or under `~` when the caller gave the home folder. */
function userPath(path: string, options: ReadOptions): string | { why: string } {
  if (path === "~" || path.startsWith("~/")) {
    return options.home === undefined
      ? { why: "a folder under the home folder" }
      : join(options.home, path.slice(1));
  }
  return isAbsolute(path) ? path : { why: "a relative folder" };
}

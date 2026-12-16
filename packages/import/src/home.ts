import { createHash } from "node:crypto";
import { readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { normalizeAgentId } from "./agent-id.ts";
import { countChats, readChats } from "./chats.ts";
import { readConfig, type AgentEntry, type HomeConfig } from "./config.ts";
import { withDatabase, type GaveUp } from "./database.ts";
import { readFileChats } from "./file-chats.ts";
import { WHY, listInside, localPath, readText, seeRoot, staysLocal, stillLeads } from "./files.ts";
import { parseIdentity } from "./identity.ts";
import { builtRoot, checkRoot, homePolicy, type HomePolicy, type Root } from "./roots.ts";
import { readSchedules } from "./schedules.ts";
import { readSkills } from "./skills.ts";
import type {
  ChatStore,
  LeftReason,
  OpenClawBot,
  OpenClawHome,
  OpenClawHomeRead,
  OpenClawSummary,
  RootSeen,
  Skipped,
  UnreadableHome,
} from "./types.ts";
import { readPicture, readWorkspaceFiles } from "./workspace.ts";

const MAX_IDENTITY_BYTES = 4 * 1024 * 1024;
/** What a bot's chats that weren't read are counted under. */
const CHATS_LEFT = new Set<LeftReason>(["unreadableChats", "unreadableStores", "storesFromNewer"]);

const STATE_DB = "state/openclaw.sqlite";
const AGENT_DB = "openclaw-agent.sqlite";
const agentDb = (id: string) => `agents/${id}/agent/${AGENT_DB}`;

export type ReadOptions = {
  /** The person's home folder, for settings that name a folder with `~`. Without it, such a folder is skipped. */
  home?: string;
  /**
   * Check every chat archive against its hash while reading the home, so the summary counts a
   * bad one before any message is read (the default). False leaves each part to be checked when
   * its chat's messages are read, and counted then.
   */
  checkArchives?: boolean;
  /**
   * `OPENCLAW_WORKSPACE_DIR` as OpenClaw is run with it: the default bot's workspace when the
   * settings name none (absolute, or under the home folder with `~`). Without it, the home's own
   * `workspace` folder, as OpenClaw's own default for the home it runs on.
   */
  workspaceDir?: string;
};

type Context = {
  dir: string;
  /** Where the home led when the read began: every folder the reader names in it is its own. */
  seen: RootSeen;
  homeId: string;
  policy: HomePolicy;
  options: ReadOptions;
  skipped: Skipped[];
  /** The databases this read gave up on, for as long as its chats are read. */
  gaveUp: GaveUp;
  /** The folders taken as given, with where each led then (`OpenClawHome.roots`). */
  roots: Record<string, RootSeen>;
};

/**
 * Reads the OpenClaw home at `dir` without changing it: its bots, their files, skills and past
 * chats, and its schedules, with everything it left behind in `skipped`.
 */
export function readOpenClawHome(dir: string, options: ReadOptions = {}): OpenClawHomeRead {
  if (!staysLocal(dir)) throw new Error(`${dir} is ${WHY.notLocal}`);
  const seen = seeRoot(dir);
  if (seen === undefined) throw new Error(`${dir} is not a folder`);
  const skipped: Skipped[] = [];
  const homeId = createHash("sha256").update(seen.real).digest("hex").slice(0, 16);
  const gaveUp: GaveUp = new Set();
  const roots: Record<string, RootSeen> = { [dir]: seen };
  const context: Context = {
    dir,
    seen,
    homeId,
    policy: homePolicy(dir, seen),
    options,
    skipped,
    gaveUp,
    roots,
  };
  const config = readConfig(dir, seen, skipped);
  // A link put in place of the home since it was seen leads to other settings.
  if (!stillLeads(dir, seen)) throw new Error(`${dir} no longer leads where it did`);
  const { bots, defaultId, hidden } = config ? readBots(context, config) : { bots: [] };
  const read = withDatabase(
    dir,
    seen,
    STATE_DB,
    "state",
    (db, path) => {
      // A busy database runs this again, so what it leaves is kept apart until it returns.
      const left: Skipped[] = [];
      const schedules = readSchedules(
        db,
        dir,
        homeId,
        path,
        {
          ...(config?.cronStore === undefined ? {} : { configured: config.cronStore }),
          ...(options.home === undefined ? {} : { userHome: options.home }),
        },
        left,
      );
      return { schedules, left };
    },
    gaveUp,
  );
  if ("why" in read && read.why !== WHY.missing) {
    skipped.push({ what: "database", where: join(dir, STATE_DB), why: read.why });
  }
  if (!("why" in read)) skipped.push(...read.left);
  const schedules = "why" in read ? [] : read.schedules;
  // The gateway's own bot, beside others, was never shown, so it isn't a bot to bring over; one
  // with chats of its own, read or not, or a routine of its own still is.
  if (hidden !== undefined) {
    const owns = (agent: string | undefined) => (agent ?? defaultId) === hidden.id;
    const routines =
      schedules.some((schedule) => owns(schedule.agentId)) ||
      skipped.some((each) => each.left === "scheduleKinds" && owns(each.bot));
    if (!routines) {
      bots.splice(
        bots.findIndex((bot) => bot.id === hidden.id),
        1,
      );
      skipped.splice(hidden.from, hidden.to - hidden.from);
    }
  }
  const home = {
    dir,
    id: homeId,
    ...(config?.version === undefined ? {} : { version: config.version }),
    bots,
    schedules,
    ...(defaultId === undefined ? {} : { defaultBot: defaultId }),
    skipped,
    roots,
  };
  return { ...home, summary: summarize(home) };
}

/**
 * Whether the OpenClaw home at `dir` can be read, at the cost of a listing: its folder and its
 * settings. No database, chat, file or archive is opened: a bot's database that can't be read
 * leaves that bot's chats behind, counted, and never the home.
 */
export const canReadOpenClawHome = (dir: string): boolean =>
  whyCantReadOpenClawHome(dir) === undefined;

/**
 * Why `canReadOpenClawHome` says no: its folder can't be listed, or is on a network share or a
 * device (`staysLocal`), or its settings can't be read.
 */
export function whyCantReadOpenClawHome(dir: string): UnreadableHome | undefined {
  if (!staysLocal(dir)) return "folder";
  try {
    realpathSync(dir);
    readdirSync(dir);
  } catch {
    return "folder";
  }
  const seen = seeRoot(dir);
  if (seen === undefined) return "folder";
  try {
    return readConfig(dir, seen, []) === undefined ? "settings" : undefined;
  } catch {
    return "settings";
  }
}

/**
 * The counts a screen shows, from `home` as it now stands: call it again after reading messages
 * to count what was found then. A schedule naming no bot is the default bot's, as in OpenClaw.
 */
export function summarize(home: OpenClawHome): OpenClawSummary {
  const { bots, schedules, skipped, defaultBot } = home;
  const ownerOf = (agent: string | undefined) => agent ?? defaultBot;
  const each = bots.map((bot) => {
    const owns = (agent: string | undefined) => ownerOf(agent) === bot.id;
    const left: Record<LeftReason, number> = {
      archivedMessages: 0,
      unreadableChats: 0,
      unreadableStores: 0,
      storesFromNewer: 0,
      scheduleKinds: 0,
      linkedFiles: 0,
      messagesNotReadYet: 0,
      eventsOverLimit: 0,
      workspacesNotFound: 0,
    };
    const counted = [
      ...skipped.filter((entry) => owns(entry.bot)),
      ...bot.chats.flatMap((chat) => chat.skipped),
    ];
    for (const entry of counted) if (entry.left) left[entry.left] += entry.count ?? 1;
    return {
      id: bot.id,
      files: bot.files.length,
      skills: bot.skills.length,
      schedules: schedules.filter((schedule) => owns(schedule.agentId)).length,
      chats: bot.chats.length,
      left,
    };
  });
  const skippedBots = skipped.filter((entry) => entry.what === "bot").length;
  const found = new Set(bots.map((bot) => bot.id));
  const noBot = (agent: string | undefined) => !found.has(ownerOf(agent) ?? "");
  return {
    bots: { found: bots.length, skipped: skippedBots },
    each,
    noBot: {
      schedules: schedules.filter((schedule) => noBot(schedule.agentId)).length,
      scheduleKinds: skipped
        .filter((entry) => entry.left === "scheduleKinds" && noBot(entry.bot))
        .reduce((total, entry) => total + (entry.count ?? 1), 0),
    },
  };
}

function readBots(
  context: Context,
  config: HomeConfig,
): {
  bots: OpenClawBot[];
  /** The bot a schedule naming none runs on: OpenClaw's default, else its system agent. */
  defaultId?: string;
  /** The gateway's own bot with no chats, and what reading it left in `skipped`, from and to. */
  hidden?: { id: string; from: number; to: number };
} {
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
  const gatewayBot = gatewayBotOf(config, roster, defaultId);
  let hidden: { id: string; from: number; to: number } | undefined;
  const bots: OpenClawBot[] = [];
  for (const [id, entry] of roster) {
    // What reading this bot leaves behind, dropped with it if it is left out.
    const mark = skipped.length;
    const workspace = workspaceOf(context, id, entry, config, id === defaultId);
    // A workspace not on this computer, or not read: the bot still comes, with its chats and
    // the skills outside the workspace, and the folder is counted.
    if ("why" in workspace)
      skipped.push({
        what: "bot workspace",
        where: workspace.where,
        why: workspace.why,
        left: "workspacesNotFound",
        count: 1,
        bot: id,
      });
    const bot = readBot(context, id, entry, "why" in workspace ? undefined : workspace);
    // Left out once the routines are read, unless it has one (readOpenClawHome).
    const chatsLeft = skipped.slice(mark).some((each) => each.left && CHATS_LEFT.has(each.left));
    if (id === gatewayBot && roster.size > 1 && bot.chats.length === 0 && !chatsLeft)
      hidden = { id, from: mark, to: skipped.length };
    const model = entry.model ?? config.defaultModel;
    bots.push(model === undefined ? bot : { ...bot, model });
  }
  reportRemovedBots(context, roster);
  return {
    bots,
    ...(gatewayBot === undefined ? {} : { defaultId: gatewayBot }),
    ...(hidden === undefined ? {} : { hidden }),
  };
}

/**
 * The bot OpenClaw's `agents.list` names as the gateway's own (src/gateway/agent-list.ts,
 * `resolveGatewayAgentSelectionState`): its default bot, else the system agent an explicit roster
 * names. Undefined when it names none and a person picks the bot (`selectionRequired`).
 */
function gatewayBotOf(
  config: HomeConfig,
  roster: Map<string, AgentEntry>,
  defaultId: string | undefined,
): string | undefined {
  if (defaultId !== undefined) return defaultId;
  const named = config.explicitOwnership ? config.systemAgent : undefined;
  const id = named === undefined ? undefined : normalizeAgentId(named);
  return id !== undefined && roster.has(id) ? id : undefined;
}

/**
 * Folders under `agents/` with chats but no bot in the settings. The folder is listed only while
 * it is the home's own (`listInside`): one that is a link is never listed.
 */
function reportRemovedBots(context: Context, roster: Map<string, AgentEntry>): void {
  const listed = listInside(context.dir, context.seen, "agents");
  if (!Array.isArray(listed)) return;
  for (const entry of listed) {
    if (!entry.isDirectory() || roster.has(entry.name)) continue;
    const chats = countChats(context.dir, context.seen, agentDb(entry.name), context.gaveUp);
    if (typeof chats === "object" && chats.why === WHY.missing) continue;
    const why =
      typeof chats === "number"
        ? `removed from the settings, with ${chats} ${chats === 1 ? "chat" : "chats"}`
        : chats.why;
    context.skipped.push({ what: "bot", where: join(context.dir, "agents", entry.name), why });
  }
}

function readBot(
  context: Context,
  id: string,
  entry: AgentEntry,
  workspace: { path: string; outside: boolean; seen: RootSeen } | undefined,
): OpenClawBot {
  const { dir } = context;
  // This bot's own: tagged with it below, for the summary.
  const skipped: Skipped[] = [];
  const identityText =
    workspace && readText(workspace.path, workspace.seen, "IDENTITY.md", MAX_IDENTITY_BYTES);
  const file = identityText ? parseIdentity(identityText) : {};
  const configured = entry.identity;
  const emoji = configured.emoji ?? file.emoji;
  const theme = configured.theme ?? file.theme;
  const avatar = configured.avatar ?? file.avatar;
  // Without a workspace, only a picture that is an address comes.
  const picture = readPicture(avatar, workspace, skipped);
  const standard = builtRoot(context.policy, dir, context.seen, `agents/${id}/agent`);
  const agentDir = entry.agentDir ? named(context, entry.agentDir) : standard;
  if ("why" in agentDir && agentDir.why !== WHY.missing) {
    skipped.push({ what: "agent folder", where: id, why: agentDir.why });
  }
  if (workspace) context.roots[workspace.path] ??= workspace.seen;
  if ("path" in agentDir) context.roots[agentDir.path] ??= agentDir.seen;
  // The home's own skills, as a folder the reader builds: refused where a Codex home may be it.
  const homeSkills = builtRoot(context.policy, dir, context.seen, "skills");
  const skills = readSkills(
    [
      ...(workspace
        ? [
            {
              from: "workspace" as const,
              root: workspace.path,
              seen: workspace.seen,
              rel: "skills",
            },
            {
              from: "project" as const,
              root: workspace.path,
              seen: workspace.seen,
              rel: ".agents/skills",
            },
          ]
        : []),
      ...("path" in agentDir
        ? [{ from: "agent" as const, root: agentDir.path, seen: agentDir.seen, rel: "skills" }]
        : []),
      ...("path" in homeSkills
        ? [{ from: "home" as const, root: homeSkills.path, seen: homeSkills.seen, rel: "" }]
        : []),
    ],
    skipped,
  );
  if ("why" in homeSkills && homeSkills.why !== WHY.missing)
    skipped.push({ what: "skills", where: join(dir, "skills"), why: homeSkills.why });
  const owner = { home: context.homeId, agent: id };
  const files = workspace ? readWorkspaceFiles(workspace, skipped) : [];
  // Chat keys and window ids in the database: a file chat among them is not read twice.
  const ids = { keys: new Set<string>(), windows: new Set<string>() };
  const chatStores: ChatStore[] = [];
  // A bot whose settings move its agent folder keeps its database there (`<agentDir>/
  // openclaw-agent.sqlite`), read first; its archive files are looked for in the home's
  // `agents/<id>/sessions/cold`, where the default layout keeps them. The database where OpenClaw
  // keeps it by default is read too, after: a chat both hold comes from the moved one alone.
  const chatOptions = {
    gaveUp: context.gaveUp,
    stores: chatStores,
    ...(context.options.checkArchives === undefined
      ? {}
      : { checkArchives: context.options.checkArchives }),
  };
  const given = entry.agentDir !== undefined && "path" in agentDir ? agentDir : undefined;
  // Set to the default folder itself: read once.
  const moved =
    given && ("why" in standard || given.seen.real !== standard.seen.real) ? given : undefined;
  // Each read, now and when a chat's messages are read later, only while the folder it is read
  // from still leads where it was seen.
  const chats =
    moved === undefined
      ? []
      : readChats(moved.path, moved.seen, AGENT_DB, owner, skipped, ids, {
          ...chatOptions,
          cold: { root: dir, seen: context.seen, rel: `agents/${id}/sessions/cold` },
        });
  if ("path" in standard) {
    // Keep the walk from the home, including its no-link check, on every page.
    const seen = { ...context.seen, child: { path: standard.path, id: standard.seen.id } };
    chats.push(...readChats(dir, seen, agentDb(id), owner, skipped, ids, chatOptions));
  } else if (standard.why !== WHY.missing) {
    skipped.push({
      what: "database",
      where: join(dir, agentDb(id)),
      why: standard.why,
      left: "unreadableStores",
      count: 1,
    });
  }
  chats.push(...readFileChats(dir, context.seen, owner, ids, skipped));
  context.skipped.push(...skipped.map((entry) => (entry.left ? { ...entry, bot: id } : entry)));
  return {
    source: owner,
    id,
    name: configured.name ?? file.name ?? entry.name ?? id,
    ...(emoji === undefined ? {} : { emoji }),
    ...(theme === undefined ? {} : { theme }),
    ...(picture === undefined ? {} : { picture }),
    ...(workspace === undefined ? {} : { workspace: workspace.path }),
    ...("path" in agentDir ? { agentDir: agentDir.path } : {}),
    copyRoots: {
      ...(workspace ? { workspace } : {}),
      ...("path" in agentDir ? { agent: agentDir } : {}),
      ...(moved && "path" in standard ? { defaultAgent: standard } : {}),
      ...("path" in homeSkills ? { homeSkills } : {}),
    },
    files,
    skills,
    chats,
    chatStores,
  };
}

type Placed = { path: string; outside: boolean; seen: RootSeen } | { why: string; where: string };

/** OpenClaw's order: the entry's own; the default bot's shared one; else one per bot beside it. */
function workspaceOf(
  context: Context,
  id: string,
  entry: AgentEntry,
  config: HomeConfig,
  isDefault: boolean,
): Placed {
  const { dir, policy, seen } = context;
  const place = (root: Root, where: string): Placed =>
    "why" in root ? { why: root.why, where } : root;
  if (entry.workspace) return place(named(context, entry.workspace), entry.workspace);
  const shared = config.defaultWorkspace;
  if (isDefault) {
    if (shared) return place(named(context, shared), shared);
    const moved = context.options.workspaceDir?.trim();
    return moved
      ? place(named(context, moved), moved)
      : place(builtRoot(policy, dir, seen, "workspace"), join(dir, "workspace"));
  }
  if (!shared)
    return place(builtRoot(policy, dir, seen, `workspace-${id}`), join(dir, `workspace-${id}`));
  const base = named(context, shared);
  return "why" in base
    ? { why: base.why, where: shared }
    : place(builtRoot(policy, base.path, base.seen, id), join(base.path, id));
}

/**
 * A folder the settings name. It may be anywhere on the disk, because the person's settings put
 * it there; it is still refused when it is, or is inside, a folder the reader never opens, or
 * can't be shown not to be, as when the home's `agents` folder is a link (`checkRoot`). On
 * Windows, OpenClaw also takes `~\` for the home folder, and one on a network share or a device,
 * or that a link on the way leads to one, is refused before it is opened (`staysLocal`); the
 * spelling checked is the one read (`localPath`). The home folder's own text is checked before
 * anything is joined to it, since joining makes an incomplete prefix such as `//` a drive's path.
 */
function named(context: Context, path: string): Root {
  let at: string;
  if (
    path === "~" ||
    path.startsWith("~/") ||
    (process.platform === "win32" && path.startsWith("~\\"))
  ) {
    if (context.options.home === undefined) return { why: "a folder under the home folder" };
    const home = localPath(context.options.home);
    if (home === undefined) return { why: WHY.notLocal };
    at = join(home, path.slice(1));
  } else if (isAbsolute(path)) {
    at = path;
  } else {
    return { why: "a relative folder" };
  }
  const local = localPath(at);
  return local === undefined ? { why: WHY.notLocal } : checkRoot(context.policy, local);
}

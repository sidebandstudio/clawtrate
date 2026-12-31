// What a connection is sent of the agent kinds: only those its app can read. An app names them as
// it connects (`connection.understands` with `agents`); one that names none, as every app released
// before it, reads Codex and Claude Code alone (`KINDS_READ_UNNAMED`). Such an app's fold has no
// title or name for another kind and throws on its subscription; and a bot on one, with no account
// it knows, it would show as broken. So that app is sent nothing of another kind: not its
// subscriptions, its agent rows, its place among the offered agents, its bots or those bots' tasks and apps.
// The bot runs on, untouched; only what that app is shown changes. A kind the engine adds later is
// left out the same way, with no change here.
import type { WidgetSummary } from "@clawtrate/core";
import type {
  AppSummary,
  ShellAgent,
  ShellBot,
  ShellConnection,
  ShellSubscription,
  ShellTask,
} from "./wire/frames.ts";

/** What of the shell carries an agent kind, directly or through its bot. */
interface KindsCarried {
  bots: ShellBot[];
  tasks: ShellTask[];
  apps?: AppSummary[];
  widgets?: WidgetSummary[];
  subscriptions: ShellSubscription[];
  connections?: ShellConnection[];
  agents?: ShellAgent[];
  offered?: string[];
}

/** The shell as an app that reads `kinds` is sent it; the same shell when it reads every kind in it. */
export function shellForKinds<T extends KindsCarried>(shell: T, kinds: ReadonlySet<string>): T {
  const reads = (agent: string) => kinds.has(agent);
  const left = new Set(shell.bots.filter((bot) => !reads(bot.agent)).map((bot) => bot.id));
  const unread =
    left.size > 0 ||
    shell.subscriptions.some((each) => !reads(each.agent)) ||
    shell.agents?.some((each) => !reads(each.agent)) === true ||
    shell.offered?.some((agent) => !reads(agent)) === true;
  if (!unread) return shell;
  return {
    ...shell,
    bots: shell.bots.filter((bot) => !left.has(bot.id)),
    ...(shell.connections && {
      connections: shell.connections.map((account) => ({
        ...account,
        grants: account.grants.filter((grant) => !left.has(grant.botId)),
        ...(account.heldBots && { heldBots: account.heldBots.filter((id) => !left.has(id)) }),
      })),
    }),
    tasks: shell.tasks.filter((task) => !left.has(task.botId)),
    ...(shell.apps && { apps: shell.apps.filter((app) => !left.has(app.botId)) }),
    ...(shell.widgets && { widgets: shell.widgets.filter((widget) => !left.has(widget.botId)) }),
    subscriptions: shell.subscriptions.filter((each) => reads(each.agent)),
    ...(shell.agents === undefined
      ? {}
      : { agents: shell.agents.filter((each) => reads(each.agent)) }),
    ...(shell.offered === undefined ? {} : { offered: shell.offered.filter(reads) }),
  };
}

/**
 * Each answer that lists something by its agent, by its bot or by its subscription: the list, and
 * what it is keyed by. A list `by` "subscription" holds the subscriptions' ids themselves.
 */
const LISTS: Readonly<Record<string, { list: string; by: "agent" | "botId" | "subscription" }>> = {
  "agents.look": { list: "agents", by: "agent" },
  "machine.models": { list: "agents", by: "agent" },
  "connection.log": { list: "entries", by: "agent" },
  "messages.search": { list: "hits", by: "botId" },
  // Those named so of any bot.
  "tasks.archived": { list: "tasks", by: "botId" },
  "checkins.list": { list: "checkIns", by: "botId" },
  // What the bots asked from a bot team's chat said and asked for, and where each stands.
  "botTeam.entries": { list: "entries", by: "botId" },
  "botTeam.asked": { list: "asked", by: "botId" },
  // Who waits for a bot's answer, each by the bot whose chat it is to come to.
  "bot.teams": { list: "waiting", by: "botId" },
  // Every routine's runs, each with its routine's bot.
  "checkins.runs": { list: "runs", by: "botId" },
  // The runs counted by bot, routine and source, each row with its bot.
  "work.counts": { list: "rows", by: "botId" },
  // What runs used by bucket, each row with its bot's agent: a bot deleted for good has no id left.
  "usage.buckets": { list: "rows", by: "agent" },
  // Get help's programs, each by its agent.
  "help.check": { list: "agents", by: "agent" },
  // Which subscriptions can answer a question: only those of a kind the app reads.
  "agent.ask.subscriptions": { list: "subscriptions", by: "subscription" },
};

/** Whether an answer of `kind` may list something an app that reads only some kinds is not sent. */
export const listsByKind = (kind: string): boolean => Object.hasOwn(LISTS, kind);

/**
 * An answer of `kind` as an app that reads `kinds` is sent it: the agent rows of those kinds, and
 * nothing of a bot of another kind (`left`, the ids of such bots) or a subscription of one
 * (`agentOf`, each subscription's agent by its id; one it doesn't know is left out). A page may
 * then be shorter; its cursor is unchanged.
 */
export function answerForKinds(
  kind: string,
  value: unknown,
  kinds: ReadonlySet<string>,
  left: () => ReadonlySet<string>,
  agentOf: () => ReadonlyMap<string, string> = () => new Map(),
): unknown {
  const listed = LISTS[kind];
  if (listed === undefined || typeof value !== "object" || value === null) return value;
  const items = (value as Record<string, unknown>)[listed.list];
  if (!Array.isArray(items)) return value;
  const keyOf = (item: unknown) =>
    typeof item === "object" && item !== null
      ? String((item as Record<string, unknown>)[listed.by])
      : "";
  if (listed.by === "subscription") {
    const agents = agentOf();
    const kept = items.filter((item) => {
      const agent = typeof item === "string" ? agents.get(item) : undefined;
      return agent !== undefined && kinds.has(agent);
    });
    const asks = (value as Record<string, unknown>).asks;
    if (asks && typeof asks === "object") {
      const visible = Object.entries(asks).filter(([agent]) => kinds.has(agent));
      return { ...value, [listed.list]: kept, asks: Object.fromEntries(visible) };
    }
    return kept.length === items.length ? value : { ...value, [listed.list]: kept };
  }
  const gone = listed.by === "botId" ? left() : undefined;
  // A line of an account's log about a device names no agent: it is anyone's to read.
  const kept = items.filter(
    (item) =>
      (kind === "connection.log" &&
        typeof item === "object" &&
        item !== null &&
        !Object.hasOwn(item, listed.by)) ||
      (gone === undefined ? kinds.has(keyOf(item)) : !gone.has(keyOf(item))),
  );
  return kept.length === items.length ? value : { ...value, [listed.list]: kept };
}

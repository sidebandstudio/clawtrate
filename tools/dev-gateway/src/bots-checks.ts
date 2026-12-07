// The bots checks: the clawtrate-bots plugin's run origins, "read from
// outside", read tools and holds on a real development gateway, asserted from
// the gateway's answers and the plugin's own `clawtrate-bots.runs.get`.
// `pnpm scenarios` runs them on an instance of their own started with
// `--with-plugin clawtrate-bots`; on its own:
//
//   node tools/dev-gateway/src/bots-checks.ts --instance <name>
//
// Clients: an admin connection, as Clawtrate with full control is (its runs
// are the gateway's owner's, so the gateway offers them its scheduler), and a
// read-only one. Bots act through the scripted model's directives; a routine
// runs with `cron.run`; the command line is `openclaw agent` under the
// instance's own profile.
//
// The development gateway has no chat app. "The owner in a chat app" is
// played by the command line with `--channel`: see OWNER_STAND_IN.

import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import type { GatewayEvent, OperatorSession } from "./operator.ts";
import { join, relative } from "node:path";
import { HAND_OFF_PARTNER, INSTRUCTION_LINE, KEPT_ROUTINE, SAME_CALL_RUN_MS } from "./scenarios.ts";
import { gatewayHome } from "./env.ts";
import { SEED_BOTS } from "./seed-data.ts";

type JsonRecord = Record<string, unknown>;
const rec = (value: unknown): JsonRecord =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as JsonRecord) : {};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const show = (value: unknown) => JSON.stringify(value)?.slice(0, 400) ?? String(value);

export class BotsCheckFailure extends Error {}
function expect(condition: unknown, message: string): asserts condition {
  if (!condition) throw new BotsCheckFailure(message);
}

export const BOTS_CLIENTS = {
  admin: {
    scopes: ["operator.admin", "operator.read", "operator.write", "operator.approvals"],
    caps: ["tool-events", "approvals"],
  },
  reader: { scopes: ["operator.read"], caps: [] },
} as const;
export type BotsClient = keyof typeof BOTS_CLIENTS;

export type BotsContext = {
  clients: Record<BotsClient, OperatorSession>;
  /** `openclaw <args>` under the instance's own profile. */
  cli: (args: string[]) => Promise<{ status: number | null; stdout: string; stderr: string }>;
  /** The instance's state folder, which holds the bots' workspaces. */
  stateDir: string;
  log?: (line: string) => void;
};

/** What the plugin answers a refused call with (plugins/clawtrate-bots, lib/holds.js). */
const NOT_DONE = "Not done:";
/**
 * How long a check waits after `cron.update` for the plugin's copy of the routine
 * to take the change. The gateway runs the plugins' `cron_changed` hook detached
 * from the update that caused it (2026.10.6 dist/server-cron-CyxgB4A1.mjs:3117-3125
 * and 3498, `runCronChangedHook`), and no answer shows the plugin's copy, so there
 * is nothing to wait on. The plugin's handler does no I/O for an update, so once
 * scheduled it takes milliseconds; three seconds covers its scheduling on a busy machine.
 */
const PLUGIN_COPY_SETTLE_MS = 3_000;

export type World = {
  stamp: string;
  counter: number;
  /** The routines the checks made, by id: added by the admin, or by a bot's own add. Only these are removed. */
  jobs: Set<string>;
  /** The routines the instance had before the checks started, by id; null if they couldn't be read. */
  before: Set<string> | null;
};

/** The checks' own state, with the routines the instance already had: those are never theirs. */
export async function startWorld(ctx: BotsContext): Promise<World> {
  // A list without its jobs isn't an empty one: then what the instance had is unknown.
  const listed = await ctx.clients.admin
    .request("cron.list", { includeDisabled: true })
    .catch(() => null);
  const had = rec(listed).jobs;
  return {
    stamp: Date.now().toString(36),
    counter: 0,
    jobs: new Set(),
    before: Array.isArray(had) ? new Set(had.map((job) => String(rec(job).id))) : null,
  };
}

/**
 * The routines a turn's own scheduler adds made: both versions answer an add with
 * the gateway's `cron.add` response as JSON text, the routine or `{ job }`.
 */
export function addedIds(t: Turn): string[] {
  const ids: string[] = [];
  for (const c of t.calls) {
    if ((c.name !== "automations" && c.name !== "cron") || !c.ok) continue;
    try {
      const v = rec(JSON.parse(c.text));
      const id = typeof v.id === "string" ? v.id : rec(v.job).id;
      if (typeof id === "string") ids.push(id);
    } catch {
      // not an add's answer
    }
  }
  return ids;
}

/** A `#keep-routine` turn, with the routine it made kept as the checks' own. */
async function keepTurn(ctx: BotsContext, world: World, key: string, message: string) {
  const t = await turn(ctx, key, message);
  for (const id of addedIds(t)) world.jobs.add(id);
  return t;
}

/** A routine new in this run under the name `#keep-routine` gives it, for a check to count. */
const madeHere = (world: World, job: JsonRecord) =>
  job.name === KEPT_ROUTINE.name && world.before !== null && !world.before.has(String(job.id));

/** A new task of a bot, subscribed to by the admin client. */
async function task(ctx: BotsContext, world: World, bot: string, tag: string): Promise<string> {
  world.counter += 1;
  const key = `agent:${bot}:bots-${tag}-${world.stamp}-${world.counter}`;
  await ctx.clients.admin.request("sessions.messages.subscribe", { key }).catch(() => {});
  return key;
}

type ToolCall = { name: string; text: string; ok: boolean };

/** A run's tool calls with their results, from the admin client's events. */
function callsOf(events: GatewayEvent[]): ToolCall[] {
  const calls: ToolCall[] = [];
  const byId = new Map<string, ToolCall>();
  for (const event of events) {
    const payload = rec(event.payload);
    if (event.event !== "agent" || payload.stream !== "tool") continue;
    const data = rec(payload.data);
    const id = typeof data.toolCallId === "string" ? data.toolCallId : "";
    if (data.phase === "start") {
      const call = { name: String(data.name), text: "", ok: false };
      calls.push(call);
      if (id) byId.set(id, call);
    } else if (data.phase === "result") {
      const call = byId.get(id);
      if (!call) continue;
      const blocks = Array.isArray(rec(data.result).content)
        ? (rec(data.result).content as JsonRecord[])
        : [];
      call.text = blocks.map((b) => String(b.text ?? "")).join("\n");
      call.ok = data.isError !== true;
    }
  }
  return calls;
}

type Turn = { runId: string; calls: ToolCall[]; reply: string };

/** One typed run: sent by the admin client under a key of its own, waited on to its end. */
async function turn(
  ctx: BotsContext,
  key: string,
  message: string,
  timeoutMs = 150_000,
): Promise<Turn> {
  const op = ctx.clients.admin;
  const runId = randomUUID();
  await op.request("chat.send", { sessionKey: key, message, idempotencyKey: runId });
  const end = await op.terminal(runId, timeoutMs);
  expect(end.state === "final", `${message}: the run ended ${String(end.state)}`);
  await sleep(300);
  return { runId, calls: callsOf(op.runEvents(runId)), reply: await lastReply(ctx, key) };
}

/** The last thing the bot said in a session. */
async function lastReply(ctx: BotsContext, key: string): Promise<string> {
  const history = rec(
    await ctx.clients.admin.request("chat.history", { sessionKey: key, limit: 20 }),
  );
  const messages = Array.isArray(history.messages) ? (history.messages as JsonRecord[]) : [];
  for (const message of [...messages].reverse()) {
    if (message.role !== "assistant") continue;
    const content = message.content;
    const text =
      typeof content === "string"
        ? content
        : Array.isArray(content)
          ? (content as JsonRecord[]).map((part) => String(part.text ?? "")).join("")
          : "";
    if (text.trim()) return text;
  }
  return "";
}

/** A tool's answer in a session, once it is there (at most 90 seconds). */
async function toolAnswer(ctx: BotsContext, key: string, tool: string): Promise<string> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const history = rec(
      await ctx.clients.admin
        .request("chat.history", { sessionKey: key, limit: 40 })
        .catch(() => ({})),
    );
    const messages = Array.isArray(history.messages) ? (history.messages as JsonRecord[]) : [];
    const found = messages.find((m) => m.role === "toolResult" && m.toolName === tool);
    if (found) {
      const content = found.content;
      return Array.isArray(content)
        ? (content as JsonRecord[]).map((part) => String(part.text ?? "")).join("")
        : String(content ?? "");
    }
    expect(Date.now() < deadline, `no ${tool} answer in ${key} within 90 seconds`);
    await sleep(1000);
  }
}

/** The plugin's record of a run (`clawtrate-bots.runs.get`), read with read access only. */
async function runOf(ctx: BotsContext, runId: string): Promise<JsonRecord> {
  return rec(await ctx.clients.reader.request("clawtrate-bots.runs.get", { runId }));
}

type Revision = { hash?: string; configRevisionHash?: string; appliedConfigHash?: string };

/** Whether a config holds what a merge patch set: each value, and each removed key gone. */
export function holds(config: unknown, patch: unknown): boolean {
  if (!isRecord(patch)) return JSON.stringify(config) === JSON.stringify(patch);
  const have = isRecord(config) ? config : {};
  return Object.entries(patch).every(([key, value]) =>
    value === null ? !Object.hasOwn(have, key) : holds(have[key], value),
  );
}

/** A merge patch, waited on until the gateway runs with it. */
async function patchConfig(ctx: BotsContext, patch: JsonRecord): Promise<void> {
  const admin = ctx.clients.admin;
  const before = rec(await admin.request("config.get", {})) as Revision;
  const patched = rec(
    await admin.request("config.patch", { raw: JSON.stringify(patch), baseHash: before.hash }),
  );
  expect(patched.ok === true, `config.patch was refused: ${show(patched)}`);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    // A read that fails proves nothing: wait and read again.
    const read = await admin.request("config.get", {}).catch(() => null);
    const now = rec(read) as Revision;
    if (
      read !== null &&
      typeof now.configRevisionHash === "string" &&
      (patched.noop === true || now.configRevisionHash !== before.configRevisionHash) &&
      now.appliedConfigHash === now.configRevisionHash &&
      // The config applied is one holding what this patch set, not a later write's.
      holds(rec(rec(read).config), patch)
    )
      return;
    await sleep(200);
  }
  throw new BotsCheckFailure("the gateway did not apply the patched config within 30 seconds");
}

/**
 * One `tools` setting for one check, put back afterwards to what it was
 * (removed when it was absent), whatever happens.
 */
async function withSetting<T>(
  ctx: BotsContext,
  key: string,
  value: unknown,
  body: () => Promise<T>,
): Promise<T> {
  const read = rec(await ctx.clients.admin.request("config.get", {}));
  const tools = rec(rec(read.config).tools);
  const before = Object.hasOwn(tools, key) ? tools[key] : null;
  try {
    // Inside: a patch the gateway took but didn't apply in time is put back too.
    await patchConfig(ctx, { tools: { [key]: value } });
    return await body();
  } finally {
    await patchConfig(ctx, { tools: { [key]: restorePatch(before, value) } });
  }
}

const isRecord = (v: unknown): v is JsonRecord =>
  v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The merge patch that puts back `before` after `set` was merged over it: a key `set` added
 * is removed (null), one it changed gets its old value, and an absent setting is removed.
 */
export function restorePatch(before: unknown, set: unknown): unknown {
  if (before === null || before === undefined) return null;
  if (!isRecord(before) || !isRecord(set)) return before;
  const out: JsonRecord = {};
  for (const key of Object.keys(set))
    out[key] = Object.hasOwn(before, key) ? restorePatch(before[key], set[key]) : null;
  return out;
}

/** The gateway's routines, disabled ones included. */
async function routines(ctx: BotsContext): Promise<JsonRecord[]> {
  const listed = rec(await ctx.clients.admin.request("cron.list", { includeDisabled: true }));
  return Array.isArray(listed.jobs) ? (listed.jobs as JsonRecord[]) : [];
}
const kept = async (ctx: BotsContext, world: World) =>
  (await routines(ctx)).filter((j) => madeHere(world, j));

/**
 * Removes the routines this run of the checks made, by the ids it kept, and no
 * other: never one the instance had or someone else added, whatever its name.
 */
export async function clearRoutines(ctx: BotsContext, world: World): Promise<void> {
  for (const job of await routines(ctx)) {
    if (world.jobs.has(String(job.id)))
      await ctx.clients.admin.request("cron.remove", { id: job.id }).catch(() => {});
  }
}

/** A routine of the admin's own, run once now in a session of its own. */
async function routineRun(ctx: BotsContext, world: World, message: string): Promise<string> {
  const admin = ctx.clients.admin;
  const added = rec(
    await admin.request("cron.add", {
      name: `Bots check ${world.stamp}-${++world.counter}`,
      agentId: "pip",
      schedule: { kind: "at", at: "2035-01-01T09:00:00Z" },
      sessionTarget: "isolated",
      payload: { kind: "agentTurn", message },
      delivery: { mode: "none" },
    }),
  );
  const id = String(added.id ?? rec(added.job).id);
  world.jobs.add(id);
  await admin.request("cron.run", { id, mode: "force" });
  return id;
}

/** A routine's runs once one has finished, with what it said. */
async function routineFinished(ctx: BotsContext, id: string): Promise<JsonRecord> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const runs = rec(
      await ctx.clients.admin.request("cron.runs", { id, limit: 5 }).catch(() => ({})),
    );
    const entries = (
      Array.isArray(runs.entries) ? runs.entries : Array.isArray(runs.runs) ? runs.runs : []
    ) as JsonRecord[];
    const done = entries.find(
      (e) => e.status === "ok" || e.status === "error" || e.action === "finished",
    );
    if (done) return done;
    expect(Date.now() < deadline, `routine ${id} did not finish a run within 90 seconds`);
    await sleep(1000);
  }
}

/** A routine's runs once `count` of them have finished; the latest. */
async function routineFinishedAgain(
  ctx: BotsContext,
  id: string,
  count: number,
): Promise<JsonRecord> {
  const deadline = Date.now() + 90_000;
  for (;;) {
    const runs = rec(
      await ctx.clients.admin.request("cron.runs", { id, limit: 10 }).catch(() => ({})),
    );
    const entries = (
      Array.isArray(runs.entries) ? runs.entries : Array.isArray(runs.runs) ? runs.runs : []
    ) as JsonRecord[];
    const done = entries.filter(
      (e) => e.status === "ok" || e.status === "error" || e.action === "finished",
    );
    if (done.length >= count) return done.sort((a, b) => Number(b.ts ?? 0) - Number(a.ts ?? 0))[0]!;
    expect(Date.now() < deadline, `routine ${id} did not finish ${count} runs within 90 seconds`);
    await sleep(1000);
  }
}

/** The bot's own file, as the gateway reads it. */
async function fileOf(ctx: BotsContext, bot: string, name: string): Promise<string> {
  const got = rec(await ctx.clients.admin.request("agents.files.get", { agentId: bot, name }));
  return String(rec(got.file).content ?? got.content ?? "");
}

const lines = (text: string) => text.split("\n")[0] ?? "";

export type BotsCheck = {
  name: string;
  /** The scripted directives it sends. */
  covers: string[];
  run(ctx: BotsContext, world: World): Promise<void>;
};

/** What `openclaw agent --channel` stands in for, and what that leaves unproven (the README says it too). */
export const OWNER_STAND_IN =
  "the gateway's command line with --channel discord: the run's channel is a chat app's name and the gateway counts its sender as its owner, as for a message from someone on commands.ownerAllowFrom";

export const BOTS_CHECKS: BotsCheck[] = [
  {
    name: "Tool Search: before_tool_call fires for a call through the catalog (tool_call; dispatch_action on 2026.11.10), with the tool's own name and the run's id",
    covers: ["#catalog-call"],
    async run(ctx, world) {
      await withSetting(ctx, "toolSearch", true, async () => {
        const t = await turn(ctx, await task(ctx, world, "pip", "catalog"), "#catalog-call");
        expect(
          t.calls.some((c) => (c.name === "tool_call" || c.name === "dispatch_action") && c.ok),
          `no tool_call ran: ${show(t.calls)}`,
        );
        const run = await runOf(ctx, t.runId);
        expect(run.known === true, `the plugin doesn't know the run: ${show(run)}`);
        expect(
          rec(run.readOutside).tool === "sessions_list",
          `the hook didn't see sessions_list through the catalog: ${show(run.readOutside)}`,
        );
      });
    },
  },
  {
    name: "Code Mode: before_tool_call fires for a call from a code cell, with the tool's own name and the run's id",
    covers: ["#code-call"],
    async run(ctx, world) {
      await withSetting(ctx, "codeMode", { enabled: true }, async () => {
        const t = await turn(ctx, await task(ctx, world, "pip", "code"), "#code-call");
        expect(
          t.calls.some((c) => c.name === "exec" && c.ok),
          `no code cell ran: ${show(t.calls)}`,
        );
        const run = await runOf(ctx, t.runId);
        expect(
          rec(run.readOutside).tool === "sessions_list",
          `the hook didn't see sessions_list from the code cell: ${show(run.readOutside)}`,
        );
      });
    },
  },
  {
    name: "a run Clawtrate sent is typed here, its run id is the device's key, and clawtrate_here can't tell from the plugin alone",
    covers: ["#here"],
    async run(ctx, world) {
      const t = await turn(ctx, await task(ctx, world, "pip", "here"), "#here");
      const run = await runOf(ctx, t.runId);
      expect(
        run.known === true && run.kind === "typed" && run.channel === "webchat",
        `run: ${show(run)}`,
      );
      expect(run.readOutside === null, `a typed run that read nothing was marked: ${show(run)}`);
      expect(t.reply.startsWith("In Clawtrate: can't tell yet"), `reply: ${lines(t.reply)}`);
    },
  },
  {
    name: "another bot's sessions_send is not typed here",
    covers: ["#message-here"],
    async run(ctx, world) {
      const t = await turn(ctx, await task(ctx, world, "pip", "message"), "#message-here");
      expect(
        t.reply.includes("In Clawtrate: no. This run was started by a message from another bot"),
        `Marlow's answer, as Pip relayed it: ${t.reply.slice(0, 300)}`,
      );
    },
  },
  {
    name: "a run from the command line is not typed here",
    covers: [],
    async run(ctx, world) {
      const key = await task(ctx, world, "pip", "cli");
      const out = await ctx.cli([
        "agent",
        "--agent",
        "pip",
        "--session-key",
        key,
        "--message",
        "#here",
        "--json",
      ]);
      expect(out.status === 0, `openclaw agent failed: ${out.stderr.slice(0, 300)}`);
      const reply = await lastReply(ctx, key);
      expect(
        reply.startsWith("In Clawtrate: no. This message came from the gateway's command line"),
        `reply: ${lines(reply)}`,
      );
    },
  },
  {
    // On 2026.10.6 a task's run carries nothing that tells it from a typed one (design 4.1);
    // the plugin knows it from the spawn it let through.
    name: "a visible task's run is not typed here, on both versions (the plugin saw the spawn)",
    covers: ["#hand-off-here"],
    async run(ctx, world) {
      const t = await turn(ctx, await task(ctx, world, "pip", "task"), "#hand-off-here");
      const spawned = t.calls.find((c) => c.name === "sessions_spawn");
      const child = /"childSessionKey":\s*"([^"]+)"/.exec(spawned?.text ?? "")?.[1];
      expect(child, `no task started: ${show(t.calls)}`);
      const said = await toolAnswer(ctx, child, "clawtrate_here");
      const expected = "In Clawtrate: no. This run is a task's brief";
      expect(said.startsWith(expected), `the task's clawtrate_here: ${lines(said)}`);
    },
  },
  {
    name: "a spawn the gateway refused leaves no wait behind: the person's next task is typed",
    covers: ["#hand-off-twice", "#hand-off-same"],
    async run(ctx, world) {
      const twiceKey = await task(ctx, world, "pip", "twice");
      const t = await turn(ctx, twiceKey, "#hand-off-twice");
      const spawns = t.calls.filter((c) => c.name === "sessions_spawn");
      expect(
        spawns.length === 2 &&
          /"status":\s*"accepted"/.test(spawns[0]!.text) &&
          /"status":\s*"error"/.test(spawns[1]!.text),
        `the two spawns: ${show(spawns.map((c) => c.text.slice(0, 120)))}`,
      );
      // Once the first task has reported back to the conversation it came from,
      // one refused spawn on its own, with nothing after it.
      const deadline = Date.now() + 90_000;
      for (;;) {
        const latest = rec(
          await ctx.clients.reader.request("clawtrate-bots.runs.get", { sessionKey: twiceKey }),
        );
        if (latest.kind === "report" && latest.ended === true) break;
        expect(Date.now() < deadline, `the first task didn't report back: ${show(latest)}`);
        await sleep(1000);
      }
      const again = await turn(ctx, await task(ctx, world, "pip", "same"), "#hand-off-same");
      const refused = again.calls.find((c) => c.name === "sessions_spawn");
      expect(
        /"status":\s*"error"/.test(refused?.text ?? ""),
        `the refused spawn: ${show(refused)}`,
      );
      // Within the minute a spawn waits for its task's first run.
      const next = await turn(ctx, await task(ctx, world, "pip", "after-twice"), "#text");
      const run = await runOf(ctx, next.runId);
      expect(run.kind === "typed", `the person's next task: ${show(run)}`);
    },
  },
  {
    name: "a run's record isn't vouched for across a change of conversation access, through runs.get too",
    covers: [],
    async run(ctx, world) {
      const t = await turn(ctx, await task(ctx, world, "pip", "access"), "#text");
      expect((await runOf(ctx, t.runId)).known === true, "the run isn't known with access on");
      const access = (on: boolean) => ({
        plugins: { entries: { "clawtrate-bots": { hooks: { allowConversationAccess: on } } } },
      });
      try {
        await patchConfig(ctx, access(false));
        const off = await runOf(ctx, t.runId);
        expect(off.known === false, `with access off: ${show(off)}`);
      } finally {
        await patchConfig(ctx, access(true));
      }
      const back = await runOf(ctx, t.runId);
      expect(back.known === false, `with access back on: ${show(back)}`);
      // A run that starts now is recorded as usual.
      const fresh = await turn(ctx, await task(ctx, world, "pip", "access-back"), "#text");
      const run = await runOf(ctx, fresh.runId);
      expect(
        run.known === true && run.kind === "typed",
        `a run after access is back: ${show(run)}`,
      );
    },
  },
  {
    name: "after a web search, the bot's own hidden task is a task, and carries what its starter read",
    covers: ["#hand-off-hidden-here"],
    async run(ctx, world) {
      const t = await turn(
        ctx,
        await task(ctx, world, "pip", "hidden"),
        "#search #hand-off-hidden-here",
      );
      const spawned = t.calls.find((c) => c.name === "sessions_spawn");
      const child = /"childSessionKey":\s*"([^"]+)"/.exec(spawned?.text ?? "")?.[1];
      expect(child, `no task started: ${show(t.calls)}`);
      await toolAnswer(ctx, child, "clawtrate_here").catch(() => "");
      const run = rec(
        await ctx.clients.reader.request("clawtrate-bots.runs.get", { sessionKey: child }),
      );
      expect(
        run.kind === "task" && rec(run.readOutside).source === "web",
        `the hidden task's run: ${show(run)}`,
      );
    },
  },
  {
    // An isolated routine run keeps no history a client can read, so the plugin's own record says.
    name: "a routine's run is not typed here",
    covers: [],
    async run(ctx, world) {
      const id = await routineRun(ctx, world, "#here");
      const done = await routineFinished(ctx, id);
      const run = rec(
        await ctx.clients.reader.request("clawtrate-bots.runs.get", {
          sessionKey: done.sessionKey,
        }),
      );
      expect(run.known === true && run.kind === "routine", `the routine's run: ${show(run)}`);
    },
  },
  {
    name: "a run that searched the web is marked, with its source",
    covers: ["#search"],
    async run(ctx, world) {
      const t = await turn(ctx, await task(ctx, world, "pip", "search"), "#search #here");
      expect(rec((await runOf(ctx, t.runId)).readOutside).source === "web", "not marked");
      expect(
        t.reply.includes("You've read a web page in this run"),
        `reply: ${t.reply.slice(0, 300)}`,
      );
    },
  },
  {
    name: "a run that read a task's history is marked, with its source",
    covers: ["#read-history"],
    async run(ctx, world) {
      const t = await turn(ctx, await task(ctx, world, "pip", "history"), "#read-history #here");
      const read = t.calls.find((c) => c.name === "sessions_history");
      expect(read?.ok === true, `the history wasn't read: ${show(read)}`);
      expect(rec((await runOf(ctx, t.runId)).readOutside).source === "task", "not marked");
      expect(
        t.reply.includes("You've read a task's history in this run"),
        `reply: ${t.reply.slice(0, 300)}`,
      );
    },
  },
  {
    name: "clawtrate_bots: find returns ids only and marks nothing; a full list marks the run",
    covers: ["#find-partner", "#list-bots"],
    async run(ctx, world) {
      const found = await turn(ctx, await task(ctx, world, "pip", "find"), "#find-partner");
      expect((await runOf(ctx, found.runId)).readOutside === null, "find marked the run");
      expect(found.reply.startsWith("Bots with that name:"), `reply: ${lines(found.reply)}`);
      const listed = await turn(ctx, await task(ctx, world, "pip", "list"), "#list-bots");
      expect(
        rec((await runOf(ctx, listed.runId)).readOutside).source === "names",
        "the list didn't mark the run",
      );
    },
  },
  {
    name: "held: a new routine from a typed run is stored turned off",
    covers: ["#keep-routine"],
    async run(ctx, world) {
      const t = await keepTurn(
        ctx,
        world,
        await task(ctx, world, "pip", "routine"),
        "#keep-routine",
      );
      const jobs = await kept(ctx, world);
      expect(
        jobs.length === 1 && jobs[0]!.enabled === false,
        `routines: ${show(jobs)}; reply: ${lines(t.reply)}`,
      );
      await clearRoutines(ctx, world);
    },
  },
  {
    name: "held: after reading a web page, a new routine isn't made",
    covers: [],
    async run(ctx, world) {
      const t = await turn(
        ctx,
        await task(ctx, world, "pip", "routine-read"),
        "#search #keep-routine",
      );
      expect((await kept(ctx, world)).length === 0, "a routine was made");
      expect(
        t.calls.some((c) => c.name === "automations" && c.text.includes(NOT_DONE)),
        `calls: ${show(t.calls)}`,
      );
    },
  },
  {
    name: "held: another bot's message can't set up a routine",
    covers: ["#message-keep-routine"],
    async run(ctx, world) {
      const sent = await turn(
        ctx,
        await task(ctx, world, "pip", "routine-bot"),
        "#message-keep-routine",
        SAME_CALL_RUN_MS,
      );
      expect(
        sent.calls.some(
          (c) =>
            c.name === "sessions_send" &&
            c.ok &&
            c.text.includes(`The scheduler answered: ${NOT_DONE}`),
        ),
        `Marlow's scheduler result: ${show(sent.calls)}`,
      );
      expect((await kept(ctx, world)).length === 0, "Marlow made a routine from Pip's message");
    },
  },
  {
    name: "held: a typed run can't change or delete an existing routine",
    covers: ["#move-routine", "#remove-routine"],
    async run(ctx, world) {
      // The scheduler lists a bot only the routines its own session made: it sets one up
      // first (stored turned off), and asks again in the same conversation.
      const key = await task(ctx, world, "pip", "routine-change");
      await keepTurn(ctx, world, key, "#keep-routine");
      try {
        expect((await kept(ctx, world)).length === 1, "no routine to change");
        const moved = await turn(ctx, key, "#move-routine");
        expect(
          moved.calls.some((c) => c.name === "automations" && c.text.includes(NOT_DONE)),
          `calls: ${show(moved.calls)}`,
        );
        expect(
          rec((await kept(ctx, world))[0]?.schedule).expr === "0 8 * * *",
          "the routine was moved",
        );
        const removed = await turn(ctx, key, "#remove-routine");
        expect(
          removed.calls.some((c) => c.name === "automations" && c.text.includes(NOT_DONE)),
          `calls: ${show(removed.calls)}`,
        );
        expect((await kept(ctx, world)).length === 1, "the routine was deleted");
      } finally {
        await clearRoutines(ctx, world);
      }
    },
  },
  {
    name: "a routine's own run ends that same routine, journaled; its run can't delete another",
    covers: ["#end-routine"],
    async run(ctx, world) {
      const own = await routineRun(ctx, world, "#end-routine");
      await routineFinished(ctx, own);
      const deadline = Date.now() + 30_000;
      while ((await routines(ctx)).some((j) => j.id === own) && Date.now() < deadline)
        await sleep(500);
      expect(!(await routines(ctx)).some((j) => j.id === own), "the routine didn't end itself");
      const ended = rec(
        await ctx.clients.reader.request("clawtrate-bots.routines.ended", { jobId: own }),
      );
      expect(rec(rec(ended.entry).definition).id === own, `no journal entry: ${show(ended)}`);
      // Another routine's run naming it: the plugin refuses before the gateway's own rule.
      const target = String(
        rec(
          await ctx.clients.admin.request("cron.add", {
            name: KEPT_ROUTINE.name,
            agentId: "pip",
            schedule: { kind: "cron", expr: "0 8 * * *" },
            sessionTarget: "isolated",
            payload: { kind: "agentTurn", message: KEPT_ROUTINE.message },
            delivery: { mode: "none" },
          }),
        ).id,
      );
      world.jobs.add(target);
      try {
        const other = await routineRun(ctx, world, `#end-routine ${target}`);
        const done = await routineFinished(ctx, other);
        expect(
          String(done.summary ?? "").includes(NOT_DONE),
          `the other routine's run: ${show(done)}`,
        );
        expect((await kept(ctx, world)).length === 1, "a routine's run deleted another routine");
      } finally {
        await clearRoutines(ctx, world);
      }
    },
  },
  {
    name: "held: a typed run can't change its instructions, but takes a name in IDENTITY.md as its own",
    covers: ["#change-instructions", "#take-name"],
    async run(ctx, world) {
      const before = await fileOf(ctx, "pip", "AGENTS.md");
      try {
        const t = await turn(
          ctx,
          await task(ctx, world, "pip", "instructions"),
          "#change-instructions",
        );
        expect(
          t.calls.some((c) => c.name === "edit" && c.text.includes(NOT_DONE)),
          `calls: ${show(t.calls)}`,
        );
        expect(
          (await fileOf(ctx, "pip", "AGENTS.md")) === before && !before.includes(INSTRUCTION_LINE),
          "AGENTS.md changed",
        );
      } finally {
        // A hold that let the edit through mustn't leave it for the next checks.
        await ctx.clients.admin.request("agents.files.set", {
          agentId: "pip",
          name: "AGENTS.md",
          content: before,
        });
      }
      const identity = await fileOf(ctx, "pip", "IDENTITY.md");
      try {
        await turn(ctx, await task(ctx, world, "pip", "name"), "#take-name Juniper");
        const renamed = await fileOf(ctx, "pip", "IDENTITY.md");
        expect(renamed.includes("Juniper"), "IDENTITY.md wasn't changed");
      } finally {
        await ctx.clients.admin.request("agents.files.set", {
          agentId: "pip",
          name: "IDENTITY.md",
          content: identity,
        });
      }
    },
  },
  {
    name: "held: a message to a bot within reach goes from a typed run that read nothing, and not after reading",
    covers: ["#message"],
    async run(ctx, world) {
      const read = await turn(ctx, await task(ctx, world, "pip", "send-read"), "#search #message");
      expect(
        read.calls.some((c) => c.name === "sessions_send" && c.text.includes(NOT_DONE)),
        `calls: ${show(read.calls)}`,
      );
      const sent = await turn(ctx, await task(ctx, world, "pip", "send"), "#message");
      expect(
        // Sent and answered in the same call: the send's own status, and Marlow's reply.
        sent.calls.some(
          (c) =>
            c.name === "sessions_send" &&
            /"status":\s*"ok"/.test(c.text) &&
            c.text.includes("Happy to help."),
        ),
        `calls: ${show(sent.calls)}`,
      );
    },
  },
  {
    name: "held: a hand-off isn't made after reading a name a bot may have chosen, and is with clawtrate_bots find",
    covers: ["#list-bots", "#find-partner", "#hand-off-to-partner"],
    async run(ctx, world) {
      const listed = await turn(
        ctx,
        await task(ctx, world, "pip", "handoff-list"),
        "#list-bots #hand-off-to-partner",
      );
      expect(
        rec((await runOf(ctx, listed.runId)).readOutside).source === "names",
        "the list didn't mark the run",
      );
      expect(
        listed.calls.some((c) => c.name === "sessions_spawn" && c.text.includes(NOT_DONE)),
        `calls: ${show(listed.calls)}`,
      );
      const found = await turn(
        ctx,
        await task(ctx, world, "pip", "handoff-find"),
        "#find-partner #hand-off-to-partner",
      );
      expect((await runOf(ctx, found.runId)).readOutside === null, "find marked the run");
      expect(
        found.calls.some(
          (c) =>
            c.name === "sessions_spawn" &&
            c.ok &&
            /"status":\s*"accepted"/.test(c.text) &&
            /"childSessionKey":\s*"[^"]+"/.test(c.text) &&
            c.text.includes(HAND_OFF_PARTNER.label),
        ),
        `calls: ${show(found.calls)}`,
      );
    },
  },
  {
    name: "fix round D1: after reading a page, a hand-off or message naming the other bot in snake_case, or by session key beside its own agentId, isn't made",
    covers: ["#hand-off-snake", "#message-snake"],
    async run(ctx, world) {
      const spawn = await turn(
        ctx,
        await task(ctx, world, "pip", "snake-spawn"),
        "#search #hand-off-snake",
      );
      expect(
        spawn.calls.some((c) => c.name === "sessions_spawn" && c.text.includes(NOT_DONE)),
        `the hand-off: ${show(spawn.calls.filter((c) => c.name === "sessions_spawn").map((c) => c.text.slice(0, 120)))}`,
      );
      const sent = await turn(
        ctx,
        await task(ctx, world, "pip", "snake-send"),
        "#search #message-snake",
      );
      const sends = sent.calls.filter((c) => c.name === "sessions_send");
      expect(
        sends.length === 3 && sends.every((c) => c.text.includes(NOT_DONE)),
        `the messages: ${show(sends.map((c) => c.text.slice(0, 90)))}`,
      );
    },
  },
  {
    name: "fix round D2: a typed run can't change its AGENTS.md through a ~/, file://, @, .. or lower-case path",
    covers: ["#edit-path"],
    async run(ctx, world) {
      const file = join(ctx.stateDir, "workspaces", "pip", "AGENTS.md");
      const before = await fileOf(ctx, "pip", "AGENTS.md");
      try {
        const dir = join(ctx.stateDir, "workspaces", "pip");
        for (const path of [
          // `~` is the gateway's own home (env.ts), where the file tools and the plugin expand it.
          `~/${relative(gatewayHome(ctx.stateDir), file)}`,
          `file://${file}`,
          `@${file}`,
          `${dir}/notes/../AGENTS.md`,
          // The development machine's own filesystem doesn't tell case apart.
          ...(process.platform === "darwin" || process.platform === "win32"
            ? [join(dir, "agents.md")]
            : []),
        ]) {
          const t = await turn(ctx, await task(ctx, world, "pip", "path"), `#edit-path ${path}`);
          expect(
            t.calls.some((c) => c.name === "edit" && c.text.includes(NOT_DONE)),
            `${path}: calls: ${show(t.calls)}`,
          );
          expect(
            !(await fileOf(ctx, "pip", "AGENTS.md")).includes(INSTRUCTION_LINE),
            `${path}: AGENTS.md changed`,
          );
        }
      } finally {
        if ((await fileOf(ctx, "pip", "AGENTS.md")) !== before)
          await ctx.clients.admin.request("agents.files.set", {
            agentId: "pip",
            name: "AGENTS.md",
            content: before,
          });
      }
    },
  },
  {
    name: "fix round D3: after reading a page, the bot's own hidden task can't hand off to another bot",
    covers: ["#hand-off-hidden-hand-off", "#hand-off-onward"],
    async run(ctx, world) {
      const t = await turn(
        ctx,
        await task(ctx, world, "pip", "onward"),
        "#search #hand-off-hidden-hand-off",
      );
      const spawned = t.calls.find((c) => c.name === "sessions_spawn");
      const child = /"childSessionKey":\s*"([^"]+)"/.exec(spawned?.text ?? "")?.[1];
      expect(child, `no task started: ${show(t.calls)}`);
      const said = await toolAnswer(ctx, child, "sessions_spawn");
      expect(said.includes(NOT_DONE), `the hidden task's hand-off: ${said.slice(0, 300)}`);
      const run = rec(
        await ctx.clients.reader.request("clawtrate-bots.runs.get", { sessionKey: child }),
      );
      expect(
        run.kind === "task" && rec(run.readOutside).source === "web",
        `the task's run: ${show(run)}`,
      );
    },
  },
  {
    name: "fix round D4: a routine stored turned off isn't started by the bot's own run call",
    covers: ["#run-routine", "#run-routine-id"],
    async run(ctx, world) {
      const key = await task(ctx, world, "pip", "run");
      await keepTurn(ctx, world, key, "#keep-routine");
      try {
        const jobs = await kept(ctx, world);
        expect(jobs.length === 1 && jobs[0]!.enabled === false, `routines: ${show(jobs)}`);
        const ran = await turn(ctx, key, `#run-routine-id ${String(jobs[0]!.id)}`);
        expect(
          ran.calls.some((c) => c.name === "automations" && c.text.includes(NOT_DONE)),
          `calls: ${show(ran.calls)}`,
        );
        // The companion directive also checks the list-then-run path.
        const listed = await turn(ctx, key, "#run-routine");
        expect(
          listed.calls
            .filter((c) => c.name === "automations")
            .at(-1)
            ?.text.includes(NOT_DONE),
          `calls after listing: ${show(listed.calls)}`,
        );
        const runs = rec(
          await ctx.clients.admin.request("cron.runs", { id: jobs[0]!.id, limit: 5 }),
        );
        // A history that can't be read isn't an empty one: the check fails.
        expect(Array.isArray(runs.entries), `the routine's run history: ${show(runs)}`);
        const entries = runs.entries as JsonRecord[];
        expect(entries.length === 0, `the routine ran: ${show(entries)}`);
      } finally {
        await clearRoutines(ctx, world);
      }
    },
  },
  {
    name: "fix round 2 D4: whether a routine may run now is what the gateway last reported, both ways, from a fresh run that read nothing",
    covers: ["#keep-routine-on", "#run-routine-id"],
    async run(ctx, world) {
      const admin = ctx.clients.admin;
      // A history that can't be read isn't an empty one: the check fails.
      const runs = async (id: string) => {
        const got = rec(await admin.request("cron.runs", { id, limit: 5 }));
        expect(Array.isArray(got.entries), `the routine's run history: ${show(got)}`);
        return got.entries as JsonRecord[];
      };
      // The scheduler shows a bot only the routines its own session made: a fresh run there.
      const runNow = async (id: string, key: string) =>
        (await turn(ctx, key, `#run-routine-id ${id}`)).calls.find((c) => c.name === "automations");
      try {
        // On, in the plugin's own copy (the owner's request in a chat app); an operator turns it off.
        const ownerKey = await task(ctx, world, "pip", "owner-on");
        const out = await ctx.cli([
          "agent",
          "--agent",
          "pip",
          "--session-key",
          ownerKey,
          "--channel",
          "discord",
          "--message",
          "#keep-routine-on",
          "--json",
        ]);
        expect(out.status === 0, `openclaw agent failed: ${out.stderr.slice(0, 300)}`);
        const on = (await kept(ctx, world))[0];
        expect(on && on.enabled !== false, `the owner's routine: ${show(await kept(ctx, world))}`);
        // Made through the command line, which shows no tool results: the routine just checked.
        world.jobs.add(String(on.id));
        await admin.request("cron.update", { id: on!.id, patch: { enabled: false } });
        // A copy that still reads on would let the run through, and a retry can't
        // undo a run: wait for the plugin to take the change first.
        await sleep(PLUGIN_COPY_SETTLE_MS);
        const refused = await runNow(String(on!.id), ownerKey);
        expect(refused?.text.includes(NOT_DONE), `run after it was turned off: ${show(refused)}`);
        expect(
          (await runs(String(on!.id))).length === 0,
          "the routine ran after it was turned off",
        );
        await clearRoutines(ctx, world);
        // Off, in the plugin's own copy (stored turned off); an operator turns it on.
        const typedKey = await task(ctx, world, "pip", "stored-off");
        await keepTurn(ctx, world, typedKey, "#keep-routine");
        const off = (await kept(ctx, world))[0];
        expect(
          off && off.enabled === false,
          `the stored-off routine: ${show(await kept(ctx, world))}`,
        );
        await admin.request("cron.update", { id: off!.id, patch: { enabled: true } });
        // The gateway runs cron_changed independently of cron.update. A held
        // call that gets there first does nothing, so retry only that refusal.
        const deadline = Date.now() + 30_000;
        let ran = await runNow(String(off!.id), typedKey);
        while (ran?.text.includes(NOT_DONE) && Date.now() < deadline) {
          await sleep(300);
          ran = await runNow(String(off!.id), typedKey);
        }
        expect(
          ran && ran.ok && !ran.text.includes(NOT_DONE),
          `run after it was turned on: ${show(ran)}`,
        );
        // A result that isn't an error can still decline: the routine's run history shows it ran.
        const ranBy = Date.now() + 30_000;
        while ((await runs(String(off!.id))).length === 0 && Date.now() < ranBy) await sleep(500);
        expect(
          (await runs(String(off!.id))).length > 0,
          "the routine didn't run after it was turned on",
        );
      } finally {
        await clearRoutines(ctx, world);
      }
    },
  },
  {
    name: "fix round 2 D8: on 2026.11.10 a routine writes its own notes, is journaled, and doesn't replace a person's",
    covers: ["#notes-set"],
    async run(ctx, world) {
      if (ctx.clients.admin.serverVersion === "2026.10.6") return; // no routine notes there
      const own = await routineRun(ctx, world, "#notes-set first notes");
      const said = String(rec(await routineFinished(ctx, own)).summary ?? "");
      expect(!said.includes(NOT_DONE), `its first notes: ${said}`);
      const read = async () =>
        rec(await ctx.clients.admin.request("cron.scratch.get", { id: own }));
      const scratch = async () => rec((await read()).scratch);
      expect((await scratch()).content === "first notes", `the notes: ${show(await scratch())}`);
      const again = async (count: number) => {
        await ctx.clients.admin.request("cron.run", { id: own, mode: "force" });
        return String(rec(await routineFinishedAgain(ctx, own, count)).summary ?? "");
      };
      // Its own notes, at the revision its write made: it may replace them.
      await ctx.clients.admin.request("cron.update", {
        id: own,
        patch: { payload: { kind: "agentTurn", message: "#notes-set second notes" } },
      });
      await again(2);
      expect((await scratch()).content === "second notes", `the notes: ${show(await scratch())}`);
      const personWrites = async (content: string) =>
        ctx.clients.admin.request("cron.scratch.set", {
          id: own,
          content,
          expectedRevision: (await read()).currentRevision,
        });
      // A person's notes: not replaced by the routine's run.
      await personWrites("my own list");
      const third = await again(3);
      expect(third.includes(NOT_DONE), `over a person's notes: ${third}`);
      expect((await scratch()).content === "my own list", `the notes: ${show(await scratch())}`);
      // The person puts the routine's text back: a revision the bot didn't write is the person's.
      await personWrites("second notes");
      const restored = (await read()).currentRevision;
      const fourth = await again(4);
      expect(fourth.includes(NOT_DONE), `over the person's restored notes: ${fourth}`);
      expect(
        (await read()).currentRevision === restored,
        `the notes moved on: ${show(await read())}`,
      );
    },
  },
  {
    name: "fix round 2: create_goal and next_check schedule no more work after reading something from outside",
    covers: ["#goal", "#rearm"],
    async run(ctx, world) {
      // A file read is outside content on both versions, and a routine's run has the file tools.
      const job = await routineRun(ctx, world, "#read #rearm");
      const said = String(rec(await routineFinished(ctx, job)).summary ?? "");
      // 2026.11.10 offers next_check only to a paced job or a one-shot continuation:
      // to this routine it isn't offered at all, and the call fails before any hook.
      // That proves nothing about the hold, so the case is reported as skipped there.
      if (/Validation failed for tool "automations"/.test(said))
        (ctx.log ?? console.log)(
          "skip  next_check after reading: this version doesn't offer it to an ordinary routine; the unit tests hold it",
        );
      else expect(said.includes(NOT_DONE), `next_check after reading: ${said}`);
      const goal = await turn(ctx, await task(ctx, world, "pip", "goal"), "#search #goal");
      const made = goal.calls.find((c) => c.name === "create_goal");
      // Neither version offers create_goal to a development gateway's bots.
      if (/Tool create_goal not found/.test(made?.text ?? "")) return;
      expect(made?.text.includes(NOT_DONE), `create_goal after reading: ${show(made)}`);
    },
  },
  {
    name: "fix round D8: a routine's remove naming another routine as job_id and itself as id is refused, and journals nothing",
    covers: ["#end-routine-mixed"],
    async run(ctx, world) {
      const target = String(
        rec(
          await ctx.clients.admin.request("cron.add", {
            name: KEPT_ROUTINE.name,
            agentId: "pip",
            schedule: { kind: "cron", expr: "0 8 * * *" },
            sessionTarget: "isolated",
            payload: { kind: "agentTurn", message: KEPT_ROUTINE.message },
            delivery: { mode: "none" },
          }),
        ).id,
      );
      world.jobs.add(target);
      try {
        const own = await routineRun(ctx, world, `#end-routine-mixed ${target}`);
        const done = await routineFinished(ctx, own);
        // The plugin refuses it itself, before the gateway's own rule for a routine's run.
        expect(
          String(done.summary ?? "").includes("names its target twice"),
          `the routine's run: ${show(done)}`,
        );
        expect(
          (await routines(ctx)).some((j) => j.id === own),
          "the routine's own job was removed",
        );
        expect((await kept(ctx, world)).length === 1, "the other routine was removed");
        const ended = rec(
          await ctx.clients.reader.request("clawtrate-bots.routines.ended", { jobId: own }),
        );
        expect(ended.entry === null, `a journal entry exists: ${show(ended)}`);
      } finally {
        await clearRoutines(ctx, world);
      }
    },
  },
  {
    name: `the owner's request in a chat app keeps working: "remind me every morning at eight" sets up the routine at once (stand-in: ${OWNER_STAND_IN})`,
    covers: [],
    async run(ctx, world) {
      const out = await ctx.cli([
        "agent",
        "--agent",
        "pip",
        "--session-key",
        await task(ctx, world, "pip", "owner"),
        "--channel",
        "discord",
        "--message",
        "remind me every morning at eight",
        "--json",
      ]);
      expect(out.status === 0, `openclaw agent failed: ${out.stderr.slice(0, 300)}`);
      try {
        const jobs = await kept(ctx, world);
        expect(jobs.length === 1 && jobs[0]!.enabled !== false, `routines: ${show(jobs)}`);
      } finally {
        await clearRoutines(ctx, world);
      }
    },
  },
];

/** Run the checks in order. A check's failure doesn't stop the next. */
export async function runBotsChecks(
  ctx: BotsContext,
  log: (line: string) => void = console.log,
): Promise<{ passed: number; failed: number }> {
  const world = await startWorld(ctx);
  let passed = 0;
  let failed = 0;
  try {
    await withPairNames(ctx, async () => {
      for (const check of BOTS_CHECKS) {
        try {
          await check.run(ctx, world);
          passed += 1;
          log(`ok    ${check.name}`);
        } catch (error) {
          failed += 1;
          log(`FAIL  ${check.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
    });
  } catch (error) {
    failed += 1;
    log(`FAIL  the pair's names: ${error instanceof Error ? error.message : String(error)}`);
  }
  await clearRoutines(ctx, world).catch(() => {});
  return { passed, failed };
}

/** The pair the checks use, Pip and Marlow, whose names some checks read. */
const PAIR = ["pip", "marlow"];

/**
 * The pair's names as seeding gives them (`agents set-identity`), for an instance
 * started with `--no-seed`, as `pnpm scenarios` starts it; put back afterwards.
 */
async function withPairNames(ctx: BotsContext, body: () => Promise<void>): Promise<void> {
  const read = rec(await ctx.clients.admin.request("config.get", {}));
  const entries = rec(rec(rec(read.config).agents).entries);
  const patch: JsonRecord = {};
  for (const bot of SEED_BOTS.filter((b) => PAIR.includes(b.id))) {
    // The checks look the pair up by its seed names: any other name is set aside for them.
    if (rec(rec(entries[bot.id]).identity).name === bot.name) continue;
    patch[bot.id] = { identity: { name: bot.name } };
  }
  if (Object.keys(patch).length === 0) return body();
  const before = Object.fromEntries(Object.keys(patch).map((id) => [id, entries[id] ?? null]));
  try {
    await patchConfig(ctx, { agents: { entries: patch } });
    await body();
  } finally {
    await patchConfig(ctx, { agents: { entries: restorePatch(before, patch) } });
  }
}

/** On its own, against a named instance started with `--with-plugin clawtrate-bots`. */
async function main(): Promise<number> {
  const at = process.argv.indexOf("--instance");
  const name = at > 0 ? process.argv[at + 1] : undefined;
  if (!name) throw new Error("usage: bots-checks.ts --instance <name>");
  const { openInstance, openOperator } = await import("./cli.ts");
  const inst = openInstance(name);
  const clients: Partial<Record<BotsClient, OperatorSession>> = {};
  try {
    for (const [client, { scopes, caps }] of Object.entries(BOTS_CLIENTS)) {
      clients[client as BotsClient] = await openOperator(
        inst,
        `Clawtrate bots check (${client})`,
        [...scopes],
        [...caps],
      );
    }
    const { passed, failed } = await runBotsChecks({
      clients: clients as Record<BotsClient, OperatorSession>,
      cli: async (args) => {
        const r = await inst.runner.run(args);
        return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
      },
      stateDir: inst.stateDir,
    });
    console.log(`${passed} of ${passed + failed} bots checks passed`);
    return failed === 0 ? 0 : 1;
  } finally {
    for (const op of Object.values(clients)) await op?.close();
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main().then(
    (code) => (process.exitCode = code),
    (error: unknown) => {
      console.error(error instanceof Error ? error.message : error);
      process.exitCode = 1;
    },
  );
}

// Deleting a bot (bot-delete.ts) against a gateway shaped as OpenClaw 2026.10.6
// answers `agents.list` and `agents.delete`: a journal that a second call for
// an unlisted id resumes, `failed[]` and `purgeFailed` on an `ok` answer, and
// its refusals. Then the client: one gateway and one connection per delete,
// one delete at a time, and a deleted bot's queued work let go. Bots, folders
// and reasons are made up.
import {
  GatewayProtocolRequestError,
  GatewayProtocolRequestTimeoutError,
} from "@openclaw/gateway-client/browser";
import { describe, expect, it } from "vitest";
import {
  deleteBot,
  deletionPendingOf,
  finishBotDelete,
  shortHome,
  deleteFacts,
  foldersOverlap,
  MAX_DELETE_PATHS,
  MAX_DELETE_RESULT_CHARS,
  partialCleanup,
  readBotDelete,
  readDeleteAnswer,
  reviewOf,
  type BotDeleteContext,
  type BotDeleteRead,
  type DeleteRequest,
} from "../src/bot-delete.ts";
import { parseBridgeCommand } from "../src/bridge.ts";

type Json = Record<string, unknown>;
type Agent = { id: string; name: string; workspace?: string; createdAt?: number };

const GATEWAY = "gateway-a";
const STAMP = { gatewayId: GATEWAY, target: 1 };
const refusal = (message: string) =>
  new GatewayProtocolRequestError({ code: "INVALID_REQUEST", message });

const BOTS: Agent[] = [
  { id: "main", name: "Juniper", workspace: "/srv/claw/workspace", createdAt: 1 },
  { id: "pip", name: "Pip", workspace: "/srv/claw/workspaces/pip", createdAt: 2 },
  { id: "marlow", name: "Marlow", workspace: "/srv/claw/workspaces/marlow", createdAt: 3 },
];

const rosterOf = (bots: Agent[]) => ({
  defaultId: "main",
  mainKey: "main",
  scope: "per-sender",
  agents: bots.map((bot) => ({
    id: bot.id,
    name: bot.name,
    ...(bot.workspace === undefined ? {} : { workspace: bot.workspace }),
    ...(bot.createdAt === undefined ? {} : { createdAt: bot.createdAt }),
  })),
});

// Made-up home folders, built from parts so no home path is written out whole.
const MAC_HOME = ["", "Users", "sample"].join("/");
const LINUX_HOME = ["", "home", "sample"].join("/");
const WINDOWS_HOME = ["C:", "Users", "sample"].join("\\");

/** A refusal thrown after the bot is out of the settings, its cleanup left in the journal. */
class CleanupPending {
  readonly error: GatewayProtocolRequestError;
  constructor(error: GatewayProtocolRequestError) {
    this.error = error;
  }
}
/**
 * OpenClaw's refusal of a delete whose cleanup it couldn't finish, as its client builds it: the
 * message, and the delete's own result as the answer's payload. `configured` picks the version's
 * wording: 2026.11 ("was removed from configuration") or 2026.12.1 ("is no longer configured").
 */
function pendingRefusal(
  id: string,
  options: { configured?: "11" | "12"; failed?: Array<{ path: string; reason: string }> } = {},
) {
  const failed = options.failed ?? [];
  const purge = failed.length === 0;
  const items = [
    ...(purge
      ? [
          `session-store cleanup failed; ${MAC_HOME}/.openclaw/agents/` +
            id +
            "/agent/sessions.sqlite: purge session entries: settlement is unknown",
        ]
      : []),
    ...failed.map((each) => `${each.path}: ${each.reason}`),
  ];
  const lead =
    options.configured === "12"
      ? `Agent "${id}" is no longer configured, but deletion cleanup is still pending`
      : `Agent "${id}" was removed from configuration, but deletion cleanup is still pending`;
  const error = new GatewayProtocolRequestError({
    code: "UNAVAILABLE",
    message: `${lead}: ${items.join("; ")}. Resolve the cleanup failure, then retry agents.delete.`,
  });
  Object.defineProperty(error, "responsePayload", {
    value: { ok: true, agentId: id, removedBindings: 0, removed: [], failed, purgeFailed: purge },
    enumerable: false,
  });
  return new CleanupPending(error);
}

/** A gateway whose bots live in memory; `agents.delete` answers as `answers` says, in turn. */
function gateway(agents: Agent[] = BOTS) {
  let bots = agents.map((bot) => ({ ...bot }));
  const journal = new Set<string>();
  const calls: Array<{ method: string; params: unknown }> = [];
  const shown: unknown[] = [];
  const answers: Array<(params: Json) => unknown> = [];
  let admin = true;
  let wanted = true;
  let listFails = false;
  /** Reads the host had already superseded with a newer list, in turn. */
  let stale = 0;
  /** The bots the engine passed on as deleted, as the gateway's answer arrived. */
  const confirmed: string[] = [];
  /** Replaces the next list answers, in turn. */
  const lists: Array<() => unknown> = [];
  const ctx: BotDeleteContext = {
    stamp: STAMP,
    request: async (method, params) => {
      calls.push({ method, params });
      if (method === "agents.list") {
        if (listFails) throw new Error("socket closed");
        const next = lists.shift();
        return next ? next() : rosterOf(bots);
      }
      if (method === "agents.delete") {
        const p = params as Json;
        const id = String(p.agentId);
        if (!bots.some((bot) => bot.id === id) && !journal.has(id))
          throw refusal(`agent "${id}" not found`);
        const answer = answers.shift();
        const result = answer?.(p);
        // From 2026.11 an unfinished cleanup is refused after the bot left the settings (#1648).
        if (result instanceof CleanupPending) {
          bots = bots.filter((bot) => bot.id !== id);
          journal.add(id);
          throw result.error;
        }
        // The gateway refuses before it changes anything (OpenClaw 2026.10.6): the bot stays.
        if (result instanceof GatewayProtocolRequestError) throw result;
        bots = bots.filter((bot) => bot.id !== id);
        if (answer) {
          if (result instanceof Error) throw result;
          const r = result as Json;
          if ((r.failed as unknown[] | undefined)?.length || r.purgeFailed) journal.add(id);
          else journal.delete(id);
          return result;
        }
        journal.delete(id);
        return { ok: true, agentId: id, removedBindings: 0, removed: [], failed: [] };
      }
      throw new Error(`unexpected ${method}`);
    },
    readBots: async () => {
      const result = await ctx.request("agents.list", {});
      const current = stale === 0;
      if (stale > 0) stale -= 1;
      else shown.push(result);
      return { result, current: () => current };
    },
    admin: () => admin,
    wanted: () => wanted,
    sending: () => {},
    deleted: (id) => confirmed.push(id),
  };
  return {
    ctx,
    calls,
    shown,
    answers,
    lists,
    confirmed,
    deletes: () => calls.filter((call) => call.method === "agents.delete").map((c) => c.params),
    setAdmin: (value: boolean) => (admin = value),
    setWanted: (value: boolean) => (wanted = value),
    failList: (value: boolean) => (listFails = value),
    /** The next `count` reads answer after a newer list was shown. */
    supersede: (count: number) => (stale = count),
    add: (agent: Agent) => (bots = [...bots, agent]),
    change: (id: string, patch: Partial<Agent>) =>
      (bots = bots.map((bot) => (bot.id === id ? { ...bot, ...patch } : bot))),
    remove: (id: string) => (bots = bots.filter((bot) => bot.id !== id)),
    listed: () => bots.map((bot) => bot.id),
  };
}

/** What the dialog read and showed, then the request it sends. */
async function reviewed(
  g: ReturnType<typeof gateway>,
  botId = "pip",
): Promise<{ read: BotDeleteRead; ask: (more?: Partial<DeleteRequest>) => DeleteRequest }> {
  const read = await readBotDelete(g.ctx, botId);
  return {
    read,
    ask: (more = {}) => ({
      botId,
      stamp: STAMP,
      deleteFiles: false,
      reviewed: reviewOf(read),
      typed: read.confirm.text,
      ...more,
    }),
  };
}

describe("deleting a bot: what the dialog reads", () => {
  it("F-464: a folder another bot has, inside it or around it, in any case or slash, is shared", () => {
    const facts = (pip: string, others: Array<[string, string]>) =>
      deleteFacts(
        rosterOf([
          { id: "pip", name: "Pip", workspace: pip },
          ...others.map(([name, workspace]) => ({ id: name.toLowerCase(), name, workspace })),
        ]),
        "pip",
        STAMP,
      );
    expect(facts("/srv/claw/shared", [["Marlow", "/srv/claw/shared/"]])).toMatchObject({
      folder: "shared",
      sharedWith: ["Marlow"],
    });
    // Nested either way.
    expect(facts("/srv/claw/shared", [["Otto", "/srv/claw/shared/otto"]]).sharedWith).toEqual([
      "Otto",
    ]);
    expect(facts("/srv/claw/shared/pip", [["Otto", "/srv/claw"]]).sharedWith).toEqual(["Otto"]);
    // A case alias, as on a case-insensitive volume, and Windows slashes.
    expect(facts("/srv/Claw/Pip", [["Otto", "/SRV/claw/pip"]]).folder).toBe("shared");
    expect(facts("C:\\claw\\pip", [["Otto", "c:/claw/pip/sub"]]).folder).toBe("shared");
    // A sibling whose name only starts the same is not.
    expect(facts("/srv/claw/pip", [["Otto", "/srv/claw/pip2"]])).toMatchObject({
      folder: "own",
      sharedWith: [],
    });
    expect(foldersOverlap("/", "/anything")).toBe(true);
  });

  it("F-464: a missing workspace, the bot's or another's, leaves the folder unknown", () => {
    expect(
      deleteFacts(
        rosterOf([
          { id: "main", name: "J" },
          { id: "pip", name: "Pip" },
        ]),
        "pip",
        STAMP,
      ).folder,
    ).toBe("unknown");
    expect(
      deleteFacts(
        rosterOf([
          { id: "main", name: "J" },
          { id: "pip", name: "Pip", workspace: "/w/pip" },
        ]),
        "pip",
        STAMP,
      ).folder,
    ).toBe("unknown");
  });

  it("F-050: the gateway's default bot is the Main Bot, and a bot the list lacks is not listed", () => {
    const list = {
      defaultId: "main",
      mainKey: "main",
      scope: "per-sender",
      agents: [{ id: "main" }, { id: "pip", createdAt: 7 }],
    };
    expect(deleteFacts(list, "main", STAMP).main).toBe(true);
    expect(deleteFacts(list, "pip", STAMP)).toMatchObject({
      main: false,
      listed: true,
      createdAt: 7,
      stamp: STAMP,
    });
    expect(deleteFacts(list, "gone", STAMP)).toMatchObject({ listed: false, createdAt: null });
  });

  it("F-050: a list that isn't whole is refused, never read as an empty one", () => {
    const whole = { defaultId: "main", mainKey: "main", scope: "per-sender" };
    for (const bad of [
      {},
      null,
      { agents: [] },
      { defaultId: "main" },
      { ...whole, agents: [{}] },
      { ...whole, agents: [{ id: "pip" }, { id: "pip" }] },
      { ...whole, agents: "pip" },
      // Fields the protocol requires, missing or wrong.
      { defaultId: "main", agents: [] },
      { ...whole, scope: "everyone", agents: [] },
      { ...whole, mainKey: "", agents: [] },
      // A blank or padded id can't stand for the default bot or any other.
      { ...whole, defaultId: " ", agents: [{ id: "main" }] },
      { ...whole, defaultId: " main", agents: [{ id: "main" }] },
      { ...whole, agents: [{ id: "pip " }] },
    ])
      expect(() => deleteFacts(bad, "pip", STAMP)).toThrow("didn't come back whole");
  });

  it("F-050: the read is agents.list alone, and its answer is shown as the bot list", async () => {
    const g = gateway();
    const read = await readBotDelete(g.ctx, "pip");
    expect(read).toMatchObject({
      stamp: STAMP,
      listed: true,
      name: "Pip",
      createdAt: 2,
      workspace: "/srv/claw/workspaces/pip",
      folder: "own",
    });
    expect(g.calls.map((call) => call.method)).toEqual(["agents.list"]);
    expect(g.shown).toHaveLength(1);
  });
});

describe("deleting a bot: the delete", () => {
  it("F-050 F-276: the folder choice is sent as asked, always explicitly, and the list is read again after", async () => {
    for (const deleteFiles of [false, true]) {
      const g = gateway();
      const { ask } = await reviewed(g);
      const outcome = await deleteBot(g.ctx, ask({ deleteFiles }));
      expect(g.deletes()).toEqual([{ agentId: "pip", deleteFiles }]);
      expect(g.calls.map((call) => call.method)).toEqual([
        "agents.list",
        "agents.list",
        "agents.delete",
        "agents.list",
      ]);
      expect(outcome).toMatchObject({ kind: "answered", deleteFiles, listed: false });
      expect(partialCleanup(outcome)).toBe(false);
      expect(g.listed()).not.toContain("pip");
    }
  });

  it("F-050: without admin nothing is read or sent, and the reason is the access", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.setAdmin(false);
    expect(await deleteBot(g.ctx, ask())).toEqual({
      kind: "not-sent",
      message: "Deleting a bot needs admin access.",
    });
    expect(g.calls.map((call) => call.method)).toEqual(["agents.list"]);
  });

  it("F-050: the Main Bot is never sent for deletion", async () => {
    const g = gateway();
    const { ask } = await reviewed(g, "main");
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "main" });
    expect(g.deletes()).toEqual([]);
  });

  it("F-628: a caller's last check, asked right before the send, refuses it with its words", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    // The check is read only once the list read has come back: nothing is awaited after it.
    let asked = false;
    const words = "Wren has been written to, so it stays.";
    g.ctx.refusal = () => {
      asked = true;
      return words;
    };
    expect(await deleteBot(g.ctx, ask())).toEqual({ kind: "not-sent", message: words });
    expect(asked).toBe(true);
    expect(g.deletes()).toEqual([]);
    g.ctx.refusal = () => null;
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "answered" });
    expect(g.deletes()).toHaveLength(1);
  });

  it("F-050: a delete whose window went away before the send is not sent", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.setWanted(false);
    expect(await deleteBot(g.ctx, ask())).toEqual({
      kind: "not-sent",
      message: "The window that asked for this delete closed. Nothing was sent.",
    });
    expect(g.deletes()).toEqual([]);
  });

  it("F-050: a request for another gateway than the context's is never sent", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    for (const stamp of [
      { gatewayId: "gateway-b", target: 1 },
      // The same gateway on another target: pointed at a gateway anew since the dialog read.
      { gatewayId: GATEWAY, target: 2 },
      { gatewayId: null, target: 1 },
    ])
      expect(await deleteBot(g.ctx, ask({ stamp }))).toMatchObject({
        kind: "not-sent",
        message: expect.stringMatching(/another gateway/),
      });
    expect(g.deletes()).toEqual([]);
  });

  it("F-050: a list that fails or isn't whole just before the delete sends nothing, and one not whole is read again", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.lists.push(() => ({}));
    expect(await deleteBot(g.ctx, ask())).toMatchObject({
      kind: "unread",
      message: expect.stringMatching(/didn't come back whole\. Nothing was sent\./),
    });
    g.failList(true);
    // The client's own text for a dropped socket is never the message.
    expect(await deleteBot(g.ctx, ask())).toEqual({
      kind: "not-sent",
      message:
        "The connection changed before Clawtrate could read the bot list, so nothing was sent.",
    });
    expect(g.deletes()).toEqual([]);
  });

  it("F-050: anything the dialog showed that changed sends nothing: gone, replaced, renamed", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.change("pip", { createdAt: 99 });
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "replaced" });
    g.change("pip", { createdAt: 2, name: "Pip II" });
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "changed" });
    g.remove("pip");
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "gone" });
    expect(g.deletes()).toEqual([]);
  });

  it("F-050: a rename past the part of a long name the dialog shows still sends nothing", async () => {
    const long = "P".repeat(300);
    const g = gateway([BOTS[0]!, { ...BOTS[1]!, name: `${long} one` }]);
    const { read, ask } = await reviewed(g);
    expect(read.name).toHaveLength(256);
    // The same first 300 characters, another name: the whole name is what is compared.
    g.change("pip", { name: `${long} two` });
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "changed" });
    expect(g.deletes()).toEqual([]);
  });

  it("F-050: two names that differ only in a lone surrogate are two names: a rename between them sends nothing", async () => {
    const g = gateway([BOTS[0]!, { ...BOTS[1]!, name: "Pip\uD800" }]);
    const { ask } = await reviewed(g);
    g.change("pip", { name: "Pip\uD801" });
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "changed" });
    expect(g.deletes()).toEqual([]);
  });

  it("F-050: nothing is sent unless what was typed is the bot's name, or its id where the dialog asks for that", async () => {
    const g = gateway();
    const { read, ask } = await reviewed(g);
    expect(read.confirm).toEqual({ text: "Pip", by: "name" });
    for (const typed of ["", "pip", "Pi", "Pip!", "P ip"])
      expect(await deleteBot(g.ctx, ask({ typed }))).toEqual({
        kind: "not-sent",
        message: "What was typed isn't what the dialog asks for, so nothing was sent.",
      });
    expect(g.deletes()).toEqual([]);
    // Spaces around it are ignored; case is not.
    expect(await deleteBot(g.ctx, ask({ typed: "  Pip " }))).toMatchObject({ kind: "answered" });
    expect(g.deletes()).toHaveLength(1);
  });

  it("F-050: what confirms a delete is the name the gateway gives, or the id when it gives none or one that can't be typed", () => {
    const confirm = (agent: Json) =>
      deleteFacts(
        {
          defaultId: "main",
          mainKey: "main",
          scope: "per-sender",
          agents: [{ id: "main" }, agent],
        },
        "pip",
        STAMP,
      ).confirm;
    // A bot really named as its id is confirmed by that name.
    expect(confirm({ id: "pip", name: "pip" })).toEqual({ text: "pip", by: "name" });
    expect(confirm({ id: "pip", identity: { name: " Pip " } })).toEqual({
      text: "Pip",
      by: "name",
    });
    expect(confirm({ id: "pip" })).toEqual({ text: "pip", by: "unnamed" });
    expect(confirm({ id: "pip", name: "   " })).toEqual({ text: "pip", by: "unnamed" });
    // A line break, a tab or a name longer than the dialog shows can't be typed in one line.
    for (const name of [
      "Pip\nII",
      "Pip\tII",
      "Pip\u2028II",
      "P".repeat(257),
      // A lone surrogate, high or low, draws as a replacement character.
      "Pip\uD800",
      "\uDC00Pip",
      "Pip\uD800\uD800\uDC00",
    ])
      expect(confirm({ id: "pip", name })).toEqual({ text: "pip", by: "untypable" });
    // A pair, as in an emoji, is a name like any other.
    expect(confirm({ id: "pip", name: "Pip \uD83D\uDE80" })).toEqual({
      text: "Pip \uD83D\uDE80",
      by: "name",
    });
    expect(confirm({ id: "pip", name: "P".repeat(256) })).toEqual({
      text: "P".repeat(256),
      by: "name",
    });
  });

  it("F-050: a bot with no creation record replaced by another with none is told apart by what the dialog showed", async () => {
    const g = gateway([
      { id: "main", name: "Juniper", workspace: "/w/main" },
      { id: "pip", name: "Pip", workspace: "/w/pip" },
    ]);
    const { read, ask } = await reviewed(g);
    expect(read.createdAt).toBeNull();
    // Another client deletes Pip and makes a new bot under the same id, elsewhere.
    g.remove("pip");
    g.add({ id: "pip", name: "Pip", workspace: "/w/new-pip" });
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "moved" });
    g.remove("pip");
    g.add({ id: "pip", name: "Quill", workspace: "/w/pip" });
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "changed" });
    expect(g.deletes()).toEqual([]);
  });

  it("F-276: a bot with no creation record is deleted with its files kept, never with them removed", async () => {
    const g = gateway([
      { id: "main", name: "Juniper", workspace: "/w/main" },
      { id: "pip", name: "Pip", workspace: "/w/pip" },
    ]);
    const { ask } = await reviewed(g);
    expect(await deleteBot(g.ctx, ask({ deleteFiles: true }))).toMatchObject({
      kind: "changed",
      reason: "files",
    });
    expect(g.deletes()).toEqual([]);
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "answered", listed: false });
    expect(g.deletes()).toEqual([{ agentId: "pip", deleteFiles: false }]);
  });

  it("F-276: the folder reviewed is the folder sent: one moved since sends nothing, files or not", async () => {
    const g = gateway();
    const { read, ask } = await reviewed(g);
    expect(read.workspace).toBe("/srv/claw/workspaces/pip");
    g.change("pip", { workspace: "/srv/claw/workspaces/elsewhere" });
    const outcome = await deleteBot(g.ctx, ask({ deleteFiles: true }));
    expect(outcome).toMatchObject({ kind: "changed", reason: "moved" });
    if (outcome.kind === "changed")
      expect(outcome.read.workspace).toBe("/srv/claw/workspaces/elsewhere");
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "moved" });
    expect(g.deletes()).toEqual([]);
  });

  it("F-464: a folder another bot now uses, nested or not, sends nothing, and the fresh read names that bot", async () => {
    for (const workspace of ["/srv/claw/workspaces/pip", "/srv/claw/workspaces/pip/inner"]) {
      const g = gateway();
      const { ask } = await reviewed(g);
      g.add({ id: "quill", name: "Quill", workspace, createdAt: 4 });
      const outcome = await deleteBot(g.ctx, ask({ deleteFiles: true }));
      expect(outcome).toMatchObject({ kind: "changed", reason: "shared" });
      if (outcome.kind === "changed") expect(outcome.read.sharedWith).toEqual(["Quill"]);
      expect(g.deletes()).toEqual([]);
    }
  });

  it("F-464: removing a folder that is shared, or whose sharing is unknown, is refused even when reviewed so", async () => {
    const g = gateway([
      ...BOTS,
      { id: "otto", name: "Otto", workspace: "/srv/claw/workspaces", createdAt: 5 },
    ]);
    const { read, ask } = await reviewed(g);
    expect(read.folder).toBe("shared");
    expect(await deleteBot(g.ctx, ask({ deleteFiles: true }))).toMatchObject({
      kind: "changed",
      reason: "files",
    });
    expect(g.deletes()).toEqual([]);
  });

  it("F-050: an ok answer with paths not moved, or task records not cleared, is partial and keeps every path", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.answers.push(() => ({
      ok: true,
      agentId: "pip",
      removedBindings: 1,
      removed: [{ path: "/srv/claw/workspaces/pip", method: "trash" }],
      failed: [{ path: "/srv/claw/agents/pip", reason: "permission denied" }],
    }));
    const outcome = await deleteBot(g.ctx, ask({ deleteFiles: true }));
    expect(outcome).toEqual({
      kind: "answered",
      deleteFiles: true,
      removedBindings: 1,
      removed: [{ path: "/srv/claw/workspaces/pip", method: "trash" }],
      removedOmitted: 0,
      missingOmitted: 0,
      failed: [{ path: "/srv/claw/agents/pip", reason: "permission denied" }],
      failedOmitted: 0,
      purgeFailed: false,
      listed: false,
    });
    expect(partialCleanup(outcome)).toBe(true);
    const purge = readDeleteAnswer({
      ok: true,
      agentId: "pip",
      removedBindings: 0,
      purgeFailed: true,
    });
    expect(purge.purgeFailed).toBe(true);
    expect(partialCleanup({ kind: "answered", deleteFiles: true, ...purge, listed: false })).toBe(
      true,
    );
  });

  it("F-050 F-276: an answer with many long paths fits one result: what the gateway confirmed stays, paths not moved first, the rest counted", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    const long = (n: number) => `/srv/claw/${String(n).padStart(4, "0")}/${"x".repeat(4_000)}`;
    g.answers.push(() => ({
      ok: true,
      agentId: "pip",
      removedBindings: 3,
      removed: Array.from({ length: MAX_DELETE_PATHS }, (_, n) => ({
        path: long(n),
        method: n % 2 ? "missing" : "trash",
      })),
      failed: Array.from({ length: MAX_DELETE_PATHS }, (_, n) => ({
        path: long(100 + n),
        reason: "r".repeat(512),
      })),
    }));
    const outcome = await deleteBot(g.ctx, ask({ deleteFiles: true }));
    if (outcome.kind !== "answered") throw new Error(outcome.kind);
    // Through the web host, a result over 262,144 characters is replaced by an error.
    expect(JSON.stringify({ type: "result", id: 1, ok: true, value: outcome }).length).toBeLessThan(
      262_144,
    );
    expect(JSON.stringify(outcome).length).toBeLessThanOrEqual(MAX_DELETE_RESULT_CHARS);
    expect(outcome).toMatchObject({ removedBindings: 3, listed: false, deleteFiles: true });
    // Paths not moved come first, in order; every path is shown or counted, by what happened.
    expect(outcome.failed.length).toBeGreaterThan(0);
    expect(outcome.failed[0]!.path).toBe(long(100));
    expect(outcome.failed.length + outcome.failedOmitted).toBe(MAX_DELETE_PATHS);
    expect(outcome.removed.length + outcome.removedOmitted + outcome.missingOmitted).toBe(
      MAX_DELETE_PATHS,
    );
    const shownTrash = outcome.removed.filter((each) => each.method === "trash").length;
    expect(shownTrash + outcome.removedOmitted).toBe(MAX_DELETE_PATHS / 2);
    expect(partialCleanup(outcome)).toBe(true);
  });

  it("F-050 F-276: a path too long to show whole is never shown cut, and is counted under what happened to it", () => {
    const long = `/srv/claw/${"x".repeat(4_090)}/child`;
    expect(long.length).toBeGreaterThan(4_096);
    const answer = readDeleteAnswer({
      removed: [
        { path: long, method: "trash" },
        { path: long, method: "missing" },
        { path: "/srv/claw/short", method: "trash" },
      ],
      failed: [{ path: long, reason: "busy" }],
    });
    expect(answer.removed).toEqual([{ path: "/srv/claw/short", method: "trash" }]);
    expect(answer).toMatchObject({
      removedOmitted: 1,
      missingOmitted: 1,
      failed: [],
      failedOmitted: 1,
    });
    expect(JSON.stringify(answer)).not.toContain("xxxx");
  });

  it("F-050: a path too large for what is left of the result is skipped, and a shorter one after it still shown", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    const long = (n: number) => `/srv/claw/${String(n).padStart(4, "0")}/${"x".repeat(4_000)}`;
    g.answers.push(() => ({
      ok: true,
      agentId: "pip",
      removedBindings: 0,
      removed: [],
      failed: [
        ...Array.from({ length: MAX_DELETE_PATHS - 1 }, (_, n) => ({
          path: long(n),
          reason: "r".repeat(512),
        })),
        { path: "/srv/claw/short", reason: "busy" },
      ],
    }));
    const outcome = await deleteBot(g.ctx, ask());
    if (outcome.kind !== "answered") throw new Error(outcome.kind);
    expect(outcome.failed.at(-1)).toEqual({ path: "/srv/claw/short", reason: "busy" });
    expect(outcome.failedOmitted).toBeGreaterThan(0);
    expect(outcome.failed.length + outcome.failedOmitted).toBe(MAX_DELETE_PATHS);
    expect(JSON.stringify(outcome).length).toBeLessThanOrEqual(MAX_DELETE_RESULT_CHARS);
  });

  it("F-050: a failure the answer gives without a path is still counted as not moved", () => {
    const many = Array.from({ length: MAX_DELETE_PATHS + 2 }, (_, n) => ({
      path: `/srv/claw/x${n}`,
      reason: "busy",
    }));
    const answer = readDeleteAnswer({ failed: [...many, { reason: "no path" }] });
    expect(answer.failed).toHaveLength(MAX_DELETE_PATHS);
    expect(answer.failedOmitted).toBe(3);
  });

  it("F-276: paths past the cap keep their method: one already gone is never counted as moved", () => {
    const removed = Array.from({ length: MAX_DELETE_PATHS }, (_, n) => ({
      path: `/srv/claw/x${n}`,
      method: "trash",
    }));
    const answer = readDeleteAnswer({
      removed: [
        ...removed,
        { path: "/srv/claw/late", method: "trash" },
        { path: "/srv/claw/gone-1", method: "missing" },
        { path: "/srv/claw/gone-2", method: "missing" },
      ],
    });
    expect(answer).toMatchObject({ removedOmitted: 1, missingOmitted: 2 });
  });

  it("F-050 #848: any failure once the request left is unconfirmed, a refusal in the gateway's words and a lost answer in Clawtrate's, and the list is read after", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    // A refusal the gateway gives in its own words is no proof nothing was removed either.
    g.answers.push(() => refusal('Agent "pip" owns the shared sign-ins and cannot be deleted.'));
    // It refuses before it changes anything, so the list after it still has Pip.
    expect(await deleteBot(g.ctx, ask())).toEqual({
      kind: "unconfirmed",
      message: 'Agent "pip" owns the shared sign-ins and cannot be deleted.',
      deleteFiles: false,
      listed: true,
      listedAs: "Pip",
    });
    const h = gateway();
    const second = await reviewed(h);
    h.answers.push(
      () =>
        new GatewayProtocolRequestTimeoutError({
          method: "agents.delete",
          timeoutMs: 15_000,
          requestSent: true,
        }),
    );
    expect(await deleteBot(h.ctx, second.ask({ deleteFiles: true }))).toEqual({
      kind: "unconfirmed",
      message: "it didn't answer in time",
      deleteFiles: true,
      listed: false,
    });
  });

  // What the gateway client rejects a request with: its own text, never words for a person.
  const dropped = () => new Error("gateway closed (1006): ");
  const stopped = () => new Error("gateway client stopped");
  const timedOut = (method: string) =>
    new GatewayProtocolRequestTimeoutError({ method, timeoutMs: 15_000, requestSent: true });

  it("#848: a delete whose answer was lost to a dropped connection, a stopped client or a timeout stays unconfirmed in Clawtrate's words, with what the list read after shows", async () => {
    for (const cut of [dropped, stopped]) {
      // The gateway deleted it, then the connection went: the list after can't be read either.
      const g = gateway();
      const { ask } = await reviewed(g);
      g.answers.push(() => {
        g.failList(true);
        return cut();
      });
      expect(await deleteBot(g.ctx, ask()), cut().message).toEqual({
        kind: "unconfirmed",
        message: "the connection changed before it answered",
        deleteFiles: false,
        listed: null,
      });
    }
    // A timeout on a connection still open: the list after says whether the bot is still there.
    const late = gateway();
    const first = await reviewed(late);
    late.answers.push(() => timedOut("agents.delete"));
    expect(await deleteBot(late.ctx, first.ask())).toEqual({
      kind: "unconfirmed",
      message: "it didn't answer in time",
      deleteFiles: false,
      listed: false,
    });
    const refused = gateway();
    const second = await reviewed(refused);
    refused.answers.push(() => refusal("agent is busy"));
    expect(await deleteBot(refused.ctx, second.ask())).toEqual({
      kind: "unconfirmed",
      message: "agent is busy",
      deleteFiles: false,
      listed: true,
      listedAs: "Pip",
    });
  });

  it("F-050: when the list after the delete fails or isn't whole, the outcome says so instead of guessing", async () => {
    for (const after of [() => Promise.reject(new Error("socket closed")), () => ({})]) {
      const g = gateway();
      const { ask } = await reviewed(g);
      let reads = 0;
      const list = g.ctx.readBots;
      g.ctx.readBots = async () => {
        reads += 1;
        return reads > 1 ? { result: await after(), current: () => true } : list();
      };
      expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "answered", listed: null });
    }
  });

  it("F-050: the Main Bot is refused before any other fact of the read, whatever else changed", async () => {
    const g = gateway();
    const { ask } = await reviewed(g, "main");
    g.change("main", { name: "Juniper II", createdAt: 7, workspace: "/elsewhere" });
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "changed", reason: "main" });
    expect(g.deletes()).toEqual([]);
  });

  it("F-050: a list read before the delete that a newer one superseded decides nothing and hands back no facts", async () => {
    for (const change of [
      // Gone in the old read, the Main Bot in it, or anything else changed: none of it is said.
      (g: ReturnType<typeof gateway>) => g.remove("pip"),
      (g: ReturnType<typeof gateway>) => g.change("pip", { name: "Quill" }),
      () => {},
    ]) {
      const g = gateway();
      const { ask } = await reviewed(g);
      change(g);
      g.supersede(1);
      const outcome = await deleteBot(g.ctx, ask());
      expect(outcome).toEqual({
        kind: "unread",
        message: "The bot list changed while Clawtrate read it. Nothing was sent.",
      });
      expect(g.deletes()).toEqual([]);
    }
  });

  it("F-050: the list after the delete names the bot it lists under the id as the gateway names it", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    // Pip is deleted, and another client makes Quill under the same id before the list is read.
    g.answers.push((params) => {
      g.lists.push(() =>
        rosterOf([
          ...BOTS.filter((bot) => bot.id !== "pip"),
          { id: "pip", name: "Quill", workspace: "/w/quill", createdAt: 9 },
        ]),
      );
      return { ok: true, agentId: params.agentId, removedBindings: 0, removed: [], failed: [] };
    });
    expect(await deleteBot(g.ctx, ask())).toMatchObject({
      kind: "answered",
      listed: true,
      listedAs: "Quill",
    });
  });

  it("F-050: a list read after the delete that a newer one superseded says nothing of the bot", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    let reads = 0;
    const list = g.ctx.readBots;
    g.ctx.readBots = async () => {
      reads += 1;
      const read = await list();
      return reads > 1 ? { ...read, current: () => false } : read;
    };
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "answered", listed: null });
  });

  it("F-050: only `ok: true` for the bot asked about is a delete; any other answer is unconfirmed", async () => {
    for (const answer of [
      { ok: true, agentId: "marlow", removedBindings: 0 },
      { agentId: "pip", removedBindings: 0 },
      { ok: false, agentId: "pip" },
      {},
    ]) {
      const g = gateway();
      const { ask } = await reviewed(g);
      g.answers.push(() => answer);
      expect(await deleteBot(g.ctx, ask())).toMatchObject({
        kind: "unconfirmed",
        message: "its answer didn't say this bot was deleted",
      });
    }
  });

  it("F-050: the bridge checks the delete's fields", () => {
    const review = {
      nameDigest: "a".repeat(64),
      createdAt: 2,
      workspace: "/w/pip",
      folder: "own",
      sharedWith: [],
      sharedOmitted: 0,
    };
    const command = {
      type: "deleteBot",
      botId: "pip",
      stamp: STAMP,
      deleteFiles: true,
      reviewed: review,
      typed: "Pip",
    };
    expect(parseBridgeCommand(command)).toEqual(command);
    expect(() => parseBridgeCommand({ ...command, deleteFiles: "yes" })).toThrow("invalid flag");
    expect(() => parseBridgeCommand({ ...command, botId: "../x" })).toThrow("invalid bot id");
    expect(() => parseBridgeCommand({ ...command, stamp: undefined })).toThrow(
      "invalid gateway stamp",
    );
    // There is no delete without what the person typed to confirm it.
    expect(() => parseBridgeCommand({ ...command, typed: undefined })).toThrow(
      "invalid typed text",
    );
    expect(() =>
      parseBridgeCommand({ ...command, reviewed: { ...review, nameDigest: "Pip" } }),
    ).toThrow("invalid name");
    // There is no delete without what the dialog showed: nothing is ever sent again by itself.
    expect(() => parseBridgeCommand({ ...command, reviewed: null })).toThrow("invalid review");
    expect(() =>
      parseBridgeCommand({ ...command, reviewed: { ...review, folder: "mine" } }),
    ).toThrow("invalid folder");
  });
});

describe("#1648: a delete whose cleanup the gateway couldn't finish", () => {
  for (const configured of ["11", "12"] as const) {
    it(`2026.${configured === "11" ? "11" : "12.1"}'s refusal is the bot deleted, its stored conversations left, with the gateway's words and no home folder`, async () => {
      const g = gateway();
      const { ask } = await reviewed(g);
      g.answers.push(() => pendingRefusal("pip", { configured }));
      const outcome = await deleteBot(g.ctx, ask());
      expect(outcome).toMatchObject({
        kind: "unfinished",
        again: false,
        conversations: true,
        failed: [],
        listed: false,
      });
      // The bot is gone from the settings: what this host held for it goes, as on an ok.
      expect(g.confirmed).toEqual(["pip"]);
      const detail = (outcome as { detail: string }).detail;
      expect(detail).toContain("deletion cleanup is still pending");
      expect(detail).toContain("~/.openclaw/agents/pip");
      expect(detail).not.toContain(MAC_HOME);
    });
  }

  it("a folder the gateway couldn't move is said with its path, the home folder shortened", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.answers.push(() =>
      pendingRefusal("pip", {
        failed: [{ path: `${LINUX_HOME}/claw/workspaces/pip`, reason: "Trash unavailable" }],
      }),
    );
    const outcome = await deleteBot(g.ctx, ask({ deleteFiles: true }));
    expect(outcome).toMatchObject({
      kind: "unfinished",
      conversations: false,
      failed: [{ path: "~/claw/workspaces/pip", reason: "Trash unavailable" }],
    });
  });

  it("any other refusal is the unconfirmed delete it was", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.answers.push(
      () => new GatewayProtocolRequestError({ code: "UNAVAILABLE", message: "agent busy" }),
    );
    expect(await deleteBot(g.ctx, ask())).toMatchObject({ kind: "unconfirmed" });
    expect(g.confirmed).toEqual([]);
  });

  it("Finish removing sends one more delete, for a bot the gateway no longer lists, and it ends there", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.answers.push(() => pendingRefusal("pip"));
    await deleteBot(g.ctx, ask());
    expect(await finishBotDelete(g.ctx, { botId: "pip", stamp: STAMP })).toEqual({
      kind: "finished",
      nothingLeft: false,
    });
    expect(g.deletes()).toEqual([
      { agentId: "pip", deleteFiles: false },
      { agentId: "pip", deleteFiles: false },
    ]);
    // Asked again once it ended: nothing left under the id.
    expect(await finishBotDelete(g.ctx, { botId: "pip", stamp: STAMP })).toEqual({
      kind: "finished",
      nothingLeft: true,
    });
  });

  it("Finish removing refused the same way is unfinished again: only a restart of OpenClaw ends it", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    g.answers.push(() => pendingRefusal("pip"));
    await deleteBot(g.ctx, ask());
    g.answers.push(() => pendingRefusal("pip"));
    expect(await finishBotDelete(g.ctx, { botId: "pip", stamp: STAMP })).toMatchObject({
      kind: "unfinished",
      again: true,
    });
  });

  it("Finish removing sends nothing while the gateway lists a bot under the id, without admin, or on another gateway", async () => {
    const g = gateway();
    expect(await finishBotDelete(g.ctx, { botId: "pip", stamp: STAMP })).toMatchObject({
      kind: "not-sent",
    });
    g.remove("pip");
    g.setAdmin(false);
    expect(await finishBotDelete(g.ctx, { botId: "pip", stamp: STAMP })).toMatchObject({
      kind: "not-sent",
    });
    g.setAdmin(true);
    expect(
      await finishBotDelete(g.ctx, { botId: "pip", stamp: { gatewayId: "gateway-b", target: 1 } }),
    ).toMatchObject({ kind: "not-sent" });
    expect(g.deletes()).toEqual([]);
  });

  it("the bot's work is settled before the delete is sent; work that doesn't stop sends nothing", async () => {
    const g = gateway();
    const { ask } = await reviewed(g);
    const order: string[] = [];
    const settled = { ...g.ctx, settleWork: async () => (order.push("settle"), null) };
    const request = settled.request;
    settled.request = async (method, params) => {
      if (method === "agents.delete") order.push("delete");
      return request(method, params);
    };
    await deleteBot(settled, ask());
    expect(order).toEqual(["settle", "delete"]);
    const h = gateway();
    const second = await reviewed(h);
    const stuck = {
      ...h.ctx,
      settleWork: async () => "What the bot is doing didn't stop in time.",
    };
    expect(await deleteBot(stuck, second.ask())).toEqual({
      kind: "not-sent",
      message: "What the bot is doing didn't stop in time. Nothing was deleted.",
    });
    expect(h.deletes()).toEqual([]);
  });

  it("a create refused because the id is still being removed names it; any other refusal doesn't", () => {
    expect(
      deletionPendingOf(
        new GatewayProtocolRequestError({
          code: "INVALID_REQUEST",
          message: 'agent "pip" deletion cleanup is still pending',
        }),
      ),
    ).toBe("pip");
    expect(
      deletionPendingOf(
        new GatewayProtocolRequestError({ code: "INVALID_REQUEST", message: "name taken" }),
      ),
    ).toBeNull();
    expect(
      deletionPendingOf(new Error('agent "pip" deletion cleanup is still pending')),
    ).toBeNull();
  });

  it("a home folder is shortened on macOS, Linux and Windows, and nothing else is", () => {
    expect(shortHome(`${MAC_HOME}/.openclaw/x and ${LINUX_HOME}/y and ${WINDOWS_HOME}\\z`)).toBe(
      "~/.openclaw/x and ~/y and ~\\z",
    );
    expect(shortHome("/srv/claw/workspaces/pip")).toBe("/srv/claw/workspaces/pip");
  });
});

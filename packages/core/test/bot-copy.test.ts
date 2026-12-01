// Duplicating a bot (bot-copy.ts) against a gateway shaped as OpenClaw 2026.10.6
// and 2026.11.12 answer it (both the same here, by a run on each): `agents.create`
// makes the id from the name and refuses a taken one; `config.patch` merges and
// replaces the paths it is told to, held to `baseHash`; `agents.files.set` is held
// to `expectedHash` or `expectedMissing`; a new workspace has OpenClaw's
// first-run BOOTSTRAP.md. Bots, models and texts are made up.
import {
  GatewayProtocolRequestError,
  GatewayProtocolRequestTimeoutError,
} from "@openclaw/gateway-client/browser";
import { describe, expect, it } from "vitest";
import {
  canonicalJson,
  checkBotCopy,
  duplicateBot,
  findCopy,
  readCopySource,
  retryable,
  retryBotCopy,
  type BotCopyContext,
  type CopyAccount,
  type MadeCopy,
  type CopyItem,
  type CopyPlan,
  type DuplicateRequest,
} from "../src/bot-copy.ts";
import {
  checkImportModel,
  CONNECTION_CHANGED_COPY,
  importBot,
  readBotExport,
} from "../src/bot-copy.ts";
import { writeBotFile, type BotFile } from "../src/bot-file.ts";
import { parseBridgeCommand } from "../src/bridge.ts";
import { sha256Hex, utf8Bytes } from "../src/bytes.ts";

// The gateway's answers are read loosely here, as JSON.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;
const STAMP = { gatewayId: "gateway-a", target: 1, connectedAt: 5 };
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const hash = (text: string) => sha256Hex(utf8Bytes(text));
const refusal = (message: string, details?: unknown) =>
  new GatewayProtocolRequestError({
    code: "INVALID_REQUEST",
    message,
    ...(details ? { details } : {}),
  } as never);

/** Merge patch, as the gateway applies one, with `replacePaths` replacing whole values. */
function merge(target: Json, patch: Json): Json {
  const out: Json = { ...target };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete out[key];
    else if (value && typeof value === "object" && !Array.isArray(value))
      out[key] = merge(
        out[key] && typeof out[key] === "object" && !Array.isArray(out[key]) ? out[key] : {},
        value,
      );
    else out[key] = value;
  }
  return out;
}

function gateway() {
  const bots: Json[] = [
    { id: "main", name: "Juniper", identity: { name: "Juniper" } },
    { id: "pip", name: "Pip", identity: { name: "Pip", avatarUrl: PNG, theme: "Garden" } },
  ];
  let config: Json = {
    agents: {
      defaults: { model: { primary: "scripted/dev-1" }, thinkingDefault: "low" },
      entries: {
        main: {},
        pip: {
          identity: { theme: "Garden" },
          model: "acme/dev-1@acme:work",
          thinkingDefault: "high",
          tools: { exec: { mode: "ask" }, deny: ["browser"] },
          skills: ["weather"],
        },
      },
    },
    bindings: [{ agentId: "pip", match: { channel: "chat" } }],
  };
  let revision = 1;
  const files = new Map<string, string>([
    ["pip/AGENTS.md", "# Pip\nBe kind.\n"],
    ["pip/SOUL.md", "Patient and practical.\n"],
  ]);
  const calls: Array<{ method: string; params: Json }> = [];
  const gates = {
    admin: true,
    wanted: true,
    /** Thrown by the next call of this method, once. */
    fail: new Map<string, () => Error>(),
    listFails: false,
  };
  const configHash = () => `hash-${revision}`;
  // The gateway's accounts, as the host reads them at the press: Studio is Pip's own.
  const accounts: CopyAccount[] = [
    { id: "acme:work", provider: "acme", keptBy: null },
    { id: "acme:home", provider: "acme", keptBy: null },
    { id: "acme:studio", provider: "acme", keptBy: "pip" },
    { id: "globex:team", provider: "globex", keptBy: null },
  ];
  const madeCopies = new Map<string, MadeCopy>();
  const ctx: BotCopyContext = {
    stamp: STAMP,
    request: async (method, raw) => {
      const params = (raw ?? {}) as Json;
      calls.push({ method, params });
      const failing = gates.fail.get(method);
      if (failing) {
        gates.fail.delete(method);
        const error = failing();
        // A lost reply: the gateway did it, the answer didn't come.
        if (error instanceof GatewayProtocolRequestTimeoutError && method === "agents.create")
          make(params);
        throw error;
      }
      if (method === "agents.list") {
        if (gates.listFails) throw new Error("socket closed");
        return { defaultId: "main", mainKey: "main", scope: "per-sender", agents: bots };
      }
      if (method === "config.get")
        return {
          config,
          hash: configHash(),
          configRevisionHash: configHash(),
          appliedConfigHash: configHash(),
        };
      if (method === "config.patch") {
        if (params.baseHash !== configHash())
          throw refusal("config changed since last load; re-run config.get and retry");
        const next = merge(config, JSON.parse(params.raw));
        for (const path of (params.replacePaths ?? []) as string[]) {
          const parts = path.split(".");
          const value = parts.reduce(
            (at: Json | undefined, part) => at?.[part],
            JSON.parse(params.raw),
          );
          let at = next;
          for (const part of parts.slice(0, -1)) at = at[part];
          at[parts.at(-1)!] = value;
        }
        config = next;
        revision += 1;
        return { ok: true };
      }
      if (method === "agents.create") return make(params);
      if (method === "agents.files.get") {
        const text = files.get(`${params.agentId}/${params.name}`);
        return {
          agentId: params.agentId,
          file:
            text === undefined
              ? { name: params.name, missing: true }
              : { name: params.name, missing: false, hash: hash(text), content: text },
        };
      }
      if (method === "agents.files.set") {
        const key = `${params.agentId}/${params.name}`;
        const now = files.get(key);
        if (
          (params.expectedMissing && now !== undefined) ||
          (params.expectedHash && (now === undefined || hash(now) !== params.expectedHash))
        )
          throw refusal(`agent file "${params.name}" changed since it was read`, {
            type: "agent_file_conflict",
          });
        files.set(key, params.content);
        return { ok: true };
      }
      if (method === "agents.update") {
        const bot = bots.find((each) => each.id === params.agentId)!;
        bot.identity = { ...bot.identity, avatarUrl: params.avatar };
        return { ok: true };
      }
      if (method === "models.list")
        return {
          models: [
            { provider: "acme", id: "dev-1", thinkingLevels: [{ id: "low" }, { id: "high" }] },
            { provider: "scripted", id: "dev-1" },
          ],
        };
      if (method === "cron.list")
        return {
          jobs: params.agentId === "pip" ? [{ id: "j1", name: "Weekly plan", agentId: "pip" }] : [],
        };
      throw new Error(`unexpected ${method}`);
    },
    readBots: async () => {
      const result = await ctx.request("agents.list", {});
      return { result, current: () => true };
    },
    admin: () => gates.admin,
    wanted: () => gates.wanted,
    pause: async () => {},
    accounts: async () => accounts,
    remember: (made) => {
      madeCopies.set(made.botId, made);
    },
    recall: (botId) => madeCopies.get(botId) ?? null,
  };
  function make(params: Json) {
    const id = String(params.name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    if (bots.some((bot) => bot.id === id)) throw refusal(`agent "${id}" already exists`);
    bots.push({
      id,
      name: params.name,
      identity: { name: params.name, ...(params.avatar ? { avatarUrl: params.avatar } : {}) },
    });
    config = merge(config, {
      agents: { entries: { [id]: { ...(params.model ? { model: params.model } : {}) } } },
    });
    revision += 1;
    files.set(`${id}/AGENTS.md`, "# AGENTS.md - starting file\n");
    files.set(`${id}/SOUL.md`, "# SOUL.md - starting file\n");
    files.set(`${id}/IDENTITY.md`, "# IDENTITY.md - template\n");
    files.set(`${id}/BOOTSTRAP.md`, "# BOOTSTRAP.md\n");
    return { ok: true, agentId: id, name: params.name };
  }
  return {
    ctx,
    calls,
    gates,
    files,
    accounts,
    madeCopies,
    entry: (id: string) => config.agents.entries[id] as Json,
    /** Deleted elsewhere: the bot leaves the list and the config. */
    remove: (id: string) => {
      bots.splice(
        bots.findIndex((bot) => bot.id === id),
        1,
      );
      delete config.agents.entries[id];
      revision += 1;
    },
    setEntry: (id: string, patch: Json) => {
      config = merge(config, { agents: { entries: { [id]: patch } } });
      revision += 1;
    },
    writes: () =>
      calls.filter((c) =>
        ["agents.create", "config.patch", "agents.files.set", "agents.update"].includes(c.method),
      ),
  };
}

const JOB = "Plans the garden and keeps its notes.";
/** The top of a copied AGENTS.md: the copy's own job, as New bot's writer keeps it. */
const JOB_TOP = `# Agent purpose\n\n${JOB}\n\n`;
const ALL: CopyItem[] = ["picture", "model", "instructions", "tools"];
const ask = (more: Partial<DuplicateRequest> = {}): DuplicateRequest => ({
  botId: "pip",
  stamp: STAMP,
  name: "Pip copy",
  copy: ALL,
  job: JOB,
  ...more,
});
const made = async (g: ReturnType<typeof gateway>, more: Partial<DuplicateRequest> = {}) => {
  const outcome = await duplicateBot(g.ctx, ask(more));
  if (outcome.kind !== "made") throw new Error(`not made: ${JSON.stringify(outcome)}`);
  return outcome.plan;
};
const statuses = (plan: CopyPlan) =>
  Object.fromEntries(plan.rows.map((row) => [row.key, row.status]));

describe("F-048 what Duplicate reads of the bot", () => {
  it("F-048 lists its picture, label, model with its account, effort, files, routines and route", async () => {
    const g = gateway();
    const source = await readCopySource(g.ctx, "pip");
    expect(source).toMatchObject({
      botId: "pip",
      name: "Pip",
      listed: true,
      picture: true,
      label: "Garden",
      model: "acme/dev-1@acme:work",
      effort: "high",
      defaultModel: "scripted/dev-1",
      defaultEffort: "low",
      tools: true,
      skills: true,
      files: {
        "AGENTS.md": { state: "present", lines: 2 },
        "SOUL.md": { state: "present", lines: 1 },
      },
      routines: ["Weekly plan"],
      route: true,
    });
    // Reading writes nothing.
    expect(g.writes()).toEqual([]);
  });

  it("F-048 a file the bot doesn't have is listed as missing", async () => {
    const g = gateway();
    g.files.delete("pip/SOUL.md");
    expect((await readCopySource(g.ctx, "pip")).files["SOUL.md"]).toEqual({ state: "missing" });
  });
});

describe("F-048 Duplicate's writes, each read back", () => {
  it("F-048 with every box ticked: one create, IDENTITY.md, one patch, one write per file, every row written", async () => {
    const g = gateway();
    const plan = await made(g);
    const creates = g.calls.filter((c) => c.method === "agents.create");
    expect(creates).toEqual([
      {
        method: "agents.create",
        params: { name: "Pip copy", model: "acme/dev-1@acme:work", avatar: PNG },
      },
    ]);
    const patches = g.calls.filter((c) => c.method === "config.patch");
    expect(patches).toHaveLength(1);
    // The model is written again with its empty fallback list: a patch of the list alone would
    // replace the model the create gave (live, both versions).
    expect(JSON.parse(patches[0]!.params.raw)).toEqual({
      agents: {
        entries: {
          "pip-copy": {
            identity: { theme: "Garden" },
            model: { primary: "acme/dev-1@acme:work", fallbacks: [] },
            thinkingDefault: "high",
            tools: { exec: { mode: "ask" }, deny: ["browser"] },
            skills: ["weather"],
          },
        },
      },
    });
    expect(patches[0]!.params.baseHash).toMatch(/^hash-/);
    expect(patches[0]!.params.replacePaths).toEqual([
      "agents.entries.pip-copy.model.fallbacks",
      "agents.entries.pip-copy.tools",
      "agents.entries.pip-copy.skills",
    ]);
    const sets = g.calls.filter((c) => c.method === "agents.files.set").map((c) => c.params);
    expect(sets.map((s) => s.name)).toEqual(["IDENTITY.md", "AGENTS.md", "SOUL.md"]);
    // Each held to the new bot's starting file; AGENTS.md with the copy's own job in it.
    expect(sets[1]).toMatchObject({
      content: `${JOB_TOP}# Pip\nBe kind.\n`,
      expectedHash: hash("# AGENTS.md - starting file\n"),
    });
    expect(statuses(plan)).toEqual({
      made: "written",
      identity: "written",
      picture: "written",
      label: "written",
      model: "written",
      fallbacks: "written",
      effort: "written",
      tools: "written",
      skills: "written",
      "AGENTS.md": "written",
      "SOUL.md": "written",
      job: "written",
    });
    expect(g.files.get("pip-copy/AGENTS.md")).toBe(`${JOB_TOP}# Pip\nBe kind.\n`);
    expect(g.entry("pip-copy").model).toEqual({ primary: "acme/dev-1@acme:work", fallbacks: [] });
  });

  it("F-048 with boxes unticked, nothing of them is written and they have no row", async () => {
    const g = gateway();
    const plan = await made(g, { copy: ["picture"] });
    expect(g.calls.find((c) => c.method === "agents.create")!.params).toEqual({
      name: "Pip copy",
      avatar: PNG,
    });
    expect(JSON.parse(g.calls.find((c) => c.method === "config.patch")!.params.raw)).toEqual({
      agents: { entries: { "pip-copy": { identity: { theme: "Garden" } } } },
    });
    expect(
      g.calls.filter((c) => c.method === "agents.files.set").map((c) => c.params.name),
    ).toEqual(["IDENTITY.md", "AGENTS.md"]);
    // The job goes into the new bot's own starting instructions.
    expect(g.files.get("pip-copy/AGENTS.md")).toBe(`${JOB_TOP}# AGENTS.md - starting file\n`);
    expect(plan.rows.map((row) => row.key)).toEqual([
      "made",
      "identity",
      "picture",
      "label",
      "job",
    ]);
  });

  it("F-048 with nothing ticked the copy is only made, and no patch is sent", async () => {
    const g = gateway();
    const plan = await made(g, { copy: [] });
    expect(g.calls.find((c) => c.method === "agents.create")!.params).toEqual({ name: "Pip copy" });
    expect(g.calls.some((c) => c.method === "config.patch")).toBe(false);
    expect(plan.rows.map((row) => row.key)).toEqual(["made", "identity", "job"]);
  });

  it("F-048 a model whose account the source keeps alone is written with the account chosen, or none", async () => {
    const g = gateway();
    await made(g, { account: "acme:home" });
    expect(g.calls.find((c) => c.method === "agents.create")!.params.model).toBe(
      "acme/dev-1@acme:home",
    );
    const h = gateway();
    await made(h, { account: null });
    expect(h.calls.find((c) => c.method === "agents.create")!.params.model).toBe("acme/dev-1");
  });

  it("F-048 a source file that is missing is not written: the new bot keeps its starting file", async () => {
    const g = gateway();
    g.files.delete("pip/SOUL.md");
    const plan = await made(g);
    expect(
      g.calls.filter((c) => c.method === "agents.files.set").map((c) => c.params.name),
    ).not.toContain("SOUL.md");
    expect(plan.rows.find((row) => row.key === "SOUL.md")!.status).toBe("no-source");
    expect(g.files.get("pip-copy/SOUL.md")).toBe("# SOUL.md - starting file\n");
  });

  it("F-048 a file another writer changed first reads as changed, and keeps the other writer's text", async () => {
    const g = gateway();
    const original = g.ctx.request;
    g.ctx.request = async (method, params) => {
      const p = params as Json;
      if (method === "agents.files.set" && p.name === "AGENTS.md")
        g.files.set("pip-copy/AGENTS.md", "theirs\n");
      return original(method, params);
    };
    const plan = await made(g);
    const row = plan.rows.find((each) => each.key === "AGENTS.md")!;
    expect(row.status).toBe("changed");
    // The job's own write, held to the file as it is now, adds the job and keeps their text.
    expect(g.files.get("pip-copy/AGENTS.md")).toBe(`${JOB_TOP}theirs\n`);
    expect(retryable(plan).map((each) => each.key)).not.toContain("AGENTS.md");
  });

  it("F-048 a taken name is refused in the gateway's words, and nothing more is sent", async () => {
    const g = gateway();
    await made(g);
    const before = g.writes().length;
    const outcome = await duplicateBot(g.ctx, ask());
    expect(outcome).toEqual({ kind: "refused", message: 'agent "pip-copy" already exists' });
    expect(
      g
        .writes()
        .slice(before)
        .map((c) => c.method),
    ).toEqual(["agents.create"]);
  });

  it("F-048 a create whose answer is lost is followed by reading the list, never by another write", async () => {
    const g = gateway();
    g.gates.fail.set(
      "agents.create",
      () =>
        new GatewayProtocolRequestTimeoutError({
          method: "agents.create",
          requestSent: true,
        } as never),
    );
    const outcome = await duplicateBot(g.ctx, ask());
    expect(outcome).toEqual({
      kind: "unconfirmed",
      name: "Pip copy",
      listed: true,
      botId: "pip-copy",
    });
    expect(g.writes().map((c) => c.method)).toEqual(["agents.create"]);
  });

  it("F-048 a lost create with a list that doesn't answer says it can't check", async () => {
    const g = gateway();
    g.gates.fail.set("agents.create", () => new Error("gateway closed (1006): "));
    const original = g.ctx.readBots;
    let reads = 0;
    g.ctx.readBots = async () => {
      reads += 1;
      if (reads > 1) throw new Error("socket closed");
      return original();
    };
    expect(await duplicateBot(g.ctx, ask())).toEqual({
      kind: "unconfirmed",
      name: "Pip copy",
      listed: null,
      botId: null,
    });
    // Check again reads the list and writes nothing.
    g.ctx.readBots = original;
    expect(await findCopy(g.ctx, "Pip copy")).toMatchObject({ kind: "unconfirmed", listed: false });
    expect(g.writes().map((c) => c.method)).toEqual(["agents.create"]);
  });

  it("F-048 nothing is sent without admin, to another gateway, or once the window is gone", async () => {
    const g = gateway();
    g.gates.admin = false;
    expect((await duplicateBot(g.ctx, ask())).kind).toBe("not-sent");
    g.gates.admin = true;
    expect(
      (
        await duplicateBot(
          g.ctx,
          ask({ stamp: { gatewayId: "gateway-b", target: 1, connectedAt: 5 } }),
        )
      ).kind,
    ).toBe("not-sent");
    g.gates.wanted = false;
    expect((await duplicateBot(g.ctx, ask())).kind).toBe("not-sent");
    expect(g.writes()).toEqual([]);
  });
});

describe("F-048 Check again and Try again", () => {
  it("F-048 a refused patch leaves rows at their starting values; Try again writes only those, held to a fresh baseHash", async () => {
    const g = gateway();
    g.gates.fail.set("config.patch", () =>
      refusal("config changed since last load; re-run config.get and retry"),
    );
    const plan = await made(g);
    expect(statuses(plan)).toMatchObject({
      label: "starting",
      effort: "starting",
      tools: "starting",
      "AGENTS.md": "written",
    });
    expect(plan.rows.find((row) => row.key === "effort")!.start).toBe("the gateway's default, low");
    // Another writer sets the effort meanwhile: it is no longer the starting value, so it stays.
    g.setEntry("pip-copy", { thinkingDefault: "minimal" });
    const before = g.writes().length;
    const next = await retryBotCopy(g.ctx, plan);
    const patch = g
      .writes()
      .slice(before)
      .filter((c) => c.method === "config.patch");
    expect(patch).toHaveLength(1);
    const entry = JSON.parse(patch[0]!.params.raw).agents.entries["pip-copy"];
    expect(entry.thinkingDefault).toBeUndefined();
    expect(entry.identity).toEqual({ theme: "Garden" });
    expect(statuses(next)).toMatchObject({ label: "written", tools: "written", effort: "changed" });
    expect(next.rows.find((row) => row.key === "effort")!.observed).toBe("minimal");
  });

  it("F-048 Check again only reads, and a settled row never changes", async () => {
    const g = gateway();
    // Every config read after the patch fails: those rows can't be checked.
    const original = g.ctx.request;
    let patched = false;
    g.ctx.request = async (method, params) => {
      if (method === "config.patch") patched = true;
      if (method === "config.get" && patched) throw new Error("socket closed");
      return original(method, params);
    };
    const plan = await made(g);
    expect(statuses(plan)).toMatchObject({
      label: "unchecked",
      effort: "unchecked",
      "AGENTS.md": "written",
    });
    g.ctx.request = original;
    const before = g.writes().length;
    // The gateway changes a written file afterwards: a settled row stays settled.
    g.files.set("pip-copy/AGENTS.md", "edited\n");
    const next = await checkBotCopy(g.ctx, plan);
    expect(g.writes().length).toBe(before);
    expect(next.rows.find((row) => row.key === "AGENTS.md")!.status).toBe("written");
    expect(statuses(next)).toMatchObject({ label: "written", effort: "written" });
  });

  it("F-048 Try again rewrites a file only while the source still has the text chosen", async () => {
    const g = gateway();
    g.gates.fail.set("agents.files.set", () => new Error("gateway closed (1006): "));
    const plan = await made(g);
    // IDENTITY.md's write was lost first; then AGENTS.md and SOUL.md went.
    expect(plan.rows.find((row) => row.key === "identity")!.status).toBe("starting");
    g.files.set("pip/AGENTS.md", "changed source\n");
    const next = await retryBotCopy(g.ctx, plan);
    expect(next.rows.find((row) => row.key === "identity")!.status).toBe("written");
    expect(g.files.get("pip-copy/AGENTS.md")).toBe(`${JOB_TOP}# Pip\nBe kind.\n`);
  });

  it("F-048 Try again on another gateway sends nothing", async () => {
    const g = gateway();
    const plan = await made(g);
    await expect(
      retryBotCopy(g.ctx, {
        ...plan,
        stamp: { gatewayId: "gateway-b", target: 1, connectedAt: 5 },
      }),
    ).rejects.toThrow(/another gateway/);
  });
});

describe("F-048 the bridge's commands", () => {
  it("F-048 a copy names only what can be ticked, and a plan only the rows there are", () => {
    expect(() =>
      parseBridgeCommand({
        type: "duplicateBot",
        botId: "pip",
        stamp: STAMP,
        name: "x",
        copy: ["memory"],
      }),
    ).toThrow(/invalid copy/);
    expect(
      parseBridgeCommand({
        type: "duplicateBot",
        botId: "pip",
        stamp: STAMP,
        name: "x",
        copy: ["model", "model"],
        account: null,
        job: JOB,
      }),
    ).toEqual({
      type: "duplicateBot",
      botId: "pip",
      stamp: STAMP,
      name: "x",
      copy: ["model"],
      account: null,
      job: JOB,
    });
    // A copy always says what it is for.
    expect(() =>
      parseBridgeCommand({ type: "duplicateBot", botId: "pip", stamp: STAMP, name: "x", copy: [] }),
    ).toThrow(/invalid job/);
    const row = {
      key: "made",
      status: "written",
      requested: "x",
      start: null,
      observed: null,
      want: "listed",
      from: null,
    };
    expect(() =>
      parseBridgeCommand({
        type: "checkBotCopy",
        plan: { stamp: STAMP, sourceId: "pip", botId: "x", name: "x", rows: [row, row] },
      }),
    ).toThrow(/invalid rows/);
  });

  it("F-048 settings compare the same whatever their keys' order", () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(
      canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }),
    );
  });
});

describe("F-048 a copy can't do more than its source", () => {
  const limits = {
    workspace: "/srv/claw/workspaces/pip",
    sandbox: { mode: "all", workspaceAccess: "ro", workspaceRoot: "/srv/claw/workspaces/pip/box" },
    subagents: { allowAgents: ["marlow"] },
    modelPolicy: { allow: ["acme/dev-1"] },
    newSessionPermissionMode: "guarded",
    tools: {
      exec: { mode: "ask", security: "allowlist" },
      deny: ["browser"],
      github: { profileId: "p1" },
    },
  };

  it("F-048 every limit of the source's entry is copied and reads back equal, key by key; its own folder and sign-in aren't", async () => {
    const g = gateway();
    g.setEntry("pip", limits);
    const source = await readCopySource(g.ctx, "pip");
    expect(source.limitsLeftOut).toEqual(["github", "sandbox-setup"]);
    const plan = await made(g);
    expect(plan.rows.find((row) => row.key === "tools")!.status).toBe("written");
    const patch = g.calls.find((c) => c.method === "config.patch")!.params;
    expect(patch.replacePaths).toEqual(
      expect.arrayContaining([
        "agents.entries.pip-copy.tools",
        "agents.entries.pip-copy.sandbox",
        "agents.entries.pip-copy.subagents",
        "agents.entries.pip-copy.modelPolicy",
        "agents.entries.pip-copy.newSessionPermissionMode",
      ]),
    );
    const copy = g.entry("pip-copy");
    const from = g.entry("pip");
    expect(copy.tools).toEqual({ exec: from.tools.exec, deny: from.tools.deny });
    expect(copy.sandbox).toEqual({ mode: "all", workspaceAccess: "ro" });
    for (const key of ["subagents", "modelPolicy", "newSessionPermissionMode", "skills"])
      expect(copy[key], key).toEqual(from[key]);
    // Never the source's own sign-in or folder.
    expect(copy.tools.github).toBeUndefined();
    expect(copy.sandbox.workspaceRoot).toBeUndefined();
  });

  it("F-048 limits that weren't written leave the row at the gateway's defaults, never as written", async () => {
    const g = gateway();
    g.setEntry("pip", limits);
    g.gates.fail.set("config.patch", () =>
      refusal("config changed since last load; re-run config.get and retry"),
    );
    const plan = await made(g);
    const row = plan.rows.find((each) => each.key === "tools")!;
    expect(row.status).toBe("starting");
    expect(row.start).toBe("the gateway's defaults for a new bot");
    // Too large to carry: a row that stays at the defaults, and no patch carries it.
    const h = gateway();
    h.setEntry("pip", { tools: { deny: Array.from({ length: 8000 }, (_, n) => `tool-${n}`) } });
    const big = await made(h);
    expect(big.rows.find((each) => each.key === "tools")).toMatchObject({
      status: "too-large",
      requested: "too large to copy",
    });
    // Never offered again: it can't be written.
    expect(retryable(big).map((each) => each.key)).not.toContain("tools");
    const raw = JSON.parse(h.calls.find((c) => c.method === "config.patch")!.params.raw);
    expect(raw.agents.entries["pip-copy"].tools).toBeUndefined();
  });
});

describe("F-048 the account is the host's to decide at the press", () => {
  const studio = () => {
    const g = gateway();
    g.setEntry("pip", { model: "acme/dev-1@acme:studio" });
    return g;
  };

  it("F-048 the source's own account is never written into the copy, whatever the page sent", async () => {
    for (const account of [undefined, "acme:studio"]) {
      const g = studio();
      const outcome = await duplicateBot(g.ctx, ask(account === undefined ? {} : { account }));
      expect(outcome).toEqual({
        kind: "account-changed",
        message:
          "The accounts on the gateway changed since this was read. Choose the copy's account again.",
      });
      expect(g.writes()).toEqual([]);
    }
  });

  it("F-048 an account that is no longer shared, gone, or another provider's makes nothing; a shared one or none is written", async () => {
    const g = gateway();
    // Work became Pip's own since the dialog read it.
    g.accounts[0]!.keptBy = "pip";
    expect((await duplicateBot(g.ctx, ask())).kind).toBe("account-changed");
    expect((await duplicateBot(g.ctx, ask({ account: "globex:team" }))).kind).toBe(
      "account-changed",
    );
    expect((await duplicateBot(g.ctx, ask({ account: "acme:gone" }))).kind).toBe("account-changed");
    expect(g.writes()).toEqual([]);
    await made(g, { account: "acme:home" });
    expect(g.calls.find((c) => c.method === "agents.create")!.params.model).toBe(
      "acme/dev-1@acme:home",
    );
    const h = studio();
    await made(h, { account: null });
    expect(h.calls.find((c) => c.method === "agents.create")!.params.model).toBe("acme/dev-1");
  });
});

describe("F-048 a later write reaches only the copy this host made", () => {
  it("F-048 Check again and Try again for an id the host didn't make are refused, and nothing is sent", async () => {
    const g = gateway();
    const plan = await made(g);
    g.madeCopies.clear();
    const before = g.calls.length;
    await expect(checkBotCopy(g.ctx, plan)).rejects.toThrow(
      "Clawtrate didn't make this copy, so it doesn't read or write it.",
    );
    await expect(retryBotCopy(g.ctx, { ...plan, botId: "marlow" })).rejects.toThrow(
      "Clawtrate didn't make this copy, so it doesn't read or write it.",
    );
    expect(g.calls.length).toBe(before);
  });

  it("F-048 a copy deleted meanwhile gets no patch, no file write, no entry", async () => {
    const g = gateway();
    g.gates.fail.set("config.patch", () =>
      refusal("config changed since last load; re-run config.get and retry"),
    );
    const plan = await made(g);
    expect(retryable(plan).length).toBeGreaterThan(0);
    // Deleted elsewhere: gone from the list and the config.
    g.remove("pip-copy");
    const before = g.writes().length;
    await expect(retryBotCopy(g.ctx, plan)).rejects.toThrow(
      "Pip copy is no longer on the gateway, so nothing was written.",
    );
    expect(g.writes().length).toBe(before);
    expect(g.entry("pip-copy")).toBeUndefined();
  });

  it("F-048 what Try again writes is the source's, not the page's: a forged value is never sent", async () => {
    const g = gateway();
    g.gates.fail.set("config.patch", () =>
      refusal("config changed since last load; re-run config.get and retry"),
    );
    const plan = await made(g);
    const forged = {
      ...plan,
      rows: plan.rows.map((row) =>
        row.key === "tools" ? { ...row, want: "forged", requested: "{}" } : row,
      ),
    };
    await retryBotCopy(g.ctx, forged);
    const patch = JSON.parse(g.calls.filter((c) => c.method === "config.patch").at(-1)!.params.raw);
    expect(patch.agents.entries["pip-copy"].tools).toEqual({
      exec: { mode: "ask" },
      deny: ["browser"],
    });
  });
});

describe("F-048 the dialog belongs to one connection", () => {
  it("F-048 a press after a reconnect, to the same gateway, sends nothing", async () => {
    const g = gateway();
    expect(await duplicateBot(g.ctx, ask({ stamp: { ...STAMP, connectedAt: 4 } }))).toEqual({
      kind: "not-sent",
      message:
        "The connection to the gateway changed since this dialog opened, so it no longer applies. Nothing more was sent.",
    });
    const plan = await made(g);
    const before = g.writes().length;
    await expect(
      retryBotCopy(g.ctx, { ...plan, stamp: { ...STAMP, connectedAt: 4 } }),
    ).rejects.toThrow(/connection to the gateway changed/);
    expect(g.writes().length).toBe(before);
  });
});

describe("F-049 what Export reads", () => {
  it("F-049 the values the file will hold: the model without its account, the picture inline, both files' text", async () => {
    const g = gateway();
    const read = await readBotExport(g.ctx, "pip");
    expect(read).toMatchObject({
      name: "Pip",
      label: "Garden",
      picture: { kind: "inline", url: PNG },
      model: "acme/dev-1",
      account: "acme:work",
      effort: "high",
      files: {
        "AGENTS.md": { state: "present", text: "# Pip\nBe kind.\n", lines: 2 },
        "SOUL.md": { state: "present", text: "Patient and practical.\n", lines: 1 },
      },
    });
    expect(g.writes()).toEqual([]);
  });
});

const FILE: BotFile = {
  writtenBy: "Clawtrate 0.4.0",
  name: "Wren",
  label: "Garden",
  picture: PNG,
  model: "acme/dev-1",
  effort: "high",
  job: "Keeps the garden notes.",
  instructions: { "AGENTS.md": "# Wren\n" },
};

describe("F-265 Add Bot from a file", () => {
  it("F-265 the review's check: a listed model and an effort it offers, read and nothing written", async () => {
    const g = gateway();
    expect(await checkImportModel(g.ctx, "acme/dev-1", "high")).toEqual({
      model: "listed",
      effort: "offered",
      defaultModel: "scripted/dev-1",
    });
    expect((await checkImportModel(g.ctx, "acme/dev-1", "ultra")).effort).toBe("refused");
    expect((await checkImportModel(g.ctx, "scripted/dev-1", "low")).effort).toBe("unknown");
    expect((await checkImportModel(g.ctx, "globex/dev-9", "low")).model).toBe("unlisted");
    expect(g.writes()).toEqual([]);
  });

  it("F-265 writes what the file has, with no account, each row read back; files it lacks aren't written", async () => {
    const g = gateway();
    const outcome = await importBot(g.ctx, writeBotFile(FILE), {
      stamp: STAMP,
      name: "Wren",
      job: JOB,
    });
    if (outcome.kind !== "made") throw new Error(JSON.stringify(outcome));
    expect(g.calls.find((c) => c.method === "agents.create")!.params).toEqual({
      name: "Wren",
      model: "acme/dev-1",
      avatar: PNG,
    });
    const patch = JSON.parse(g.calls.find((c) => c.method === "config.patch")!.params.raw);
    expect(patch.agents.entries.wren).toEqual({
      identity: { theme: "Garden" },
      model: { primary: "acme/dev-1", fallbacks: [] },
      thinkingDefault: "high",
    });
    expect(outcome.plan.rows.map((row) => [row.key, row.status])).toEqual([
      ["made", "written"],
      ["identity", "written"],
      ["picture", "written"],
      ["label", "written"],
      ["model", "written"],
      ["fallbacks", "written"],
      ["effort", "written"],
      ["AGENTS.md", "written"],
      ["job", "written"],
    ]);
    // No SOUL.md in the file: nothing written, the new bot keeps its starting file.
    expect(g.files.get("wren/SOUL.md")).toBe("# SOUL.md - starting file\n");
    expect(outcome.plan.origin).toBe("file");
  });

  it("F-265 a model this gateway doesn't list is left out, with its effort; an effort it doesn't offer is left out", async () => {
    const g = gateway();
    const outcome = await importBot(g.ctx, writeBotFile({ ...FILE, model: "globex/dev-9" }), {
      stamp: STAMP,
      name: "Wren",
      job: JOB,
    });
    if (outcome.kind !== "made") throw new Error(JSON.stringify(outcome));
    expect(g.calls.find((c) => c.method === "agents.create")!.params.model).toBeUndefined();
    const keys = outcome.plan.rows.map((row) => row.key);
    expect(keys).not.toContain("model");
    expect(keys).not.toContain("effort");
    const h = gateway();
    const other = await importBot(h.ctx, writeBotFile({ ...FILE, effort: "ultra" }), {
      stamp: STAMP,
      name: "Wren",
      job: JOB,
    });
    if (other.kind !== "made") throw new Error(JSON.stringify(other));
    expect(other.plan.rows.map((row) => row.key)).not.toContain("effort");
  });

  it("F-265 the host reads the file again: a file that fails a check makes nothing", async () => {
    const g = gateway();
    const bad = utf8Bytes(
      JSON.stringify({
        format: "clawtrate.bot",
        formatVersion: 1,
        bot: { name: "Wren", tools: {} },
      }),
    );
    expect(await importBot(g.ctx, bad, { stamp: STAMP, name: "Wren", job: JOB })).toEqual({
      kind: "not-sent",
      message:
        "Clawtrate can't read this file. It has a field Clawtrate doesn't read: “tools”. Nothing in it was used.",
    });
    expect(g.writes()).toEqual([]);
  });

  it("F-265 nothing is made without admin, and Try again never writes what only the file had", async () => {
    const g = gateway();
    g.gates.admin = false;
    expect(
      (await importBot(g.ctx, writeBotFile(FILE), { stamp: STAMP, name: "Wren", job: JOB })).kind,
    ).toBe("not-sent");
    expect(g.writes()).toEqual([]);
    g.gates.admin = true;
    // AGENTS.md's write is lost: its row is still the starting file.
    const original = g.ctx.request;
    g.ctx.request = async (method, params) => {
      if (method === "agents.files.set" && (params as Json).name === "AGENTS.md")
        throw new Error("gateway closed (1006): ");
      return original(method, params);
    };
    const outcome = await importBot(g.ctx, writeBotFile(FILE), {
      stamp: STAMP,
      name: "Wren",
      job: JOB,
    });
    if (outcome.kind !== "made") throw new Error(JSON.stringify(outcome));
    expect(outcome.plan.rows.find((row) => row.key === "AGENTS.md")!.status).toBe("starting");
    expect(retryable(outcome.plan).map((row) => row.key)).not.toContain("AGENTS.md");
  });
});

describe("F-048 nothing that can hold a secret or a place of the source's own is copied, shown or kept", () => {
  // Made up: three secrets where a sandbox can hold them.
  const SECRETS = ["made-up-env-secret-1", "made-up-setup-secret-2", "/made/up/identity-file-3"];
  const sandboxed = {
    sandbox: {
      mode: "all",
      scope: "agent",
      workspaceAccess: "ro",
      docker: { env: { TOKEN: SECRETS[0] }, setupCommand: `echo ${SECRETS[1]}` },
      ssh: { target: "box.invalid", identityFile: SECRETS[2] },
    },
    tools: {
      deny: ["browser"],
      exec: { mode: "ask", node: "node-of-pip", pathPrepend: ["/srv/pip/bin"], safeBins: ["jq"] },
      message: { crossContext: { marker: { enabled: true, prefix: "from Pip:" } } },
    },
  };
  const holds = (value: unknown) =>
    SECRETS.some((secret) => JSON.stringify(value).includes(secret));

  it("F-048 a sandbox's environment, set-up command and identity file are in no patch, plan, record or row; its mode and scope are copied", async () => {
    const g = gateway();
    g.setEntry("pip", sandboxed);
    const source = await readCopySource(g.ctx, "pip");
    expect(source.limitsLeftOut).toEqual(["sandbox-setup", "own-setup"]);
    expect(holds(source)).toBe(false);
    const plan = await made(g);
    const patches = g.calls.filter((c) => c.method === "config.patch").map((c) => c.params);
    expect(holds(patches)).toBe(false);
    expect(holds(plan)).toBe(false);
    expect(holds([...g.madeCopies.values()])).toBe(false);
    const copy = g.entry("pip-copy");
    expect(copy.sandbox).toEqual({ mode: "all", scope: "agent", workspaceAccess: "ro" });
    expect(copy.tools).toEqual({
      deny: ["browser"],
      exec: { mode: "ask" },
      message: { crossContext: { marker: { enabled: true } } },
    });
    expect(plan.rows.find((row) => row.key === "tools")!.status).toBe("written");
  });

  it("F-048 the limits' and skills' rows never show a value, only words", async () => {
    const g = gateway();
    g.gates.fail.set("config.patch", () =>
      refusal("config changed since last load; re-run config.get and retry"),
    );
    const plan = await made(g);
    const tools = plan.rows.find((row) => row.key === "tools")!;
    const skills = plan.rows.find((row) => row.key === "skills")!;
    expect([tools.requested, tools.start, skills.requested, skills.start]).toEqual([
      "its own permissions",
      "the gateway's defaults for a new bot",
      "a skill list",
      "the gateway's skills",
    ]);
    expect(JSON.stringify(plan).includes("browser")).toBe(false);
    expect(JSON.stringify(plan).includes("weather")).toBe(false);
  });
});

describe("F-048 a config read the gateway marks invalid is a failed read", () => {
  /** The gateway's answer for a settings file it can't read: `valid: false`, an empty config. */
  const invalidFrom = (g: ReturnType<typeof gateway>, from: () => boolean) => {
    const original = g.ctx.request;
    g.ctx.request = async (method, params) => {
      if (method === "config.get" && from()) {
        g.calls.push({ method, params: (params ?? {}) as Json });
        return { valid: false, config: {}, hash: "invalid-hash" };
      }
      return original(method, params);
    };
  };

  it("F-048 before the create: nothing is sent, nothing made, and the reason is said", async () => {
    const g = gateway();
    invalidFrom(g, () => true);
    await expect(readCopySource(g.ctx, "pip")).rejects.toThrow(/settings file isn't valid/);
    const outcome = await duplicateBot(g.ctx, ask());
    expect(outcome).toEqual({
      kind: "not-sent",
      message:
        "The gateway reports that its settings file isn't valid, so it can't be read. Nothing was made.",
    });
    expect(g.calls.some((c) => c.method === "agents.create")).toBe(false);
    expect(g.writes()).toEqual([]);
  });

  it("F-048 after the create: the bot's id is kept, nothing is patched, and no setting reads as Written", async () => {
    const g = gateway();
    let created = false;
    const original = g.ctx.request;
    g.ctx.request = async (method, params) => {
      if (method === "agents.create") created = true;
      return original(method, params);
    };
    invalidFrom(g, () => created);
    const plan = await made(g);
    expect(plan.botId).toBe("pip-copy");
    expect(g.calls.some((c) => c.method === "config.patch")).toBe(false);
    const settings = plan.rows.filter((row) =>
      ["label", "model", "fallbacks", "effort", "tools", "skills"].includes(row.key),
    );
    expect(settings.length).toBeGreaterThan(0);
    for (const row of settings) expect(row.status, row.key).toBe("unchecked");
  });
});

describe("F-049 F-265 export and import take an invalid config read as a failed read", () => {
  const invalidFrom = (g: ReturnType<typeof gateway>, from: () => boolean) => {
    const original = g.ctx.request;
    g.ctx.request = async (method, params) => {
      if (method === "config.get" && from()) {
        g.calls.push({ method, params: (params ?? {}) as Json });
        return { valid: false, config: {}, hash: "invalid-hash" };
      }
      return original(method, params);
    };
  };

  it("F-049 Export reads nothing into a file from a settings file the gateway can't read", async () => {
    const g = gateway();
    invalidFrom(g, () => true);
    await expect(readBotExport(g.ctx, "pip")).rejects.toThrow(/settings file isn't valid/);
    expect(g.writes()).toEqual([]);
  });

  it("F-265 before the create: Add Bot sends nothing and makes nothing, and says why", async () => {
    const g = gateway();
    invalidFrom(g, () => true);
    expect(
      await importBot(g.ctx, writeBotFile(FILE), { stamp: STAMP, name: "Wren", job: JOB }),
    ).toEqual({
      kind: "not-sent",
      message:
        "The gateway reports that its settings file isn't valid, so it can't be read. Nothing was made.",
    });
    expect(g.calls.some((c) => c.method === "agents.create")).toBe(false);
    expect(g.writes()).toEqual([]);
  });

  it("F-265 after the create: the bot's id is kept, nothing is patched, and no setting reads as Written", async () => {
    const g = gateway();
    let created = false;
    const original = g.ctx.request;
    g.ctx.request = async (method, params) => {
      if (method === "agents.create") created = true;
      return original(method, params);
    };
    invalidFrom(g, () => created);
    const outcome = await importBot(g.ctx, writeBotFile(FILE), {
      stamp: STAMP,
      name: "Wren",
      job: JOB,
    });
    if (outcome.kind !== "made") throw new Error(JSON.stringify(outcome));
    expect(outcome.plan.botId).toBe("wren");
    expect(g.calls.some((c) => c.method === "config.patch")).toBe(false);
    const settings = outcome.plan.rows.filter((row) =>
      ["label", "model", "fallbacks", "effort"].includes(row.key),
    );
    expect(settings.map((row) => row.key)).toEqual(["label", "model", "fallbacks", "effort"]);
    for (const row of settings) expect(row.status, row.key).toBe("unchecked");
  });
});

describe("F-627 a copy and an imported bot have their job", () => {
  const jobIn = (g: ReturnType<typeof gateway>, botId: string) => {
    const file = g.files.get(`${botId}/AGENTS.md`) ?? "";
    return /^# Agent purpose\n\n(.*)\n/m.exec(file)?.[1] ?? null;
  };

  it("F-627 F-048 the source's job is read fresh with the bot, for the dialog's field", async () => {
    const g = gateway();
    g.files.set("pip/AGENTS.md", "# Agent purpose\n\nPlans the garden.\n\n# Pip\nBe kind.\n");
    expect((await readCopySource(g.ctx, "pip")).job).toBe("Plans the garden.");
    g.files.set("pip/AGENTS.md", "# Pip\nBe kind.\n");
    expect((await readCopySource(g.ctx, "pip")).job).toBeNull();
  });

  it("F-627 F-048 Duplicate refuses an empty job: nothing is made", async () => {
    const g = gateway();
    expect(await duplicateBot(g.ctx, ask({ job: " \n " }))).toEqual({
      kind: "not-sent",
      message: "Say what it's for. Nothing was made.",
    });
    expect(g.writes()).toEqual([]);
  });

  it("F-627 F-048 the changed job is written by New bot's writer and read back, with or without the source's instructions", async () => {
    const g = gateway();
    g.files.set("pip/AGENTS.md", "# Agent purpose\n\nPlans the garden.\n\n# Pip\nBe kind.\n");
    const plan = await made(g, { job: "Waters the plants." });
    expect(jobIn(g, "pip-copy")).toBe("Waters the plants.");
    expect(plan.rows.find((row) => row.key === "job")).toMatchObject({
      status: "written",
      requested: "Waters the plants.",
    });
    // The copied instructions carry the copy's job, not the source's: their row reads written.
    expect(plan.rows.find((row) => row.key === "AGENTS.md")!.status).toBe("written");
    const h = gateway();
    const bare = await made(h, { copy: [], job: "Waters the plants." });
    expect(jobIn(h, "pip-copy")).toBe("Waters the plants.");
    expect(bare.rows.find((row) => row.key === "job")!.status).toBe("written");
  });

  it("F-627 F-048 F-265 Duplicate and Add Bot with the instructions keep every byte of a body of plain paragraphs", async () => {
    const PARAGRAPHS =
      "Answer in short lines.\nNever guess a date.\n\nKeep a list,\n  and check it.\n";
    const g = gateway();
    g.files.set("pip/AGENTS.md", PARAGRAPHS);
    const plan = await made(g, { job: "Waters the plants." });
    expect(g.files.get("pip-copy/AGENTS.md")).toBe(
      `# Agent purpose\n\nWaters the plants.\n\n${PARAGRAPHS}`,
    );
    expect(statuses(plan)).toMatchObject({ "AGENTS.md": "written", job: "written" });
    const h = gateway();
    const outcome = await importBot(
      h.ctx,
      writeBotFile({ ...FILE, instructions: { "AGENTS.md": PARAGRAPHS } }),
      { stamp: STAMP, name: "Wren", job: "Keeps the garden notes." },
    );
    if (outcome.kind !== "made") throw new Error(JSON.stringify(outcome));
    expect(h.files.get("wren/AGENTS.md")).toBe(
      `# Agent purpose\n\nKeeps the garden notes.\n\n${PARAGRAPHS}`,
    );
    expect(outcome.plan.rows.find((row) => row.key === "job")!.status).toBe("written");
  });

  it("F-627 F-048 a source whose purpose has several paragraphs: the job read is the first, and the copy keeps the rest", async () => {
    const g = gateway();
    g.files.set(
      "pip/AGENTS.md",
      "# Agent purpose\n\nPlans the garden.\n\nIts own second paragraph.\n\n# Pip\nBe kind.\n",
    );
    expect((await readCopySource(g.ctx, "pip")).job).toBe("Plans the garden.");
    await made(g, { job: "Waters the plants." });
    expect(g.files.get("pip-copy/AGENTS.md")).toBe(
      "# Agent purpose\n\nWaters the plants.\n\nIts own second paragraph.\n\n# Pip\nBe kind.\n",
    );
  });

  it("F-627 F-048 a copy asked on a connection that changed writes nothing, its job included, and says so", async () => {
    const g = gateway();
    expect(await duplicateBot(g.ctx, ask({ stamp: { ...STAMP, connectedAt: 4 } }))).toEqual({
      kind: "not-sent",
      message: CONNECTION_CHANGED_COPY,
    });
    expect(g.writes()).toEqual([]);
  });

  it("F-627 F-049 Export reads the job for the file's own field", async () => {
    const g = gateway();
    g.files.set("pip/AGENTS.md", "# Agent purpose\n\nPlans the garden.\n\n# Pip\nBe kind.\n");
    expect((await readBotExport(g.ctx, "pip")).job).toBe("Plans the garden.");
  });

  it("F-627 F-265 Add Bot writes the job and reads it back; an older file with no job needs one", async () => {
    const g = gateway();
    const older = writeBotFile({ ...FILE, job: null });
    expect(await importBot(g.ctx, older, { stamp: STAMP, name: "Wren", job: "" })).toEqual({
      kind: "not-sent",
      message: "Say what it's for. Nothing was made.",
    });
    expect(g.writes()).toEqual([]);
    const outcome = await importBot(g.ctx, older, {
      stamp: STAMP,
      name: "Wren",
      job: "Keeps the garden notes.",
    });
    if (outcome.kind !== "made") throw new Error(JSON.stringify(outcome));
    expect(jobIn(g, "wren")).toBe("Keeps the garden notes.");
    expect(outcome.plan.rows.find((row) => row.key === "job")!.status).toBe("written");
  });

  it("F-627 nothing is sent to a copy's or an imported bot's conversation", async () => {
    const g = gateway();
    await made(g);
    await importBot(g.ctx, writeBotFile(FILE), { stamp: STAMP, name: "Wren", job: JOB });
    expect(
      g.calls.filter((c) => /^(chat|sessions)\./.test(c.method) || c.method === "agent"),
    ).toEqual([]);
  });
});

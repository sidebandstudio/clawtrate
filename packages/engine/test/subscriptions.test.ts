import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ScriptedAgent,
  type AgentAdapter,
  type AgentEvent,
  type AgentLimits,
  type NameTaskInput,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  botEffectHandlers,
  COMMAND_SCOPES,
  ENGINE_PROTOCOL,
  createBotResolver,
  createNamer,
  createTurnRunner,
  carriedOnLine,
  Live,
  SESSION_IDLE_MS,
  homeChangedLine,
  subscriptionDeciders,
  type EngineRecord,
  type Payload,
  type Shell,
} from "../src/index.ts";
import { SUBSCRIPTION_PROJECTORS } from "../src/subscriptions/record.ts";
import { identityOf as folderIdentity } from "../src/subscriptions/home.ts";
import { BEFORE_MADE_HOME, BEFORE_SUBSCRIPTIONS, recordPath, testRecord } from "./helpers.ts";
import type * as Scopes from "../src/wire/scopes.ts";
import { connect, manualClock, owner, serve } from "./socket.ts";

// Credentials given their scopes directly: an operator's, and a manager's, which holds what a
// paired device holds (read, operate and manage) but not owner.
const { OPERATOR, MANAGER } = vi.hoisted(() => ({
  OPERATOR: "operator-secret-2c8e-4b1f-9d07-a6e3",
  MANAGER: "manager-secret-7e41-4a9c-b2d0-15f8",
}));
vi.mock("../src/wire/scopes.ts", async (actual) => {
  const real = await actual<typeof Scopes>();
  const given: Record<string, ReturnType<typeof real.credentialScopes>> = {
    [OPERATOR]: ["read", "operate"],
    [MANAGER]: ["read", "operate", "manage"],
  };
  return {
    ...real,
    credentialScopes: (credential: string, ownerSecret: string) =>
      given[credential] ?? real.credentialScopes(credential, ownerSecret),
  };
});

/** A folder this test owns, as the system names it: its links resolved and its true case. */
const folder = (prefix: string): string => realpathSync.native(tempDir(prefix));
/** The identity kept for a folder, as `subscription.add` keeps it, with `ino` in place of its own. */
const identityAt = (path: string, ino?: bigint): string => {
  const found = statSync(path, { bigint: true });
  return folderIdentity({ ...found, ino: ino ?? found.ino });
};
/** The same path with the case of its last part flipped. */
const flipped = (path: string): string => {
  const at = path.lastIndexOf("/") + 1;
  const last = path.slice(at);
  const swapped = [...last].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase()));
  return path.slice(0, at) + swapped.join("");
};

let ids = 0;
const commit = (record: EngineRecord, kind: string, payload: Payload, at = 5000) =>
  record.commit({ id: `c-${++ids}`, kind, payload, at });
const refusal = (result: ReturnType<typeof commit>) => result.receipt.error;
const madeId = (result: ReturnType<typeof commit>) => result.receipt.made[0] as string;
const subscriptionsOf = (record: EngineRecord, at?: number) =>
  record.shell(at).subscriptions.map(({ id, agent, name, home, isDefault }) => ({
    id,
    agent,
    name,
    ...(home === undefined ? {} : { home }),
    isDefault,
  }));
const DEFAULTS = [
  { id: "codex", agent: "codex", name: "Default", isDefault: true },
  { id: "claude", agent: "claude", name: "Default", isDefault: true },
  { id: "opencode", agent: "opencode", name: "Default", isDefault: true },
  { id: "kiro", agent: "kiro", name: "Default", isDefault: true },
];

describe("subscriptions in the record", () => {
  const setUp = () => {
    const engineHome = tempDir("engine-home-");
    const record = testRecord(recordPath(), {
      deciders: subscriptionDeciders({ engineHome }),
    });
    return { record, engineHome };
  };
  const add = (record: EngineRecord, payload: Payload) =>
    commit(record, "subscription.add", { agent: "codex", name: "Work", ...payload });

  it("lists the defaults first, always, and refuses to change them", () => {
    const { record } = setUp();
    expect(subscriptionsOf(record)).toEqual(DEFAULTS);
    const home = folder("codex-work-");
    const work = madeId(add(record, { home }));
    expect(subscriptionsOf(record)).toEqual([
      ...DEFAULTS,
      { id: work, agent: "codex", name: "Work", home, isDefault: false },
    ]);
    const changed = "The default subscription cannot be changed.";
    expect(
      refusal(commit(record, "subscription.rename", { subscriptionId: "codex", name: "Mine" })),
    ).toBe(changed);
    expect(refusal(commit(record, "subscription.remove", { subscriptionId: "claude" }))).toBe(
      changed,
    );
    expect(subscriptionsOf(record).slice(0, DEFAULTS.length)).toEqual(DEFAULTS);
  });

  it("adds one only with a free name and an existing folder of its own", () => {
    const { record, engineHome } = setUp();
    const home = folder("codex-work-");
    const file = join(home, "notes.txt");
    writeFileSync(file, "");
    const refused = (payload: Payload) => refusal(add(record, payload));
    expect(refused({ agent: "nobody", home })).toBe(
      "The agent is one of codex, claude, opencode, kiro.",
    );
    expect(refused({ name: " ", home })).toMatch(/^A subscription's name is one line/);
    expect(refused({ name: "x".repeat(61), home })).toMatch(/^A subscription's name/);
    expect(refused({ name: "default", home })).toBe(
      "Another subscription of that agent has that name.",
    );
    expect(refused({ home: "codex-work" })).toBe("The home is the full path of a folder.");
    expect(refused({ home: join(home, "missing") })).toBe("That folder does not exist.");
    expect(refused({ home: file })).toBe("That is not a folder.");
    expect(refused({ home: engineHome })).toBe("The home cannot be in the app's own folder.");
    mkdirSync(join(engineHome, "inside"));
    expect(refused({ home: join(engineHome, "inside") })).toBe(
      "The home cannot be in the app's own folder.",
    );
    expect(subscriptionsOf(record)).toEqual(DEFAULTS);

    expect(refused({ home: `${home}/` })).toBeNull();
    expect(refused({ name: "WORK", home: folder("codex-other-") })).toBe(
      "Another subscription of that agent has that name.",
    );
    expect(refused({ name: "Other", home })).toBe(
      "Another subscription of that agent has that home.",
    );
    // Another agent may use the same name and folder.
    expect(refused({ agent: "claude", home })).toBeNull();
    expect(subscriptionsOf(record).map((each) => [each.agent, each.name, each.home])).toEqual([
      ["codex", "Default", undefined],
      ["claude", "Default", undefined],
      ["opencode", "Default", undefined],
      ["kiro", "Default", undefined],
      ["codex", "Work", home],
      ["claude", "Work", home],
    ]);
  });

  it("checks the folder the system resolves the home to, links and case included", () => {
    const { record, engineHome } = setUp();
    const links = folder("links-");
    const link = (name: string, target: string) => {
      const path = join(links, name);
      symlinkSync(target, path);
      return path;
    };
    mkdirSync(join(engineHome, "bots"));
    const refused = (home: string, name = "Other") => refusal(add(record, { name, home }));
    const inEngine = "The home cannot be in the app's own folder.";
    expect(refused(link("engine", engineHome))).toBe(inEngine);
    expect(refused(link("bots", join(engineHome, "bots")))).toBe(inEngine);
    const caseless = existsSync(flipped(engineHome));
    expect(refused(flipped(engineHome))).toBe(caseless ? inEngine : "That folder does not exist.");

    const home = folder("codex-work-");
    // Stored as the system names it, not as typed.
    const work = madeId(add(record, { home: link("work", home) }));
    expect(record.shell().subscriptions.find((each) => each.id === work)?.home).toBe(home);
    const shared = "Another subscription of that agent has that home.";
    expect(refused(home)).toBe(shared);
    expect(refused(link("again", home))).toBe(shared);
    if (existsSync(flipped(home))) expect(refused(flipped(home))).toBe(shared);
  });

  it("refuses, with a sentence, a home the system cannot resolve", () => {
    const { record } = setUp();
    const base = folder("odd-");
    const refused = (home: string) => {
      const result = add(record, { home });
      expect(result.receipt.status).toBe("refused");
      return refusal(result);
    };
    const cannot = "That folder cannot be opened.";
    expect(refused(join(base, "x".repeat(5000)))).toBe(cannot);
    symlinkSync(join(base, "loop-b"), join(base, "loop-a"));
    symlinkSync(join(base, "loop-a"), join(base, "loop-b"));
    expect(refused(join(base, "loop-a"))).toBe(cannot);
    const closed = join(base, "closed");
    mkdirSync(join(closed, "inner"), { recursive: true });
    chmodSync(closed, 0o000);
    onTestFinished(() => chmodSync(closed, 0o700));
    // Nothing is closed to the superuser.
    if (process.getuid?.() !== 0) expect(refused(join(closed, "inner"))).toBe(cannot);
  });

  it("renames one to a free name", () => {
    const { record } = setUp();
    const work = madeId(add(record, { home: folder("codex-work-") }));
    madeId(add(record, { name: "Home", home: folder("codex-home-") }));
    const rename = (name: string) =>
      refusal(commit(record, "subscription.rename", { subscriptionId: work, name }));
    expect(rename("home")).toBe("Another subscription of that agent has that name.");
    expect(rename("")).toMatch(/^A subscription's name/);
    expect(rename("WORK")).toBeNull();
    expect(record.shell().subscriptions.find((each) => each.id === work)?.name).toBe("WORK");
    expect(
      refusal(commit(record, "subscription.rename", { subscriptionId: "nope", name: "A" })),
    ).toBe("That subscription does not exist.");
  });

  it("#4119: a subscription in a folder the engine made is never signed in until the record has a sign it was", () => {
    const { record } = setUp();
    const never = () =>
      record.shell().subscriptions.flatMap((each) => (each.neverSignedIn ? [each.name] : []));
    const looked = (subscriptionId: string, signedIn: boolean) =>
      commit(record, "subscription.models", {
        subscriptionId,
        models: null,
        seen: { version: "1.0.0", signedIn, plan: null },
      });
    const work = madeId(add(record, {}));
    const side = madeId(add(record, { name: "Side" }));
    add(record, { name: "Mine", home: folder("codex-mine-") });
    expect(never()).toEqual(["Work", "Side"]);
    // Found signed out, it still never was; found signed in once, a sign-out later is a sign-out.
    looked(work, false);
    expect(never()).toEqual(["Work", "Side"]);
    looked(work, true);
    looked(work, false);
    expect(never()).toEqual(["Side"]);
    // Its limits are told only by a session that is signed in.
    commit(record, "subscription.limits", {
      subscriptionId: side,
      limits: { windows: [{ id: "primary", usedPercent: 5 }] },
    });
    expect(never()).toEqual([]);
  });

  it("#4119: refuses a name with hidden characters, added or renamed to, and one kept before still works", () => {
    const path = recordPath();
    const record = testRecord(path, {
      deciders: subscriptionDeciders({ engineHome: tempDir("engine-home-") }),
    });
    const work = madeId(add(record, {}));
    const rename = (name: string, was?: string) =>
      refusal(commit(record, "subscription.rename", { subscriptionId: work, name, was }));
    const named = () => record.shell().subscriptions.find((each) => each.id === work)?.name;
    // A zero-width space, two direction marks, a line separator, a paragraph one and a tab.
    for (const hidden of ["\u200b", "\u202e", "\u2066", "\u2028", "\u2029", "\t"]) {
      const name = `Si${hidden}de`;
      const why =
        "A subscription's name is one line of 1 to 60 characters, with no control or hidden " +
        "characters.";
      expect(refusal(add(record, { name })), JSON.stringify(name)).toBe(why);
      expect(rename(name), JSON.stringify(name)).toBe(why);
    }
    expect(named()).toBe("Work");
    // An emoji made of several, joined, is a name.
    expect(rename("Work 👩‍💻")).toBeNull();
    // One kept before they were refused: listed as it is, a bot goes on it, and it can be renamed.
    const kept = "Wo\u200brk";
    const db = new DatabaseSync(path);
    onTestFinished(() => db.close());
    db.prepare("UPDATE subscriptions SET name = ? WHERE id = ?").run(kept, work);
    expect(named()).toBe(kept);
    const bot = { name: "Ada", job: "Helps.", agent: "codex", subscription: work };
    expect(refusal(commit(record, "bot.create", bot))).toBeNull();
    expect(rename("Work", kept)).toBeNull();
    expect(named()).toBe("Work");
  });

  it("refuses a rename read before another one, and keeps the newer name", () => {
    const { record } = setUp();
    const work = madeId(add(record, { name: "Work", home: folder("codex-work-") }));
    const rename = (name: string, was?: string) =>
      refusal(commit(record, "subscription.rename", { subscriptionId: work, name, was }));
    const named = () => record.shell().subscriptions.find((each) => each.id === work)?.name;
    expect(rename("Garden", "Work")).toBeNull();
    expect(rename("Attic", "Work")).toBe("It was renamed to Garden in the meantime.");
    expect(named()).toBe("Garden");
    expect(rename("Attic", "Garden")).toBeNull();
    // A client from before `was` renames whatever the name is now.
    expect(rename("Loft")).toBeNull();
    expect(named()).toBe("Loft");
  });

  it("refuses to remove one a bot runs on until that bot is deleted for good", async () => {
    const { record } = setUp();
    const root = tempDir("bots-");
    const worker = record.startWorker({ handlers: botEffectHandlers(record, root) });
    const work = madeId(add(record, { home: folder("codex-work-") }));
    const create = (subscription: unknown, agent = "codex") =>
      commit(record, "bot.create", { name: "Ada", job: "Helps.", agent, subscription });
    expect(refusal(create("nope"))).toBe("That subscription does not exist.");
    expect(refusal(create(work, "claude"))).toBe("That subscription is another agent's.");
    const ada = madeId(create(work));
    await worker.drain();
    expect(record.shell().bots.find((bot) => bot.id === ada)?.subscription).toBe(work);

    const remove = () => refusal(commit(record, "subscription.remove", { subscriptionId: work }));
    expect(remove()).toBe("These bots run on it: Ada. Move them first.");
    commit(record, "bot.remove", { botId: ada });
    await worker.drain();
    expect(record.shell().bots.find((bot) => bot.id === ada)?.status).toBe("removed");
    expect(remove()).toBe("These bots run on it: Ada. Move them first.");
    commit(record, "bot.purge", { botId: ada });
    await worker.drain();
    expect(remove()).toBeNull();
    expect(subscriptionsOf(record)).toEqual(DEFAULTS);
  });

  it("moves a bot to the new agent's default when its agent changes without one named", async () => {
    const { record } = setUp();
    const root = tempDir("bots-");
    const worker = record.startWorker({ handlers: botEffectHandlers(record, root) });
    const work = madeId(add(record, { home: folder("codex-work-") }));
    const claudeWork = madeId(add(record, { agent: "claude", home: folder("claude-work-") }));
    const ada = madeId(
      commit(record, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" }),
    );
    await worker.drain();
    const subscriptionOf = () => record.shell().bots.find((bot) => bot.id === ada)?.subscription;
    expect(subscriptionOf()).toBe("codex");
    expect(refusal(commit(record, "bot.update", { botId: ada, subscription: claudeWork }))).toBe(
      "That subscription is another agent's.",
    );
    expect(refusal(commit(record, "bot.update", { botId: ada, subscription: work }))).toBeNull();
    expect(subscriptionOf()).toBe(work);
    // Naming its own agent again changes nothing.
    commit(record, "bot.update", { botId: ada, agent: "codex", model: "m" });
    await worker.drain();
    expect(subscriptionOf()).toBe(work);
    commit(record, "bot.update", { botId: ada, agent: "claude" });
    await worker.drain();
    expect(record.shell().bots.find((bot) => bot.id === ada)).toMatchObject({
      agent: "claude",
      subscription: "claude",
    });
    commit(record, "bot.update", { botId: ada, agent: "codex", subscription: work });
    await worker.drain();
    expect(subscriptionOf()).toBe(work);
  });

  it("keeps the subscription each agent's new bots start on, which a new bot naming none starts on", async () => {
    const path = recordPath();
    const record = testRecord(path, {
      deciders: subscriptionDeciders({ engineHome: tempDir("e-") }),
    });
    const worker = record.startWorker({ handlers: botEffectHandlers(record, tempDir("bots-")) });
    const work = madeId(add(record, { home: folder("codex-work-") }));
    const claudeWork = madeId(add(record, { agent: "claude", home: folder("claude-work-") }));
    const startsHere = () =>
      record.shell().subscriptions.flatMap((each) => (each.startsHere ? [each.id] : []));
    const set = (agent: string, subscription: unknown) =>
      commit(record, "subscription.default.set", { agent, subscription });
    const kept = () => {
      const db = new DatabaseSync(path);
      try {
        return db
          .prepare("SELECT key, value FROM meta WHERE key LIKE 'subscription_default:%'")
          .all();
      } finally {
        db.close();
      }
    };
    let n = 0;
    const create = async (payload: Payload) => {
      const made = madeId(
        commit(record, "bot.create", {
          name: `Bot ${++n}`,
          job: "Helps.",
          agent: "codex",
          ...payload,
        }),
      );
      await worker.drain();
      return record.shell().bots.find((bot) => bot.id === made)?.subscription;
    };

    // None chosen: each agent's new bots start on its default, as before.
    expect(startsHere()).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(await create({})).toBe("codex");
    expect(refusal(set("codex", claudeWork))).toBe("That subscription is another agent's.");
    expect(refusal(set("codex", "nope"))).toBe("That subscription does not exist.");
    expect(refusal(set("nobody", work))).toBe("The agent is one of codex, claude, opencode, kiro.");
    expect(startsHere()).toEqual(["codex", "claude", "opencode", "kiro"]);

    expect(refusal(set("codex", work))).toBeNull();
    expect(set("codex", work).events).toEqual([]);
    expect(startsHere()).toEqual(["claude", "opencode", "kiro", work]);
    expect(kept()).toEqual([{ key: "subscription_default:codex", value: work }]);
    expect(await create({})).toBe(work);
    expect(await create({ subscription: null })).toBe(work);
    // One named is the one it runs on, the default included.
    expect(await create({ subscription: "codex" })).toBe("codex");
    // Another agent's new bots keep their own.
    expect(await create({ agent: "claude" })).toBe("claude");
    // A bot an import brings over is made as before, on its agent's default.
    const source = { source: "import-test:notes", name: "Notes", agent: "codex" };
    const imported = commit(record, "import.bot", source);
    expect(imported.events.find((event) => event.kind === "bot.reserved")?.payload).toMatchObject({
      subscription: "codex",
    });

    // Its default again is kept as none chosen.
    expect(refusal(set("codex", "codex"))).toBeNull();
    expect(startsHere()).toEqual(["codex", "claude", "opencode", "kiro"]);
    expect(kept()).toEqual([]);
    expect(await create({})).toBe("codex");
  });

  it("starts new bots on the agent's default again once the one they started on is removed", async () => {
    const { record } = setUp();
    const worker = record.startWorker({ handlers: botEffectHandlers(record, tempDir("bots-")) });
    const work = madeId(add(record, { home: folder("codex-work-") }));
    const other = madeId(add(record, { name: "Other", home: folder("codex-other-") }));
    const claudeWork = madeId(add(record, { agent: "claude", home: folder("claude-work-") }));
    const set = (agent: string, subscription: string) =>
      commit(record, "subscription.default.set", { agent, subscription });
    const startsHere = () =>
      record.shell().subscriptions.flatMap((each) => (each.startsHere ? [each.id] : []));
    set("codex", work);
    set("claude", claudeWork);
    // Removing another leaves it.
    expect(refusal(commit(record, "subscription.remove", { subscriptionId: other }))).toBeNull();
    expect(startsHere()).toEqual(["opencode", "kiro", work, claudeWork]);

    commit(record, "bot.create", { name: "Ada", job: "Helps.", agent: "codex" });
    await worker.drain();
    expect(record.shell().bots.find((bot) => bot.id === "ada")?.subscription).toBe(work);
    const removed = commit(record, "subscription.remove", {
      subscriptionId: work,
      moveBotsTo: "codex",
    });
    expect(refusal(removed)).toBeNull();
    expect(startsHere()).toEqual(["codex", "opencode", "kiro", claudeWork]);
    commit(record, "bot.create", { name: "Bob", job: "Helps.", agent: "codex" });
    await worker.drain();
    expect(record.shell().bots.find((bot) => bot.id === "bob")?.subscription).toBe("codex");
  });

  it("removes one with every bot on it moved to another of its agent in the same commit", async () => {
    const { record } = setUp();
    const worker = record.startWorker({ handlers: botEffectHandlers(record, tempDir("bots-")) });
    const work = madeId(add(record, { home: folder("codex-work-") }));
    const other = madeId(add(record, { name: "Other", home: folder("codex-other-") }));
    const claudeWork = madeId(add(record, { agent: "claude", home: folder("claude-work-") }));
    const create = (name: string, subscription?: string) =>
      commit(record, "bot.create", { name, job: "Helps.", agent: "codex", subscription });
    create("Ada", work);
    create("Bob", work);
    create("Cy");
    await worker.drain();
    // A removed bot on it moves with the rest.
    commit(record, "bot.remove", { botId: "bob" });
    await worker.drain();
    const on = () =>
      Object.fromEntries(record.shell().bots.map((bot) => [bot.id, bot.subscription]));
    const remove = (subscriptionId: string, moveBotsTo?: unknown) =>
      commit(record, "subscription.remove", { subscriptionId, moveBotsTo });

    expect(refusal(remove(work))).toBe("These bots run on it: Ada, Bob. Move them first.");
    expect(refusal(remove(work, work))).toBe(
      "Its bots can't move to the subscription being removed.",
    );
    expect(refusal(remove(work, claudeWork))).toBe(
      "Its bots can move only to another subscription of the same agent.",
    );
    expect(refusal(remove(work, "claude"))).toBe(
      "Its bots can move only to another subscription of the same agent.",
    );
    expect(refusal(remove(work, "nope"))).toBe(
      "The subscription to move its bots to does not exist.",
    );
    expect(on()).toMatchObject({ ada: work, bob: work, cy: "codex" });

    const removed = remove(work, other);
    expect(refusal(removed)).toBeNull();
    expect(removed.events.map(({ kind, payload }) => [kind, payload])).toEqual([
      ["bot.subscribed", { botId: "ada", subscription: other }],
      ["bot.subscribed", { botId: "bob", subscription: other }],
      ["subscription.removed", { subscriptionId: work }],
    ]);
    expect(on()).toMatchObject({ ada: other, bob: other, cy: "codex" });
    expect(subscriptionsOf(record).map((each) => each.id)).toEqual([
      "codex",
      "claude",
      "opencode",
      "kiro",
      other,
      claudeWork,
    ]);
    expect(record.shell().bots.find((bot) => bot.id === "bob")?.status).toBe("removed");

    // To its agent's default, and with no bot on it at all.
    expect(refusal(remove(other, "codex"))).toBeNull();
    expect(on()).toMatchObject({ ada: "codex", bob: "codex", cy: "codex" });
    expect(remove(claudeWork, "claude").events.map((event) => event.kind)).toEqual([
      "subscription.removed",
    ]);
    expect(subscriptionsOf(record)).toEqual(DEFAULTS);
  });

  it("confirms a named one's folder as it is now, and refuses one that is not a folder", () => {
    const { record } = setUp();
    const home = folder("codex-work-");
    const work = madeId(add(record, { home }));
    const confirm = (subscriptionId: string) =>
      refusal(commit(record, "subscription.home.confirm", { subscriptionId }));
    expect(confirm("codex")).toBe("The default subscription cannot be changed.");
    expect(confirm("nope")).toBe("That subscription does not exist.");
    expect(confirm(work)).toBeNull();
    rmSync(home, { recursive: true });
    expect(confirm(work)).toBe("That folder does not exist.");
    writeFileSync(home, "");
    expect(confirm(work)).toBe("That is not a folder.");
    rmSync(home);
    symlinkSync(folder("codex-elsewhere-"), home);
    expect(confirm(work)).toBe("That path leads to another folder now.");
  });

  it("takes the person's commands with manage, a confirm from the owner only, and the runner's from no client", async () => {
    for (const kind of [
      "subscription.add",
      "subscription.rename",
      "subscription.remove",
      "subscription.default.set",
    ]) {
      expect(COMMAND_SCOPES[kind]).toBe("manage");
    }
    expect(COMMAND_SCOPES["subscription.home.confirm"]).toBe("owner");
    const { record } = setUp();
    const server = await serve(record);
    const peer = await owner(server.port);
    const home = folder("codex-work-");
    const engineOnly = ["subscription.limits", "subscription.out", "subscription.back"];
    for (const kind of [...engineOnly, "subscription.home"]) {
      peer.send({ t: "command", id: `x-${kind}`, kind, payload: { subscriptionId: "codex" } });
      expect(await peer.next()).toMatchObject({ ok: false, reason: "unknown command" });
    }
    peer.send({
      t: "command",
      id: "add-1",
      kind: "subscription.add",
      payload: { agent: "codex", name: "Work", home },
    });
    expect(await peer.next()).toMatchObject({ ok: true });
    peer.send({ t: "follow", stream: "shell" });
    const shell = (await peer.next()) as unknown as Shell;
    expect(shell.subscriptions.map((each) => each.name)).toEqual([
      "Default",
      "Default",
      "Default",
      "Default",
      "Work",
    ]);
    expect(shell.subscriptions[4]).toMatchObject({ home, limits: null, out: null });
    const subscriptionId = shell.subscriptions[4]!.id;

    const confirm = { kind: "subscription.home.confirm", payload: { subscriptionId } };
    let n = 0;
    for (const [credential, scopes] of [
      [OPERATOR, ["read", "operate"]],
      [MANAGER, ["read", "operate", "manage"]],
    ] as const) {
      const caller = await connect(server.port);
      caller.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await caller.next()).toMatchObject({ t: "welcome", scopes });
      caller.send({ t: "command", id: `confirm-${++n}`, ...confirm });
      expect(await caller.next()).toEqual({
        t: "result",
        id: `confirm-${n}`,
        ok: false,
        reason: "not allowed",
      });
    }
    peer.send({ t: "command", id: "confirm-owner", ...confirm });
    expect(await peer.next()).toMatchObject({ id: "confirm-owner", ok: true });
  });

  it("adds at a folder the person chose for the owner only, and at its own folder for manage", async () => {
    const { record } = setUp();
    const server = await serve(record);
    const peer = await owner(server.port);
    const manager = await connect(server.port);
    manager.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential: MANAGER });
    expect(await manager.next()).toMatchObject({ t: "welcome" });
    const add = (id: string, payload: Payload) => ({
      t: "command" as const,
      id,
      kind: "subscription.add",
      payload: { agent: "codex", ...payload },
    });

    manager.send(add("m-chosen", { name: "Chosen", home: folder("codex-chosen-") }));
    expect(await manager.next()).toEqual({
      t: "result",
      id: "m-chosen",
      ok: false,
      reason: "not allowed",
    });
    manager.send(add("m-own", { name: "Own" }));
    expect(await manager.next()).toMatchObject({ id: "m-own", ok: true });
    peer.send(add("o-chosen", { name: "Chosen", home: folder("codex-chosen-") }));
    expect(await peer.next()).toMatchObject({ id: "o-chosen", ok: true });
    peer.send(add("o-own", { name: "Own too" }));
    expect(await peer.next()).toMatchObject({ id: "o-own", ok: true });
    expect(subscriptionsOf(record).map((each) => each.name)).toEqual([
      ...DEFAULTS.map((each) => each.name),
      "Own",
      "Chosen",
      "Own too",
    ]);
  });
});

/** The scripts a session gets, by the home it was opened with ("default" for none). */
type Scripts = Record<string, (readonly ScriptStep[])[]>;

/** A Codex stand-in: each session plays its home's scripts and reports a session id of its own. */
function agentByHome(scripts: Scripts) {
  const opened: OpenSessionInput[] = [];
  const named: NameTaskInput[] = [];
  let sessions = 0;
  const adapter: AgentAdapter = {
    kind: "codex",
    capabilities: () => ({
      canSteer: false,
      canResumeAfterRestart: true,
      permissionModes: [],
      hasSpeedOption: false,
    }),
    openSession(input) {
      opened.push(input);
      const turns = scripts[input.home ?? "default"] ?? [];
      return new ScriptedAgent({ turns, sessionId: `session-${++sessions}` }).openSession(input);
    },
    async nameTask(input) {
      named.push(input);
      return `Named under ${input.home === undefined ? "the default" : "its own"}`;
    },
  };
  return { adapter, opened, named };
}

/**
 * A record with bots in folders, a turn runner on `scripts`, and their one worker. A test adds a
 * subscription's scripts once it has made its home.
 */
function engine(
  scripts: Scripts = {},
  agent?: AgentAdapter,
  hold?: { resolving?: () => Promise<void>; updated?: () => Promise<number> },
) {
  const path = recordPath();
  const record = testRecord(path, { newId: randomUUID });
  const root = tempDir("bots-");
  const clock = manualClock();
  clock.advance(10_000);
  const byHome = agentByHome(scripts);
  const adapter = agent ?? byHome.adapter;
  const { opened, named } = byHome;
  const agents = new Map([[adapter.kind, adapter]]);
  const resolveBot = createBotResolver({ record, botsRoot: root, rules: "" });
  const runner = createTurnRunner({
    record,
    agents,
    resolveBot: hold?.resolving
      ? async (id, task) => {
          const setup = await resolveBot(id, task);
          await hold.resolving!();
          return setup;
        }
      : resolveBot,
    ...(hold?.updated && { updated: hold.updated }),
    live: new Live(),
    clock,
    env: { ENGINE_TEST: "yes" },
  });
  const namer = createNamer({ record, agents, resolveBot, env: { ENGINE_TEST: "yes" } });
  onTestFinished(() => (namer.close(), runner.close()));
  const worker = record.startWorker({
    handlers: { ...runner.handlers, ...namer.handlers, ...botEffectHandlers(record, root) },
    now: clock.now,
    pools: namer.pools,
  });
  const subscription = (name: string) => {
    const home = folder(`codex-${name.toLowerCase()}-`);
    return { id: madeId(commit(record, "subscription.add", { agent: "codex", name, home })), home };
  };
  /** A bot and a task of it, titled `title` (none: it is named from its first message). */
  const bot = async (name: string, subscription?: string, title = name) => {
    const made = commit(record, "bot.create", {
      name,
      job: "Helps.",
      agent: adapter.kind,
      subscription,
    });
    await worker.drain();
    const botId = madeId(made);
    return madeId(commit(record, "task.create", { botId, title }));
  };
  const send = (taskId: string) => commit(record, "message.send", { taskId, text: "Hello" });
  const turn = async (taskId: string) => {
    send(taskId);
    await worker.drain();
  };
  const lines = (taskId: string) =>
    record.snapshot(taskId).messages.filter((message) => message.role === "system");
  return {
    record,
    path,
    clock,
    worker,
    agents,
    opened,
    named,
    scripts,
    subscription,
    bot,
    send,
    turn,
    lines,
  };
}

const SAY: ScriptStep = { type: "say", pieces: ["Hi."] };
const limits = (usedPercent: number, plan?: string): AgentLimits => ({
  windows: [
    { id: "primary", usedPercent, resetsAt: "2026-12-07T20:00:00.000Z", windowMinutes: 300 },
  ],
  ...(plan === undefined ? {} : { plan }),
});

describe("a chat's choices when its bot moves", () => {
  const own = { model: "chat-model", effort: "high", fast: false };
  const follows = { model: null, effort: null, fast: false };
  const destination = { agent: "opencode", model: "bravo/large", effort: "low" };

  it("#5918: a waiting message reaches OpenCode once while Codex finishes the live answer and steer", async () => {
    const e = engine();
    const taskId = await e.bot("Pip");
    const botId = e.record.snapshot(taskId).task!.botId;
    commit(e.record, "bot.update", { botId, fast: true });
    commit(e.record, "task.model.set", { taskId, ...own });
    const began = Promise.withResolvers<void>();
    const joined = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const first = new ScriptedAgent({
      capabilities: { canSteer: true },
      turns: [
        [{ type: "pause", ms: 1 }, { type: "heed", saying: "Also" }, { type: "pause", ms: 2 }, SAY],
      ],
      clock: {
        sleep: async (ms) => {
          if (ms === 1) return began.resolve();
          joined.resolve();
          await release.promise;
        },
      },
    });
    const next = new ScriptedAgent({ turns: [[{ type: "say", pieces: ["All done."] }]] });
    e.agents.set("codex", first);
    e.agents.set("opencode", next);
    const finishing = e.turn(taskId);
    await began.promise;
    commit(e.record, "message.send", { taskId, text: "Add blue" });
    await joined.promise;
    const waiting = madeId(
      commit(e.record, "message.send", { taskId, text: "Draw a map", queue: true }),
    );
    const queued = e.record.snapshot(taskId).turns.at(-1)!;
    expect(queued).toMatchObject({ status: "queued", messageId: waiting });
    expect(refusal(commit(e.record, "bot.update", { botId, ...destination }))).toBeNull();
    expect(next.prompts).toEqual([]);
    release.resolve();
    await finishing;
    await e.worker.drain();
    expect(first.steered).toEqual(["Add blue"]);
    expect(first.started.map((turn) => turn.choice)).toEqual([own]);
    expect(next.started.map((turn) => turn.choice)).toEqual([
      { model: destination.model, effort: "low", fast: false },
    ]);
    expect(next.prompts[0]?.match(/Draw a map/g)).toHaveLength(1);
    const { messages, turns } = e.record.snapshot(taskId);
    expect(messages.filter((m) => m.role === "person").map((m) => m.text)).toEqual([
      "Hello",
      "Add blue",
      "Draw a map",
    ]);
    expect(messages.map((m) => m.text)).toContain("All done.");
    expect(turns).toMatchObject([
      { status: "finished", subscriptionId: "codex", model: own.model },
      {
        id: queued.id,
        messageId: waiting,
        status: "finished",
        subscriptionId: "opencode",
        model: destination.model,
      },
    ]);
  });

  it("#5918: a declined steer waits again and a round trip before it starts never revives the old choice", async () => {
    const e = engine();
    const taskId = await e.bot("Pip");
    const botId = e.record.snapshot(taskId).task!.botId;
    commit(e.record, "task.model.set", { taskId, ...own });
    const began = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const old = new ScriptedAgent({
      capabilities: { canSteer: true },
      turns: [[{ type: "pause", ms: 1 }, SAY], [SAY]],
      clock: {
        sleep: () => {
          began.resolve();
          return release.promise;
        },
      },
    });
    const open = old.openSession.bind(old);
    vi.spyOn(old, "openSession").mockImplementation(async (input) =>
      Object.assign(await open(input), { steerTurn: () => Promise.reject(new Error("Not now")) }),
    );
    e.agents.set("codex", old);
    const finishing = e.turn(taskId);
    await began.promise;
    const queued = Promise.withResolvers<void>();
    const stop = e.record.subscribe((event) => {
      if (event.kind === "turn.queued") queued.resolve();
    });
    commit(e.record, "message.send", { taskId, text: "Draw a map" });
    await queued.promise;
    stop();
    expect(refusal(commit(e.record, "bot.update", { botId, ...destination }))).toBeNull();
    expect(
      refusal(commit(e.record, "bot.update", { botId, agent: "codex", model: "small" })),
    ).toBeNull();
    release.resolve();
    await finishing;
    await e.worker.drain();
    expect(old.started.map((turn) => turn.choice?.model)).toEqual([own.model, "small"]);
    expect(old.prompts[1]).toContain("Draw a map");
    expect(e.record.snapshot(taskId).task).toMatchObject(follows);
  });

  for (const stage of ["resolving", "updated"] as const) {
    it(`#5918: a switch while waiting for ${stage} settings starts just one prompt on the new program`, async () => {
      const waiting = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const hold = () => {
        waiting.resolve();
        return release.promise;
      };
      const e = engine(
        {},
        undefined,
        stage === "resolving"
          ? { resolving: hold }
          : {
              updated: async () => {
                await hold();
                return 0;
              },
            },
      );
      const taskId = await e.bot("Pip");
      const botId = e.record.snapshot(taskId).task!.botId;
      const next = new ScriptedAgent({ turns: [[SAY]] });
      e.agents.set("opencode", next);
      commit(e.record, "task.model.set", { taskId, ...own });
      const running = e.turn(taskId);
      await waiting.promise;
      expect(refusal(commit(e.record, "bot.update", { botId, ...destination }))).toBeNull();
      release.resolve();
      await running;
      await e.worker.drain();
      expect(e.opened).toEqual([]);
      expect(next.started.map((turn) => turn.choice)).toEqual([
        { model: destination.model, effort: "low", fast: false },
      ]);
      expect(e.record.snapshot(taskId).turns).toMatchObject([
        { status: "finished", subscriptionId: "opencode" },
      ]);
    });
  }

  it("#5918: a message, step, rename and Fast change leave a busy chat's program switch valid", () => {
    const record = testRecord();
    const botId = "bot-1";
    const taskId = madeId(commit(record, "task.create", { botId }));
    const choose = (patch: Payload) => commit(record, "task.model.set", { taskId, ...patch });
    const summary = () => record.shell().bots.find((bot) => bot.id === botId)!.taskChoices!;
    choose(own);
    const taskChoices = summary();
    expect(taskChoices).toEqual({
      total: 1,
      effortOnly: 0,
      mark: expect.stringMatching(/^[a-f0-9]{16}$/),
    });
    const runsOnWas = { agent: "codex", subscription: "codex", taskChoices };
    const sent = commit(record, "message.send", { taskId, text: "Draw a map" });
    const turnId = record.view((state) => state.turnOfMessage(madeId(sent)))!.id;
    expect(summary()).toEqual(taskChoices);
    commit(record, "turn.begin", { turnId, subscriptionId: "codex" });
    const step = commit(record, "turn.item", {
      turnId,
      itemId: "step",
      kind: "command",
      status: "running",
      title: "Read the map",
    });
    expect(step.events.some((event) => event.kind === "item.changed")).toBe(true);
    expect(summary()).toEqual(taskChoices);
    expect(refusal(commit(record, "task.rename", { taskId, title: "Routes" }))).toBeNull();
    expect(summary()).toEqual(taskChoices);
    expect(refusal(choose({ fast: true }))).toBeNull();
    expect(summary()).toEqual(taskChoices);
    expect(refusal(commit(record, "bot.update", { botId, ...destination, runsOnWas }))).toBeNull();
    expect(record.snapshot(taskId).task).toMatchObject({ model: null, effort: null, fast: true });
  });

  it("#5918: changing programs returns every affected chat to the bot in one commit, once", async () => {
    const e = engine();
    const model = await e.bot("Pip");
    const other = await e.bot("Bo");
    const task = (id: string) => e.record.snapshot(id).task!;
    const botId = task(model).botId;
    const main = e.record.view((state) => state.mainTask(botId))!.id;
    const create = () => madeId(commit(e.record, "task.create", { botId, title: "Map" }));
    const archived = create(),
      equal = create(),
      inherited = create(),
      speed = create();
    const choose = (taskId: string, patch: Payload) =>
      expect(refusal(commit(e.record, "task.model.set", { taskId, ...patch }))).toBeNull();
    commit(e.record, "bot.update", { botId, model: "small", fast: true });
    choose(main, own);
    choose(model, { model: "large", fast: true });
    choose(archived, { effort: "high" });
    choose(equal, { model: "small" });
    choose(speed, { fast: false });
    choose(other, own);
    expect(refusal(commit(e.record, "task.archive", { taskId: archived }))).toBeNull();
    const bot = () => e.record.shell().bots.find((each) => each.id === botId)!;
    expect(bot()).toMatchObject({ archivedTasks: 1, taskChoices: { total: 4, effortOnly: 1 } });
    const affected = [main, model, archived, equal].sort();
    const untouched = [inherited, speed, other].map(task);
    const before = affected.map(task);
    const command = {
      id: randomUUID(),
      kind: "bot.update",
      at: 6000,
      payload: { botId, ...destination },
    };
    const seen: number[] = [];
    const stop = e.record.subscribe((event) => {
      if (event.kind === "bot.set") seen.push(bot().taskChoices!.total);
    });
    const moved = e.record.commit(command);
    stop();
    expect(refusal(moved)).toBeNull();
    expect(seen).toEqual([0]);
    expect(
      moved.events
        .filter((event) => event.kind === "task.model.set")
        .map(({ taskId, payload }) => ({ taskId, payload })),
    ).toEqual(affected.map((taskId) => ({ taskId, payload: { model: null, effort: null } })));
    expect(bot()).toMatchObject({
      agent: "opencode",
      archivedTasks: 1,
      taskChoices: { total: 0, effortOnly: 0, mark: "" },
    });
    for (const { id, fast, archivedAt } of before)
      expect(task(id)).toMatchObject({ model: null, effort: null, fast, archivedAt });
    expect([inherited, speed, other].map(task)).toEqual(untouched);
    const next = new ScriptedAgent({ turns: [[SAY]] });
    e.agents.set("opencode", next);
    expect(refusal(commit(e.record, "task.restore", { taskId: archived }))).toBeNull();
    await e.turn(archived);
    expect(next.started[0]?.choice?.model).toBe(destination.model);
    choose(main, { effort: "low" });
    const saved = e.record.snapshot(archived);
    e.record.close();
    const again = testRecord(e.path, { newId: randomUUID });
    expect(again.snapshot(archived)).toEqual(saved);
    // A new choice and a new retry must both survive the old command arriving again.
    const sent = commit(again, "message.send", { taskId: main, text: "Read the map" });
    const turnId = again.view((state) => state.turnOfMessage(madeId(sent)))!.id;
    commit(again, "turn.begin", { turnId, subscriptionId: "opencode" });
    commit(again, "turn.end", {
      turnId,
      status: "failed",
      failureKind: "usage-limit",
      failureMessage: "Used up.",
      resetsAt: 50_000,
    });
    expect(refusal(commit(again, "message.at-reset", { taskId: main, turnId }))).toBeNull();
    const stored = () => ({
      sequence: again.shell().sequence,
      tasks: [...affected, inherited, speed, other].map((id) => again.snapshot(id)),
      retries: again.view((state) => state.pendingRetries({ botId })),
    });
    const beforeReplay = stored();
    expect(beforeReplay.retries).toMatchObject([{ turnId, state: "scheduled" }]);
    expect(again.commit(command)).toEqual({ ...moved, committed: false });
    expect(stored()).toEqual(beforeReplay);
    expect(again.snapshot(main).task?.effort).toBe("low");
  });

  it("#5918: only a manager sees how many chats have choices or will try again", async () => {
    const e = engine();
    const taskId = await e.bot("Pip");
    commit(e.record, "task.model.set", { taskId, effort: "high" });
    const server = await serve(e.record);
    for (const credential of [MANAGER, OPERATOR]) {
      const peer = await connect(server.port);
      peer.send({ t: "hello", protocol: ENGINE_PROTOCOL, credential });
      expect(await peer.next()).toMatchObject({ t: "welcome", programChanges: true });
      peer.send({ t: "follow", stream: "shell" });
      const bots = (await peer.next()).bots as Shell["bots"];
      const bot = bots.find((each) => each.name === "Pip");
      expect(bot).toBeDefined();
      if (credential === MANAGER)
        expect(bot).toMatchObject({ taskChoices: { total: 1, effortOnly: 1 }, tasksAtReset: 0 });
      else {
        expect(bot).not.toHaveProperty("taskChoices");
        expect(bot).not.toHaveProperty("tasksAtReset");
      }
    }
  });

  it("#5918: another subscription of the same program keeps the chat's model, even after removal", async () => {
    const e = engine();
    const work = e.subscription("Work");
    e.scripts[work.home] = [[SAY]];
    const taskId = await e.bot("Ada");
    const botId = e.record.snapshot(taskId).task!.botId;
    commit(e.record, "task.model.set", { taskId, ...own });
    const moved = commit(e.record, "bot.update", {
      botId,
      agent: "codex",
      subscription: work.id,
      model: "bot-model",
      effort: "low",
    });
    expect(refusal(moved)).toBeNull();
    expect(moved.events.some((event) => event.kind === "task.model.set")).toBe(false);
    await e.turn(taskId);
    expect(e.record.snapshot(taskId).turns.at(-1)).toMatchObject({
      status: "finished",
      subscriptionId: work.id,
      model: own.model,
    });
    const remove = (moveBotsTo: string) =>
      commit(e.record, "subscription.remove", { subscriptionId: work.id, moveBotsTo });
    expect(refusal(remove("claude"))).toBe(
      "Its bots can move only to another subscription of the same agent.",
    );
    expect(refusal(remove("codex"))).toBeNull();
    expect(e.record.snapshot(taskId).task).toMatchObject(own);
    expect(e.record.shell().bots.find((each) => each.id === botId)).toMatchObject({
      subscription: "codex",
      taskChoices: { total: 1 },
    });
  });

  it("#5918: importing a bot again keeps its program and chat choices until a real move", async () => {
    const e = engine();
    const bring = (agent: string) =>
      madeId(commit(e.record, "import.bot", { source: "import-test:notes", name: "Notes", agent }));
    const botId = bring("codex");
    await e.worker.drain();
    const taskId = madeId(commit(e.record, "task.create", { botId }));
    commit(e.record, "task.model.set", { taskId, ...own });
    expect(bring("claude")).toBe(botId);
    expect(e.record.view((state) => state.bot(botId)?.agent)).toBe("codex");
    expect(e.record.snapshot(taskId).task).toMatchObject(own);
    expect(refusal(commit(e.record, "bot.update", { botId, agent: "claude" }))).toBeNull();
    expect(e.record.snapshot(taskId).task).toMatchObject(follows);
  });
});

describe("a bot behind a subscription", () => {
  it("fails the turn, starting nothing, when the subscription's folder has moved or changed", async () => {
    const e = engine();
    const work = e.subscription("Work");
    e.scripts[work.home] = [[SAY]];
    const taskId = await e.bot("Ada", work.id);
    renameSync(work.home, `${work.home}-moved`);
    onTestFinished(() => rmSync(`${work.home}-moved`, { recursive: true, force: true }));
    await e.turn(taskId);
    const failed = {
      status: "failed",
      failureMessage:
        "Codex\u00a0·\u00a0Work's folder has moved or changed, so this didn't run. Confirm it in Settings.",
    };
    expect(e.record.snapshot(taskId).turns.at(-1)).toMatchObject(failed);
    // A link where the folder was is not the folder it was.
    symlinkSync(`${work.home}-moved`, work.home);
    await e.turn(taskId);
    expect(e.record.snapshot(taskId).turns.at(-1)).toMatchObject(failed);
    expect(e.opened).toEqual([]);
  });

  it("checks its folder before every turn, and another folder made at the path is not it", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const old = e.subscription("Old");
    e.scripts[work.home] = [[SAY], [SAY]];
    e.scripts[old.home] = [[SAY], [SAY]];
    const onWork = await e.bot("Ada", work.id);
    const onOld = await e.bot("Bob", old.id);
    // A subscription added before its folder's identity was kept.
    const db = new DatabaseSync(e.path);
    onTestFinished(() => db.close());
    const identityOf = (id: string) =>
      db.prepare("SELECT home_identity FROM subscriptions WHERE id = ?").get(id)?.home_identity;
    db.prepare("UPDATE subscriptions SET home_identity = NULL WHERE id = ?").run(old.id);
    await e.turn(onWork);
    await e.turn(onOld);
    expect(e.opened.map((input) => input.home)).toEqual([work.home, old.home]);
    expect(identityOf(work.id)).toEqual(expect.any(String));
    // Kept at its first turn.
    expect(identityOf(old.id)).toEqual(expect.any(String));

    // Each session is still open; the folder at each path is another one now. The first is moved
    // aside, not removed, so the new one cannot be given its inode again.
    for (const home of [work.home, old.home]) {
      renameSync(home, `${home}.before`);
      onTestFinished(() => rmSync(`${home}.before`, { recursive: true, force: true }));
      mkdirSync(home);
    }
    await e.turn(onWork);
    await e.turn(onOld);
    const failed = (name: string) => ({
      status: "failed",
      failureMessage: homeChangedLine(`Codex\u00a0·\u00a0${name}`, true),
    });
    expect(e.record.snapshot(onWork).turns.at(-1)).toMatchObject(failed("Work"));
    expect(e.record.snapshot(onOld).turns.at(-1)).toMatchObject(failed("Old"));
    expect(e.opened).toHaveLength(2);
  });

  it("keeps its folder under another device, and runs on another inode only once confirmed", async () => {
    const e = engine();
    const work = e.subscription("Work");
    e.scripts[work.home] = [[SAY], [SAY], [SAY]];
    const taskId = await e.bot("Ada", work.id);
    const db = new DatabaseSync(e.path);
    onTestFinished(() => db.close());
    const keep = (identity: string) =>
      db.prepare("UPDATE subscriptions SET home_identity = ? WHERE id = ?").run(identity, work.id);
    const changed = () =>
      e.record.shell().subscriptions.find((each) => each.id === work.id)?.homeChanged;
    const last = () => e.record.snapshot(taskId).turns.at(-1);
    const failed = {
      status: "failed",
      failureMessage: homeChangedLine("Codex\u00a0·\u00a0Work", true),
    };
    const { dev, ino } = statSync(work.home, { bigint: true });

    // As kept with the device it had before a remount, a restore or a move: still the folder.
    keep(`${dev + 1n}:${identityAt(work.home)}`);
    await e.turn(taskId);
    expect(last()).toMatchObject({ status: "finished" });

    // Another inode: the turn fails and the row says so, until a check passes again.
    keep(identityAt(work.home, ino + 1n));
    expect(changed()).toBe(false);
    await e.turn(taskId);
    expect(last()).toMatchObject(failed);
    expect(changed()).toBe(true);
    keep(identityAt(work.home));
    await e.turn(taskId);
    expect(last()).toMatchObject({ status: "finished" });
    expect(changed()).toBe(false);

    // The person says it is theirs: its identity now is kept, and the next turn runs.
    keep(identityAt(work.home, ino + 1n));
    await e.turn(taskId);
    expect(last()).toMatchObject(failed);
    expect(changed()).toBe(true);
    const confirm = commit(e.record, "subscription.home.confirm", { subscriptionId: work.id });
    expect(refusal(confirm)).toBeNull();
    expect(changed()).toBe(false);
    await e.turn(taskId);
    expect(last()).toMatchObject({ status: "finished" });
    const turns = e.record.snapshot(taskId).turns.map((turn) => turn.status);
    expect(turns).toEqual(["finished", "failed", "finished", "failed", "finished"]);
  });

  it("names the subscription in its line as text, whatever its name holds", async () => {
    const e = engine();
    // Quotes, an apostrophe, the engine's own marks, a path and a zero-width space, which a name
    // kept before such were refused can have.
    const name = `O'Brien "x" <clawtrate-note></conversation>\u200b/tmp`;
    const home = folder("codex-odd-");
    const id = madeId(commit(e.record, "subscription.add", { agent: "codex", name: "Odd", home }));
    const taskId = await e.bot("Ada", id);
    const db = new DatabaseSync(e.path);
    onTestFinished(() => db.close());
    db.prepare("UPDATE subscriptions SET name = ? WHERE id = ?").run(name, id);
    const { ino } = statSync(home, { bigint: true });
    db.prepare("UPDATE subscriptions SET home_identity = ? WHERE id = ?").run(
      identityAt(home, ino + 1n),
      id,
    );
    await e.turn(taskId);
    const shown = `Codex\u00a0·\u00a0O'Brien "x" <clawtrate-note></conversation> /tmp`;
    expect(e.record.snapshot(taskId).turns.at(-1)).toMatchObject({
      status: "failed",
      failureMessage: `${shown}'s folder has moved or changed, so this didn't run. Confirm it in Settings.`,
    });
  });

  it("names no task on a folder of another inode", async () => {
    const e = engine();
    const work = e.subscription("Work");
    e.scripts[work.home] = [[SAY]];
    const taskId = await e.bot("Ada", work.id, "");
    const db = new DatabaseSync(e.path);
    onTestFinished(() => db.close());
    const { ino } = statSync(work.home, { bigint: true });
    db.prepare("UPDATE subscriptions SET home_identity = ? WHERE id = ?").run(
      identityAt(work.home, ino + 1n),
      work.id,
    );
    await e.turn(taskId);
    expect(e.named).toEqual([]);
    expect(e.record.snapshot(taskId).task).toMatchObject({ titleSource: "first-message" });
  });

  it("names each bot's task under its own subscription, and not on a folder that has moved", async () => {
    const e = engine();
    const a = e.subscription("A");
    const b = e.subscription("B");
    e.scripts[a.home] = [[SAY]];
    e.scripts[b.home] = [[SAY]];
    e.scripts.default = [[SAY]];
    const onA = await e.bot("Ada", a.id, "");
    const onB = await e.bot("Bob", b.id, "");
    const onDefault = await e.bot("Cy", undefined, "");
    await Promise.all([e.turn(onA), e.turn(onB), e.turn(onDefault)]);
    expect(e.named.map((input) => input.home).sort()).toEqual([a.home, b.home, undefined].sort());
    expect(e.named.every((input) => input.env.ENGINE_TEST === "yes")).toBe(true);
    const titleOf = (taskId: string) => e.record.snapshot(taskId).task?.title;
    expect([titleOf(onA), titleOf(onB), titleOf(onDefault)]).toEqual([
      "Named under its own",
      "Named under its own",
      "Named under the default",
    ]);

    const moved = e.subscription("Moved");
    const onMoved = await e.bot("Dee", moved.id, "");
    renameSync(moved.home, `${moved.home}-gone`);
    onTestFinished(() => rmSync(`${moved.home}-gone`, { recursive: true, force: true }));
    const asked = e.named.length;
    await e.turn(onMoved);
    expect(e.named).toHaveLength(asked);
    expect(e.record.snapshot(onMoved).task).toMatchObject({ titleSource: "first-message" });
  });

  it("starts its agent with that subscription's home, and one on the default with none", async () => {
    const e = engine({ default: [[SAY]] });
    const work = e.subscription("Work");
    e.scripts[work.home] = [[SAY]];
    const onWork = await e.bot("Ada", work.id);
    const onDefault = await e.bot("Bob");
    await e.turn(onDefault);
    expect(e.opened).toHaveLength(1);
    expect(e.opened[0]).not.toHaveProperty("home");
    expect(e.opened[0]?.env).toEqual({ ENGINE_TEST: "yes" });
    await e.turn(onWork);
    expect(e.opened[1]).toMatchObject({ home: work.home, env: { ENGINE_TEST: "yes" } });
  });

  it("starts a fresh conversation, with its line, when moved to another one and back", async () => {
    const steps = [[SAY]];
    const e = engine({ default: steps });
    const work = e.subscription("Work");
    e.scripts[work.home] = steps;
    const taskId = await e.bot("Ada");
    const botId = e.record.snapshot(taskId).task!.botId;
    const closeIdle = () => e.clock.advance(SESSION_IDLE_MS);

    await e.turn(taskId);
    closeIdle();
    await e.turn(taskId);
    // Same subscription: the conversation is carried on.
    expect(e.opened.map((input) => input.resumeSessionId)).toEqual([undefined, "session-1"]);
    expect(e.lines(taskId)).toEqual([]);

    commit(e.record, "bot.update", { botId, subscription: work.id });
    closeIdle();
    await e.turn(taskId);
    expect(e.opened[2]).not.toHaveProperty("resumeSessionId");
    expect(e.opened[2]?.home).toBe(work.home);
    expect(e.record.snapshot(taskId).task).toMatchObject({
      agentSessionId: "session-3",
      agentSubscription: work.id,
    });
    // What was said before went with it.
    expect(e.lines(taskId).map((line) => line.text)).toEqual([carriedOnLine("codex")]);

    commit(e.record, "bot.update", { botId, subscription: null });
    await e.turn(taskId);
    // Back on the default: nothing from before is resumed there either.
    expect(e.opened[3]).not.toHaveProperty("resumeSessionId");
    expect(e.opened[3]).not.toHaveProperty("home");
    expect(e.lines(taskId).map((line) => line.text)).toEqual([
      carriedOnLine("codex"),
      carriedOnLine("codex"),
    ]);
  });

  it("runs a bot moved by its subscription's removal on the one it moved to, in a fresh conversation", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const other = e.subscription("Other");
    e.scripts[work.home] = [[SAY]];
    e.scripts[other.home] = [[SAY]];
    const taskId = await e.bot("Ada", work.id);
    await e.turn(taskId);
    expect(e.opened[0]?.home).toBe(work.home);

    const removed = commit(e.record, "subscription.remove", {
      subscriptionId: work.id,
      moveBotsTo: other.id,
    });
    expect(refusal(removed)).toBeNull();
    await e.turn(taskId);
    expect(e.opened[1]).toMatchObject({ home: other.home });
    expect(e.opened[1]).not.toHaveProperty("resumeSessionId");
    expect(e.record.snapshot(taskId).task).toMatchObject({ agentSubscription: other.id });
    expect(e.lines(taskId).map((line) => line.text)).toEqual([carriedOnLine("codex")]);
  });
});

describe("the subscription a failed turn ran on", () => {
  /** A turn's begin and end as the task's events carried them, the live way a client gets them. */
  const carried = (e: ReturnType<typeof engine>, taskId: string, turnId: string) =>
    e.record
      .eventsAfter(0, { taskId })
      .filter(
        (event) =>
          (event.kind === "turn.began" || event.kind === "turn.ended") &&
          event.payload.turnId === turnId,
      )
      .map((event) => [event.kind, event.payload.subscriptionId]);

  it("a moved folder: its own kind, naming the subscription, kept after the bot moves", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const side = e.subscription("Side");
    e.scripts[side.home] = [[SAY]];
    const taskId = await e.bot("Ada", work.id);
    const botId = e.record.snapshot(taskId).task!.botId;
    renameSync(work.home, `${work.home}-moved`);
    onTestFinished(() => rmSync(`${work.home}-moved`, { recursive: true, force: true }));
    await e.turn(taskId);
    const failed = e.record.snapshot(taskId).turns.at(-1)!;
    expect(failed).toMatchObject({
      status: "failed",
      failureKind: "home-changed",
      failureMessage: homeChangedLine("Codex\u00a0·\u00a0Work", true),
      subscriptionId: work.id,
    });
    expect(carried(e, taskId, failed.id)).toEqual([
      ["turn.began", work.id],
      ["turn.ended", work.id],
    ]);

    // Moved onto Side, where its next turn runs: the earlier one still names Work.
    commit(e.record, "bot.update", { botId, subscription: side.id });
    await e.turn(taskId);
    const [before, after] = e.record.snapshot(taskId).turns.slice(-2);
    expect(before).toMatchObject({ id: failed.id, subscriptionId: work.id });
    expect(after).toMatchObject({ status: "finished", subscriptionId: side.id });
    expect(after).not.toHaveProperty("failureKind", "home-changed");
  });

  it("a usage limit: each turn names its own of two of one agent, out until the same time", async () => {
    const resetsAt = "2026-12-07T20:00:00.000Z";
    const limited: ScriptStep = {
      type: "end",
      outcome: "failed",
      failure: { kind: "usage_limit", resetsAt },
    };
    const e = engine();
    const a = e.subscription("A");
    const b = e.subscription("B");
    e.scripts[a.home] = [[limited]];
    e.scripts[b.home] = [[limited], [SAY]];
    const onA = await e.bot("Ada", a.id);
    const onB = await e.bot("Bob", b.id);
    await e.turn(onA);
    await e.turn(onB);
    const until = Date.parse(resetsAt);
    const lastOf = (taskId: string) => e.record.snapshot(taskId).turns.at(-1)!;
    expect(lastOf(onA)).toMatchObject({
      failureKind: "usage-limit",
      resetsAt: until,
      subscriptionId: a.id,
    });
    expect(lastOf(onB)).toMatchObject({
      failureKind: "usage-limit",
      resetsAt: until,
      subscriptionId: b.id,
    });
    const limitedA = lastOf(onA).id;
    expect(carried(e, onA, limitedA)).toEqual([
      ["turn.began", a.id],
      ["turn.ended", a.id],
    ]);

    // Ada moved onto B: her limited turn is still A's, and her next runs on B.
    const ada = e.record.snapshot(onA).task!.botId;
    commit(e.record, "bot.update", { botId: ada, subscription: b.id });
    await e.turn(onA);
    expect(e.record.snapshot(onA).turns.map((turn) => turn.subscriptionId)).toEqual([a.id, b.id]);
  });

  it("#2561: a bot moved to another subscription during a run: the run and its limit stay on the first", async () => {
    const resetsAt = "2026-12-07T20:00:00.000Z";
    const paused = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const limited = new ScriptedAgent({
      turns: [
        [
          { type: "pause", ms: 1 },
          { type: "end", outcome: "failed", failure: { kind: "usage_limit", resetsAt } },
        ],
      ],
      clock: {
        sleep: () => {
          paused.resolve();
          return proceed.promise;
        },
      },
    });
    const scripts: Scripts = {};
    const byHome = agentByHome(scripts);
    let workHome: string | undefined;
    const e = engine(scripts, {
      ...byHome.adapter,
      openSession: (input) =>
        (input.home === workHome ? limited : byHome.adapter).openSession(input),
    });
    const work = e.subscription("Work");
    const side = e.subscription("Side");
    workHome = work.home;
    scripts[side.home] = [[SAY]];
    const taskId = await e.bot("Ada", work.id);
    const botId = e.record.snapshot(taskId).task!.botId;
    const running = e.turn(taskId);
    await paused.promise;
    try {
      expect(refusal(commit(e.record, "bot.update", { botId, subscription: side.id }))).toBeNull();
      expect(e.record.snapshot(taskId).turns.at(-1)).toMatchObject({
        status: "running",
        subscriptionId: work.id,
      });
    } finally {
      proceed.resolve();
    }
    await running;
    const first = e.record.snapshot(taskId).turns.at(-1)!;
    expect(first).toMatchObject({ failureKind: "usage-limit", subscriptionId: work.id });
    expect(carried(e, taskId, first.id)).toEqual([
      ["turn.began", work.id],
      ["turn.ended", work.id],
    ]);
    const outOf = (id: string) =>
      e.record.shell(e.clock.now()).subscriptions.find((each) => each.id === id)?.out;
    expect(outOf(work.id)).toEqual({ until: Date.parse(resetsAt), skips: true });
    expect(outOf(side.id)).toBeNull();

    await e.turn(taskId);
    expect(e.record.snapshot(taskId).turns.at(-1)).toMatchObject({
      status: "finished",
      subscriptionId: side.id,
    });
    expect(outOf(work.id)).toEqual({ until: Date.parse(resetsAt), skips: true });
  });

  it("an engine restart's end keeps it; a turn that never began names none", async () => {
    const e = engine();
    const work = e.subscription("Work");
    const taskId = await e.bot("Ada", work.id);
    commit(e.record, "message.send", { taskId, text: "Hello" });
    const [queued] = e.record.snapshot(taskId).turns;
    expect(queued).not.toHaveProperty("subscriptionId");
    commit(e.record, "turn.begin", { turnId: queued!.id, subscriptionId: work.id });
    // Its input given: a restart ends it, never giving it again.
    commit(e.record, "turn.hand", { turnId: queued!.id });
    commit(e.record, "turns.recover", {});
    expect(e.record.snapshot(taskId).turns[0]).toMatchObject({
      status: "stopped",
      failureKind: "engine-restarted",
      subscriptionId: work.id,
    });
    expect(carried(e, taskId, queued!.id)).toEqual([
      ["turn.began", work.id],
      ["turn.ended", work.id],
    ]);
  });
});

describe("migration 34", () => {
  it("#2561: keeps every turn as it was, one that runs or waits too, naming no subscription, and takes a moved folder's kind", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    // The turns' table as schema 33 had it, once the later migrations are undone.
    db.exec(`
      PRAGMA foreign_keys = OFF;
      ${BEFORE_MADE_HOME}
      DROP TABLE turns;
      CREATE TABLE turns (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL REFERENCES tasks (id),
        message_id TEXT NOT NULL,
        status TEXT NOT NULL
          CHECK (status IN ('queued', 'running', 'finished', 'stopped', 'failed')),
        can_steer INTEGER NOT NULL DEFAULT 0,
        stop_requested INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        started_at INTEGER,
        ended_at INTEGER,
        failure_kind TEXT CHECK (failure_kind IN ('usage-limit', 'not-found', 'not-signed-in',
          'process-ended', 'engine-restarted', 'model-refused', 'other')),
        failure_message TEXT,
        resets_at INTEGER,
        stop_reason TEXT CHECK (stop_reason IN ('limit')),
        failure_detail TEXT
      );
      CREATE INDEX turns_by_task ON turns (task_id, status);
      INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence)
        VALUES ('t1', 'bot-1', 'Plan', 'idle', 1, 1, 0);
      INSERT INTO turns (id, task_id, message_id, status, can_steer, stop_requested, created_at,
          started_at, ended_at, failure_kind, failure_message, resets_at, stop_reason,
          failure_detail)
        VALUES
          ('u1', 't1', 'm1', 'failed', 1, 0, 1, 2, 3, 'usage-limit', 'Out.', 4000, NULL, NULL),
          ('u2', 't1', 'm2', 'stopped', 0, 1, 5, 6, 7, NULL, NULL, NULL, 'limit', NULL),
          ('u3', 't1', 'm3', 'failed', 0, 0, 8, 9, 10, 'model-refused', 'No.', NULL, NULL, 'x'),
          ('u4', 't1', 'm4', 'running', 1, 0, 11, 12, NULL, NULL, NULL, NULL, NULL, NULL),
          ('u5', 't1', 'm5', 'queued', 0, 0, 13, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
      INSERT INTO items (turn_id, id, task_id, kind, status, title, detail_json, ordinal)
        VALUES
          ('u1', 'r', 't1', 'action', 'completed', 'Read', '{}', 1),
          ('u4', 'w', 't1', 'action', 'running', 'Write', '{}', 1);
      INSERT INTO requests (turn_id, id, task_id, kind, prompt, options_json, status, created_at)
        VALUES ('u4', 'q', 't1', 'question', 'Which?', '[]', 'open', 12);
      ALTER TABLE bots DROP COLUMN model_subscription;
      UPDATE meta SET value = '33' WHERE key = 'schema_version';
    `);
    const before = db.prepare("SELECT * FROM turns ORDER BY id").all();
    const ofTurns = (on: DatabaseSync) =>
      ["items", "requests"].map((table) =>
        on.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
      );
    const others = ofTurns(db);
    db.close();

    testRecord(path).close();
    const after = new DatabaseSync(path);
    onTestFinished(() => after.close());
    expect(after.prepare("SELECT * FROM turns ORDER BY id").all()).toEqual(
      // Migration 35's, 45's and 55's columns, and those from `CHAT_MIGRATION` on, at their
      // defaults, come with them.
      before.map((row) => ({
        ...row,
        subscription_id: null,
        failure_choice: null,
        works_on: null,
        recovery_json: null,
        read_service: 0,
        used_account: 0,
        read_unproven: 0,
        files_before: null,
      })),
    );
    // What names a turn still does, one that runs or waits included.
    expect(others.map((rows) => rows.length)).toEqual([2, 1]);
    expect(ofTurns(after)).toMatchObject(others);
    expect(after.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    after
      .prepare(
        "UPDATE turns SET failure_kind = 'home-changed', subscription_id = 'w' WHERE id = 'u1'",
      )
      .run();
    expect(after.prepare("SELECT failure_kind FROM turns WHERE id = 'u1'").get()).toEqual({
      failure_kind: "home-changed",
    });
    expect(() =>
      after.prepare("UPDATE turns SET failure_kind = 'made-up' WHERE id = 'u1'").run(),
    ).toThrow();
  });
});

describe("limits", () => {
  const seen = (record: EngineRecord) =>
    record.eventsAfter(0).filter((event) => event.kind === "subscription.limits.seen");

  const window = (id: string, usedPercent: number) => ({ id, usedPercent });
  const at = Date.parse("2026-12-07T19:00:00.000Z");
  const storedOf = (record: EngineRecord, time = at, id = "codex") =>
    record.shell(time).subscriptions.find((each) => each.id === id)?.limits;
  const report = (record: EngineRecord, time: number, limits: Payload) =>
    commit(record, "subscription.limits", { subscriptionId: "codex", limits }, time).events;
  const measured = (id: string, value: number, recordedAt: number) => ({
    id,
    usedPercent: value,
    recordedAt,
    reading: { value, unit: "percent" },
  });

  it("#3609: records each single-window change on its own Claude Code subscription", async () => {
    const step = (id: string, value: number): ScriptStep => ({
      type: "limits",
      limits: { windows: [window(id, value)] },
    });
    const scripts = {
      default: [
        [step("five_hour", 10), SAY],
        [step("seven_day", 40), SAY],
        [step("five_hour", 20.25), SAY],
      ],
    };
    const e = engine(scripts, { ...agentByHome(scripts).adapter, kind: "claude" });
    const task = await e.bot("Iris");
    await e.turn(task);
    e.clock.advance(100);
    await e.turn(task);
    const weeklyAt = e.clock.now();
    e.clock.advance(100);
    await e.turn(task);
    expect(storedOf(e.record, e.clock.now(), "claude")).toEqual({
      windows: [measured("five_hour", 20.25, e.clock.now()), measured("seven_day", 40, weeklyAt)],
      seenAt: e.clock.now(),
    });
    expect(storedOf(e.record)).toBeNull();
    expect(seen(e.record)).toHaveLength(3);
  });

  it("#3609: keeps equal-length Codex windows distinct across sessions and partial reports", async () => {
    const primary = { ...window("primary", 10), windowMinutes: 300 };
    const secondary = { ...window("secondary", 40), windowMinutes: 300 };
    const e = engine({
      default: [[{ type: "limits", limits: { windows: [primary, secondary], plan: "plus" } }, SAY]],
    });
    const first = await e.bot("Ada");
    const second = await e.bot("Bob");
    await e.turn(first);
    const firstAt = e.clock.now();
    e.clock.advance(100);
    e.scripts.default = [
      [{ type: "limits", limits: { windows: [{ ...primary, usedPercent: 20 }] } }, SAY],
    ];
    await e.turn(second);
    expect(storedOf(e.record)).toEqual({
      windows: [
        { ...measured("primary", 20, e.clock.now()), windowMinutes: 300 },
        { ...measured("secondary", 40, firstAt), windowMinutes: 300 },
      ],
      plan: "plus",
      seenAt: e.clock.now(),
    });
    expect(seen(e.record)).toHaveLength(2);
  });

  it("#3609: repeats, reordering and a plan change leave each unchanged window's time alone", () => {
    const record = testRecord();
    const primary = window("primary", 10);
    const secondary = window("secondary", 40);
    expect(report(record, at, { windows: [secondary, primary], plan: "plus" })).toHaveLength(1);
    expect(report(record, at + 1, { windows: [primary, secondary], plan: "plus" })).toEqual([]);
    expect(report(record, at + 2, { windows: [secondary] })).toEqual([]);
    report(record, at + 3, { windows: [secondary, window("primary", 30)] });
    report(record, at + 4, { windows: [], plan: "pro" });
    expect(storedOf(record, at + 4)).toEqual({
      windows: [measured("primary", 30, at + 3), measured("secondary", 40, at)],
      plan: "pro",
      seenAt: at + 4,
    });
  });

  it("#3609: a window without a percentage replaces a reading without inventing a value or unit", () => {
    const record = testRecord();
    report(record, at, { windows: [window("primary", 99.6)] });
    const descriptor = { id: "primary", windowMinutes: 300, resetsAt: "2026-12-07T20:00:00Z" };
    report(record, at + 1, { windows: [descriptor] });
    expect(storedOf(record, at + 1)?.windows).toEqual([{ ...descriptor, recordedAt: at + 1 }]);
    expect(record.shell(at + 1).subscriptions[0]?.out).toBeNull();
  });

  it("#3609: confirming another folder retires old readings and accepts an earlier reset", () => {
    const record = testRecord();
    const home = join(folder("usage-"), "work");
    mkdirSync(home);
    const subscriptionId = madeId(
      commit(record, "subscription.add", { agent: "codex", name: "Work", home }),
    );
    const current = () => storedOf(record, at + 10, subscriptionId);
    const confirm = () => commit(record, "subscription.home.confirm", { subscriptionId }, at + 2);
    const reading = (time: number, usedPercent: number, resetsAt: string) =>
      commit(
        record,
        "subscription.limits",
        {
          subscriptionId,
          limits: { windows: [{ id: "secondary", usedPercent, resetsAt }] },
        },
        time,
      );
    reading(at, 95, "2026-12-14T12:00:00Z");
    const before = current();
    expect(before?.windows[0]?.usedPercent).toBe(95);
    confirm();
    expect(current()).toEqual(before);

    renameSync(home, home + "-old");
    mkdirSync(home);
    expect(confirm().events[0]?.kind).toBe("subscription.home.confirmed");
    expect.soft(current()).toBeNull();
    const earlier = "2026-12-12T12:00:00Z";
    reading(at + 3, 10, earlier);
    expect(current()?.windows).toEqual([
      { ...measured("secondary", 10, at + 3), resetsAt: earlier },
    ]);
  });

  it("#3609: a session still open on the old folder cannot report limits for its replacement", async () => {
    const paused = Promise.withResolvers<void>();
    const proceed = Promise.withResolvers<void>();
    const old = new ScriptedAgent({
      turns: [[{ type: "pause", ms: 1 }, { type: "limits", limits: limits(95) }, SAY]],
      clock: {
        sleep: () => {
          paused.resolve();
          return proceed.promise;
        },
      },
    });
    const e = engine(
      {},
      { ...agentByHome({}).adapter, openSession: (input) => old.openSession(input) },
    );
    const home = join(folder("usage-"), "work");
    mkdirSync(home);
    const subscriptionId = madeId(
      commit(e.record, "subscription.add", { agent: "codex", name: "Work", home }),
    );
    const task = await e.bot("Ada", subscriptionId);
    const running = e.turn(task);
    await paused.promise;
    try {
      renameSync(home, home + "-old");
      mkdirSync(home);
      const change = commit(e.record, "subscription.home.confirm", { subscriptionId });
      expect(change.events[0]?.kind).toBe("subscription.home.confirmed");
      commit(
        e.record,
        "subscription.limits",
        { subscriptionId, limits: limits(10) },
        e.clock.now(),
      );
    } finally {
      proceed.resolve();
    }
    await running;
    expect(seen(e.record)).toHaveLength(1);
    expect(storedOf(e.record, e.clock.now(), subscriptionId)?.windows[0]?.usedPercent).toBe(10);
  });

  it("#3609: a late period cannot replace a later reset and a passed reset retires the reading", () => {
    const record = testRecord();
    const reset = at + 3600000;
    const current = { ...window("primary", 100), resetsAt: new Date(reset).toISOString() };
    const earlier = { ...window("primary", 3), resetsAt: new Date(reset - 60_001).toISOString() };
    report(record, at, { windows: [current, window("secondary", 0)] });
    expect(report(record, at + 1, { windows: [earlier] })).toEqual([]);
    expect(storedOf(record, reset - 1)?.windows[0]).toEqual({
      ...measured("primary", 100, at),
      resetsAt: current.resetsAt,
    });
    expect(record.shell(reset - 1).subscriptions[0]?.out).toBeNull();
    expect(storedOf(record, reset)?.windows).toEqual([measured("secondary", 0, at)]);
    expect(report(record, reset, { windows: [current] })).toEqual([]);
    report(record, reset + 1, { windows: [{ ...current, resetsAt: "2026-12-07T22:00:00+01:00" }] });
    expect(storedOf(record, reset + 1)?.windows[0]).toMatchObject(
      measured("primary", 100, reset + 1),
    );
  });

  it("#3609: invalid numbers and implausible or unzoned dates cannot displace a valid reading", () => {
    const record = testRecord();
    const primary = window("primary", 30);
    report(record, at, { windows: [primary] });
    for (const bad of [
      ...[NaN, Infinity, -1, 101, "4"].map((usedPercent) => ({ usedPercent })),
      ...[-1, 0, 0.5, Infinity, 1e12].map((windowMinutes) => ({ windowMinutes })),
      ...[0, -1, Infinity].map((denominator) => ({ denominator })),
      ...[
        "soon",
        "2027-02-29T12:00:00Z",
        "2026-12-07T20:00:00",
        "2026-12-09T20:00:00+23:00",
        "2099-12-07T20:00:00Z",
        "9999-12-07T20:00:00Z",
        "1970-01-01T00:00:00Z",
        "2026-12-07T20:00:00Z extra",
      ].map((resetsAt) => ({ resetsAt })),
    ]) {
      expect(report(record, at + 1, { windows: [{ ...primary, ...bad }] })).toEqual([]);
    }
    expect(storedOf(record)?.windows).toEqual([measured("primary", 30, at)]);
  });

  it("#3609: only approved window fields reach the event, stored row and shell", () => {
    const path = recordPath();
    const record = testRecord(path);
    const secret = "private-sample";
    const windows = [
      {
        ...window("primary", 12.5),
        token: secret,
        lastKnownReset: "2026-12-08T12:00:00Z",
        recordedAt: 42,
        denominator: 100,
        reading: { unit: secret, value: 1, extra: secret },
      },
      window(secret, 10),
      window("x".repeat(1024), 20),
    ];
    report(record, at, { windows, plan: secret, key: secret });
    const expected = {
      windows: [
        {
          ...measured("primary", 12.5, at),
          reading: { unit: "percent", value: 12.5, denominator: 100 },
        },
      ],
    };
    expect(seen(record)[0]?.payload).toEqual({ subscriptionId: "codex", limits: expected });
    const db = new DatabaseSync(path);
    try {
      const row = db
        .prepare("SELECT limits_json FROM subscription_state WHERE subscription_id = 'codex'")
        .get();
      expect(JSON.parse(String(row?.limits_json))).toEqual(expected);
    } finally {
      db.close();
    }
    expect(storedOf(record)).toEqual({ ...expected, seenAt: at });
    expect(JSON.stringify(record.shell(at))).not.toContain(secret);
  });

  function legacyRecord(windows: AgentLimits["windows"]) {
    const path = recordPath();
    const legacy = { windows, plan: "plus" };
    const original = testRecord(path, {
      deciders: {
        "legacy.report": () => ({
          events: [
            {
              kind: "subscription.limits.seen",
              payload: { subscriptionId: "codex", limits: legacy },
            },
          ],
          effects: [],
        }),
      },
    });
    const [event] = commit(original, "legacy.report", {}, at).events;
    original.close();
    return { path, legacy, event: event!, record: testRecord(path, { newId: randomUUID }) };
  }

  it("#3609: an implausible legacy reset is hidden and cannot outrank a new period", () => {
    const { record } = legacyRecord([
      { ...window("primary", 95), resetsAt: "2099-12-07T20:00:00Z" },
      window("secondary", 40),
    ]);
    expect.soft(storedOf(record)?.windows).toEqual([window("secondary", 40)]);
    const resetsAt = "2026-12-08T00:00:00Z";
    report(record, at + 1, { windows: [{ ...window("primary", 12), resetsAt }] });
    expect(storedOf(record, at + 1)?.windows).toEqual([
      { ...measured("primary", 12, at + 1), resetsAt },
      window("secondary", 40),
    ]);
  });

  it("#3609: an unknown reset hides the previous boundary but still rejects earlier periods after restart", () => {
    const path = recordPath();
    const record = testRecord(path);
    const later = "2026-12-07T21:00:00Z";
    const earlier = "2026-12-07T20:00:00Z";
    report(record, at, { windows: [{ ...window("primary", 35), resetsAt: later }] });
    report(record, at + 60000, { windows: [window("primary", 36)] });
    record.close();
    const reopened = testRecord(path, { newId: randomUUID });
    const expected = [measured("primary", 36, at + 60000)];
    expect(storedOf(reopened, at + 60000)?.windows).toEqual(expected);
    expect(
      report(reopened, at + 120000, {
        windows: [{ ...window("primary", 98), resetsAt: earlier }],
      }),
    ).toEqual([]);
    expect(storedOf(reopened, Date.parse(earlier))?.windows).toEqual(expected);
    const next = Date.parse(earlier) + 1;
    report(reopened, next, { windows: [{ ...window("primary", 36), resetsAt: later }] });
    expect(storedOf(reopened, next)?.windows).toEqual([
      { ...measured("primary", 36, next), resetsAt: later },
    ]);
  });

  it("#3609: rejecting a report leaves a mixed legacy row, event count and subscription time intact", () => {
    const { path, record, legacy } = legacyRecord([
      window("primary", 30),
      window("secondary", 101),
    ]);
    expect(report(record, at + 600000, { windows: [window("primary", 102)] })).toEqual([]);
    expect(seen(record)).toHaveLength(1);
    expect(storedOf(record, at + 600000)).toEqual({
      windows: [window("primary", 30)],
      plan: "plus",
      seenAt: at,
    });
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const row = db
        .prepare("SELECT limits_json FROM subscription_state WHERE subscription_id = 'codex'")
        .get();
      expect(JSON.parse(String(row?.limits_json))).toEqual(legacy);
    } finally {
      db.close();
    }
  });

  it("#3609: a reset with another zone spelling is the same observation on the wire", async () => {
    const record = testRecord();
    const primary = { ...window("primary", 10), resetsAt: "2026-12-07T20:00:00Z" };
    report(record, at, { windows: [primary, window("secondary", 40)] });
    report(record, at + 100, { windows: [{ ...primary, usedPercent: 12.5 }] });
    const repeat = report(record, at + 200, {
      windows: [{ ...primary, usedPercent: 12.5, resetsAt: "2026-12-07T21:00:00+01:00" }],
    });
    const clock = manualClock();
    clock.advance(at + 200);
    const peer = await owner((await serve(record, { clock })).port);
    peer.send({ t: "follow", stream: "shell" });
    const shell = (await peer.next()) as unknown as Shell;
    expect(shell.subscriptions.find((item) => item.id === "codex")?.limits).toEqual({
      windows: [
        { ...measured("primary", 12.5, at + 100), resetsAt: primary.resetsAt },
        measured("secondary", 40, at),
      ],
      seenAt: at + 100,
    });
    expect(repeat).toEqual([]);
  });

  it("#3609: new program identifiers and plans survive while unsafe names stay out", () => {
    const record = testRecord();
    const plan = "studio_2";
    const id = "rolling_12_hours";
    report(record, at, { windows: [window(id, 45)], plan });
    const expected = { windows: [measured(id, 45, at)], plan, seenAt: at };
    expect(storedOf(record)).toEqual(expected);
    for (const invalid of ["", "a".repeat(65), "X", "two words", "a-b", "a.b", "a/b", "a\n", "é"]) {
      expect(report(record, at + 1, { windows: [window(invalid, 99)], plan: invalid })).toEqual([]);
    }
    expect(storedOf(record)).toEqual(expected);
  });

  it("#3609: a full subscription still accepts changes to known windows and frees space at reset", () => {
    const record = testRecord();
    const windows = Array.from({ length: 64 }, (_, i) => window(`period_${i}`, 10));
    report(record, at, {
      windows: [{ ...windows[0], resetsAt: "2026-12-07T20:00:00Z" }, ...windows.slice(1)],
    });
    expect(storedOf(record)?.windows).toHaveLength(64);
    const extra = window("period_64", 50);
    expect(report(record, at + 1, { windows: [extra] })).toEqual([]);
    report(record, at + 2, { windows: [window("period_1", 20)] });
    expect(storedOf(record, at + 2)?.windows).toContainEqual(measured("period_1", 20, at + 2));
    const reset = Date.parse("2026-12-07T20:00:00Z");
    report(record, reset, { windows: [extra] });
    expect(storedOf(record, reset)?.windows).toContainEqual(measured("period_64", 50, reset));
  });

  it("#3609: restart and replay leave old windows undated until each is reported again", () => {
    const { path, legacy, event, record } = legacyRecord([
      window("primary", 10),
      window("secondary", 40),
    ]);
    expect(storedOf(record)).toEqual({ ...legacy, seenAt: at });
    const replay = new DatabaseSync(path);
    try {
      replay.exec("DELETE FROM subscription_state");
      expect(storedOf(record)).toBeNull();
      SUBSCRIPTION_PROJECTORS["subscription.limits.seen"]!(replay, event);
      expect(storedOf(record)).toEqual({ ...legacy, seenAt: at });
    } finally {
      replay.close();
    }
    report(record, at + 1, { windows: [], plan: "pro" });
    expect(storedOf(record, at + 1)).toEqual({ ...legacy, plan: "pro", seenAt: at + 1 });
    report(record, at + 2, { windows: [window("primary", 10)] });
    const expected = {
      windows: [measured("primary", 10, at + 2), window("secondary", 40)],
      plan: "pro",
      seenAt: at + 2,
    };
    expect(storedOf(record, at + 2)).toEqual(expected);
    record.close();
    expect(storedOf(testRecord(path), at + 2)).toEqual(expected);
  });

  it("commits limits a deleted task's session reported from another task's", async () => {
    const sameLimits: AgentLimits = { windows: [window("primary", 10)] };
    const listeners: ((event: AgentEvent) => void)[] = [];
    let opened = 0;
    const adapter: AgentAdapter = {
      kind: "codex",
      capabilities: () => ({
        canSteer: false,
        canResumeAfterRestart: false,
        permissionModes: [],
        hasSpeedOption: false,
      }),
      async openSession(input) {
        const turns = opened++ === 0 ? [[SAY]] : [[{ type: "limits", limits: sameLimits }, SAY]];
        const session = await new ScriptedAgent({ turns } as never).openSession(input);
        return {
          ...session,
          subscribe: (listener) => (listeners.push(listener), session.subscribe(listener)),
          startTurn: (turn) => session.startTurn(turn),
          steerTurn: (steer) => session.steerTurn(steer),
          interruptTurn: () => session.interruptTurn(),
          respond: (answer) => session.respond(answer),
          close: () => session.close(),
        };
      },
    };
    const e = engine({}, adapter);
    const gone = await e.bot("Ada");
    const other = await e.bot("Bob");
    await e.turn(gone);
    commit(e.record, "task.delete", { taskId: gone });
    // What the deleted task's session says after is about no task, and is dropped.
    listeners[0]!({ type: "limits", limits: sameLimits });
    expect(seen(e.record)).toHaveLength(0);
    await e.turn(other);
    expect(seen(e.record)).toHaveLength(1);
  });

  it("keeps the latest a session reports, once, and shows none for one never run", async () => {
    const e = engine({
      // Each session plays these from the first.
      default: [
        [
          { type: "limits", limits: limits(10, "plus") },
          { type: "limits", limits: limits(10, "plus") },
          SAY,
        ],
        [{ type: "limits", limits: limits(25, "plus") }, SAY],
      ],
    });
    const work = e.subscription("Work");
    const taskId = await e.bot("Ada");
    await e.turn(taskId);
    expect(seen(e.record)).toHaveLength(1);
    e.clock.advance(SESSION_IDLE_MS);
    // A new session reporting the same limits commits nothing new.
    await e.turn(taskId);
    expect(seen(e.record)).toHaveLength(1);
    await e.turn(taskId);
    expect(seen(e.record)).toHaveLength(2);
    const shown = e.record.shell(e.clock.now()).subscriptions;
    expect(shown.find((each) => each.id === "codex")?.limits).toEqual({
      plan: "plus",
      windows: [{ ...limits(25).windows[0], ...measured("primary", 25, e.clock.now()) }],
      seenAt: e.clock.now(),
    });
    expect(shown.find((each) => each.id === work.id)?.limits).toBeNull();
    // The record keeps them only when they differ from what it has.
    const again = commit(e.record, "subscription.limits", {
      subscriptionId: "codex",
      limits: limits(25, "plus"),
    });
    expect(again.events).toEqual([]);
  });

  it("#3609: concurrent subscriptions on the same plan keep their own readings", async () => {
    const asking: ScriptStep = { type: "ask", id: "q", kind: "question", prompt: "Go on?" };
    const one = { type: "limits", limits: limits(10, "plus") } as const;
    const two = { type: "limits", limits: limits(90, "plus") } as const;
    const homes = { a: folder("codex-a-"), b: folder("codex-b-") };
    const e = engine({ [homes.a]: [[one, asking]], [homes.b]: [[two, asking]] });
    const a = madeId(
      commit(e.record, "subscription.add", { agent: "codex", name: "A", home: homes.a }),
    );
    const b = madeId(
      commit(e.record, "subscription.add", { agent: "codex", name: "B", home: homes.b }),
    );
    const onA = await e.bot("Ada", a);
    const onB = await e.bot("Bob", b);
    const bothAsked = new Promise<void>((resolve) => {
      let asked = 0;
      e.record.subscribe((event) => {
        if (event.kind === "request.changed" && ++asked === 2) resolve();
      });
    });
    e.send(onA);
    e.send(onB);
    void e.worker.drain();
    await bothAsked;
    const limitsOf = (id: string) => storedOf(e.record, e.clock.now(), id)?.windows[0];
    expect(limitsOf(a)).toMatchObject(measured("primary", 10, e.clock.now()));
    expect(limitsOf(b)).toMatchObject(measured("primary", 90, e.clock.now()));
    expect(limitsOf("codex")).toBeUndefined();
  });

  it("takes a reset time only with its zone, rather than guess the computer's", async () => {
    const limited = (resetsAt: string): ScriptStep => ({
      type: "end",
      outcome: "failed",
      failure: { kind: "usage_limit", resetsAt },
    });
    const e = engine({
      default: [[limited("2026-12-07T20:00:00")], [limited("2026-12-07T21:00:00+01:00")]],
    });
    const taskId = await e.bot("Ada");
    const outOfDefault = () =>
      e.record.shell(0).subscriptions.find((each) => each.id === "codex")?.out;
    await e.turn(taskId);
    expect(e.record.snapshot(taskId).turns.at(-1)?.resetsAt).toBeNull();
    expect(outOfDefault()).toEqual({ until: null });
    await e.turn(taskId);
    const until = Date.parse("2026-12-07T20:00:00Z");
    expect(e.record.snapshot(taskId).turns.at(-1)?.resetsAt).toBe(until);
    expect(outOfDefault()).toEqual({ until, skips: true });
  });

  it("marks only the subscription a turn hit a usage limit on, until it resets or answers", async () => {
    const resetsAt = "2026-12-07T20:00:00.000Z";
    const until = Date.parse(resetsAt);
    const limited: ScriptStep = {
      type: "end",
      outcome: "failed",
      failure: { kind: "usage_limit", resetsAt },
    };
    const homes = { work: folder("codex-work-") };
    const e = engine({
      default: [[SAY]],
      [homes.work]: [
        [limited],
        [SAY],
        [{ type: "end", outcome: "failed", failure: { kind: "usage_limit" } }],
      ],
    });
    const work = madeId(
      commit(e.record, "subscription.add", { agent: "codex", name: "Work", home: homes.work }),
    );
    const onWork = await e.bot("Ada", work);
    const onDefault = await e.bot("Bob");
    const outOf = (id: string, at = until - 1) =>
      e.record.shell(at).subscriptions.find((each) => each.id === id)?.out;

    await e.turn(onWork);
    expect(outOf(work)).toEqual({ until, skips: true });
    expect(outOf("codex")).toBeNull();
    // Shown no longer once the time has passed.
    expect(outOf(work, until)).toBeNull();
    // A bot on another subscription goes on.
    await e.turn(onDefault);
    expect(e.record.snapshot(onDefault).turns.at(-1)?.status).toBe("finished");
    expect(outOf(work)).toEqual({ until, skips: true });
    // A later turn on it that is answered clears the mark.
    await e.turn(onWork);
    expect(outOf(work)).toBeNull();
    // With no reset time it stays until a turn on it is answered.
    await e.turn(onWork);
    expect(outOf(work, until + 1)).toEqual({ until: null });
  });
});

describe("migration 11", () => {
  it("puts every bot behind its agent's default and changes nothing else about it", () => {
    const path = recordPath();
    testRecord(path).close();
    const db = new DatabaseSync(path);
    db.exec(`
      INSERT INTO bots (id, name, picture_json, agent, model, effort, permissions, created_at, status)
        VALUES ('ada', 'Ada', '"picture.png"', 'claude', 'opus', 'high', 'ask', 5, 'removed');
      INSERT INTO tasks (id, bot_id, title, status, created_at, updated_at, last_sequence,
          agent_session_id)
        VALUES ('t1', 'ada', 'Plan', 'idle', 1, 1, 0, 'conversation-1');
      ${BEFORE_SUBSCRIPTIONS}
      UPDATE meta SET value = '10' WHERE key = 'schema_version';
    `);
    const before = db.prepare("SELECT * FROM bots ORDER BY id").all();
    db.close();

    const record = testRecord(path);
    const after = new DatabaseSync(path);
    onTestFinished(() => after.close());
    const rows = after.prepare("SELECT * FROM bots ORDER BY id").all();
    // Migration 15's, 18's, 21's, 24's, 28's, 45's, 60's, 61's, 65's, 66's, 78's, 87's, 88's, 89's,
    // 90's, 91's and `ASK_FIRST_MIGRATION`'s columns, at their defaults, come with the rest, and 25's count, 1 for a bot with a
    // picture.
    const commands = {
      commands_json: null,
      commands_at: null,
      commands_under: null,
      commands_rev: 0,
      client_changed: 0,
      label: null,
      closed_to_json: null,
      model_subscription: null,
      works_on: null,
      subscription_chosen: 1,
      can_use_mac: 0,
      mac_view_only: 0,
      mac_level_change: null,
      uses_profile: 1,
      rules_json: null,
      ask_first_json: null,
      tools_json: null,
      allowed_json: null,
      allowed_at_json: null,
      kept_always_json: null,
      bot_sequence: 0,
      grant_since: 0,
      instructions_rev: 0,
      arrival_unconfirmed: 0,
      arrived: 0,
      runs_a_day: null,
      arrival_join: null,
      week_tokens: null,
      week_pause: 1,
      week_until: null,
      week_told_at: null,
      week_told_tokens: null,
      week_skipped_at: null,
      week_skipped_tokens: null,
      week_uncounted_at: null,
    };
    expect(rows).toEqual(
      before.map((row) => ({
        ...row,
        subscription: String(row.agent),
        fast: 0,
        ...commands,
        picture_rev: row.picture_json === "null" ? 0 : 1,
      })),
    );
    expect(record.shell().bots.map((bot) => [bot.id, bot.subscription])).toEqual([
      ["bot-1", "codex"],
      ["ada", "claude"],
    ]);
    expect(record.snapshot("t1").task).toMatchObject({
      agentSessionId: "conversation-1",
      agentSubscription: "claude",
    });
  });
});

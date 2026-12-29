// Each subscription row on Providers says its own sign-in and its own used-up mark, from what the
// engine carries of that subscription alone: a named one's from looks of its own folder, never its
// agent's; an agent's own as its agent's row says.
import { realpathSync, renameSync } from "node:fs";
import { join } from "node:path";
import type { AgentLook } from "@clawtrate/agents";
import { initialState } from "@clawtrate/core";
import type { Shell, ShellAgent, ShellSubscription } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOOK_AGAIN_MS } from "../../engine/src/agents/setup.ts";
import { foldAccounts } from "../src/fold/accounts.ts";
import {
  ACCOUNT_COMMANDS,
  NAMED_LOOKS_AT_ONCE,
  NAMED_LOOKS_MAX,
} from "../src/commands/accounts.ts";
import { accountIdOf } from "../src/index.ts";
import { connected, engine, peer, until } from "./engine.ts";

const READ = { gatewayId: "engine", target: 1, connectedAt: 9 };

const own = (agent: "claude" | "codex"): ShellSubscription => ({
  id: agent,
  agent,
  name: "Default",
  isDefault: true,
  homeChanged: false,
  limits: null,
  out: null,
  models: [],
  modelsListed: false,
  modelsAt: null,
});
const named = (id: string, more: Partial<ShellSubscription> = {}): ShellSubscription => ({
  ...own("claude"),
  id,
  name: id,
  home: `/${id}`,
  isDefault: false,
  ...more,
});
const shellOf = (subscriptions: ShellSubscription[]): Shell => ({
  sequence: 1,
  tasks: [],
  bots: [],
  subscriptions,
  agents: [],
});
const agentRow = (agent: "claude" | "codex", state: ShellAgent["state"]): ShellAgent => ({
  agent,
  state,
  models: [],
  modelsListed: false,
  modelsAt: null,
  lookedAt: 1,
  canInstall: false,
  canSignIn: false,
  installCommand: null,
  signInCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
});
const fold = (subscriptions: ShellSubscription[]) =>
  foldAccounts(initialState, shellOf(subscriptions), READ, 10).accounts.accounts;

describe("a subscription row's own state on the engine", () => {
  it("a named one carries its own sign-in, never its agent's; an agent's own carries none", () => {
    const signIn = { signingIn: false, lastSignIn: null };
    const rows = fold([
      { ...own("claude"), state: "not-signed-in", ...signIn },
      named("work", { state: "unchecked", ...signIn }),
      named("home", { state: "not-signed-in", ...signIn }),
      named("side", { state: "ready", ...signIn }),
    ]);
    expect(rows.map((each) => [each.id, each.ownSignIn])).toEqual([
      ["claude:claude", undefined],
      ["claude:work", "unchecked"],
      ["claude:home", "not-signed-in"],
      ["claude:side", "ready"],
    ]);
  });

  it("#6507: a named one carries when its own look ended; from an engine that gives none, nothing", () => {
    const signIn = { state: "ready" as const, signingIn: false, lastSignIn: null };
    const rows = fold([
      { ...own("claude"), ...signIn },
      named("work", { ...signIn, lookedAt: 7 }),
      named("home", signIn),
    ]);
    expect(rows.map((each) => each.ownLookedAt)).toEqual([undefined, 7, undefined]);
    expect(rows[2]).not.toHaveProperty("ownLookedAt");
  });

  it("#7464: signed in without a paid plan still means the program is installed", () => {
    const signIn = {
      state: "needs-plan",
      signingIn: false,
      lastSignIn: null,
      namesNoPaidPlan: true,
    } as const;
    const shell = shellOf([{ ...own("claude"), ...signIn }, named("work", signIn)]);
    shell.agents = [agentRow("claude", "needs-plan")];
    const [agent, work] = foldAccounts(initialState, shell, READ, 10).accounts.accounts;
    expect(agent).toMatchObject({ status: "ok", namesNoPaidPlan: true });
    expect(work).toMatchObject({ ownSignIn: "needs-plan", namesNoPaidPlan: true });
  });

  it("#7464: a row says that no paid plan was named only where the engine does", () => {
    const signIn = { state: "ready" as const, signingIn: false, lastSignIn: null };
    const rows = fold([
      { ...own("claude"), ...signIn, namesNoPaidPlan: true },
      named("work", { ...signIn, namesNoPaidPlan: true }),
      named("home", signIn),
    ]);
    expect(rows.map((each) => each.namesNoPaidPlan)).toEqual([true, true, undefined]);
    expect(rows[2]).not.toHaveProperty("namesNoPaidPlan");
  });

  it("a named one's unreachable sign-in carries its reason; a confirmed one none", () => {
    const signIn = { signingIn: false, lastSignIn: null };
    const rows = fold([
      named("work", { state: "not-signed-in", signedOutBecause: "unreachable", ...signIn }),
      named("home", { state: "not-signed-in", ...signIn }),
    ]);
    expect(rows.map((each) => [each.ownSignIn, each.ownSignedOutBecause])).toEqual([
      ["not-signed-in", "unreachable"],
      ["not-signed-in", undefined],
    ]);
  });

  it("a named one's program is placed on the computer by its own finished look, else as its agent's", () => {
    const signIn = { signingIn: false, lastSignIn: null };
    const shell = (state: "ready" | "not-found" | "unchecked", found: "ready" | "not-found") =>
      foldAccounts(
        initialState,
        {
          ...shellOf([own("claude"), named("work", { state, ...signIn })]),
          agents: [agentRow("claude", found)],
        },
        READ,
        10,
      ).accounts.accounts[1]?.detail;
    expect(shell("not-found", "ready")).toBe("Through Claude Code.");
    expect(shell("ready", "not-found")).toBe("Through Claude Code on this computer.");
    // Not looked at on its own folder yet (only Providers asks): as its agent's.
    expect(shell("unchecked", "ready")).toBe("Through Claude Code on this computer.");
    expect(shell("unchecked", "not-found")).toBe("Through Claude Code.");
    // From an engine that doesn't say, as its agent's.
    const older = (found: "ready" | "not-found") =>
      foldAccounts(
        initialState,
        { ...shellOf([own("claude"), named("work")]), agents: [agentRow("claude", found)] },
        READ,
        10,
      ).accounts.accounts[1]?.detail;
    expect(older("ready")).toBe("Through Claude Code on this computer.");
    expect(older("not-found")).toBe("Through Claude Code.");
  });

  it("from an engine that doesn't say, a named one carries nothing of its own", () => {
    expect(fold([named("work")])[0]).not.toHaveProperty("ownSignIn");
  });

  it("a named one's plan is its own look's first, else its sessions'", () => {
    const limits: ShellSubscription["limits"] = { plan: "pro", windows: [], seenAt: 1 };
    const signIn = { state: "ready" as const, signingIn: false, lastSignIn: null };
    expect(fold([named("work", { ...signIn, plan: "max", limits })])[0]?.plan).toBe("max");
    expect(fold([named("work", { limits })])[0]?.plan).toBe("pro");
  });

  it("its used-up mark is its own: until its reset, or for now, and none on another of its agent's", () => {
    const rows = fold([
      { ...own("claude"), out: { until: 5_000 } },
      named("work"),
      named("side", { out: { until: null } }),
    ]);
    expect(rows.map((each) => [each.id, each.out])).toEqual([
      ["claude:claude", { until: 5_000 }],
      ["claude:work", undefined],
      ["claude:side", { until: null }],
    ]);
  });
});

describe("Refresh on the engine", () => {
  /** An engine whose added subscriptions are looked at by the scripted `look`, counted by folder. */
  async function withNamed(count: number, signedIn: (home: string) => boolean) {
    const looked = new Map<string, number>();
    const homes: string[] = [];
    const look = async (input: { home?: string }): Promise<AgentLook> => {
      if (input.home !== undefined) looked.set(input.home, (looked.get(input.home) ?? 0) + 1);
      return { found: true, signedIn: input.home === undefined ? true : signedIn(input.home) };
    };
    const { address, clock } = await engine([], { look });
    const me = await peer(address);
    await connected(me.client);
    const ids: string[] = [];
    for (let n = 0; n < count; n++) {
      const home = realpathSync(tempDir(`provider-rows-${n}-`));
      homes.push(home);
      const { made } = await me.client.command("subscription.add", {
        agent: "codex",
        name: `Work ${n + 1}`,
        home,
      });
      ids.push(accountIdOf({ agent: "codex", id: made[0]! }));
    }
    await until(me.client, () =>
      ids.every((id) => me.client.state.accounts.accounts.some((each) => each.id === id)),
    );
    const row = (id: string) => me.client.state.accounts.accounts.find((each) => each.id === id);
    return { me, clock, ids, homes, looked, row };
  }

  it("from first run, New bot and every other screen, Refresh looks at no added subscription's folder", async () => {
    const { me, clock, looked } = await withNamed(2, () => true);
    looked.clear();
    clock.advance(LOOK_AGAIN_MS);
    // The Refresh first run, New bot, bot settings, models and Check again send.
    await me.apply({ type: "refreshAccounts" });
    expect([...looked.values()]).toEqual([]);
  });

  it("from Providers, looks at each added subscription once on its own folder, and its row says what that look found", async () => {
    let signedIn = false;
    const { me, clock, ids, homes, looked, row } = await withNamed(2, () => signedIn);
    looked.clear();
    clock.advance(LOOK_AGAIN_MS);
    await me.apply({ type: "refreshAccounts", named: true });
    expect(homes.map((home) => looked.get(home))).toEqual([1, 1]);
    await until(me.client, () => ids.every((id) => row(id)?.ownSignIn === "not-signed-in"));
    expect(row("codex:codex")?.status).toBe("ok");
    expect(row("codex:codex")).not.toHaveProperty("ownSignIn");

    signedIn = true;
    clock.advance(LOOK_AGAIN_MS);
    await me.apply({ type: "refreshAccounts", named: true });
    await until(me.client, () => ids.every((id) => row(id)?.ownSignIn === "ready"));
  });

  it("#4119: one added with the engine's own folder is never signed in until a look finds it so, and signed out after that", async () => {
    let signedIn = false;
    const { me, clock, row, ids } = await withNamed(1, () => signedIn);
    const { made } = await me.client.command("subscription.add", { agent: "codex", name: "Side" });
    const side = accountIdOf({ agent: "codex", id: made[0]! });
    await until(me.client, () => row(side)?.neverSignedIn === true);
    const look = async (state: string) => {
      clock.advance(LOOK_AGAIN_MS);
      await me.apply({ type: "refreshAccounts", named: true });
      await until(me.client, () => [side, ids[0]!].every((id) => row(id)?.ownSignIn === state));
    };
    await look("not-signed-in");
    expect(row(side)?.neverSignedIn).toBe(true);
    // A folder the person gave may have been signed in before: nothing is said of it.
    expect(row(ids[0]!)).not.toHaveProperty("neverSignedIn");
    signedIn = true;
    await look("ready");
    expect(row(side)).not.toHaveProperty("neverSignedIn");
    signedIn = false;
    await look("not-signed-in");
    expect(row(side)).not.toHaveProperty("neverSignedIn");
  });

  it("one look refused, as a moved folder's is, holds up none: the other's row takes its answer, the refused one's never does", async () => {
    let signedIn = true;
    const { me, clock, ids, homes, row } = await withNamed(2, () => signedIn);
    await me.apply({ type: "refreshAccounts", named: true });
    await until(me.client, () => ids.every((id) => row(id)?.ownSignIn === "ready"));
    // The first one's folder is moved away: its look is refused.
    renameSync(homes[0]!, join(tempDir("provider-rows-moved-"), "away"));
    signedIn = false;
    clock.advance(LOOK_AGAIN_MS);
    await me.apply({ type: "refreshAccounts", named: true });
    await until(me.client, () => row(ids[1]!)?.ownSignIn === "not-signed-in");
    // The engine says nothing of a folder that is no longer the one added: its row is not checked,
    // never the other's answer.
    expect(row(ids[0]!)?.ownSignIn).toBe("unchecked");
  });
});

describe("Providers' looks at added subscriptions", () => {
  /** A client with `count` added subscriptions, `s0` on, whose looks `call` answers. */
  function client(count: number, call: (payload: { subscription: string }) => Promise<unknown>) {
    const accounts = [
      { id: "codex:codex", provider: "codex", kind: "subscription", subscription: "codex" },
      ...Array.from({ length: count }, (_, n) => ({
        id: `codex:s${n}`,
        provider: "codex",
        kind: "subscription",
        subscription: `s${n}`,
      })),
    ];
    const state = {
      connection: { gatewayId: "engine", target: 1, connectedAt: 9, hello: 1 },
      accounts: { accounts },
    };
    const calls: string[] = [];
    const fake = {
      state,
      call: (kind: string, payload: { subscription?: string }) => {
        if (payload.subscription === undefined) return Promise.resolve({});
        calls.push(payload.subscription);
        return call(payload as { subscription: string });
      },
    };
    const refresh = () =>
      ACCOUNT_COMMANDS.refreshAccounts({ type: "refreshAccounts", named: true }, {
        client: fake,
      } as unknown as Parameters<typeof ACCOUNT_COMMANDS.refreshAccounts>[1]);
    /** Another welcome: the same engine and target, the same millisecond. */
    const welcome = () => {
      state.connection = { ...state.connection, hello: state.connection.hello + 1 };
    };
    return { state, calls, refresh, welcome };
  }
  const ids = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, n) => `s${from + n}`);
  const answered = async () => {
    await new Promise((done) => setTimeout(done, 1));
  };

  it("run two at a time, and at most 24 in a pass", async () => {
    let running = 0;
    let most = 0;
    const { calls, refresh } = client(40, async () => {
      running += 1;
      most = Math.max(most, running);
      await answered();
      running -= 1;
    });
    await refresh();
    expect(most).toBe(NAMED_LOOKS_AT_ONCE);
    expect(NAMED_LOOKS_AT_ONCE).toBe(2);
    expect(NAMED_LOOKS_MAX).toBe(24);
    expect(calls).toEqual(ids(0, 24));
  });

  it("two passes over 40 reach all 40, the 16 not yet looked at first on the second", async () => {
    const { calls, refresh } = client(40, answered);
    await refresh();
    const first = calls.splice(0);
    await refresh();
    expect(first).toEqual(ids(0, 24));
    expect(calls.slice(0, 16)).toEqual(ids(24, 40));
    expect(calls).toEqual([...ids(24, 40), ...ids(0, 8)]);
    expect(new Set([...first, ...calls]).size).toBe(40);
  });

  it("a welcome in the same millisecond stops the pass: nothing more is sent, and what wasn't sent comes first next", async () => {
    const held: (() => void)[] = [];
    const { calls, refresh, welcome } = client(
      6,
      () => new Promise<void>((done) => held.push(done)),
    );
    const done = refresh();
    await Promise.resolve();
    expect(calls).toEqual(["s0", "s1"]);
    welcome();
    // The two in flight finish; they start nothing.
    for (const answer of held.splice(0)) answer();
    await done;
    expect(calls).toEqual(["s0", "s1"]);
    // The next pass, on the new welcome, starts with what the cut-off one never sent.
    calls.splice(0);
    const next = refresh();
    await Promise.resolve();
    for (let n = 0; n < 6 && held.length > 0; n++) {
      for (const answer of held.splice(0)) answer();
      await answered();
    }
    await next;
    expect(calls).toEqual(["s2", "s3", "s4", "s5", "s0", "s1"]);
  });

  it("a refused look counts as its turn and starves none after it", async () => {
    const { calls, refresh } = client(30, async ({ subscription }) => {
      if (subscription === "s0")
        throw new Error("That subscription's folder has moved or changed.");
    });
    await expect(refresh()).resolves.toBeUndefined();
    expect(calls).toEqual(ids(0, 24));
    calls.splice(0);
    await refresh();
    expect(calls.slice(0, 6)).toEqual(ids(24, 30));
    expect(calls).toEqual([...ids(24, 30), ...ids(0, 18)]);
  });

  it("a second Refresh while a pass runs on the same connection starts none", async () => {
    const held: (() => void)[] = [];
    const { calls, refresh } = client(30, () => new Promise<void>((done) => held.push(done)));
    const one = refresh();
    const two = refresh();
    await Promise.resolve();
    expect(calls).toEqual(["s0", "s1"]);
    while (held.length > 0) {
      for (const answer of held.splice(0)) answer();
      await answered();
    }
    await Promise.all([one, two]);
    expect(calls).toEqual(ids(0, 24));
  });

  it("a subscription no longer listed is never sent and leaves the turns", async () => {
    const { state, calls, refresh } = client(30, answered);
    await refresh();
    calls.splice(0);
    state.accounts.accounts = state.accounts.accounts.filter((each) => each.id !== "codex:s25");
    await refresh();
    expect(calls).not.toContain("s25");
    expect(calls.slice(0, 5)).toEqual(["s24", "s26", "s27", "s28", "s29"]);
  });
});

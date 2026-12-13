// Each subscription row on Providers says its own sign-in and its own used-up mark, from what the
// engine carries of that subscription alone: a named one's from looks of its own folder, never its
// agent's; an agent's own as its agent's row says.
import { realpathSync } from "node:fs";
import type { AgentLook } from "@clawtrate/agents";
import { initialState } from "@clawtrate/core";
import type { Shell, ShellSubscription } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOOK_AGAIN_MS } from "../../engine/src/agents/setup.ts";
import { foldAccounts } from "../src/fold/accounts.ts";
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

  it("from an engine that doesn't say, a named one carries nothing of its own", () => {
    expect(fold([named("work")])[0]).not.toHaveProperty("ownSignIn");
  });

  it("a named one's plan is its own look's first, else its sessions'", () => {
    const limits = { plan: "pro", windows: [], updatedAt: 1 } as ShellSubscription["limits"];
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
  it("looks at each named subscription on its own folder, and its row says what that look found", async () => {
    const home = realpathSync(tempDir("provider-rows-"));
    let signedIn = false;
    // The agent's own is signed in; the named one's folder is not, until it is.
    const look = async (input: { home?: string }): Promise<AgentLook> => ({
      found: true,
      signedIn: input.home === home ? signedIn : true,
    });
    const { address, clock } = await engine([], { look });
    const me = await peer(address);
    await connected(me.client);
    const { made } = await me.client.command("subscription.add", {
      agent: "codex",
      name: "Work",
      home,
    });
    const id = accountIdOf({ agent: "codex", id: made[0]! });
    const row = (accountId: string) =>
      me.client.state.accounts.accounts.find((each) => each.id === accountId);
    await until(me.client, () => row(id));

    clock.advance(LOOK_AGAIN_MS);
    await me.apply({ type: "refreshAccounts" });
    await until(me.client, () => row(id)?.ownSignIn === "not-signed-in");
    expect(row("codex:codex")?.status).toBe("ok");
    expect(row("codex:codex")).not.toHaveProperty("ownSignIn");

    signedIn = true;
    clock.advance(LOOK_AGAIN_MS);
    await me.apply({ type: "refreshAccounts" });
    await until(me.client, () => row(id)?.ownSignIn === "ready");
  });
});

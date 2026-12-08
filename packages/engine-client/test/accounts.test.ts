// New bot's accounts on the engine: its subscriptions as accounts, each with the agent's default
// model, and a bot made through one of them, against a real engine in this process.
import { realpathSync } from "node:fs";
import type { AgentLook } from "@clawtrate/agents";
import type { Transcript } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOOK_AGAIN_MS } from "../../engine/src/agents/setup.ts";
import { firstBotModel } from "../../ui/src/bots/words.ts";
import { accountIdOf, DEFAULT_MODEL, defaultModelName } from "../src/index.ts";
import { engine, peer, stamp, until } from "./engine.ts";

const replied = (transcript: Transcript | undefined, text: string) =>
  transcript?.items.some(
    (item) =>
      item.role === "assistant" && item.blocks[0]?.kind === "text" && item.blocks[0].text === text,
  ) === true;

describe("accounts on the engine", () => {
  it("lists each default subscription as an account with the agent's default model", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const accounts = await until(
      me.client,
      (state) => state.accounts.status === "ready" && state.accounts,
    );

    expect(accounts.modelsStatus).toBe("ready");
    expect(accounts.readOn).toEqual({ ...stamp(me.client), connectedAt: expect.any(Number) });
    expect(accounts.accounts.map((each) => [each.id, each.provider, each.status])).toEqual([
      ["codex:codex", "codex", "ok"],
      ["claude:claude", "claude", "ok"],
    ]);
    expect(accounts.models).toEqual([
      expect.objectContaining({ provider: "codex", id: DEFAULT_MODEL, name: "Codex's default" }),
      expect.objectContaining({
        provider: "claude",
        id: DEFAULT_MODEL,
        name: "Claude Code's default",
      }),
    ]);
    expect(defaultModelName("claude")).toBe("Claude Code's default");
  });

  it("makes a bot on an added subscription as New bot sends it, with no model, and it answers", async () => {
    const { address, agent } = await engine([[{ type: "say", pieces: ["Hello", " there"] }]]);
    const me = await peer(address);
    const home = realpathSync(tempDir("engine-client-codex-"));
    const { made } = await me.client.command("subscription.add", {
      agent: "codex",
      name: "Work",
      home,
    });
    const added = accountIdOf({ agent: "codex", id: made[0]! });
    const account = await until(me.client, (state) =>
      state.accounts.accounts.find((each) => each.id === added),
    );
    expect(account).toMatchObject({ provider: "codex", label: "Work", status: "ok" });
    expect(me.client.state.accounts.accounts).toHaveLength(3);

    // New bot's own Create: the account, its provider and the one model it offers.
    const { botId } = await me.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: added,
      provider: "codex",
      model: DEFAULT_MODEL,
      effort: null,
      job: "Helps with the garden.",
      stamp: stamp(me.client),
    });
    expect(me.client.bot(botId)).toMatchObject({
      agent: "codex",
      subscription: made[0],
      model: null,
    });
    // An account named for another agent is refused before anything is sent.
    await expect(
      me.apply({
        type: "createBot",
        name: "Bea",
        avatar: null,
        account: added,
        provider: "claude",
        model: DEFAULT_MODEL,
        effort: null,
        stamp: stamp(me.client),
      }),
    ).rejects.toThrow("That account isn't listed any more.");

    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => replied(state.transcripts[key], "Hello there"));
    expect(agent.opened[0]).toMatchObject({ home });
    expect(agent.opened[0]?.model).toBeUndefined();
  });

  it("reads the agents again for Refresh, and an agent not signed in can't be chosen first", async () => {
    let found: AgentLook = { found: true, signedIn: false };
    const { address, clock } = await engine([], { look: async () => found });
    const me = await peer(address);
    const codex = () =>
      me.client.state.accounts.accounts.find((each) => each.id === "codex:codex")?.status;
    await until(me.client, (state) => state.accounts.status === "ready");
    expect(codex()).toBe("missing");
    // First setup takes only an account that can run: the signed-out one is not offered.
    expect(firstBotModel(me.client.state.accounts, "codex:codex")).toBeNull();

    // A look a moment old is answered as it was: these are later.
    found = { found: true, signedIn: true };
    clock.advance(LOOK_AGAIN_MS);
    await expect(me.apply({ type: "refreshAccounts" })).resolves.toBeUndefined();
    await until(me.client, () => codex() === "ok");
    expect(firstBotModel(me.client.state.accounts, "codex:codex")).toMatchObject({
      account: { id: "codex:codex" },
      model: DEFAULT_MODEL,
    });

    found = { found: false };
    clock.advance(LOOK_AGAIN_MS);
    await me.apply({ type: "findAccounts" });
    await until(me.client, () => codex() === "missing");
  });

  it("shows a turn that ended because the agent's program is missing as that failure", async () => {
    const { address } = await engine([
      [{ type: "end", outcome: "failed", failure: { kind: "not_found", message: "No codex." } }],
    ]);
    const me = await peer(address);
    await until(me.client, (state) => state.accounts.status === "ready");
    const { botId } = await me.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: "codex:codex",
      provider: "codex",
      model: DEFAULT_MODEL,
      effort: null,
      job: "Helps.",
      stamp: stamp(me.client),
    });
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await me.apply({ type: "openSession", key });
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find((each) => each.state === "failed"),
    );
    expect(run.error).toEqual({ message: "No codex.", kind: "not-found" });
  });
});

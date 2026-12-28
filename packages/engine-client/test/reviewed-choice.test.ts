// What a person saw a bot would run on, as one choice, through each way a bot comes to run on it:
// Create, a move to another subscription, and an import. After it is on screen, something of it goes
// or changes, and the engine holds the bot to what was seen, or makes and moves none and says what
// changed. The choice is the app's own, over the bridge's own check, to a real engine with a
// scripted OpenCode and a made-up OpenClaw home. No agent is asked anything.
import { ScriptedAgent, type AgentAdapter, type AgentModel } from "@clawtrate/agents";
import { parseBridgeCommand, type ReviewedStart } from "@clawtrate/core";
import { REVIEW_AGAIN } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { makeHome } from "../../import/test/make-home.ts";
import { reviewedStart } from "../../ui/src/bots/reviewed-start.ts";
import { bot, engine, peer, stamp, until, type Peer } from "./engine.ts";

const model = (id: string, more: Partial<AgentModel> = {}): AgentModel => ({
  ...{ id, name: id, isDefault: false, efforts: ["low", "high"], fast: false, free: false },
  ...more,
});
const SEEN = "studio/standard";
const OTHER = "harbor/large";
/** Listed with the one seen as OpenCode's default, and with another in its place. */
const LISTED = [model(SEEN, { isDefault: true }), model(OTHER)];
const ANOTHER = [model(SEEN), model(OTHER, { isDefault: true })];
type Look = { signedIn: boolean; models: AgentModel[] };

const HOWS = ["Create", "Move", "import"] as const;
type How = (typeof HOWS)[number];

async function set(how: How) {
  let look: Look = { signedIn: true, models: LISTED };
  const made = makeHome();
  const adapter = (kind: string): AgentAdapter => {
    const scripted = new ScriptedAgent({
      turns: [],
      capabilities: { modelPerSession: true, permissionModes: ["ask", "full-access"] },
    });
    return {
      kind,
      capabilities: () => scripted.capabilities(),
      look: async () => ({ found: true, ...(kind === "opencode" ? look : { signedIn: true }) }),
      openSession: () => Promise.reject(new Error("Nothing is asked of an agent here.")),
    };
  };
  const options = {
    importFrom: { home: made.root, env: { OPENCLAW_STATE_DIR: made.dir } },
    agents: new Map(["codex", "opencode"].map((kind) => [kind, adapter(kind)])),
  };
  let on = await engine([], options);
  let me!: Peer;
  const join = async () => {
    me = await peer(on.address);
    await until(me.client, (state) => state.accounts.models.some((each) => each.id === SEEN));
  };
  await join();
  const botId = how === "Move" ? await bot(me) : "";
  const permissions = how === "import" ? "full" : "ask";
  // On screen: OpenCode's own pick, as every one of the three shows it first.
  const seen = reviewedStart(me.client.state, {
    ...{ account: "opencode:opencode", provider: "opencode", model: "default", effort: "high" },
    permissions,
  })!;
  expect(seen).toMatchObject({ model: SEEN, subscription: "opencode" });
  const home = (await me.apply({ type: "importHomes" }))[0]!.id;
  const { bots } = await me.apply({ type: "importPreview", home });
  /** Goes on with `reviewed`; how it ended: the refusal's words, or none. */
  const go = async (reviewed: ReviewedStart = seen): Promise<string | undefined> => {
    const to = { account: "opencode:opencode", provider: "opencode", model: SEEN, effort: "high" };
    try {
      if (how === "Create")
        await me.apply(
          parseBridgeCommand({
            ...{ type: "createBot", name: "Ada", avatar: null, job: "Helps.", permissions, ...to },
            ...{ stamp: stamp(me.client), reviewed },
          }),
        );
      if (how === "Move")
        await me.apply(
          parseBridgeCommand({
            ...{ type: "changeBotAccount", botId, ...to, stamp: stamp(me.client), reviewed },
          }),
        );
      if (how === "import") {
        const sources = bots.map((each) => each.source);
        const agent = Object.fromEntries(sources.map((source) => [source, reviewed]));
        const start = parseBridgeCommand({ type: "importStart", home, bots: sources, agent });
        const { importId } = (await me.apply(start)) as { importId: string };
        await until(me.client, (state) => state.engineImport === undefined);
        const result = await me.apply({ type: "importResult", importId });
        return result.bots.find((each) => each.refused !== undefined)?.refused;
      }
    } catch (error) {
      return (error as Error).message;
    }
    return undefined;
  };
  return {
    seen,
    go,
    me: () => me,
    botId,
    /** OpenCode becomes `next`, as a look finds it. */
    turn: async (next: Partial<Look>) => {
      look = { ...look, ...next };
      await me.client.call("agents.look", { fresh: true });
    },
    restart: async (next: Partial<Look>) => {
      await on.close();
      look = { ...look, ...next };
      on = await engine([], { ...options, home: on.home });
      await join();
    },
    /** What each bot that runs on OpenCode runs on. */
    runs: () => {
      const { bindings } = me.client.state.accounts;
      return bindings
        .filter((each) => each.provider === "opencode")
        .map((each) => `${each.model} ${each.effort}`);
    },
    count: how === "import" ? bots.length : 1,
  };
}

describe.each(HOWS)("#6462: %s holds a bot to what the person saw", (how) => {
  const refuses = async (
    change: (at: Awaited<ReturnType<typeof set>>) => Promise<void>,
    said: string,
    again?: (seen: ReviewedStart) => ReviewedStart,
  ) => {
    const at = await set(how);
    await change(at);
    expect(await at.go(again?.(at.seen))).toContain(`${said} ${REVIEW_AGAIN}`);
    expect(at.runs()).toEqual([]);
  };
  const SAW = `${SEEN} high`;

  it("#6462: the model is gone: none, and the refusal names it", () =>
    refuses((at) => at.turn({ models: [model(OTHER, { isDefault: true })] }), `lists ${SEEN}.`));

  it("#6462: OpenCode's default is another by then: the bot is on the one seen", async () => {
    const at = await set(how);
    await at.turn({ models: ANOTHER });
    expect(await at.go()).toBeUndefined();
    await until(at.me().client, () => at.runs().length === at.count);
    expect(new Set(at.runs())).toEqual(new Set([SAW]));
  });

  it("#6462: OpenCode is signed out by then: none, and the refusal says so", () =>
    refuses(
      (at) => at.turn({ signedIn: false, models: [] }),
      "OpenCode isn't signed in any more on the subscription that was chosen.",
    ));

  it("#6462: the engine restarts with another default: the bot is on the one seen", async () => {
    const at = await set(how);
    await at.restart({ models: ANOTHER });
    expect(await at.go()).toBeUndefined();
    await until(at.me().client, () => at.runs().length === at.count);
    expect(new Set(at.runs())).toEqual(new Set([SAW]));
  });

  it("#6462: the engine restarts and the model is gone: none", () =>
    refuses(async (at) => {
      await at.restart({ models: LISTED });
      await at.turn({ models: [model(OTHER, { isDefault: true })] });
    }, `lists ${SEEN}.`));

  it("#6462: the same model has no price by then: none, though free models are on", () =>
    refuses(
      async (at) => {
        await at.me().client.command("settings.set", { freeModels: true });
        const own = "opencode/large";
        await at.turn({ models: [model(own, { isDefault: true })] });
        await at.turn({ models: [{ ...model(own, { isDefault: true }), free: undefined! }] });
      },
      "What OpenCode says opencode/large costs has changed.",
      (seen) => ({
        ...seen,
        model: "opencode/large",
      }),
    ));

  it("#6462: the effort is gone: none", () =>
    refuses(
      (at) => at.turn({ models: LISTED.map((each) => ({ ...each, efforts: ["low"] })) }),
      `${SEEN} no longer takes the effort that was chosen.`,
    ));

  it("#6462: another computer's or subscription's choice: none", async () => {
    const nothing = async () => {};
    await refuses(nothing, "This was chosen for another computer.", (seen) => ({
      ...seen,
      engine: "another",
    }));
    await refuses(
      nothing,
      "The OpenCode subscription that was chosen isn't here any more.",
      (seen) => ({ ...seen, subscription: "gone" }),
    );
  });
});

it("#6462: a bot whose Ask before changes was changed since isn't moved", async () => {
  const at = await set("Move");
  await at.me().client.command("bot.update", { botId: at.botId, permissions: "full" });
  expect(await at.go()).toContain("Whether the bot asks before changes was changed since.");
  expect(at.runs()).toEqual([]);
});

it("#6462: a typed model of OpenCode's own is one whose price isn't said, and waits for the owner", async () => {
  const at = await set("Move");
  const typed = reviewedStart(at.me().client.state, {
    ...{ account: "opencode:opencode", provider: "opencode", model: "opencode/typed" },
    ...{ effort: null, permissions: "ask", typed: true },
  })!;
  expect(typed).toMatchObject({ unlisted: true, note: expect.stringContaining("didn't say") });
  expect(await at.go(typed)).toContain("needs the owner's yes first");
  await at.me().client.command("settings.set", { freeModels: true });
  expect(await at.go(typed)).toBeUndefined();
  await until(at.me().client, () => at.runs().length === 1);
  expect(at.runs()).toEqual(["opencode/typed null"]);
});

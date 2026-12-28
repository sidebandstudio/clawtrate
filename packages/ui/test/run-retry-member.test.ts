// Try again on the card of a Member's run that ended signed out, pressed against a real engine in
// this process while the bot may have moved: the Member's app is never told which computer a bot
// works on, and can hear late that it moved at all. Stand-in people, plans and agents.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createElement } from "react";
import { expect, it } from "vitest";
import { bot, connected, engine, peer, until } from "../../engine-client/test/engine.ts";
import { otherComputer, SIGNED_IN } from "../../engine-client/test/other-computer.ts";
import { addDevice, addPerson, testRecord } from "../../engine/test/helpers.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { act, bridgeFor, create, setUpRailWorld, type Instance } from "./rail-harness.ts";

setUpRailWorld();

const SIGNED_OUT: Parameters<typeof engine>[0][number] = [
  { type: "end", outcome: "failed", failure: { kind: "not_signed_in", message: "Not signed in." } },
];
/** When the owner's sign-in was seen: after the run ended, by this file's clock. */
const SEEN = 5_000_000;

/** Sam, a Member, with a chat whose run on `plan` ended signed out; it was signed in since. */
async function signedOut(plan: "work" | "codex") {
  const first = await engine([]);
  const me = await peer(first.address);
  const botId = await bot(me);
  let id = "codex";
  if (plan === "work") {
    const home = join(first.home, "..", "work-plan");
    mkdirSync(home);
    const added = await me.client.command("subscription.add", {
      agent: "codex",
      name: "Work",
      home,
    });
    id = added.made[0]!;
    await me.client.command("bot.update", { botId, subscription: id });
  }
  me.client.stop();
  await first.close();
  const path = join(first.home, "record.sqlite");
  const sql = (use: (db: DatabaseSync) => void) => {
    const db = new DatabaseSync(path);
    use(db);
    db.close();
  };
  const record = testRecord(path);
  let credential = "";
  sql((db) => {
    addPerson(db, "sam", "member");
    credential = addDevice(record, db, "sam", ["read", "operate"]);
  });
  record.close();
  const e = await engine([SIGNED_OUT, [{ type: "say", pieces: ["Done."] }]], {
    home: first.home,
    remoteTurns: true,
    look: SIGNED_IN,
    agent: { capabilities: { asksEveryTime: true } },
  });
  const owner = await peer(e.address);
  const sam = await peer(e.address, {
    credential,
    reshape(frame) {
      if (frame.t !== "shell") return;
      const seen = { state: "ready", signingIn: false, lastSignIn: null, lookedAt: SEEN };
      const install = { installCommand: null, installing: false, installUnfinished: false };
      const can = { canInstall: true, canSignIn: true, modelsListed: true, models: [] };
      if (frame.agents !== undefined || frame.subscriptions !== undefined)
        frame.agents = [{ agent: "codex", ...seen, ...install, ...can }];
      for (const each of (frame.subscriptions ?? []) as { id: string }[])
        if (each.id !== "codex") Object.assign(each, seen);
    },
  });
  await connected(owner.client);
  await connected(sam.client);
  const { key } = await sam.apply({ type: "newTask", botId, label: "Mine" });
  await sam.apply({ type: "openSession", key });
  await sam.apply({ type: "sendMessage", key, text: "Read it", mode: "auto", attachmentIds: [] });
  await until(sam.client, (state) => state.transcripts[key]?.runs[0]?.state === "failed");

  function Card() {
    const { bots, connection, transcripts } = useClawtrateState();
    const transcript = transcripts[key]!;
    const on = { bot: bots.find((each) => each.id === botId)!, taskKey: key, connection };
    return createElement(RunEnding, { run: transcript.runs[0]!, transcript, ...on } as never);
  }
  let shown!: ReturnType<typeof create>;
  await act(async () => {
    shown = create(
      createElement(BridgeProvider, { bridge: bridgeFor(sam), children: createElement(Card) }),
    );
  });
  type Drawn = Instance & { children: (Drawn | string)[] };
  const textOf = (node: Drawn | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  const buttons = () => shown.root.findAll((node) => node.type === "button") as Drawn[];
  return {
    ...{ e, sam, key },
    text: () => textOf(shown.root as Drawn),
    buttons: () => buttons().map(textOf),
    /** Presses Try again and waits until its answer is on the card. */
    press: () =>
      act(async () => {
        const button = buttons().find((node) => textOf(node) === "Try again")!;
        const before = frames().length;
        (button.props.onClick as (event: object) => void)({});
        await until(sam.client, () => frames().length > before);
        await expect.poll(() => sam.client.state.transcripts[key]!.outbox).toEqual([]);
      }),
    /** The owner moves the bot to another computer. With `hears` false Sam's app is told late. */
    move: async (hears: boolean) => {
      const there = await otherComputer(e, owner);
      if (!hears) sam.hold.when = (frame) => frame.t === "shell";
      await act(async () => {
        await there.move(botId);
        await owner.client.command("bot.rename", { botId, name: "Moved" });
        if (hears)
          await until(sam.client, ({ bots }) => bots.some((each) => each.name === "Moved"));
      });
      return there.agent;
    },
    counts: () => {
      const { messages, turns } = sam.client.record(key)!;
      return [messages.filter(({ role }) => role === "person").length, turns.length];
    },
  };
  function frames() {
    return sam.sockets
      .flatMap((socket) => socket.sent)
      .filter(({ kind }) => kind === "message.send");
  }
}

const CHANGED = "This bot's setup changed since that run, so it wasn't tried again.";

it.each(["work", "codex"] as const)(
  "#6507: a Member's Try again on a run of %s starts one run while its bot is where it was",
  async (plan) => {
    const at = await signedOut(plan);
    expect(at.buttons()).toEqual(["Try again"]);
    await at.press();
    await until(at.sam.client, () =>
      at.sam.client.record(at.key)!.messages.some(({ text }) => text === "Done."),
    );
    expect(at.e.agent.started).toHaveLength(2);
    expect(at.counts()[1]).toBeLessThanOrEqual(2);
  },
);

it.each([
  ["work", "before their app hears"],
  ["codex", "before their app hears"],
  ["codex", "after their app has heard all it may"],
] as const)(
  "#6507: a Member's Try again on a run of %s, pressed once the bot has moved and %s, starts nothing and names no computer",
  async (plan, when) => {
    const at = await signedOut(plan);
    const there = await at.move(when.startsWith("after"));
    // Nothing in a Member's app says that the bot moved.
    expect(at.sam.client.state.bots[0]!.worksOn).toBeUndefined();
    expect(at.buttons()).toEqual(["Try again"]);
    await at.press();
    await expect.poll(at.text).toContain(CHANGED);
    expect(at.text()).not.toMatch(/mill|another computer/i);
    expect(at.counts()).toEqual([1, 1]);
    expect([at.e.agent.started.length, there.started.length]).toEqual([1, 0]);
  },
);

it("#6507: once a Member's app hears that the bot left a named plan, Try again isn't offered", async () => {
  const at = await signedOut("work");
  await at.move(true);
  expect(at.buttons()).toEqual([]);
  expect(at.counts()).toEqual([1, 1]);
});

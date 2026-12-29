// The card, plan picker and confirmation against an engine with two scripted agents.
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { createElement } from "react";
import { expect, it, onTestFinished, vi } from "vitest";
import { bot, engine, peer, until } from "../../engine-client/test/engine.ts";
import { SIGNED_IN } from "../../engine-client/test/other-computer.ts";
import { untilWords } from "../src/bots/runs-on-words.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import {
  act,
  bridgeFor,
  create,
  drawnText,
  setUpRailWorld,
  textOf,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const message = "Which beds need water?";
const again = "When you change plans, Clawtrate resends your unanswered message once.";

async function stopped(work: ScriptStep[] = [], older = false) {
  vi.stubGlobal("innerHeight", 900);
  vi.stubGlobal("innerWidth", 1440);
  vi.stubGlobal("cancelAnimationFrame", () => {});
  onTestFinished(() => void vi.unstubAllGlobals());
  const reset = Date.now() + 3_600_000;
  const scripted = (turn: ScriptStep[]) =>
    Object.assign(new ScriptedAgent({ turns: [turn], capabilities: { asksEveryTime: true } }), {
      look: SIGNED_IN,
    });
  const first = scripted([
    {
      type: "limits",
      limits: { windows: [{ id: "primary", usedPercent: 38, windowMinutes: 300 }] },
    },
    ...work,
    {
      type: "end",
      outcome: "failed",
      failure: {
        kind: "usage_limit",
        resetsAt: new Date(reset).toISOString(),
        message: "Used up.",
      },
    },
  ]);
  const other = scripted([{ type: "say", pieces: ["Bed three."] }]);
  const e = await engine([], {
    agents: new Map([
      ["codex", first],
      ["claude", other],
    ]),
    remoteTurns: true,
  });
  e.clock.step(Date.now() - e.clock.now());
  const me = await peer(e.address, {
    reshape(frame) {
      if (older && frame.t === "welcome") delete frame.retryTargets;
    },
  });
  const botId = await bot(me, "Ada", "Helps with the garden.", "full");
  await me.client.call("agents.look", { fresh: true });
  const { key } = await me.apply({ type: "newTask", botId, label: "Beds" });
  await me.apply({ type: "openSession", key });
  const { messageId } = await me.apply({
    type: "sendMessage",
    key,
    text: message,
    mode: "auto",
    attachmentIds: [],
  });
  await until(
    me.client,
    (s) =>
      s.transcripts[key]?.runs[0]?.state === "failed" &&
      s.accounts.accounts.some((a) => a.out?.until === reset),
  );
  const limits = me.client.state.usage?.limits?.providers.find((p) => p.account === "codex:codex");
  expect(limits?.windows[0]?.usedPercent).toBe(38);
  function Card() {
    const state = useClawtrateState();
    const transcript = state.transcripts[key]!;
    return createElement(RunEnding, {
      run: transcript.runs[0]!,
      transcript,
      bot: state.bots.find((b) => b.id === botId)!,
      taskKey: key,
    });
  }
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, { bridge: bridgeFor(me), children: createElement(Card) }),
    );
  });
  const words = () => drawnText(tree.root);
  const press = (name: string) =>
    act(async () => {
      const button = tree.root.findAll(
        (n) => n.type === "button" && (textOf(n) === name || n.props["data-account"] === name),
      )[0];
      expect(button, words()).toBeDefined();
      (button!.props.onClick as () => void)();
    });
  await press("Use Claude Code instead");
  const sends = () => me.sockets.flatMap((s) => s.sent).filter((f) => f.kind === "message.send");
  const choose = async () => {
    await press("claude:claude");
    expect(sends()).toHaveLength(1);
    await press("Change");
    await act(async () => {
      await until(me.client, (s) =>
        s.accounts.bindings.some((b) => b.botId === botId && b.account === "claude:claude"),
      );
    });
  };
  return { words, choose, sends, reset, messageId, other, me, key };
}

it("#7417: the sheet shows the engine's reset and confirming another plan retries the unanswered message once", async () => {
  const card = await stopped();
  expect(card.words()).toContain(`Used up, resets at ${untilWords(card.reset, Date.now())}`);
  expect(card.words()).not.toContain("62% left");
  expect(card.words()).toContain(again);
  await card.choose();
  await act(async () => {
    await until(card.me.client, (s) => s.transcripts[card.key]?.runs[1]?.state === "completed");
  });
  expect(card.sends()).toHaveLength(2);
  expect(card.sends()[1]!.payload).toMatchObject({
    text: message,
    again: card.messageId,
    retryOn: { subscription: "claude", worksOn: null },
  });
  expect(card.other.started).toHaveLength(1);
  expect(card.words()).not.toContain("Try again");
});

it.each([
  [
    "an action",
    { type: "work", kind: "tool_call", id: "one", title: "Write", status: "completed" },
  ],
  ["a partial reply", { type: "say", pieces: ["I checked the beds."] }],
] as const)("#7417: after %s, changing plans leaves the message for Try again", async (_, step) => {
  const card = await stopped([step]);
  expect(card.words()).toContain(
    "After you change plans, choose Try again to resend this message.",
  );
  expect(card.words()).not.toContain(again);
  await card.choose();
  expect(card.words()).toContain("Try again");
  expect(card.sends()).toHaveLength(1);
  expect(card.other.started).toHaveLength(0);
});

it("#7417: an older engine can move the bot without promising or sending a retry", async () => {
  const card = await stopped([], true);
  expect(card.words()).not.toContain(again);
  await card.choose();
  expect(card.words()).not.toContain("Try again");
  expect(card.sends()).toHaveLength(1);
});

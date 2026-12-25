// What the other bot waits on the person for, in the card of the message sent straight to it
// (#4324): the real cards of Ada's task, on a real engine with the scripted agent where the engine
// has to take the answer, and on the engine client's fold where it can't ask that way.
import { initialState, type Bot, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import type { StoredEvent, Task as EngineTask } from "@clawtrate/engine/wire";
import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { bot, engine, peer, until, type Peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useClawtrateState } from "../src/bridge.tsx";
import { OpenTaskContext } from "../src/cards/context.tsx";
import { HandedCard } from "../src/cards/HandedCard.tsx";
import { CardScope } from "../src/cards/TranscriptCards.tsx";
import {
  act,
  bridgeFor,
  create,
  setOpen,
  setUpOpenWatch,
  setUpRailWorld,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();
setUpOpenWatch();

type Drawn = string | null | Drawn[] | { children: Drawn };
type ScriptStep = Parameters<typeof engine>[0][number][number];
type Action = Extract<ScriptStep, { type: "ask" }>["action"];

const OPTIONS = [
  { id: "accept", label: "Allow" },
  { id: "decline", label: "Decline" },
];
const command = (words: string, exact = true) =>
  ({ kind: "command", command: words, ...(exact && { exact: true }) }) as Action;
const ask = (id: string, action: Action): ScriptStep =>
  ({ type: "ask", id, kind: "approval", prompt: id, options: OPTIONS, action }) as ScriptStep;

/** The card of the message in the task at `key`, as the conversation draws it: open by itself. */
async function cardOf(bridge: ClawtrateBridge, key: string) {
  const Here = () => {
    const state = useClawtrateState();
    const transcript = state.transcripts[key]!;
    const item = transcript.items.find((each) => each.handedTo)!;
    return createElement(CardScope, {
      taskKey: key,
      transcript,
      children: createElement(HandedCard, { item, handed: item.handedTo! }),
    });
  };
  let tree!: Renderer & { toJSON(): Drawn };
  // The card's element on the page.
  const card = { querySelector: () => null };
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(OpenTaskContext.Provider, { value: () => {} }, createElement(Here)),
      }),
      {
        createNodeMock: (element: { type: unknown }) => (element.type === "details" ? card : null),
      },
    ) as typeof tree;
  });
  const words = (node: Drawn): string => {
    if (node === null || typeof node === "string") return node ?? "";
    return Array.isArray(node) ? node.map(words).join("") : `${words(node.children)} `;
  };
  const details = () => tree.root.findAllByProps({ "data-testid": "handed-card" })[0]!;
  const buttons = () =>
    tree.root.findAll(
      (node) => node.type === "button" && node.props["data-decision"] !== undefined,
    );
  return {
    state: () => details().props["data-state"],
    isOpen: () => details().props.open,
    open: () => act(() => setOpen(card, true)),
    text: () => words(tree.toJSON()).replace(/\s+/g, " "),
    asked: () =>
      tree.root.findAll((node) => node.type === "section").map((node) => node.props["aria-label"]),
    decisions: () => buttons().map((node) => node.props["data-decision"]),
    press: (decision: string) =>
      act(async () => {
        const button = buttons().find((node) => node.props["data-decision"] === decision)!;
        (button.props.onClick as () => void)();
      }),
    has: (type: string) => tree.root.findAll((node) => node.type === type).length > 0,
    close: () => act(() => tree.unmount()),
  };
}

/** Ada's message sent straight to Bo, whose run for it plays `steps`, and its card in Ada's task. */
async function boAsks(...steps: ScriptStep[]) {
  const { address } = await engine([steps]);
  const me: Peer = await peer(address);
  const ada = await bot(me, "Ada");
  const bo = await bot(me, "Bo");
  const { key } = await me.apply({ type: "newTask", botId: ada, label: null });
  await me.apply({ type: "openSession", key });
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  await me.apply({
    type: "sendMessage",
    key,
    text: "Check bed 3.",
    mode: "auto",
    attachmentIds: [],
    handTo: bo,
  });
  const theirs = await until(
    me.client,
    (state) => state.tasksByBot[bo]?.find((task) => task.waitingFor === "approval")?.key,
  );
  const card = await cardOf(bridgeFor(me), key);
  await waitUntil(() => card.asked().length > 0, "Bo's approval in the card");
  const approvals = () => me.client.state.transcripts[theirs]?.approvals ?? [];
  return { address, me, bo, theirs, card, approvals };
}

describe("an approval the other bot asks for, in the card (#4324)", () => {
  it("#4324: opens the card by itself, is answered there, in that bot's own task, and its answer is then drawn as a reply", async () => {
    const { me, theirs, card, approvals } = await boAsks(ask("w1", command("df -h", false)), {
      type: "say",
      pieces: ["**18 GB** is left."],
    });
    expect(card.state()).toBe("approval");
    expect(card.text()).toContain("Waiting for you");
    expect(card.asked()).toEqual(["Bo wants to run a command. Needs approval."]);
    expect(card.text()).toContain("df -h");
    expect(card.isOpen()).toBe(true);
    // No "Always allow" where the bot's own task offers none.
    expect(card.decisions()).toEqual(["allow-once", "deny"]);
    await card.press("allow-once");
    await waitUntil(() => card.state() === "replied", "Bo's answer");
    expect(card.asked()).toEqual([]);
    expect(card.isOpen()).toBe(false);
    // The card let that task go with its answer: read as the person opens it.
    await act(() => me.apply({ type: "openSession", key: theirs }));
    await waitUntil(() => approvals().length > 0, "Bo's task");
    expect(approvals()).toMatchObject([
      { sessionKey: theirs, status: "allowed", decision: "allow-once" },
    ]);
    await card.open();
    expect(card.text()).toContain("18 GB is left.");
    expect([card.has("strong"), card.text().includes("**")]).toEqual([true, false]);
    await card.close();
  });

  it("#4324: Always allow keeps that exact action for the bot that asked", async () => {
    const { me, bo, card } = await boAsks(ask("w1", command("df -h")), {
      type: "say",
      pieces: ["Done."],
    });
    expect(card.decisions()).toEqual(["allow-once", "allow-always", "deny"]);
    await card.press("allow-always");
    await waitUntil(() => card.state() === "replied", "Bo's answer");
    const allowed = (name: (each: Bot) => boolean) => me.client.state.bots.find(name)?.allowed;
    expect(allowed((each) => each.id === bo)).toEqual([{ kind: "command", command: "df -h" }]);
    expect(allowed((each) => each.id !== bo) ?? []).toEqual([]);
    await card.close();
  });

  it("#4324: one answered on another device closes here, and the next one the bot asks for shows", async () => {
    const { address, theirs, card, approvals } = await boAsks(
      ask("w1", command("df -h")),
      ask("w2", command("du -sh /data")),
    );
    const other = await peer(address);
    await other.apply({ type: "openSession", key: theirs });
    const first = await until(other.client, (state) =>
      state.transcripts[theirs]?.approvals.find((each) => each.status === "pending"),
    );
    const decide = { type: "resolveApproval", key: theirs, expiresInDays: null } as const;
    await other.apply({ ...decide, approvalId: first.id, decision: "allow-once" });
    await waitUntil(() => card.text().includes("du -sh /data"), "the second approval");
    expect(card.asked()).toHaveLength(1);
    expect(card.text()).not.toContain("df -h");
    await other.apply({ ...decide, approvalId: approvals()[1]!.id, decision: "deny" });
    await waitUntil(() => card.state() === "no-reply", "the run's end");
    expect(card.asked()).toEqual([]);
    await card.close();
  });

  const MAIL = {
    from: "ada@example.com",
    to: ["bo@example.com"],
    cc: [],
    bcc: [],
    subject: "Seeds",
    body: "Two trays, please.",
    digest: "d".repeat(64),
    state: "waiting",
  };

  /** Ada's task and Bo's, folded: Bo's run waits on each of `actions` at once. */
  async function folded(
    actions: unknown[],
    connection: Partial<ClawtrateState["connection"]> = {},
  ) {
    const event = (sequence: number, kind: string, payload: Record<string, unknown>) =>
      ({ sequence, eventId: `e${sequence}`, commandId: `c${sequence}`, occurredAt: sequence, kind, payload }); // prettier-ignore
    const fold = (id: string, events: ReturnType<typeof event>[]) => {
      const task = { id, botId: id, title: id, status: "idle" } as unknown as EngineTask;
      const rest = { messages: [], turns: [], items: [], requests: [], earlier: false };
      const empty = fromSnapshot({ t: "task.snapshot", taskId: id, sequence: 0, task, ...rest });
      const stored = events.map((each) => ({ ...each, taskId: id }) as StoredEvent);
      return transcriptOf(id, applyEvents(empty, stored), 100, undefined, bots);
    };
    const bots = [
      { id: "ada", name: "Ada" },
      { id: "bo", name: "Bo" },
    ] as unknown as Bot[];
    const said = { role: "person", text: "Check bed 3.", ordinal: 1 };
    const state = {
      ...initialState,
      connection: {
        ...initialState.connection,
        status: "connected",
        engine: true,
        canApprove: true,
        canAnswer: true,
        ...connection,
      },
      bots,
      tasksByBot: { bo: [{ key: "bo", botId: "bo", status: "waiting", waitingFor: "approval" }] },
      transcripts: {
        ada: fold("ada", [
          event(1, "message.sent", { ...said, messageId: "m1", handedTo: { botId: "bo", taskId: "bo", state: "open" } }), // prettier-ignore
        ]),
        bo: fold("bo", [
          event(1, "message.sent", { ...said, messageId: "m2", startsTurn: "t1" }),
          event(2, "turn.began", { turnId: "t1", canSteer: false }),
          ...actions.map((action, at) =>
            event(3 + at, "request.changed", {
              turnId: "t1",
              requestId: `r${at}`,
              kind: "approval",
              prompt: `Request ${at}`,
              options: OPTIONS,
              status: "open",
              action,
            }),
          ),
        ]),
      },
    } as unknown as ClawtrateState;
    return cardOf(
      {
        info: { kind: "desktop", version: "0.1.0" },
        getState: () => state,
        subscribe: () => () => {},
        send: async () => {},
        invoke: () => Promise.reject(new Error("not in this test")),
      } as unknown as ClawtrateBridge,
      "ada",
    );
  }

  it("#4324: two at once show one after the other, the first asked first", async () => {
    const card = await folded([command("df -h"), command("du -sh /data")]);
    expect(card.asked()).toHaveLength(2);
    expect(card.text()).toMatch(/df -h.*du -sh \/data/);
    await card.close();
  });

  it("#4324: a connection that may not approve reads it and is offered no answer", async () => {
    const card = await folded([command("df -h")], { canApprove: false });
    expect(card.text()).toContain("You can read this request but not answer it from this device.");
    expect(card.decisions()).toEqual([]);
    await card.close();
  });

  it("#4324: an email and access to a Mac are answered in the bot's own task alone", async () => {
    for (const action of [
      { kind: "access", mail: MAIL },
      { kind: "access", computer: "consent" },
    ]) {
      const card = await folded([action], { scopes: ["read", "operate", "owner"] });
      expect(card.text()).toContain("Waiting for you");
      expect(card.text()).toContain("Bo needs your approval.");
      expect(card.text()).toContain("Open in Bo");
      expect(card.text()).not.toContain(MAIL.subject);
      expect([card.asked(), card.decisions()]).toEqual([[], []]);
      await card.close();
    }
  });
});

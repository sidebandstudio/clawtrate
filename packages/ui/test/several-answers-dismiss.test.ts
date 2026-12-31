// A question that takes several answers has no Decline among its choices: Dismiss declines it. So
// Dismiss stands on its card also where another chat draws it. The real cards of each such place, on
// the engine client's fold; the bridge is a stand-in.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type RoutineBrief,
  type TeamItem,
  type TranscriptItem,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { expect, it } from "vitest";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { transcriptOf } from "../../engine-client/src/fold/transcript.ts";
import { BriefReply } from "../src/brief/BriefReply.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { HandedCard } from "../src/cards/HandedCard.tsx";
import { BotMessageCardView } from "../src/cards/MessagedCard.tsx";
import { TeamChatContext } from "../src/team-chat/context.ts";
import { TeamRow } from "../src/team-chat/TeamRows.tsx";
import { act, create, setUpOpenWatch, setUpRailWorld, textOf } from "./rail-harness.ts";

setUpRailWorld();
setUpOpenWatch();

const BOTS = ["Lark", "Reed"].map((name) => ({ id: name.toLowerCase(), name })) as Bot[];
/** The chat that is open, and Reed's own task, whose run `u1` asks. */
const [HERE, THEIRS] = ["lark-task", "reed-task"];
const connection = {
  ...initialState.connection,
  ...{ status: "connected", engine: true, gatewayId: "one", target: 1, connectedAt: 1 },
  ...{ canAnswer: true, canOperate: true },
} as ClawtrateState["connection"];

/** Reed's task: its run asks which beds to water. */
const asking = (several: boolean) =>
  transcriptOf(
    THEIRS,
    applyEvents(
      fromSnapshot({
        ...{ t: "task.snapshot", taskId: THEIRS, sequence: 0, earlier: false },
        task: { id: THEIRS, botId: "reed", title: "Beds", status: "waiting", waitingFor: null },
        ...{ messages: [], turns: [], items: [], requests: [] },
      } as never),
      (
        [
          [
            "message.sent",
            { messageId: "m1", role: "person", text: "Water", ordinal: 1, startsTurn: "u1" },
          ],
          ["turn.began", { turnId: "u1", canSteer: true }],
          [
            "request.changed",
            {
              ...{ turnId: "u1", requestId: "q1", kind: "question", prompt: "Which beds?" },
              options: ["North", "South", "Decline"].map((label) => ({
                id: label.toLowerCase(),
                label,
              })),
              ...{ status: "open", ...(several && { several }) },
            },
          ],
        ] as const
      ).map(
        ([kind, payload], at) =>
          ({
            ...{ sequence: at + 1, eventId: `e${at}`, commandId: `c${at}`, taskId: THEIRS },
            ...{ kind, payload, occurredAt: (at + 1) * 10 },
          }) as never,
      ),
    ),
    5000,
  );

const brief = {
  ...{ routineId: null, title: "Monday brief", today: [], overnight: [] },
  needsYou: [
    {
      text: "Reed asks which beds to water.",
      sources: [{ kind: "task", taskId: THEIRS, botId: "reed" }],
      answers: [{ taskId: THEIRS, turnId: "u1", requestId: "q1" }],
    },
  ],
  read: { since: 0, bots: 1 },
} as unknown as RoutineBrief;
const handed = { botId: "reed", taskKey: THEIRS, state: "open" as const };
const item = {
  ...{ id: "m1", role: "user", timestamp: 1, handedTo: handed },
  blocks: [{ kind: "text", text: "Water the beds." }],
} as unknown as TranscriptItem;
const messaged = {
  ...{ id: "tool:c1", stepId: "s1", runId: "r1", engine: true, requestedAt: 1 },
  ...{ text: "Water the beds.", reply: null, resultAt: 2, state: "sent", recipientRunId: "u1" },
  recipient: { id: "reed", agentId: "reed", name: "Reed", sessionKey: THEIRS, source: "result" },
};
const ask = {
  ...{ taskKey: THEIRS, botId: "reed", at: 1, runId: null, messageId: null, text: "Water" },
  stand: { state: "waiting", run: { id: "u1" } },
};
const needs = {
  ...{ id: "n1", timestamp: 1, blocks: [], team: { kind: "needs", ask } },
} as unknown as TeamItem;
const team = {
  ...{ chat: { items: [needs] }, entries: [], taskKey: HERE, lead: BOTS[0] },
  ...{ botIds: ["lark", "reed"], goTo() {}, holdPlace() {}, found: null },
} as never;

const PLACES: [string, () => ReactNode][] = [
  ["a brief", () => createElement(BriefReply, { brief, sentAt: null })],
  ["a message handed to another bot", () => createElement(HandedCard, { item, handed })],
  [
    "a bot's message to another bot",
    () =>
      createElement(BotMessageCardView, {
        card: messaged as never,
        read: { state: "available", raw: null, load: () => {} },
      }),
  ],
  [
    "a team chat's row that needs the person",
    () =>
      createElement(
        TeamChatContext.Provider,
        { value: team },
        createElement(TeamRow, { item: needs }),
      ),
  ],
];

async function drawn(row: ReactNode, several: boolean) {
  const theirs = asking(several);
  const task = {
    ...{ key: THEIRS, botId: "reed", title: "Beds", status: "waiting" },
    ...{ waitingFor: "question", openRequests: ["u1:q1"] },
  };
  const state = {
    ...{ ...initialState, connection, bots: BOTS, tasksByBot: { reed: [task] } },
    transcripts: { [THEIRS]: theirs },
  } as unknown as ClawtrateState;
  const bridge = {
    ...{ info: { kind: "desktop" }, getState: () => state, subscribe: () => () => {} },
    ...{ send: async () => {}, invoke: async () => ({ status: "unsupported" }) },
  } as unknown as ClawtrateBridge;
  const sent: BridgeCommand[] = [];
  const value = {
    ...{ taskKey: HERE, bot: BOTS[0], bots: BOTS, connection, connected: true },
    transcript: { items: [], runs: [], approvals: [], questions: [] },
    ...{ transcripts: state.transcripts, runOf: () => undefined, openTask: () => {} },
    invoke: async (command: BridgeCommand) => void sent.push(command),
  } as unknown as CardEnv;
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CardEnvContext.Provider, { value }, row),
      }),
    );
  });
  const buttons = (name: string) =>
    tree.root.findAll(
      (node) =>
        node.type === "button" && (node.props["aria-label"] === name || textOf(node) === name),
    );
  const press = (name: string) =>
    act(async () => (buttons(name)[0]!.props.onClick as (event: object) => void)({ detail: 1 }));
  // A brief shows its question once the person presses Answer.
  if (buttons("Answer").length > 0) await press("Answer");
  return {
    sent,
    press,
    cards: () =>
      tree.root.findAll(
        ({ type, props }) => type === "section" && props["data-testid"] === "question-card",
      ).length,
    dismisses: () => buttons("Dismiss Reed's question").length,
    choices: () =>
      tree.root
        .findAll(({ type, props }) => type === "button" && props.className === "option")
        .map(textOf)
        .join(" "),
    close: () => act(async () => tree.unmount()),
  };
}

for (const [where, row] of PLACES)
  it(`#6256: in ${where}, a question that takes several answers has Dismiss, which declines it in the task that asks`, async () => {
    const at = await drawn(row(), true);
    expect([at.cards(), at.dismisses()]).toEqual([1, 1]);
    expect(at.choices()).toContain("North");
    expect(at.choices()).not.toContain("Decline");
    await at.press("Dismiss Reed's question");
    expect(at.sent).toMatchObject([
      { type: "dismissQuestion", key: THEIRS, questionId: asking(true).questions[0]!.id },
    ]);
    await at.close();
    // With one answer Decline stands among the choices, as before.
    const one = await drawn(row(), false);
    expect([one.cards(), one.dismisses()]).toEqual([1, 0]);
    expect(one.choices()).toContain("Decline");
    await one.close();
  });

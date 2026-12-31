// An approval the engine didn't take, as on a full disk: its card says why and keeps its buttons, and
// the next press takes that away. The engine records nothing of it on the card. Every name is made up.
import { createElement } from "react";
import { expect, it, vi } from "vitest";
import { initialState, type Bot } from "@clawtrate/core";
import { approvalCard } from "../../engine-client/src/fold/cards.ts";
import { applyEvents, fromSnapshot } from "../../engine-client/src/fold/record.ts";
import { setBotSettingsOpener } from "../src/bots/settings-request.ts";
import { ApprovalCardView } from "../src/cards/ApprovalCard.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { act, create, setUpRailWorld, type Instance } from "./rail-harness.ts";

setUpRailWorld();

const FULL = "The computer that keeps this chat is full. Make some room there, then try again.";
const ada = { id: "ada", name: "Ada" } as Bot;

/** The open card of a request, whose presses go to `invoke`. */
async function open(invoke: CardEnv["invoke"], engine = true, search = false) {
  const task = { id: "t-ada", botId: "ada", title: "Tide", status: "waiting" };
  const empty = fromSnapshot({
    ...{ t: "task.snapshot", task, sequence: 0, messages: [], turns: [], requests: [], items: [] },
    earlier: false,
  } as never);
  const payload = {
    ...{ turnId: "a", requestId: "r", kind: "approval", prompt: "Water it?", status: "open" },
    ...(search && { action: { kind: "tool", tool: "WebSearch", exact: true } }),
    options: [
      { id: "allow_once", label: "Allow" },
      { id: "decline", label: "Decline" },
    ],
  };
  const event = { kind: "request.changed", payload, taskId: task.id, sequence: 1, occurredAt: 1 };
  const [request] = applyEvents(empty, [event] as never).requests;
  const env = {
    ...{ taskKey: task.id, bot: ada, bots: [ada], invoke, connected: true },
    connection: {
      ...{ ...initialState.connection, status: "connected", engine, canApprove: true },
      ...{ scopes: ["read", "operate", "manage", "owner"], canManage: true },
    },
    runOf: () => undefined,
  } as unknown as CardEnv;
  let shown!: ReturnType<typeof create>;
  await act(async () => {
    shown = create(
      createElement(CardEnvContext, { value: env }, [
        createElement(ApprovalCardView, {
          ...{ key: "card", card: approvalCard(request!, null), domId: "card" },
        }),
      ]),
    );
  });
  type Drawn = Instance & { children: (Drawn | string)[] };
  const textOf = (node: Drawn | string): string =>
    typeof node === "string" ? node : node.children.map(textOf).join("");
  const all = (test: (node: Drawn) => boolean) =>
    shown.root.findAll((node) => test(node as Drawn)) as Drawn[];
  return {
    alerts: () => all((node) => node.props.role === "alert").map(textOf),
    /** Presses the button of this name, or of this decision. */
    press: (which: string) =>
      act(async () => {
        const button = all(
          (node) =>
            node.type === "button" &&
            (textOf(node) === which || node.props["data-decision"] === which),
        )[0]!;
        (button.props.onClick as (event: object) => void)({});
      }),
  };
}

it("#7094: an approval the engine didn't take says why on its card, which can be pressed again", async () => {
  const invoke = vi.fn(async () => {
    throw new Error(`Error invoking remote method 'clawtrate:command': EngineRefusal: ${FULL}`);
  });
  const card = await open(invoke as never);
  expect(card.alerts()).toEqual([]);
  await card.press("Allow");
  expect(card.alerts()).toEqual([`Couldn't send your decision. ${FULL}`]);
  invoke.mockImplementation((async () => null) as never);
  await card.press("Allow");
  expect(card.alerts()).toEqual([]);
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(
    invoke.mock.calls.map(([sent]: unknown[]) => (sent as { decision: string }).decision),
  ).toEqual(["allow-once", "allow-once"]);
});

it("#7094: an approval whose answer was lost doesn't say that it wasn't sent", async () => {
  const card = await open((async () => {
    throw new Error("The engine didn't confirm it.");
  }) as never);
  await card.press("deny");
  expect(card.alerts()).toEqual([
    "The engine didn't confirm your decision. It may or may not have been applied.",
  ]);
});

it.each(["", " Remove one in Rules first."])(
  "#8627: Rules opens the bot whose Always allow list is full without answering again (%s)",
  async (suffix) => {
    const full = "Ada's list of what it does without asking is full.";
    const invoke = vi.fn(async () => {
      throw new Error(full + suffix);
    });
    const opened: string[] = [];
    const forget = setBotSettingsOpener((id) => opened.push(id));
    try {
      const card = await open(invoke as never, true, true);
      await card.press("allow-always");
      expect(card.alerts()).toEqual([`Couldn't send your decision. ${full} Rules`]);
      await card.press("Rules");
      expect(opened).toEqual(["ada"]);
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      forget();
    }
  },
);

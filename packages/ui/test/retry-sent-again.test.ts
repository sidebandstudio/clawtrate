// Try again on a failed run's card, whose message went while the one before it couldn't be removed:
// the card says first that it was sent (#7254).
import {
  emptyActivity,
  initialState,
  newRun,
  SENT_AGAIN,
  type BridgeCommand,
  type ClawtrateBridge,
  type Run,
  type Transcript,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const NOW = 1_795_000_000_000;
const PIP = { id: "pip", name: "Pip" };
const run = {
  ...newRun("run-1", { state: "running", origin: "gateway", bound: true }, NOW),
  ...{ state: "failed", outcomeKnown: true, anchorItemId: "m1", startedAt: NOW, endedAt: NOW + 1 },
  error: { kind: "other", message: "The garden sensor is offline." },
} as Run;
const transcript = {
  ...emptyActivity,
  ...{ sessionKey: "garden", status: "ready", loadedAt: NOW, runs: [run] },
  items: [
    { id: "m1", messageId: "m1", role: "user", blocks: [{ kind: "text", text: "Read it." }] },
  ],
} as unknown as Transcript;

/** What the card says once Try again was pressed and answered with `why`. */
async function retried(why: string, recorded = false) {
  const connection = {
    ...initialState.connection,
    ...{
      status: "connected" as const,
      engine: true as const,
      connectedAt: NOW,
      gatewayId: "engine-a",
      computer: "this Mac",
      retryTargets: true,
      sendsAsRun: true,
    },
  };
  const sent: BridgeCommand[] = [];
  const bridge = {
    info: { kind: "desktop", version: "test" },
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return Promise.reject(new Error(why));
    },
  } as unknown as ClawtrateBridge;
  const state = {
    ...initialState,
    connection,
    bots: [PIP],
    workMachines: [],
    accounts: {
      ...initialState.accounts,
      accounts: [{ id: "codex:codex", provider: "codex", subscription: "codex", label: null }],
      bindings: [{ botId: PIP.id, provider: "codex", account: "codex:codex" }],
    },
  };
  let tree!: Renderer;
  const card = (current: Run) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(RunEnding, {
        run: current,
        bot: PIP,
        transcript: { ...transcript, runs: [current] },
        taskKey: "garden",
      } as never),
    });
  await act(async () => {
    tree = create(card(run));
  });
  const buttons = () =>
    tree.root.findAll((node) => node.type === "button" && textOf(node) === "Try again");
  expect(buttons()).toHaveLength(1);
  const [button] = buttons();
  expect(button!.props.disabled).not.toBe(true);
  await act(async () => (button!.props.onClick as (event: object) => void)({}));
  expect(sent).toMatchObject([
    {
      type: "retryNotRun",
      key: "garden",
      runId: run.id,
      retryOn: { subscription: "codex", worksOn: null },
    },
  ]);
  if (recorded) {
    await act(async () => tree.update(card({ ...run, sentAgain: true })));
  }
  expect(buttons()).toHaveLength(recorded ? 0 : 1);
  const said = tree.root.findAll((node) => node.props["data-testid"] === "retry-error");
  return textOf(said[0]!).trim();
}

it("#7254: a message that went again is said to have gone, and one that didn't, that it couldn't", async () => {
  for (const rest of [
    "The original couldn't be removed. The bot has already read this message.",
    "Clawtrate couldn't confirm that the original was removed.",
  ])
    expect(await retried(`${SENT_AGAIN} ${rest}`, true)).toBe(`${SENT_AGAIN} ${rest}`);
  const unsure = "It may have arrived. Look in the chat before you send it again.";
  expect(await retried(unsure)).toContain(`${unsure} The bot uses Codex on this Mac.`);
  expect(await retried("That task is archived.")).toBe(
    "Couldn't send it again: That task is archived. The bot uses Codex on this Mac.",
  );
});

// The UI's own screens drawn from the folded state: the shapes the client builds are ones they take.
import {
  noDesktopUpdates,
  readingContextOf,
  type ClawtrateBridge,
  type ClawtrateState,
  type Run,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ActionScope, ItemFeed, RunFeed, WorkingLine } from "../../ui/src/actions/feed.tsx";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { CardScope, TrailingCards } from "../../ui/src/cards/TranscriptCards.tsx";
import { statusLineFor } from "../../ui/src/live.ts";
import { RunReply } from "../../ui/src/LiveTurn.tsx";
import { Rail } from "../../ui/src/Rail.tsx";
import { useSelection } from "../../ui/src/selection.ts";
import { bot, engine, peer, until } from "./engine.ts";

// The device's "Show commands" and "Show thinking" switches read its storage, which a markup
// render has none of: commands shown, so a running turn's finished command is in its working line.
vi.mock("../../ui/src/preferences.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useShowCommands: () => [true, () => {}],
  useShowThinking: () => [false, () => {}],
}));
// Nor any task view state: each piece as it is first drawn.
vi.mock("../../ui/src/actions/view-state.ts", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useView: (_task: string, _key: string, fallback: unknown) => [fallback, () => {}],
}));

const info = { kind: "desktop", version: "test" } as const;

/** A bridge over a state that stays as it is. */
function bridgeOf(state: ClawtrateState): ClawtrateBridge {
  return {
    desktopUpdates: noDesktopUpdates,
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => Promise.reject(new Error("not in this test")),
    invoke: () => Promise.reject(new Error("not in this test")),
    attach: () => Promise.reject(new Error("not in this test")),
  };
}

describe("the UI's screens on the engine's state", () => {
  it("draws the task list, and an open task with its finished command and its approval", async () => {
    const { address } = await engine([
      [
        {
          type: "work",
          id: "w1",
          kind: "command",
          title: "ls -la src",
          detail: "a.ts\nb.ts",
          status: "completed",
        },
        { type: "say", pieces: ["Looked at the files."] },
        {
          type: "ask",
          id: "a1",
          kind: "approval",
          prompt: "Delete b.ts?",
          options: [
            { id: "accept", label: "Allow" },
            { id: "decline", label: "Decline" },
          ],
        },
      ],
    ]);
    const me = await peer(address);
    const botId = await bot(me, "Ada");
    const { key } = await me.apply({
      type: "createTask",
      botId,
      text: "Tidy src",
      label: "Tidy up",
    });
    const state = await until(me.client, (now) => {
      const listed = now.tasksByBot[botId]?.[0]?.status === "waiting";
      return listed && now.transcripts[key]?.approvals[0]?.status === "pending" && now;
    });
    const bridge = bridgeOf(state);

    const nothing = () => {};
    function TaskList() {
      return createElement(Rail, {
        bots: state.bots,
        knownBotIds: state.bots.map((each) => each.id),
        tasksByBot: state.tasksByBot,
        discovery: state.discovery,
        connection: state.connection,
        catchingUp: false,
        selection: useSelection(state, true),
        onePane: false,
        onOpen: nothing,
        onShowList: nothing,
        onShowWaiting: () => false,
        onShowCard: nothing,
        onOpenSettings: nothing,
        onNewBot: null,
        inert: false,
        interactive: true,
      });
    }
    const list = renderToStaticMarkup(
      createElement(BridgeProvider, { bridge, children: createElement(TaskList) }),
    );
    expect(list).toContain('aria-label="Ada, waiting for you, 1 task"');
    expect(list).toContain("Tidy up");

    const transcript = state.transcripts[key]!;
    const run = transcript.runs[0]!;
    const feed = createElement(ActionScope, {
      taskKey: key,
      transcript,
      engineRuns: [run],
      lost: false,
      readOnly: false,
      ctx: readingContextOf(transcript),
      children: [
        ...transcript.items.map((item) =>
          createElement(ItemFeed, { key: item.id, itemId: item.id }),
        ),
        createElement(RunFeed, {
          key: "run",
          runId: run.id,
          reply: (each: Run) => createElement(RunReply, { run: each }),
        }),
        createElement(TrailingCards, { key: "cards" }),
        createElement(WorkingLine, {
          key: "line",
          taskKey: key,
          run,
          callId: null,
          bot: state.bots.find((each) => each.id === botId)!,
          view: statusLineFor(run, transcript, {
            connected: true,
            engine: true,
            interactive: true,
          }),
          onShow: null,
        }),
      ],
    });
    const conversation = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CardScope, { taskKey: key, transcript, children: feed }),
      }),
    );
    // The bot's reply and the approval with the decisions the agent's options have, and in the block
    // of the working line under them its finished command, read by the screens' own reading.
    const textOf = (html: string) => html.replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]+>/g, " ");
    const [chat, block] = conversation.split('data-testid="status-panel"');
    expect(textOf(chat!)).toContain("Looked at the files.");
    expect(textOf(chat!)).toContain("Delete b.ts?");
    expect(textOf(chat!)).not.toMatch(/Ran\s+ls/);
    expect(textOf(block!)).toMatch(/Ran\s+ls\s+src/);
    expect(conversation).toContain('data-decision="allow-once"');
    expect(conversation).toContain('data-decision="deny"');
  });
});

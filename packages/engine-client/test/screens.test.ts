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
import { ActionScope, ItemFeed, RunFeed } from "../../ui/src/actions/feed.tsx";
import { BridgeProvider } from "../../ui/src/bridge.tsx";
import { CardScope, TrailingCards } from "../../ui/src/cards/TranscriptCards.tsx";
import { RunReply } from "../../ui/src/LiveTurn.tsx";
import { Rail } from "../../ui/src/Rail.tsx";
import { useSelection } from "../../ui/src/selection.ts";
import { bot, engine, peer, until } from "./engine.ts";

// The device's "Show commands" and "Show thinking" switches read its storage, which a markup
// render has none of: commands shown, so a running turn's finished command is drawn as its card.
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

const info = { kind: "desktop", version: "test", devGateway: null } as const;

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
        theme: "dark",
        onTheme: nothing,
        bubbles: "accent",
        onBubbles: nothing,
        onOpenSettings: nothing,
        onNewBot: null,
        inert: false,
        interactive: true,
      });
    }
    const list = renderToStaticMarkup(
      createElement(BridgeProvider, { bridge, children: createElement(TaskList) }),
    );
    expect(list).toContain('aria-label="Ada, waiting for you, 2 tasks"');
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
      ],
    });
    const conversation = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(CardScope, { taskKey: key, transcript, children: feed }),
      }),
    );
    // The bot's reply, its finished command read by the screens' own reading, and the approval
    // with the decisions the agent's options have.
    const text = conversation.replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]+>/g, " ");
    expect(text).toContain("Looked at the files.");
    expect(text).toMatch(/Ran\s+ls\s+ls -la src/);
    expect(text).toContain("Delete b.ts?");
    expect(conversation).toContain('data-decision="allow-once"');
    expect(conversation).toContain('data-decision="deny"');
  });
});

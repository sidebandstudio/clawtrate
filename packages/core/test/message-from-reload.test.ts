// A conversation read from history that holds the person's own message and a message from another
// conversation (#1668). OpenClaw 2026.11.10 names the run on the other conversation's message when
// the bot's runtime mirrors its rows. The transcript is read through everything a reload uses: the
// queue pairs inferred from the page, the run ids rewritten through them, the items, the runs and
// the incoming messages a "Message from" card is placed by.

import { describe, expect, it } from "vitest";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import type { FakeGateway } from "./fake-gateway.ts";

const T0 = 1_796_000_000_000;

const person = {
  role: "user",
  content: "Find the plan.",
  timestamp: T0 + 1,
  __openclaw: { id: "u-person", seq: 1, idempotencyKey: "person:user" },
};
/** The other conversation's message; `named` names the run it started on its row too. */
const incoming = (named: boolean) => ({
  role: "assistant",
  content: "Could you look over the plan?",
  provenance: {
    kind: "inter_session",
    sourceSessionKey: "agent:otto:main",
    sourceTool: "sessions_send",
  },
  timestamp: T0 + 2,
  __openclaw: {
    id: "m-bot",
    seq: 2,
    idempotencyKey: "bot:user",
    ...(named ? { runId: "bot" } : {}),
  },
});
const reply = (runId: string, seq: number, text: string) => ({
  role: "assistant",
  content: [{ type: "text", text }],
  stopReason: "stop",
  timestamp: T0 + seq,
  __openclaw: { id: `r-${runId}`, seq, runId },
});

function gatewayWith(messages: unknown[]): FakeGateway {
  const row = { key: KEY, sessionId: "session-1", updatedAt: T0 + 9, status: "done" };
  const gateway = grantingGateway();
  gateway.handlers["agents.list"] = () => ({
    defaultId: "otto",
    agents: [{ id: "otto", identity: { name: "Otto" } }],
  });
  gateway.handlers["sessions.subscribe"] = () => ({
    subscribed: true,
    list: { sessions: [row], hasMore: false },
  });
  gateway.handlers["sessions.list"] = () => ({ sessions: [row], hasMore: false });
  gateway.handlers["chat.history"] = () => ({ messages, hasMore: false });
  return gateway;
}

/** What the conversation shows: each item's text, the incoming message's item, each run's anchor. */
async function read(messages: unknown[]) {
  const { client, transcript } = await openTask({ gateway: gatewayWith(messages) });
  const loaded = transcript();
  client.stop();
  const textOf = (id: string) =>
    loaded.items
      .find((item) => item.id === id)!
      .blocks.flatMap((block) => (block.kind === "text" ? [block.text] : []));
  return {
    texts: loaded.items.map((item) => textOf(item.id)),
    incoming: loaded.interSession.map((message) => [textOf(message.itemId), message.runId]),
    anchors: Object.fromEntries(
      loaded.runs.map((run) => [run.id, run.anchorItemId ? textOf(run.anchorItemId) : null]),
    ),
  };
}

describe("#1668: a reload of a conversation with the person's message and another conversation's", () => {
  for (const named of [true, false]) {
    const form = named ? "the run named on the message's row" : "no run named on the message's row";

    it(`${form}: each reply is shown in its own item, and the message alone is the card's`, async () => {
      const shown = await read([
        person,
        incoming(named),
        reply("person", 3, "Here is the plan."),
        reply("bot", 4, "It looks right."),
      ]);
      expect(shown.texts).toEqual([
        ["Find the plan."],
        ["Could you look over the plan?"],
        ["Here is the plan."],
        ["It looks right."],
      ]);
      // The card is placed on the item that holds the message and nothing else.
      expect(shown.incoming).toEqual([[["Could you look over the plan?"], "bot"]]);
      expect(shown.anchors).toEqual({
        person: ["Find the plan."],
        bot: ["Could you look over the plan?"],
      });
    });

    it(`${form}: the other conversation's reply first is still its own run's, never the person's queued turn`, async () => {
      const shown = await read([
        person,
        incoming(named),
        reply("bot", 3, "It looks right."),
        reply("person", 4, "Here is the plan."),
      ]);
      expect(shown.texts).toEqual([
        ["Find the plan."],
        ["Could you look over the plan?"],
        ["It looks right."],
        ["Here is the plan."],
      ]);
      expect(shown.incoming).toEqual([[["Could you look over the plan?"], "bot"]]);
      expect(shown.anchors).toEqual({
        person: ["Find the plan."],
        bot: ["Could you look over the plan?"],
      });
    });
  }
});

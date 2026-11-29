import {
  initialState,
  type Bot,
  type ChatLink,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { LINK_REFUSALS, linkOutcome, replaceWords } from "../src/chat-links.ts";

const GATEWAY = "a".repeat(64);
const LINK: ChatLink = { bot: "otto", gateway: GATEWAY, text: "Review the intro" };
const WRITER = { readOnly: false };

const bot = (id: string): Bot => ({
  id,
  name: id,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: id === "main",
});

const task = (botId: string): Task =>
  ({ key: `agent:${botId}:one`, botId, title: "One", updatedAt: 1 }) as Task;

/** A connection whose bots and tasks were read on it, that may write. */
function loaded(change: Partial<ClawtrateState["connection"]> = {}): ClawtrateState {
  const connection = {
    ...initialState.connection,
    status: "connected" as const,
    gatewayId: GATEWAY,
    target: 3,
    connectedAt: 1000,
    canWrite: true,
    ...change,
  };
  return {
    ...initialState,
    connection,
    discovery: {
      status: "ready",
      error: null,
      detail: null,
      partial: false,
      tasksRead: {
        gatewayId: connection.gatewayId,
        target: connection.target,
        connectedAt: connection.connectedAt,
      },
    },
    bots: [bot("main"), bot("otto"), bot("marlow")],
    tasksByBot: { main: [task("main")], otto: [task("otto")], marlow: [] },
  };
}

const refusal = (outcome: ReturnType<typeof linkOutcome>) =>
  outcome.kind === "refuse" ? outcome.refusal : outcome.kind;

describe("F-248: where a validated link leads", () => {
  it("F-248: opens the bot's chat on the matching connected gateway that may write", () => {
    expect(linkOutcome(LINK, loaded(), WRITER)).toEqual({ kind: "open", botId: "otto" });
  });

  it("F-248: a link the host found invalid is refused first, whatever the state", () => {
    expect(refusal(linkOutcome(null, loaded(), WRITER))).toBe("invalid");
    expect(refusal(linkOutcome(null, initialState, WRITER))).toBe("invalid");
  });

  it("F-248: waits while startup's connection or this connection's lists are still coming", () => {
    for (const status of ["connecting", "reconnecting"] as const) {
      const trying = loaded({ status, connectedAt: null });
      expect(linkOutcome(LINK, trying, WRITER)).toEqual({ kind: "wait" });
    }
    const listing = loaded();
    expect(
      linkOutcome(
        LINK,
        { ...listing, discovery: { ...listing.discovery, status: "loading" } },
        WRITER,
      ),
    ).toEqual({ kind: "wait" });
    // Lists read on an earlier connection say nothing about this one.
    const earlier = { ...listing, connection: { ...listing.connection, connectedAt: 2000 } };
    expect(linkOutcome(LINK, earlier, WRITER)).toEqual({ kind: "wait" });
  });

  it("F-248: no gateway once a try has failed, and while idle, pairing, stopped or disconnected", () => {
    const failed = loaded({
      status: "connecting",
      error: { code: "UNREACHABLE", message: "x", hint: null },
      retryAt: 5000,
    });
    expect(refusal(linkOutcome(LINK, failed, WRITER))).toBe("no-gateway");
    for (const status of ["idle", "pairing", "error", "disconnected"] as const)
      expect(refusal(linkOutcome(LINK, loaded({ status }), WRITER))).toBe("no-gateway");
    expect(refusal(linkOutcome(LINK, loaded({ status: "reconnecting", retryAt: 9 }), WRITER))).toBe(
      "no-gateway",
    );
  });

  it("F-248: chat details unavailable without a confirmed identity or after discovery failed", () => {
    const unnamed = loaded({ gatewayId: null });
    expect(refusal(linkOutcome(LINK, unnamed, WRITER))).toBe("unavailable");
    const state = loaded();
    const failed = { ...state, discovery: { ...state.discovery, status: "error" as const } };
    expect(refusal(linkOutcome(LINK, failed, WRITER))).toBe("unavailable");
  });

  it("F-248: a link for another gateway, an unknown bot and a bot with no chat are each said", () => {
    expect(refusal(linkOutcome({ ...LINK, gateway: "b".repeat(64) }, loaded(), WRITER))).toBe(
      "different",
    );
    expect(refusal(linkOutcome({ ...LINK, bot: "missing" }, loaded(), WRITER))).toBe("unknown-bot");
    expect(refusal(linkOutcome({ ...LINK, bot: "marlow" }, loaded(), WRITER))).toBe("no-chat");
    // A list the gateway cut short proves no absence of chats.
    const state = loaded();
    const cut = { ...state, discovery: { ...state.discovery, partial: true } };
    expect(refusal(linkOutcome({ ...LINK, bot: "marlow" }, cut, WRITER))).toBe("unavailable");
  });

  it("F-248: read-only when the composer can't edit a draft on this connection", () => {
    expect(refusal(linkOutcome(LINK, loaded({ canWrite: false }), WRITER))).toBe("read-only");
    expect(refusal(linkOutcome(LINK, loaded(), { readOnly: true }))).toBe("read-only");
  });

  it("F-248: checks in the design's order: the gateway before the bot, the bot before access", () => {
    const other = { ...LINK, gateway: "b".repeat(64), bot: "missing" };
    expect(refusal(linkOutcome(other, loaded({ canWrite: false }), WRITER))).toBe("different");
    expect(
      refusal(linkOutcome({ ...LINK, bot: "missing" }, loaded({ canWrite: false }), WRITER)),
    ).toBe("unknown-bot");
    expect(
      refusal(
        linkOutcome({ ...LINK, gateway: "b".repeat(64) }, loaded({ gatewayId: null }), WRITER),
      ),
    ).toBe("unavailable");
  });

  it("F-248: every refusal has its own reason, none of which echoes the link", () => {
    const reasons = Object.values(LINK_REFUSALS);
    expect(new Set(reasons).size).toBe(reasons.length);
    for (const reason of reasons) expect(reason).not.toMatch(/clawtrate:|Review the intro/);
  });
});

describe("F-248: what the choice before replacing a draft says", () => {
  const lead =
    "You already have a draft in this chat with Otto. Replacing it puts the link's text in place of its words.";
  it("F-248: names the bot, says only the words are replaced, and what else of the draft stays", () => {
    expect(replaceWords("Otto", 0, 0)).toBe(lead);
    expect(replaceWords("Otto", 1, 0)).toBe(`${lead} Its attached file stays.`);
    expect(replaceWords("Otto", 3, 0)).toBe(`${lead} Its attached files stay.`);
    expect(replaceWords("Otto", 0, 1)).toBe(`${lead} Its skill or command stays.`);
    expect(replaceWords("Otto", 1, 1)).toBe(
      `${lead} Its attached file and its skill or command stay.`,
    );
    expect(replaceWords("Otto", 2, 1)).toBe(
      `${lead} Its attached files and its skill or command stay.`,
    );
  });
});

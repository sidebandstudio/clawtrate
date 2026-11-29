// A message's words show whole in history up to what the gateway sends (#1257): a text block of a
// person's message or a bot's reply keeps as much as the live reply (`MAX_TEXT_BLOCK_CHARS`), and
// the history page asks the gateway for that much. A longer one is marked cut, and is read whole
// only on the connection, so of the gateway, its history was read from.

import { describe, expect, it } from "vitest";
import {
  GATEWAY_HISTORY_TEXT_CHARS,
  HISTORY_TEXT_CHARS,
  MAX_HISTORY_READ_CHARS,
  WHOLE_READ_CONNECTION_CHANGED,
  WHOLE_READ_NOT_YET,
} from "../src/client.ts";
import { jsonTextLength } from "../src/bounds.ts";
import {
  MAX_BLOCK_CHARS,
  MAX_ITEM_TOOL_CHARS,
  MAX_RUN_TEXT_CHARS,
  MAX_TEXT_BLOCK_CHARS,
  textBlockCut,
  wordsCut,
} from "../src/state-bounds.ts";
import type { TranscriptItem } from "../src/types.ts";
import { grantingGateway, KEY, openTask } from "./client-harness.ts";
import { deferred, until, type FakeGateway } from "./fake-gateway.ts";

type Row = Record<string, unknown>;
type HistoryParams = { maxChars?: number; toolResultMaxChars?: number };

/**
 * What OpenClaw's `chat.history` sends of each row (2026.10.6 and 2026.11.10,
 * `truncateChatHistoryText`): every text, thinking and argument field cut to `maxChars`, 8,000 when
 * not asked, with its note, and the row flagged.
 */
function projected(rows: readonly Row[], params: HistoryParams): Row[] {
  const limit = params.maxChars ?? GATEWAY_HISTORY_TEXT_CHARS;
  return rows.map((row) => {
    let truncated = false;
    const cut = (text: string) => {
      if (text.length <= limit) return text;
      truncated = true;
      return `${text.slice(0, limit)}\n...(truncated)...`;
    };
    const content =
      typeof row.content === "string"
        ? cut(row.content)
        : (row.content as Row[]).map((block) => {
            const out = { ...block };
            for (const field of ["text", "thinking", "arguments"])
              if (typeof out[field] === "string") out[field] = cut(out[field] as string);
            return out;
          });
    const meta = row.__openclaw as Row;
    return {
      ...row,
      content,
      __openclaw: truncated ? { ...meta, truncated: true, reason: "display-cap" } : meta,
    };
  });
}

/** A gateway whose history holds `rows`, sent as OpenClaw sends them. */
function historyOf(rows: readonly Row[]): FakeGateway {
  const gateway = grantingGateway();
  gateway.handlers["chat.history"] = (params) => ({
    messages: projected(rows, params as HistoryParams),
    hasMore: false,
  });
  return gateway;
}

const words = (length: number, seed: string) =>
  `${seed} ${"lorem ipsum dolor sit amet ".repeat(Math.ceil(length / 27))}`.slice(0, length);
const userRow = (text: string, seq: number) => ({
  role: "user",
  content: text,
  timestamp: seq * 1_000,
  __openclaw: { id: `u${seq}`, seq },
});
const botRow = (content: Row[], seq: number) => ({
  role: "assistant",
  content,
  timestamp: seq * 1_000,
  __openclaw: { id: `a${seq}`, seq, runId: `run-${seq}` },
});
const textsOf = (item: TranscriptItem) =>
  item.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : []));
const lastHistory = (gateway: FakeGateway) =>
  gateway.calls("chat.history").at(-1) as HistoryParams & { sessionKey: string };

describe("a long message in history (#1257)", () => {
  it("keeps a text block as long as the live reply", () => {
    expect(MAX_TEXT_BLOCK_CHARS).toBe(MAX_RUN_TEXT_CHARS);
    expect(HISTORY_TEXT_CHARS).toBe(MAX_TEXT_BLOCK_CHARS);
  });

  it("is whole in the state at 10,000 characters, a person's and a bot's alike", async () => {
    const asked = words(10_000, "question");
    const reply = words(10_000, "answer");
    const gateway = historyOf([userRow(asked, 1), botRow([{ type: "text", text: reply }], 2)]);
    const { client, transcript } = await openTask({ gateway });
    try {
      // The page asks for as much text as a block keeps; a tool's plain result for the default.
      expect(lastHistory(gateway)).toMatchObject({
        sessionKey: KEY,
        maxChars: MAX_TEXT_BLOCK_CHARS,
        toolResultMaxChars: GATEWAY_HISTORY_TEXT_CHARS,
      });
      const [user, bot] = transcript().items;
      expect(textsOf(user!)).toEqual([asked]);
      expect(textsOf(bot!)).toEqual([reply]);
      for (const item of [user!, bot!]) {
        expect(item.cut).toBeUndefined();
        expect(item.truncated).toBeUndefined();
        expect(wordsCut(item)).toBe(false);
        expect(textBlockCut(item, 0)).toBe(false);
      }
    } finally {
      client.stop();
    }
  });

  it("is marked cut at 40,000 characters, and its whole text is read", async () => {
    const asked = words(40_000, "question");
    const reply = words(40_000, "answer");
    const rows = [userRow(asked, 1), botRow([{ type: "text", text: reply }], 2)];
    const gateway = historyOf(rows);
    const { client, transcript } = await openTask({ gateway });
    try {
      const [user, bot] = transcript().items;
      for (const [item, whole] of [
        [user!, asked],
        [bot!, reply],
      ] as const) {
        expect(item.cut).toContain("blocks[0].text");
        expect(textBlockCut(item, 0)).toBe(true);
        const shown = textsOf(item)[0]!;
        expect(jsonTextLength(shown)).toBeLessThanOrEqual(MAX_TEXT_BLOCK_CHARS);
        expect(whole.startsWith(shown)).toBe(true);
        const read = await client.readHistoryItem(KEY, item.id);
        expect(lastHistory(gateway).maxChars).toBe(MAX_HISTORY_READ_CHARS);
        expect(textsOf(read!)).toEqual([whole]);
        expect(read!.truncated).toBeUndefined();
      }
      // Nothing read whole is kept.
      expect(transcript().items[1]).toEqual(bot);
    } finally {
      client.stop();
    }
  });

  it("keeps reasoning and tool blocks at their bound", async () => {
    const thinking = words(10_000, "thinking");
    const args = JSON.stringify({ path: words(10_000, "path") });
    const gateway = historyOf([
      userRow("check the disk", 1),
      botRow(
        [
          { type: "thinking", thinking },
          { type: "toolCall", id: "call-1", name: "exec", arguments: args },
          { type: "text", text: "done" },
        ],
        2,
      ),
    ]);
    const { client, transcript } = await openTask({ gateway });
    try {
      const bot = transcript().items[1]!;
      const reasoning = bot.blocks.find((block) => block.kind === "reasoning")!;
      const call = bot.blocks.find((block) => block.kind === "tool-call")!;
      expect(reasoning.kind === "reasoning" && jsonTextLength(reasoning.text)).toBeLessThanOrEqual(
        MAX_BLOCK_CHARS,
      );
      expect(
        call.kind === "tool-call" && jsonTextLength(call.argumentsText ?? ""),
      ).toBeLessThanOrEqual(MAX_ITEM_TOOL_CHARS);
      const index = bot.blocks.indexOf(reasoning);
      expect(bot.cut).toContain(`blocks[${index}].text`);
      // A cut reasoning block is not a message's words.
      expect(textBlockCut(bot, index)).toBe(false);
    } finally {
      client.stop();
    }
  });
});

describe("a whole read of a history item (#1257)", () => {
  const rows = [userRow(words(40_000, "question"), 1)];

  it("is not asked while the history shown was read on an earlier connection", async () => {
    const gateway = historyOf(rows);
    const { client, transcript } = await openTask({ gateway });
    try {
      const item = transcript().items[0]!;
      // The reconnect's own read of the history is held: what shows was read on the last one.
      const held = deferred<unknown>();
      gateway.handlers["chat.history"] = () => held.promise;
      const loadedAt = transcript().loadedAt;
      const before = gateway.calls("chat.history").length;
      gateway.dropAll();
      await until(() => gateway.calls("chat.history").length > before);
      await expect(client.readHistoryItem(KEY, item.id)).rejects.toThrow(WHOLE_READ_NOT_YET);
      expect(
        gateway.calls("chat.history").filter((params) => {
          return (params as HistoryParams).maxChars === MAX_HISTORY_READ_CHARS;
        }),
      ).toEqual([]);
      // Once this connection has read it, the whole read goes to it.
      held.resolve({ messages: projected(rows, { maxChars: HISTORY_TEXT_CHARS }) });
      gateway.handlers["chat.history"] = (params) => ({
        messages: projected(rows, params as HistoryParams),
      });
      await until(() => transcript().loadedAt !== loadedAt);
      await expect(client.readHistoryItem(KEY, item.id)).resolves.toMatchObject({ id: item.id });
    } finally {
      client.stop();
    }
  });

  it("ends with its connection: an answer after a drop is never given", async () => {
    const gateway = historyOf(rows);
    const { client, transcript } = await openTask({ gateway });
    try {
      const item = transcript().items[0]!;
      const late = deferred<unknown>();
      gateway.handlers["chat.history"] = (params) =>
        (params as HistoryParams).maxChars === MAX_HISTORY_READ_CHARS
          ? late.promise
          : { messages: projected(rows, params as HistoryParams) };
      const read = client.readHistoryItem(KEY, item.id);
      await until(() =>
        gateway
          .calls("chat.history")
          .some((params) => (params as HistoryParams).maxChars === MAX_HISTORY_READ_CHARS),
      );
      gateway.dropAll();
      await expect(read).rejects.toThrow(WHOLE_READ_CONNECTION_CHANGED);
      late.resolve({ messages: projected(rows, { maxChars: MAX_HISTORY_READ_CHARS }) });
      // Asked once: nothing asks it again on the new connection.
      await until(() => client.state.connection.status === "connected");
      expect(
        gateway
          .calls("chat.history")
          .filter((params) => (params as HistoryParams).maxChars === MAX_HISTORY_READ_CHARS),
      ).toHaveLength(1);
    } finally {
      client.stop();
    }
  });
});

// What the iPhone's search asks the gateway, and when (docs/design/search.md, sections 6, 8 and
// 11; `src/search.ts`): the message search after typing pauses, for the latest text, only while
// the chosen scope shows messages; every change to the text or the connection starts again and
// drops what an earlier one still had out; a switch of gateway empties the field.

import { initialState, type ClawtrateState, type MessageSearch } from "@clawtrate/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEADLINE_MS,
  PAUSE_MS,
  POOL,
  SEARCH_PARTS,
  messagesGroup,
  wholeReply,
} from "../../../packages/ui/src/search/rules.ts";
import { createSearch } from "../src/search.ts";

const REPLY: MessageSearch = {
  hits: [],
  titles: {},
  truncated: false,
  indexing: false,
  archivedExcluded: 0,
};
const reply = (word: string): MessageSearch => ({
  ...REPLY,
  hits: [
    {
      sessionKey: "agent:otto:disk",
      sessionId: "s-disk",
      messageId: `m-${word}`,
      botId: "otto",
      role: "assistant",
      timestamp: 1,
      snippet: word,
    },
  ],
});

/** The client's state, connected to one gateway unless `over` says otherwise. */
const at = (over: Partial<ClawtrateState["connection"]> = {}): ClawtrateState => ({
  ...initialState,
  connection: {
    ...initialState.connection,
    status: "connected",
    gatewayUrl: "wss://home.example",
    gatewayId: "gateway-a",
    target: 1,
    ...over,
  },
});

/** A search over a gateway whose answers wait until a test gives them. */
function searching(state = at()) {
  const now = { state };
  const asked: Array<{
    query: string;
    botId: string | null;
    after: string | undefined;
    settled: string | boolean;
    answer: (reply: MessageSearch) => void;
    refuse: (error: Error) => void;
  }> = [];
  const search = createSearch({
    send: (command) => {
      if (command.type === "searchMessages")
        return new Promise<MessageSearch>((answer, refuse) =>
          asked.push({
            query: command.query,
            botId: command.botId,
            after: command.after?.id,
            settled: command.settledAfter?.id ?? command.settled === true,
            answer,
            refuse,
          }),
        ) as never;
      throw new Error(`Unexpected ${command.type}`);
    },
    read: () => now.state,
  });
  return { search, asked, now };
}
const flush = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("the message search", () => {
  it("#8288: a new query and the removal of the old results arrive together", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.answer(reply("disk"));
    await flush();
    expect(search.get().messages.status).toBe("done");
    const changes: string[] = [];
    search.subscribe(() => changes.push(search.get().messages.status));
    search.type("disks");
    expect(changes).toEqual(["searching"]);
  });

  it("#8910: asks for settled chats only where one can be reopened, and for more of them once", async () => {
    const reads = searching();
    reads.search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    expect(reads.asked[0]!.settled).toBe(false);

    const { search, asked } = searching(at({ canOperate: true }));
    const chat = (key: string) => ({
      ...{ key, botId: "otto", sessionId: key, title: `Disk ${key}` },
      ...{ preview: null, archivedAt: 1, updatedAt: 1 },
    });
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    expect(asked[0]!.settled).toBe(true);
    asked[0]!.answer({ ...REPLY, settled: [chat("a")], settledNext: { at: 1, id: "a" } });
    await flush();
    void search.moreSettled();
    void search.moreSettled();
    expect(asked.map((each) => each.settled)).toEqual([true, "a"]);
    asked[1]!.refuse(new Error("no"));
    await flush();
    expect(search.get().messages).toMatchObject({ settledMore: "failed" });
    void search.moreSettled();
    asked[2]!.answer({ ...REPLY, settled: [chat("b")] });
    await flush();
    const { messages } = search.get();
    expect(messages).toMatchObject({
      settledMore: null,
      reply: { settled: [{ key: "a" }, { key: "b" }] },
    });
    expect(messages).not.toHaveProperty("reply.settledNext");
  });

  it("is asked once typing pauses for 250 ms, for the latest text, trimmed", async () => {
    const { search, asked } = searching();
    search.type("d");
    await vi.advanceTimersByTimeAsync(PAUSE_MS - 50);
    search.type("disk ");
    await vi.advanceTimersByTimeAsync(PAUSE_MS - 1);
    expect(asked).toEqual([]);
    expect(search.get().messages).toEqual({ status: "searching" });
    await vi.advanceTimersByTimeAsync(1);
    expect(asked.map(({ query, botId }) => ({ query, botId }))).toEqual([
      { query: "disk", botId: null },
    ]);
    asked[0]!.answer(reply("disk"));
    await flush();
    expect(search.get().messages).toMatchObject({ status: "done", reply: reply("disk") });
  });

  it("F-618: waits for the results screen to return before sending a queued search", async () => {
    const { search, asked } = searching();
    search.type("disk");
    search.cover(true);
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    expect(asked).toHaveLength(0);
    search.cover(false);
    await flush();
    expect(asked).toHaveLength(1);
    asked[0]!.answer(REPLY);
    await flush();
    search.searchEach(Array.from({ length: POOL + 1 }, (_, index) => String(index)));
    expect(asked).toHaveLength(POOL + 1);
    search.cover(true);
    asked[1]!.answer(REPLY);
    await flush();
    expect(asked).toHaveLength(POOL + 1);
    search.cover(false);
    await flush();
    expect(asked).toHaveLength(POOL + 2);
    search.dispose();
  });

  it("F-240: a queued query never reaches the replacement gateway before Search redraws", async () => {
    const { search, asked, now } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    search.type("disk full");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    expect(asked).toHaveLength(1);
    now.state = at({ gatewayId: "gateway-b", connectedAt: 2 });
    asked[0]!.answer(REPLY);
    await flush();
    expect(asked).toHaveLength(1);
  });

  it("asks nothing for an empty field, or one of spaces", async () => {
    const { search, asked } = searching();
    search.type("   ");
    await vi.advanceTimersByTimeAsync(PAUSE_MS * 4);
    expect(asked).toEqual([]);
    expect(search.get().messages).toEqual({ status: "idle" });
  });

  it("starts again at every change to the text, and drops the answer to the text before", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    const before = search.get().generation;
    search.type("disk full");
    // At once, before the pause: the earlier answer's rows are gone.
    expect(search.get().generation).toBe(before + 1);
    expect(search.get().messages).toEqual({ status: "searching" });
    asked[0]!.answer(reply("disk"));
    await flush();
    expect(search.get().messages).toEqual({ status: "searching" });
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    expect(asked.map((each) => each.query)).toEqual(["disk", "disk full"]);
    asked[1]!.answer(reply("full"));
    await flush();
    expect(search.get().messages).toMatchObject({ status: "done", reply: reply("full") });
  });

  it("keeps one request out at a time: the next waits for the one before", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    search.type("disk full");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    expect(asked).toHaveLength(1);
    asked[0]!.answer(REPLY);
    await flush();
    expect(asked.map((each) => each.query)).toEqual(["disk", "disk full"]);
  });

  it("gives up on a request not answered in 8 seconds, in the design's words", async () => {
    const { search } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS + DEADLINE_MS);
    expect(search.get().messages).toEqual({
      status: "failed",
      error: "the gateway didn't answer in 8 seconds",
    });
  });

  it("asks again on Try again, after a failure", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.refuse(new Error("the search index is busy"));
    await flush();
    expect(search.get().messages).toEqual({ status: "failed", error: "the search index is busy" });
    search.retry();
    await flush();
    expect(asked.map((each) => each.query)).toEqual(["disk", "disk"]);
  });
});

describe("refreshing messages", () => {
  const page = (id: string): MessageSearch => ({
    ...reply(id),
    truncated: true,
    searchedTo: { at: 1, id: "m-" + id },
  });

  it("#8458: a failed refresh cannot offer a second reader of a page still on its way", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.answer(page("z"));
    await flush();
    search.refreshMessages();
    asked[1]!.answer(page("y"));
    await flush();
    asked
      .slice(2)
      .find((request) => !request.after)!
      .refuse(new Error("busy"));
    await flush();
    search.older();
    await flush();
    expect(asked).toHaveLength(4);
    asked.find((request) => request.after === "m-y")!.answer(reply("x"));
    await flush();
    const now = search.get().messages;
    expect(
      now.status === "done" && wholeReply(now.reply, now.older).hits.map((h) => h.snippet),
    ).toEqual(["z", "y", "x"]);
  });

  it("#8458: a burst beyond the page budget starts the list over, and the page still on its way stays out of it", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.answer(page("old"));
    await flush();
    search.refreshMessages();
    asked[1]!.answer(page("older"));
    await flush();
    const [paging] = asked.splice(
      asked.findIndex((request) => request.after === "m-older"),
      1,
    );
    for (let i = 1; i <= SEARCH_PARTS; i++) {
      expect(asked).toHaveLength(i + 2);
      asked[i + 1]!.answer(page(String(i)));
      await flush();
    }
    paging!.answer(page("oldest"));
    await flush();
    const now = search.get().messages;
    expect(
      now.status === "done" && wholeReply(now.reply, now.older).hits.map((h) => h.snippet),
    ).toEqual(Array.from({ length: SEARCH_PARTS }, (_, i) => String(i + 1)));
    search.older();
    await flush();
    expect(asked).toHaveLength(SEARCH_PARTS + 3);
    expect(asked.at(-1)!.after).toBe(`m-${SEARCH_PARTS}`);
  });

  it("#8458: a late bot on an older engine cannot hide what each refresh found", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.answer({ ...reply("a"), truncated: true });
    await flush();
    search.searchEach(["otto"]);
    for (const [i, word] of ["y", "z"].entries()) {
      search.refreshMessages();
      await flush();
      asked[i + 2]!.answer({ ...reply(word), truncated: true });
      await flush();
    }
    asked[1]!.answer({
      ...reply("a"),
      hits: ["a", "0"].flatMap((word) => reply(word).hits),
    });
    await flush();
    const group = messagesGroup(search.get().messages, ["otto"], (id) => id);
    expect(
      group.drawn === "yes" && group.sections.flatMap((s) => s.hits.map((h) => h.snippet)),
    ).toEqual(["z", "y", "a", "0"]);
  });
});

describe("rare cases of an open search", () => {
  it("#8485: a refresh from before Try again leaves what it found in place", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.refuse(new Error("busy"));
    await flush();
    search.refreshMessages();
    await flush();
    search.retry();
    asked[1]!.answer({ ...reply("kept"), truncated: true, searchedTo: { at: 1, id: "m-kept" } });
    await flush();
    const rest = asked.slice(2);
    rest
      .find((request) => !request.after)!
      .answer({ ...REPLY, hits: ["new", "kept"].flatMap((word) => reply(word).hits) });
    await flush();
    rest.find((request) => request.after)?.answer(REPLY);
    await flush();
    const now = search.get().messages;
    expect(now.status === "done" && now.reply.hits.map((hit) => hit.snippet)).toEqual([
      "new",
      "kept",
    ]);
  });

  it("#8485: a bot's own newer reply decides what the first search found in it, until a refresh finds more", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    const first = ["taken back", "edited"].flatMap((word) => reply(word).hits);
    asked[0]!.answer({ ...REPLY, hits: first, truncated: true });
    await flush();
    const shown = () => {
      const group = messagesGroup(search.get().messages, ["otto"], (id) => id);
      return group.drawn === "yes" && group.sections.flatMap((s) => s.hits.map((h) => h.snippet));
    };
    search.searchEach(["otto"]);
    asked[1]!.answer({ ...REPLY, hits: [{ ...first[1]!, snippet: "newer words" }] });
    await flush();
    expect(shown()).toEqual(["newer words"]);
    search.refreshMessages();
    await flush();
    asked[2]!.answer({ ...reply("zebra"), truncated: true });
    await flush();
    expect(shown()).toEqual(["zebra", "newer words"]);
  });
});

describe("the scopes", () => {
  it("#6366: queued searches wait for a scope that displays messages", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    search.type("disk full");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    search.choose("unread");
    asked[0]!.answer(REPLY);
    await flush();
    expect(asked).toHaveLength(1);
    search.choose("messages");
    await flush();
    expect(asked.map((hit) => hit.query)).toEqual(["disk", "disk full"]);
    asked[1]!.answer(REPLY);
    await flush();
    search.searchEach(Array.from({ length: POOL + 1 }, (_, i) => String(i)));
    search.choose("unread");
    asked[2]!.answer(REPLY);
    await flush();
    expect(asked).toHaveLength(POOL + 2);
    search.choose("all");
    await flush();
    expect(asked).toHaveLength(POOL + 3);
    search.dispose();
  });

  it("Bots asks nothing; choosing Messages then asks for the text, once", async () => {
    const { search, asked } = searching();
    search.choose("bots");
    search.type("otto");
    await vi.advanceTimersByTimeAsync(PAUSE_MS * 2);
    expect(asked).toEqual([]);
    search.choose("messages");
    await flush();
    expect(asked.map((each) => each.query)).toEqual(["otto"]);
    // Back and forth again, the answer it has is kept: nothing more is asked.
    search.choose("bots");
    search.choose("all");
    await flush();
    expect(asked).toHaveLength(1);
  });
});

describe("the connection", () => {
  it("offline, nothing is asked and the search says so; once connected the text is asked once", async () => {
    const { search, asked, now } = searching(at({ status: "reconnecting" }));
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS * 2);
    expect(asked).toEqual([]);
    expect(search.get().messages).toEqual({ status: "offline" });
    now.state = at();
    search.connection(now.state.connection);
    await flush();
    expect(asked.map((each) => each.query)).toEqual(["disk"]);
    search.connection(now.state.connection);
    await flush();
    expect(asked).toHaveLength(1);
  });

  it("a change of connection drops what an earlier one still had out", async () => {
    const { search, asked, now } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    now.state = at({ status: "reconnecting" });
    search.connection(now.state.connection);
    asked[0]!.answer(reply("disk"));
    await flush();
    expect(search.get().messages).toEqual({ status: "offline" });
  });

  it("an answer that comes after core's connection changed is dropped, before Search is told of it", async () => {
    const { search, asked, now } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    // Core points the host at another gateway; the screen's effect hasn't run yet.
    now.state = at({ gatewayUrl: "wss://cabin.example", gatewayId: "gateway-b", target: 2 });
    asked[0]!.answer(reply("disk"));
    await flush();
    expect(search.get().messages).toEqual({ status: "searching" });
  });

  it("a bot's own answer after core's connection changed is dropped too", async () => {
    const { search, asked, now } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.answer({ ...REPLY, truncated: true });
    await flush();
    search.searchEach(["a"]);
    await flush();
    now.state = at({ status: "reconnecting" });
    asked[1]!.answer(reply("a"));
    await flush();
    const state = search.get().messages;
    expect(state.status === "done" && state.each?.bots.map((bot) => bot.state)).toEqual([
      "pending",
    ]);
  });

  it("names the connection its answers were asked on", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.answer(REPLY);
    await flush();
    expect(search.get().on).toMatchObject({ status: "connected", gatewayId: "gateway-a" });
  });

  it("another gateway empties the field, and an answer from the one before is dropped", async () => {
    const { search, asked, now } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    now.state = at({ gatewayUrl: "wss://cabin.example", gatewayId: "gateway-b", target: 2 });
    search.connection(now.state.connection);
    expect(search.get().text).toBe("");
    asked[0]!.answer(reply("disk"));
    await flush();
    expect(search.get().messages).toEqual({ status: "idle" });
  });
});

describe("Search each bot for more", () => {
  it("asks each bot once, in the order given, at most four at a time", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.answer({ ...REPLY, truncated: true });
    await flush();
    const bots = ["a", "b", "c", "d", "e", "f"];
    search.searchEach(bots);
    await flush();
    expect(asked.slice(1).map((each) => each.botId)).toEqual(bots.slice(0, POOL));
    asked[1]!.answer(REPLY);
    await flush();
    expect(asked.slice(1).map((each) => each.botId)).toEqual(bots.slice(0, POOL + 1));
    for (const each of asked.slice(2)) each.answer(REPLY);
    await flush();
    for (const each of asked.slice(POOL + 2)) each.answer(REPLY);
    await flush();
    expect(asked.slice(1).map((each) => each.botId)).toEqual(bots);
    const state = search.get().messages;
    expect(state.status === "done" && state.each?.bots.map((bot) => bot.state)).toEqual(
      bots.map(() => "done"),
    );
  });

  it("stops asking once the text changes", async () => {
    const { search, asked } = searching();
    search.type("disk");
    await vi.advanceTimersByTimeAsync(PAUSE_MS);
    asked[0]!.answer({ ...REPLY, truncated: true });
    await flush();
    search.searchEach(["a", "b", "c", "d", "e", "f"]);
    await flush();
    search.type("disk full");
    for (const each of asked.slice(1)) each.answer(REPLY);
    await flush();
    expect(asked.slice(1).map((each) => each.botId)).toEqual(["a", "b", "c", "d"]);
  });
});

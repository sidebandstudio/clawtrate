import { initialState, type ClawtrateState, type ExchangeMessage } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { backTo, exchangeSignal, withNewest } from "../src/cards/exchange-pages.ts";

const message = (id: string): ExchangeMessage => ({
  id,
  botId: "fern",
  taskKey: "t",
  text: id,
  at: 0,
  files: [],
});
const page = (ids: string, earlier: { at: number; n: number } | null = null) => ({
  messages: [...ids].map(message),
  earlier,
});
const ids = (held: { messages: ExchangeMessage[] }) => held.messages.map(({ id }) => id).join("");

describe("an exchange held in the view", () => {
  it("#4326: keeps the older messages read and takes the newest page's own", () => {
    const first = withNewest(null, page("cd", { at: 3, n: 3 }));
    expect(ids(first)).toBe("cd");
    const all = { messages: [...page("ab").messages, ...first.messages], earlier: null };
    const next = withNewest(all, page("de", { at: 4, n: 4 }));
    expect(ids(next)).toBe("abcde");
    expect(next.earlier).toBeNull();
  });

  it("#4326: starts again from a page that no longer reaches what it holds, so nothing is missing between", () => {
    const next = withNewest(page("ab"), page("yz", { at: 9, n: 9 }));
    expect(next).toEqual(page("yz", { at: 9, n: 9 }));
  });

  it("#4326: with more than a page come since, reads back to what it holds, and keeps the older messages", async () => {
    const held = page("abc");
    const asked: number[] = [];
    const pages = [page("ef", { at: 5, n: 5 }), page("cd", { at: 3, n: 3 })];
    const joined = await backTo(new Set("abc"), page("gh", { at: 7, n: 7 }), async ({ at }) => {
      asked.push(at);
      return pages.shift()!;
    });
    expect(asked).toEqual([7, 5]);
    expect(withNewest(held, joined)).toEqual(page("abcdefgh"));
  });

  it("#4444: once it reaches the first page, keeps that older messages aren't shown", async () => {
    const first = { ...page("ab"), older: true as const };
    const joined = await backTo(new Set("x"), page("cd", { at: 3, n: 3 }), () =>
      Promise.resolve(first),
    );
    expect(joined).toEqual({ ...page("abcd"), older: true });
    expect(withNewest(joined, page("de", { at: 4, n: 4 }))).toEqual({
      ...page("abcde"),
      older: true,
    });
  });

  it("#4326: reads nothing more when the newest page has a message it holds, or is all there is", async () => {
    const never = () => Promise.reject(new Error("Read."));
    const near = page("cd", { at: 3, n: 3 });
    expect(await backTo(new Set("abc"), near, never)).toEqual(near);
    expect(await backTo(new Set("abc"), page("yz"), never)).toEqual(page("yz"));
  });
});

describe("when the exchange is read again", () => {
  const state = (change: (state: ClawtrateState) => void): ClawtrateState => {
    const made = structuredClone(initialState);
    made.connection = { ...made.connection, engine: true, status: "connected" };
    made.tasksByBot = {
      fern: [
        {
          key: "f1",
          botId: "fern",
          sessionId: null,
          title: "",
          preview: null,
          updatedAt: 1,
          status: "running",
          unread: false,
          startedBy: { botId: "otto", fromKey: "t" },
        },
      ],
    };
    change(made);
    return made;
  };
  const signal = (change: (state: ClawtrateState) => void = () => {}) =>
    exchangeSignal(state(change), "t", "fern");

  it("#4326: changes as the other bot's work for this task does, and not for another task's", () => {
    const at = signal();
    expect(at).not.toBeNull();
    expect(signal()).toBe(at);
    expect(signal((made) => (made.tasksByBot.fern![0]!.status = "idle"))).not.toBe(at);
    const other = (made: ClawtrateState) =>
      void made.tasksByBot.fern!.push({
        ...made.tasksByBot.fern![0]!,
        key: "f2",
        startedBy: { botId: "otto", fromKey: "another" },
      });
    expect(signal(other)).toBe(at);
  });

  it("#4326: is nothing to read off the engine or with no connection", () => {
    expect(signal((made) => (made.connection.status = "reconnecting"))).toBeNull();
    expect(signal((made) => delete made.connection.engine)).toBeNull();
  });
});

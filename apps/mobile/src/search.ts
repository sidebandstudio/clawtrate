// Messages and files wait for a pause in typing. Answers belong to the query and
// connection that asked for them, even before the screen hears of a connection change.

import {
  listedBots,
  type BridgeSession,
  type ClawtrateState,
  type ConnectionState,
  type MessageSearch,
  type SearchedTo,
} from "@clawtrate/core";
import { isNotAvailable } from "./not-available.ts";
import {
  FILE_BATCH,
  fileResult,
  pendingFiles,
  settledFiles,
  stampOf,
  type FilesState,
} from "../../../packages/ui/src/search/files.ts";
import {
  PAUSE_MS,
  POOL,
  reason,
  readRefresh,
  readTo,
  refreshedMessages,
  SEARCH_PARTS,
  withDeadline,
  type EachBot,
  type MessagesState,
} from "../../../packages/ui/src/search/rules.ts";
import { engineMachine } from "../../../packages/ui/src/format.ts";

/** The phone's scopes (search.md §11), less those it has nothing to open for (decisions.md). */
export type Scope = "all" | "messages" | "bots" | "unread";

/** Bots and Unread use only the lists on the phone. */
export const asksMessages = (scope: Scope) => scope === "all" || scope === "messages";

export type SearchState = {
  /** The field's text, as typed. */
  text: string;
  scope: Scope;
  /** Advanced by every change to the query and every change of connection. */
  generation: number;
  messages: MessagesState;
  files: FilesState | "unavailable" | null;
  on: ConnectionState;
};

export type SearchDeps = {
  send: BridgeSession["apply"];
  /** The client's state now. */
  read: () => ClawtrateState;
};

export type Search = ReturnType<typeof createSearch>;

/** What a search's answers belong to: an answer from before a change of it is dropped. */
const connectionKey = ({
  status,
  gatewayUrl,
  scopes,
  connectedAt,
  hello,
  canOperate,
}: ConnectionState) =>
  `${status}\n${gatewayUrl}\n${scopes.join(",")}\n${connectedAt}\n${hello}\n${canOperate}`;

/** The same connection: the same gateway, in the same state, with the same access. */
export const sameConnection = (a: ConnectionState, b: ConnectionState) =>
  connectionKey(a) === connectionKey(b) && !switchedGateway(a, b);

/**
 * Another gateway than before: another address, the host pointed anew (`target`), or another
 * identity once both are known. Its search starts empty (search.md §2).
 */
export function switchedGateway(before: ConnectionState, after: ConnectionState): boolean {
  return (
    before.gatewayUrl !== after.gatewayUrl ||
    before.target !== after.target ||
    (before.gatewayId !== null && after.gatewayId !== null && before.gatewayId !== after.gatewayId)
  );
}

export function createSearch({ send, read }: SearchDeps) {
  let state: SearchState = {
    text: "",
    scope: "all",
    generation: 0,
    files: null,
    messages: { status: "idle" },
    on: read().connection,
  };
  const listeners = new Set<() => void>();
  let connection = read().connection;
  let covered = false;
  const waiting = new Set<() => void>();
  const wake = () => {
    for (const resume of waiting) resume();
    waiting.clear();
  };
  const hidden = () => covered || !asksMessages(state.scope);
  const untilVisible = () => new Promise<void>((resume) => waiting.add(resume));
  let timer: ReturnType<typeof setTimeout> | null = null;
  // One message search in flight: the next waits for it, or for its 8 seconds.
  let lane: Promise<void> = Promise.resolve();
  // Counts the searches begun: one from before the latest would write older results.
  let searches = 0;

  const set = (change: Partial<SearchState>) => {
    state = { ...state, ...change };
    for (const listener of [...listeners]) listener();
  };
  /** Change what the message search shows, if it is still this generation's on this connection. */
  const setMessages = (
    gen: number,
    change: (now: MessagesState) => MessagesState,
    on: ConnectionState = state.on,
  ) => {
    if (gen === state.generation && sameConnection(on, read().connection))
      set({ messages: change(state.messages), on });
  };
  const query = () => state.text.trim();
  const connected = () => read().connection.status === "connected";

  let kept: string | null = null;
  let round = 0;
  const roster = () => listedBots(read(), kept).map((bot) => bot.id);
  const current = (id: number) => id === round && sameConnection(state.on, read().connection);

  // Leaving All stops these reads without losing a message search shared with Messages.
  function endFiles() {
    round++;
    if (state.files && state.files !== "unavailable" && state.files.status === "run")
      void send({ type: "endFileSearches" }).catch(() => {});
    wake();
  }

  async function searchFiles(bots: string[]) {
    const id = round;
    const stamp = stampOf(state.on);
    if (!stamp || !current(id) || state.files === "unavailable") return;
    const listed = roster();
    const batch = bots.filter((bot) => listed.includes(bot));
    if (!batch.length) return;
    set({ files: pendingFiles(state.files ?? { status: "idle" }, batch, listed) });
    // The engine times both the wait behind another folder and the read itself.
    let stuck = false;
    for (const botId of batch) {
      while (covered && current(id)) await untilVisible();
      if (!current(id)) return;
      if (!roster().includes(botId)) continue;
      const settled = stuck
        ? { botId, state: "failed" as const, unsent: true }
        : await fileResult(botId, () =>
            send({ type: "searchFiles", query: query(), botId, search: id, stamp }),
          );
      if (!current(id) || !settled || !state.files) return;
      if (isNotAvailable(settled.error)) return set({ files: "unavailable" });
      if (settled.unsent || settled.timedOut) stuck = true;
      set({ files: settledFiles(state.files, settled) });
    }
  }

  function startFiles() {
    const bots = roster().slice(0, FILE_BATCH);
    if (bots.length) void searchFiles(bots);
    else set({ files: { status: "unloaded" } });
  }

  function askFiles() {
    if (state.scope !== "all" || !connected() || !query() || !current(round)) return;
    if (query().length >= 2 && state.on.canOperate) startFiles();
  }

  async function searchMessages(
    gen: number,
    q: string,
    mode: "start" | "older" | "refresh" = "start",
  ) {
    const on = state.on;
    if (mode === "start") searches++;
    const search = searches;
    const valid = () =>
      gen === state.generation && search === searches && sameConnection(on, read().connection);
    const refresh = mode === "refresh";
    let after: SearchedTo | undefined;
    if (mode === "older") {
      const now = state.messages;
      if (now.status !== "done" || !now.older || now.older.reading) return;
      const { replies, asked = replies.length } = now.older;
      after = readTo(now);
      if (!after) return;
      set({ messages: { ...now, older: { replies, asked, reading: true } } });
    } else if (!refresh) setMessages(gen, () => ({ status: "searching" }));
    await lane;
    const page = async (after?: SearchedTo) => {
      while (hidden() && gen === state.generation) await untilVisible();
      if (!valid()) return null;
      const asked = withDeadline(
        send({
          type: "searchMessages",
          query: q,
          botId: null,
          readsOn: true,
          // One that only reads can't reopen a settled chat, so it is offered none.
          ...(on.canOperate && { settled: true as const }),
          ...(after && { after }),
        }),
        engineMachine(on),
      );
      lane = asked.then(
        () => {},
        () => {},
      );
      return asked;
    };
    const listed = () =>
      new Set(Object.values(read().tasksByBot).flatMap((list) => list.map((task) => task.key)));
    if (refresh) {
      const fresh = await readRefresh(() => state.messages, page).catch(() => null);
      if (fresh && valid()) set({ messages: refreshedMessages(state.messages, fresh, listed()) });
      return;
    }
    for (let part = 0; part < SEARCH_PARTS; part++) {
      try {
        const reply = await page(after);
        if (!reply || !valid()) return;
        const now = state.messages;
        const reading = !!reply.searchedTo && part + 1 < SEARCH_PARTS;
        if (after) {
          if (now.status !== "done" || !now.older || readTo(now) !== after) return;
          const older = { ...now.older, replies: [...now.older.replies, reply], reading };
          set({ messages: { ...now, older } });
        } else {
          const older = reply.searchedTo && { replies: [], reading };
          set({
            messages: {
              status: "done",
              reply,
              listed: listed(),
              each: null,
              ...(older && { older }),
            },
          });
        }
        after = reply.searchedTo;
        if (!after) return;
      } catch (error) {
        if (!valid()) return;
        const now = state.messages;
        if (after) {
          if (now.status === "done" && now.older && readTo(now) === after)
            set({ messages: { ...now, older: { ...now.older, reading: false } } });
        } else set({ messages: { status: "failed", error: reason(error) } });
        return;
      }
    }
  }

  /** Ask the gateway for the latest text, once, if the scope shows what it finds. */
  function askNow(gen: number) {
    const q = query();
    if (!q || gen !== state.generation) return;
    // A local scope chosen during the pause: not asked, so another scope asks it later.
    if (!asksMessages(state.scope))
      return setMessages(gen, (now) => (now.status === "searching" ? { status: "idle" } : now));
    if (!connected()) return setMessages(gen, () => ({ status: "offline" }), read().connection);
    void searchMessages(gen, q);
    askFiles();
  }

  /** A new generation: the gateway's answer to the previous query goes at once. */
  function restart(text = state.text): number {
    endFiles();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const asks = text.trim() !== "" && asksMessages(state.scope);
    set({
      text,
      generation: state.generation + 1,
      files: null,
      messages: { status: !asks ? "idle" : connected() ? "searching" : "offline" },
      on: read().connection,
    });
    return state.generation;
  }

  function botState(gen: number, botId: string, change: Partial<EachBot>, on: ConnectionState) {
    setMessages(
      gen,
      (now) =>
        now.status === "done" && now.each
          ? {
              ...now,
              each: {
                bots: now.each.bots.map((bot) =>
                  bot.botId === botId ? { ...bot, ...change } : bot,
                ),
              },
            }
          : now,
      on,
    );
  }

  async function searchBot(gen: number, q: string, botId: string) {
    while (hidden() && gen === state.generation) await untilVisible();
    const on = state.on;
    if (gen !== state.generation || !sameConnection(on, read().connection)) return;
    botState(gen, botId, { state: "pending", added: undefined }, on);
    try {
      const reply = await withDeadline(
        send({
          type: "searchMessages",
          query: q,
          botId,
          ...(on.canOperate && { settled: true as const }),
        }),
        engineMachine(read().connection),
      );
      botState(gen, botId, { state: "done", reply }, on);
    } catch (error) {
      botState(gen, botId, { state: "failed", error: reason(error) }, on);
    }
  }

  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** The field changed: a changed query starts again, and the gateway is asked after the pause. */
    type(text: string) {
      if (text.trim() === query()) return set({ text });
      const gen = restart(text);
      if (state.messages.status === "searching")
        timer = setTimeout(() => {
          timer = null;
          askNow(gen);
        }, PAUSE_MS);
    },

    /** Another scope: the sources it shows are asked for the current text if they were not. */
    choose(scope: Scope) {
      if (scope === state.scope) return;
      if (state.scope === "all") endFiles();
      set({ scope, files: null });
      if (!hidden()) wake();
      if (state.messages.status === "idle") askNow(state.generation);
      else if (timer === null) askFiles();
    },

    roster(keep: string | null) {
      kept = keep;
      const files = state.files;
      if (!files || files === "unavailable") return;
      const listed = roster();
      if (files.status === "unloaded" && listed.length) startFiles();
      if (files.status === "run") {
        const bots = files.bots.filter((bot) => listed.includes(bot.botId));
        if (bots.length !== files.bots.length) set({ files: { ...files, bots } });
      }
    },

    moreFiles(bots: string[]) {
      if (state.scope !== "all" || !query() || covered) return;
      void searchFiles(bots);
    },

    refreshMessages() {
      if (query() && connected() && timer === null && state.messages.status !== "idle")
        return searchMessages(state.generation, query(), "refresh");
    },

    older() {
      void searchMessages(state.generation, query(), "older");
    },

    /** The settled chats named by the query after those listed. */
    async moreSettled() {
      const gen = state.generation;
      const now = state.messages;
      const after = now.status === "done" && now.reply.settledNext;
      if (!after || now.settledMore === "loading") return;
      const more = (settledMore: "loading" | "failed" | null, page?: MessageSearch) =>
        setMessages(gen, (now) => {
          if (now.status !== "done") return now;
          if (!page) return { ...now, settledMore };
          const { settledNext: _, ...reply } = now.reply;
          const settled = [...(reply.settled ?? []), ...(page.settled ?? [])];
          const next = page.settledNext && { settledNext: page.settledNext };
          return { ...now, reply: { ...reply, settled, ...next }, settledMore };
        });
      more("loading");
      try {
        const page = await withDeadline(
          send({
            type: "searchMessages",
            query: query(),
            botId: null,
            settled: true,
            settledAfter: after,
          }),
          engineMachine(state.on),
        );
        more(null, page);
      } catch {
        more("failed");
      }
    },

    /** Try again, after the message search failed. */
    retry() {
      const q = query();
      if (q && state.messages.status === "failed") void searchMessages(state.generation, q);
    },

    /** "Search each bot for more", or the next bots: each bot once, four at a time. */
    searchEach(bots: readonly string[]) {
      const gen = state.generation;
      const q = query();
      if (state.messages.status !== "done") return;
      setMessages(gen, (now) =>
        now.status === "done"
          ? {
              ...now,
              each: {
                bots: [
                  ...(now.each?.bots ?? []),
                  ...bots.map((botId): EachBot => ({ botId, state: "queued" })),
                ],
              },
            }
          : now,
      );
      let next = 0;
      const lane = async () => {
        while (next < bots.length && gen === state.generation)
          await searchBot(gen, q, bots[next++]!);
      };
      for (let i = 0; i < POOL; i += 1) void lane();
    },

    /** Try again for one bot whose own search failed. */
    retryBot(botId: string) {
      void searchBot(state.generation, query(), botId);
    },

    /**
     * The connection changed: a new generation, the latest query asked again once connected. On
     * another gateway the text goes too.
     */
    connection(now: ConnectionState) {
      const before = connection;
      connection = now;
      if (switchedGateway(before, now)) {
        restart("");
        return;
      }
      if (connectionKey(before) === connectionKey(now)) return;
      askNow(restart());
    },

    cover(value: boolean) {
      covered = value;
      if (!hidden()) wake();
    },

    /** Search left the navigation stack: nothing still out changes it. */
    dispose() {
      endFiles();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      set({ generation: state.generation + 1 });
      listeners.clear();
    },
  };
}

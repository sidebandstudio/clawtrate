// Messages, files and routines wait for a pause in typing. Answers belong to the query and
// connection that asked for them, even before the screen hears of a connection change.

import {
  listedBots,
  type BridgeSession,
  type ClawtrateState,
  type ConnectionState,
} from "@clawtrate/core";
import { isNotAvailable } from "./not-available.ts";
import {
  FILE_BATCH,
  fileResult,
  pendingFiles,
  routineResults,
  settledFiles,
  stampOf,
  type FilesState,
  type RoutinesState,
  type SearchMore,
} from "../../../packages/ui/src/search/files-routines.ts";
import {
  PAUSE_MS,
  POOL,
  reason,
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
  routines: RoutinesState | "unavailable" | null;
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
    routines: null,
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
  let routineLane = Promise.resolve();
  const roster = () => listedBots(read(), kept).map((bot) => bot.id);
  const current = (id: number) => id === round && sameConnection(state.on, read().connection);

  // Leaving All stops these reads without losing a message search shared with Messages.
  function endAll() {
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

  async function routinePage(offset: number) {
    const id = round;
    const now = state.routines;
    if (!current(id) || now === "unavailable") return;
    if (offset && now?.status === "done" && now.more === "loading") return;
    set({
      routines:
        offset && now?.status === "done" ? { ...now, more: "loading" } : { status: "searching" },
    });
    await routineLane;
    while (covered && current(id)) await untilVisible();
    if (!current(id)) return;
    const asked = withDeadline(
      send({ type: "searchRoutines", query: query(), offset }),
      engineMachine(state.on),
    );
    routineLane = asked.then(
      () => {},
      () => {},
    );
    try {
      const page = await asked;
      if (current(id)) set({ routines: routineResults(now ?? { status: "idle" }, page, offset) });
    } catch (error) {
      if (!current(id)) return;
      const message = reason(error);
      set({
        routines: isNotAvailable(error)
          ? "unavailable"
          : offset && now?.status === "done"
            ? { ...now, more: { error: message } }
            : { status: "failed", error: message },
      });
    }
  }

  function askAll() {
    if (state.scope !== "all" || !connected() || !query() || !current(round)) return;
    void routinePage(0);
    if (query().length >= 2 && state.on.canOperate) startFiles();
  }

  async function searchMessages(gen: number, q: string) {
    const on = state.on;
    setMessages(gen, () => ({ status: "searching" }));
    await lane;
    while (hidden() && gen === state.generation) await untilVisible();
    if (gen !== state.generation || !sameConnection(on, read().connection)) return;
    const asked = withDeadline(
      send({ type: "searchMessages", query: q, botId: null }),
      engineMachine(read().connection),
    );
    lane = asked.then(
      () => {},
      () => {},
    );
    try {
      const reply = await asked;
      // Keys in the task list when the results came: a task that leaves it later says so.
      const listed = new Set(
        Object.values(read().tasksByBot).flatMap((list) => list.map((task) => task.key)),
      );
      setMessages(gen, () => ({ status: "done", reply, listed, each: null }), on);
    } catch (error) {
      setMessages(gen, () => ({ status: "failed", error: reason(error) }), on);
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
    askAll();
  }

  /** A new generation: the gateway's answer to the previous query goes at once. */
  function restart(): number {
    endAll();
    if (timer !== null) clearTimeout(timer);
    timer = null;
    const q = query();
    const asks = q !== "" && asksMessages(state.scope);
    set({
      generation: state.generation + 1,
      files: null,
      routines: null,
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
    botState(gen, botId, { state: "pending" }, on);
    try {
      const reply = await withDeadline(
        send({ type: "searchMessages", query: q, botId }),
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
      const before = query();
      set({ text });
      if (query() === before) return;
      const gen = restart();
      if (state.messages.status === "searching")
        timer = setTimeout(() => {
          timer = null;
          askNow(gen);
        }, PAUSE_MS);
    },

    /** Another scope: the sources it shows are asked for the current text if they were not. */
    choose(scope: Scope) {
      if (scope === state.scope) return;
      if (state.scope === "all") endAll();
      set({ scope, files: null, routines: null });
      if (!hidden()) wake();
      if (state.messages.status === "idle") askNow(state.generation);
      else if (timer === null) askAll();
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

    more(action: SearchMore) {
      if (state.scope !== "all" || !query() || covered) return;
      if (action.kind === "files") void searchFiles(action.bots);
      else void routinePage(action.offset);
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
        set({ text: "" });
        restart();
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
      endAll();
      if (timer !== null) clearTimeout(timer);
      timer = null;
      set({ generation: state.generation + 1 });
      listeners.clear();
    },
  };
}

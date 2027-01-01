// A chat that another device settled or deleted while it was open here stays open (#7283): the rule,
// and the real selection over a real in-process engine with two devices on it. Every name is invented.
import { createElement } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import {
  initialState,
  mainTaskKey,
  MAX_BOTS,
  MAX_LISTED_TASKS,
  NO_SUCH_TASK,
  type ArchivedPlace,
  type ArchivedTask,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Task,
} from "@clawtrate/core";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import { BridgeProvider, useBridge, useClawtrateState } from "../src/bridge.tsx";
import { followDraft } from "../src/Composer.tsx";
import {
  became,
  isHeld,
  isListed,
  leavesHere,
  movesHere,
  openedHere,
  settledAs,
  useGoneChat,
  type GoneChat,
  type OpenChat,
} from "../src/gone-chat.ts";
import { keepWords, readDraft, writeDraft } from "../src/kept-drafts.ts";
import { useSelection, type SelectionModel } from "../src/selection.ts";
import { useLeftWords } from "../src/left-words.ts";
import { act, bridgeFor, create, setUpRailWorld, storage, waitUntil } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => storage.clear());

const chat = (key: string) => ({ key, title: key }) as Task;
const fern = { id: "fern", name: "Fern" } as Bot;
const open: OpenChat = {
  ...{ gatewayId: "shed", bot: fern, task: chat("beds"), listed: true, on: 9, read: true },
};
/** What the engine says: Fern with its main chat alone, by a whole list read on this connection. */
function says({
  chats = ["main"],
  bots = [fern],
  connection = {},
  ...more
}: {
  chats?: string[];
  bots?: Bot[];
  connection?: object;
} & Partial<Omit<ClawtrateState, "bots" | "connection">> = {}) {
  const on = { gatewayId: "shed", target: 1, connectedAt: 9 };
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...on,
      ...{ status: "connected", engine: true, canManage: true },
      ...connection,
    },
    discovery: { ...initialState.discovery, tasksRead: on },
    bots,
    tasksByBot: { fern: chats.map(chat) },
    ...more,
  } as unknown as ClawtrateState;
}
it("#7949: reopening asks the engine about a deleted chat with only an ordinary unsent answer", async () => {
  const task = "20000000-0000-0000-0000-000000000001";
  const hidden = "20000000-0000-0000-0000-000000000002";
  const words = JSON.stringify({ answer: { picked: [], own: "By the pond" } });
  keepWords(`engine:shed|${task}|q1|question`, words);
  keepWords(`engine:shed|${hidden}|q2|question`, words, true);
  const asked: string[][] = [];
  const bridge = {
    getState: () => says(),
    invoke: async ({ keys }: { keys: string[] }) => {
      asked.push(keys);
      return [task];
    },
  } as unknown as ClawtrateBridge;
  let left!: ReturnType<typeof useLeftWords>;
  function Window() {
    left = useLeftWords(says({ connection: { hello: 1 } }), bridge, undefined);
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(Window));
  });
  expect(asked).toEqual([[task]]);
  expect(left.notice?.text).toContain("unsent answer");
  await act(() => left.notice!.action!.onSelect());
  expect(left.open?.task.key).toBe(task);
  await act(() => tree.unmount());
  keepWords(`engine:shed|${task}|q1|question`, "");
});

it("#7345: an older engine or a stale read leaves this engine's ordinary drafts alone", async () => {
  const key = "10000000-0000-0000-0000-000000000001";
  const privateChatId = "10000000-0000-0000-0000-000000000002";
  writeDraft(`engine:shed|${key}`, "Water the beans");
  writeDraft(`engine:shed|${privateChatId}`, "Private answer", true);
  writeDraft(`engine:barn|${privateChatId}`, "Feed the hens");
  writeDraft("engine:shed|main:fern", "On a stand-in");
  const asked: unknown[] = [];
  let answer!: (keys: string[]) => void;
  const bridge = {
    getState: () => says(),
    invoke: async (command: unknown) => {
      asked.push(command);
      if (asked.length === 1) throw new Error("Unknown request.");
      return new Promise<string[]>((resolve) => {
        answer = resolve;
      });
    },
  } as unknown as ClawtrateBridge;
  let left!: ReturnType<typeof useLeftWords>;
  function Window({ hello }: { hello: number }) {
    left = useLeftWords(says({ connection: { hello } }), bridge, undefined);
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(Window, { hello: 1 }));
  });
  expect(asked).toEqual([
    { type: "missingTasks", keys: [key], stamp: { gatewayId: "shed", target: 1, hello: 1 } },
  ]);
  expect(left.notice).toBeNull();
  expect(left.open).toBeNull();
  expect(readDraft(`engine:shed|${key}`)).toBe("Water the beans");
  expect(storage.get(`clawtrate.draft.engine:shed|${key}`)).toBe("Water the beans");
  await act(async () => tree.update(createElement(Window, { hello: 2 })));
  const stale = answer;
  await act(async () => tree.update(createElement(Window, { hello: 3 })));
  await act(async () => stale([key]));
  expect(left.notice).toBeNull();
  await act(async () => answer([]));
  expect(left.notice).toBeNull();
  await act(() => tree.unmount());
});

/** The chat's own record says that it is no more. */
const missing = {
  transcripts: { beds: { status: "error", error: NO_SUCH_TASK } },
} as unknown as Partial<ClawtrateState>;
const late = { connection: { connectedAt: 10 } };

describe("#7283: the open chat stays once the lists hold it no more", () => {
  it("whether the list is whole, late or empty, and never for another engine's", () => {
    expect(isHeld(open, says())).toBe(true);
    expect(isHeld(open, says(late))).toBe(true);
    expect(isHeld(open, says({ bots: [] }))).toBe(true);
    expect(isHeld(open, says({ connection: { status: "connecting" } }))).toBe(true);
    expect(isHeld(open, says({ chats: ["main", "beds"] }))).toBe(false);
    expect(isHeld(open, says({ connection: { gatewayId: "barn" } }))).toBe(false);
    expect(isHeld(null, says())).toBe(false);
  });

  it("a device waiting to be let in shows none, and what stands in for a main chat gives way to it", () => {
    expect(isHeld(open, says({ bots: [], connection: { onlyReads: true } }))).toBe(false);
    const standIn = { ...open, task: chat(mainTaskKey("fern")) };
    expect(isHeld(standIn, says())).toBe(false);
    expect(isHeld(standIn, says({ bots: [] }))).toBe(true);
  });

  it("a press here that takes it or its bot away goes on as ever, and one that was refused counts no more", () => {
    for (const id of ["beds", "fern"]) {
      const stays = leavesHere("shed", [id]);
      expect(isHeld(open, says())).toBe(false);
      expect(
        isHeld({ ...open, gatewayId: "barn" }, says({ connection: { gatewayId: "barn" } })),
      ).toBe(true);
      stays();
      expect(isHeld(open, says())).toBe(true);
      leavesHere("shed", [id]);
      openedHere("shed", [id]);
      expect(isHeld(open, says())).toBe(true);
    }
  });

  it("of many settled or taken back at once, only those that went count", () => {
    const stays = leavesHere("shed", ["beds", "pond"]);
    stays(isListed(says({ chats: ["main", "beds"] })));
    expect(isHeld(open, says())).toBe(true);
    expect(isHeld({ ...open, task: chat("pond") }, says())).toBe(false);
    openedHere("shed", ["pond"]);
  });
});

describe("#7283: a bot moved to another computer by a press here", () => {
  const moved = () =>
    says({
      bots: [],
      engineWork: {
        joined: true,
        move: { id: "m", bots: [fern], moved: 1, state: "moved" },
        computer: "Potting shed",
      },
    });

  it("goes on as ever with nothing unsent in the open chat, and the chat stays for words that are", () => {
    movesHere("shed", ["fern"]);
    // Still here, it isn't gone.
    expect(isHeld(open, says({ chats: ["main", "beds"] }))).toBe(false);
    expect(isHeld(open, moved())).toBe(false);
    expect(isHeld(open, moved())).toBe(false);
    openedHere("shed", ["fern"]);

    movesHere("shed", ["fern"]);
    storage.set("clawtrate.draft.engine:shed|beds", "Water the beans");
    expect(isHeld(open, moved())).toBe(true);
    // Discarded, it still stays on its own screen.
    storage.clear();
    expect(isHeld(open, moved())).toBe(true);
    expect(became(open, moved(), undefined)).toMatchObject({ movedTo: "Potting shed" });
  });

  it("#7820: the chat stays for words that storage had no room to bring to it from a new bot's first message", () => {
    const [scope, first] = ["engine:shed", "agent:fern:main"];
    writeDraft(`${scope}|${first}`, "Water the beans");
    const { setItem } = globalThis.localStorage;
    globalThis.localStorage.setItem = (name, value) => {
      if (name.endsWith("|rows")) throw new Error("QuotaExceededError");
      setItem(name, value);
    };
    try {
      followDraft(scope, "shed", first, "rows");
    } finally {
      globalThis.localStorage.setItem = setItem;
    }
    expect(readDraft(`${scope}|rows`)).toBe("");
    movesHere("shed", ["fern"]);
    expect(isHeld({ ...open, task: chat("rows") }, moved())).toBe(true);
  });

  it("#7507: a move that was refused leaves nothing behind, and one an earlier press began goes on", () => {
    movesHere("shed", ["fern"])();
    expect(isHeld(open, moved())).toBe(true);
    movesHere("shed", ["fern"]);
    movesHere("shed", ["fern"])();
    expect(isHeld(open, moved())).toBe(false);
    openedHere("shed", ["fern"]);
  });

  it("deleted elsewhere before it could go, or moved from another device, it stays", () => {
    movesHere("shed", ["fern"]);
    expect(isHeld(open, says({ bots: [] }))).toBe(true);
    // Its own move is over by then: what comes later from elsewhere is told as that.
    storage.set("clawtrate.draft.engine:shed|beds", "Water the beans");
    expect(isHeld(open, moved())).toBe(true);
    storage.clear();
    expect(isHeld(open, moved())).toBe(true);
  });
});

describe("#7283: what became of it is what the engine says now", () => {
  const how = (state: ClawtrateState, settled?: boolean | null, of: OpenChat = open) =>
    became(of, state, settled)?.how ?? null;

  it("settled by its list of settled chats, deleted by the chat's own record, and unknown until then", () => {
    expect(how(says())).toBe("unknown");
    expect(how(says(), true)).toBe("settled");
    expect(how(says(missing))).toBe("deleted");
    // Neither by the list alone: the record of the chat follows.
    expect(how(says(), false)).toBe("unknown");
    expect(how(says(late), false)).toBe("unknown");
  });

  it("never by an earlier word: reopened, put back or deleted since, it says so", () => {
    expect(how(says(missing), true)).toBe("settled");
    expect(how(says(missing), false)).toBe("deleted");
    expect(how(says({ bots: [] }), true)).toBe("deleted");
  });

  it("an engine that can't tell, or a list cut at its bound, leaves the chat to be used as ever", () => {
    expect(how(says(), null)).toBeNull();
    const full = Array.from({ length: MAX_LISTED_TASKS }, (_, at) => `c${at}`);
    expect(how(says({ chats: full }), false)).toBeNull();
    const bots = Array.from({ length: MAX_BOTS }, (_, at) => ({ id: `b${at}` }) as Bot);
    expect(how(says({ bots }))).toBeNull();
    expect(how(says({ bots, ...missing }))).toBe("deleted");
    const { tasksRead } = says().discovery;
    const discovery = { ...initialState.discovery, status: "ready" as const, tasksRead };
    const earlier = { ...tasksRead!, connectedAt: 8 };
    expect(how(says({ bots, discovery: { ...discovery, botsRead: earlier } }))).toBeNull();
    const partial = { ...discovery, botsRead: tasksRead, partial: true };
    expect(how(says({ bots, discovery: partial }))).toBeNull();
  });

  it("#7817: with 501 chats listed, one that is in neither list waits for its own record", () => {
    const chats = Array.from({ length: MAX_LISTED_TASKS + 1 }, (_, at) => `c${at}`);
    const { tasksRead } = says().discovery;
    const discovery = { ...initialState.discovery, status: "ready" as const, tasksRead };
    expect(how(says({ chats, discovery }), false)).toBe("unknown");
    expect(how(says({ chats, discovery, ...missing }), false)).toBe("deleted");
    expect(how(says({ chats, discovery: { ...discovery, partial: true } }), false)).toBeNull();
  });

  it("one opened from Search or a link and never listed is as ever, until it is deleted while open", () => {
    const linked = { ...open, listed: false };
    expect(how(says(), undefined, linked)).toBeNull();
    expect(how(says(missing), undefined, { ...linked, read: false })).toBeNull();
    expect(how(says(missing), undefined, linked)).toBe("deleted");
  });

  it("with its bot gone it was deleted, or moved where the engine says so, and neither is claimed to a person it doesn't tell", () => {
    const of = (more: Parameters<typeof says>[0]) => {
      const { botToo, movedTo, unsure, how: is } = became(open, says({ bots: [], ...more }), null)!;
      return { is, botToo, movedTo, unsure };
    };
    const deleted = { is: "deleted", botToo: true, movedTo: undefined, unsure: undefined };
    expect(of({})).toEqual(deleted);
    const move = { id: "m", bots: [fern], moved: 0, state: "moving" as const };
    expect(of({ engineWork: { joined: true, move, computer: "Potting shed" } })).toEqual({
      ...deleted,
      movedTo: "Potting shed",
    });
    expect(of({ connection: { canManage: false } })).toEqual({ ...deleted, unsure: true });
    // It went while this window was away, and the engine says nothing of a move: neither is claimed.
    const back = { connectedAt: 10 };
    const tasksRead = { gatewayId: "shed", target: 1, ...back };
    const discovery = { ...initialState.discovery, tasksRead };
    expect(of({ connection: back, discovery })).toEqual({ ...deleted, unsure: true });
    // Its list isn't read yet: nothing is said of it.
    expect(how(says({ bots: [], ...late }))).toBe("unknown");
  });
});

it("#7283: the settled chats are read page by page until it is there, or there are no more", async () => {
  const settled = (key: string, archivedAt: number) => ({ key, archivedAt }) as ArchivedTask;
  const pages = [[settled("a", 9), settled("b", 8)], [settled("beds", 7)]];
  const asked: (ArchivedPlace | undefined)[] = [];
  const page = async (after: ArchivedPlace | undefined) => {
    asked.push(after);
    return { tasks: pages[asked.length - 1] ?? [], more: asked.length < pages.length };
  };
  expect(await settledAs("beds", page)).toBe(pages[1]![0]);
  expect(asked).toEqual([undefined, { archivedAt: 8, key: "b" }]);
  asked.length = 0;
  expect(await settledAs("gone", page)).toBeNull();
  expect(asked).toHaveLength(2);
});

/** What this window shows, on `me`'s connection: the selection and what became of its chat. */
async function windowOf(me: Peer) {
  let now!: SelectionModel;
  let gone: GoneChat | null = null;
  function Window() {
    const state = useClawtrateState();
    now = useSelection(state, true);
    gone = useGoneChat(now.held, state, useBridge());
    return null;
  }
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge: bridgeFor(me), children: createElement(Window) })); // prettier-ignore
  });
  const shows = () => [now.bot?.name ?? null, now.task?.title ?? null, gone?.how ?? null];
  return {
    shows,
    gone: () => gone,
    now: () => now,
    open: (botId: string, key: string) => act(async () => now.selectTask(botId, key)),
    openBot: (botId: string) => act(async () => now.selectBot(botId)),
    becomes: (how: GoneChat["how"] | null) =>
      waitUntil(() => (gone?.how ?? null) === how, `the chat to be ${how ?? "listed"}`),
    close: () => act(async () => tree.unmount()),
  };
}

/** Fern, with a chat of its own beside its main one, on two devices; open and followed on one. */
async function twoDevices() {
  const { address } = await engine([]);
  const [me, other] = [await peer(address), await peer(address)];
  const botId = await bot(me, "Fern");
  const { key } = await me.apply({ type: "newTask", botId, label: "Beds" });
  for (const each of [me, other])
    await until(each.client, (state) => state.tasksByBot[botId]?.some((task) => task.key === key));
  const here = await windowOf(me);
  await here.open(botId, key);
  me.client.follow(key, true);
  await until(me.client, (state) => state.transcripts[key]?.status === "ready");
  await act(async () => {});
  expect(here.shows()).toEqual(["Fern", "Beds", null]);
  const left = () =>
    waitUntil(
      () => !me.client.state.tasksByBot[botId]?.some((task) => task.key === key),
      "the chat to leave the list",
    );
  return { me, other, botId, key, here, left };
}

describe("#7283: the chat a person has open, as another device takes it off the list", () => {
  it("settled there, it stays with its name, until it is reopened there or the person opens another", async () => {
    const { other, botId, key, here, left } = await twoDevices();
    const settle = () =>
      other.apply({ type: "archiveTask", key, stop: false, stamp: stamp(other.client) });
    await settle();
    await left();
    expect(here.shows().slice(0, 2)).toEqual(["Fern", "Beds"]);
    await here.becomes("settled");

    await act(async () => void (await other.apply({ type: "restoreTask", key })));
    await here.becomes(null);
    expect(here.now().held).toBeNull();
    expect(here.shows()).toEqual(["Fern", "Beds", null]);

    // Settled again, and then deleted from there: each time it is what it is now.
    await settle();
    await left();
    await here.becomes("settled");
    await other.apply({ type: "deleteTask", key, stamp: stamp(other.client) });
    await here.becomes("deleted");
    expect(here.shows()).toEqual(["Fern", "Beds", "deleted"]);
    await here.openBot(botId);
    expect(here.now().held).toBeNull();
    expect(here.now().task?.isMain).toBe(true);
    await here.close();
  });

  it("deleted there, no other chat takes its place, and the chat last opened here is still that one", async () => {
    const { other, botId, key, here, left } = await twoDevices();
    await other.apply({ type: "deleteTask", key, stamp: stamp(other.client) });
    await left();
    await here.becomes("deleted");
    expect(here.shows()).toEqual(["Fern", "Beds", "deleted"]);
    expect(JSON.parse(storage.get("clawtrate.tasks") ?? "{}")).toEqual({ [botId]: key });
    await here.close();
  });

  it("#7788: a large live list shows the open bot is gone while its chat is still ready", async () => {
    const { me, botId, key, here } = await twoDevices();
    const state = me.client.state;
    const opened = state.bots.find((each) => each.id === botId)!;
    for (const count of [MAX_BOTS, MAX_BOTS + 4]) {
      const bots = Array.from({ length: count }, (_, i) => ({
        ...opened,
        id: `other-${i}`,
        name: `Other ${i}`,
      }));
      await act(() => me.client.store.set({ ...state, bots: [opened, ...bots] }));
      expect(here.shows()).toEqual(["Fern", "Beds", null]);
      // The shell replaces the list and drops Fern's tasks. Beds is still ready.
      await act(() => me.client.store.set({ ...state, bots, tasksByBot: {} }));
      expect(me.client.state.transcripts[key]?.status).toBe("ready");
      expect(here.shows()).toEqual(["Fern", "Beds", "deleted"]);
      expect(here.gone()?.botToo).toBe(true);
    }
    await here.close();
  });

  it("with its bot deleted there, no other bot takes its place", async () => {
    const { me, other, botId, here } = await twoDevices();
    const moss = await bot(other, "Moss");
    await until(me.client, (state) => state.bots.some(({ id }) => id === moss));
    const read = await other.apply({ type: "readBotDelete", botId });
    await act(async () => {
      await other.apply({
        ...{ type: "deleteBot", botId, stamp: stamp(other.client), deleteFiles: false },
        ...{ reviewed: read, typed: read.confirm.text },
      } as never);
    });
    await here.becomes("deleted");
    expect(here.shows()).toEqual(["Fern", "Beds", "deleted"]);
    await here.openBot(moss);
    expect(here.shows()).toEqual(["Moss", expect.any(String), null]);
    await here.close();
  });

  it("settled by a press here, the bot's main conversation shows as ever, and a later change elsewhere counts again", async () => {
    const { me, other, botId, key, here, left } = await twoDevices();
    leavesHere(me.client.state.connection.gatewayId, [key]);
    await act(async () => {
      await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
    });
    await left();
    await waitUntil(() => here.now().task?.key !== key, "another chat to be shown");
    expect(here.now().held).toBeNull();
    expect(here.now().task?.isMain).toBe(true);

    await act(async () => void (await me.apply({ type: "restoreTask", key })));
    await until(me.client, (state) => state.tasksByBot[botId]?.some((task) => task.key === key));
    await here.open(botId, key);
    await other.apply({ type: "archiveTask", key, stop: false, stamp: stamp(other.client) });
    await left();
    await here.becomes("settled");
    await here.close();
  });
});

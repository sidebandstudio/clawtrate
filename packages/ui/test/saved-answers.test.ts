// Saved answers in Search (#6512), mounted over real engine clients: what one client saves another
// lists, opens at that reply, removes and puts back.
import type { SQLInputValue } from "node:sqlite";
import type { BridgeCommand, ClawtrateState } from "@clawtrate/core";
import { createElement, useMemo, useSyncExternalStore } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import {
  bot,
  connected,
  engine,
  peer,
  stamp,
  until,
  type Peer,
} from "../../engine-client/test/engine.ts";
import { team } from "../../engine-client/test/team.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { draftScopeOf } from "../src/legacy-drafts.ts";
import { Menu, type MenuEntry } from "../src/Menu.tsx";
import { MessageProvider, MessageUnit, messageOf } from "../src/Messages.tsx";
import { SearchPalette, type SearchTarget } from "../src/search/SearchPalette.tsx";
import {
  act,
  bridgeFor,
  create,
  drawnText,
  setUpRailWorld,
  storage,
  textOf,
  waitUntil,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
beforeAll(() => {
  Object.assign(document, { getElementById: () => ({ scrollIntoView() {} }) });
  Object.assign(globalThis, { cancelAnimationFrame() {} });
});

const here = (me: Peer) => ({ ...stamp(me.client), hello: me.client.state.connection.hello });

/** Search over `me`, drawn again with each of its states, as `shape` leaves them. */
async function search(me: Peer, shape = (state: ClawtrateState) => state) {
  const bridge = bridgeFor(me);
  const { invoke } = bridge;
  const failing = new Set<BridgeCommand["type"]>();
  const calls = vi.fn((command: BridgeCommand): Promise<unknown> =>
    failing.has(command.type)
      ? Promise.reject(new Error("Timed out"))
      : (invoke as (command: BridgeCommand) => Promise<unknown>)(command),
  );
  bridge.invoke = calls as never;
  bridge.send = (async (command: BridgeCommand) => void (await calls(command))) as never;
  const opened: SearchTarget[] = [];
  let closed = 0;
  const Palette = () => {
    const state = useSyncExternalStore(me.client.store.subscribe, () => me.client.state);
    return createElement(SearchPalette, {
      state: useMemo(() => shape(state), [state]),
      mac: true,
      onOpen: (target) => opened.push(target),
      onClose: () => (closed += 1),
    });
  };
  let tree: Renderer;
  await act(() => {
    tree = create(createElement(BridgeProvider, { bridge, children: createElement(Palette) }));
  });
  const options = () => tree.root.findAllByProps({ role: "option" });
  const label = (row: Instance | undefined) => String(row?.props["aria-label"]);
  const labels = () => options().map(label);
  /** `detail`: which click in a row it is, 2 for the second of a double-click. */
  const click = (node: Instance, detail = 1) =>
    act(() => (node.props.onClick as (event: unknown) => void)({ detail }));
  const palette = {
    opened,
    calls,
    /** The list, or what `type` asks, fails from now on, or works again. */
    fail: (on: boolean, type: BridgeCommand["type"] = "readSavedAnswers") =>
      on ? failing.add(type) : failing.delete(type),
    closed: () => closed,
    labels,
    /** The saved answers listed, without the button at the end of each. */
    answers: () => labels().filter((name) => name.includes(", saved ")),
    selected: () => label(options().find((row) => row.props["aria-selected"])),
    shown: () => drawnText(tree.root),
    button: () => tree.root.findAllByProps({ "aria-label": "Saved answers" })[0],
    has: (name: string) =>
      waitUntil(() => labels().some((each) => each.startsWith(name)), `an option "${name}"`),
    press: async (name: string, detail = 1) => {
      await palette.has(name);
      await click(
        options().find((row) => label(row).startsWith(name))!,
        detail,
      );
    },
    /** Presses a button by its words. */
    choose: (words: string) =>
      click(tree.root.findAll((node) => node.type === "button" && textOf(node) === words)[0]!),
    saved: () => click(palette.button()!),
    escape: () =>
      act(() => {
        const [dialog] = tree.root.findAllByProps({ "data-testid": "search-palette" });
        (dialog!.props.onCancel as (event: unknown) => void)({ preventDefault() {} });
      }),
    type: (value: string) =>
      act(() => {
        const [field] = tree.root.findAllByProps({ role: "combobox" });
        (field!.props.onChange as (event: unknown) => void)({ target: { value } });
      }),
    key: (key: string, repeat = false) =>
      act(() => {
        const [box] = tree.root.findAllByProps({ className: "s-palette" });
        (box!.props.onKeyDown as (event: unknown) => void)({
          key,
          repeat,
          target: null,
          nativeEvent: {},
          preventDefault() {},
          stopPropagation() {},
        });
      }),
  };
  return palette;
}

/** Chats "Bed 1" to `count`, each with its answer saved, the last one first in the list. */
async function garden(count: number, settled = false, words = "Water daily.") {
  const { address, agent, clock } = await engine([[{ type: "say", pieces: [words] }]]);
  const me = await peer(address);
  const botId = await bot(me);
  const beds: { key: string; messageId: string }[] = [];
  for (let i = 1; i <= count; i++) {
    const { key } = await me.apply({ type: "createTask", botId, text: "When?", label: `Bed ${i}` });
    const messageId = await until(me.client, (state) => {
      const chat = state.transcripts[key]!;
      return (
        chat.runs[0]?.state === "completed" &&
        chat.items.find((item) => item.role === "assistant")?.messageId
      );
    });
    await me.apply({ type: "closeSession", key });
    if (settled) await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
    await me.apply({ type: "saveAnswer", messageId, saved: true, stamp: here(me) });
    clock.advance(1);
    beds.push({ key, messageId });
  }
  const viewer = await peer(address);
  await until(viewer.client, (state) =>
    settled
      ? state.bots.find((each) => each.id === botId)?.archivedTasks === count
      : state.tasksByBot[botId]?.length,
  );
  const saves = async () =>
    (await me.apply({ type: "readSavedAnswers", stamp: here(me) })).answers.map(
      (answer) => answer.messageId,
    );
  return { me, viewer, botId, beds, agent, saves };
}

const reads = (calls: { mock: { calls: unknown[][] } }) =>
  calls.mock.calls.filter(([command]) => (command as BridgeCommand).type === "readSavedAnswers");

it("#6512: More saves a finished answer, and Search on another device opens its chat at that reply, starting no run and leaving the draft", async () => {
  const { address, agent } = await engine([
    [{ type: "say", pieces: ["**Greenhouse**\n\nWater the tomatoes."] }],
    [{ type: "say", pieces: ["Later reply."] }],
  ]);
  const me = await peer(address);
  const botId = await bot(me);
  const { key } = await me.apply({ type: "createTask", botId, text: "First", label: "Garden" });
  const answered = (count: number) =>
    until(me.client, (state) => {
      const chat = state.transcripts[key]!;
      return (
        chat.runs.filter((run) => run.state === "completed").length === count &&
        chat.items.find((item) => item.role === "assistant")?.messageId
      );
    });
  const messageId = await answered(1);
  const draft = `${draftScopeOf(me.client.state.connection)}|${key}`;
  writeDraft(draft, "Half a thought");

  // More, on the reply in its chat.
  const bridge = bridgeFor(me);
  let state: ClawtrateState = me.client.state;
  bridge.getState = () => state;
  const said: string[] = [];
  const reply = () => {
    const transcript = state.transcripts[key]!;
    const env = {
      ...{ taskKey: key, botName: "Ada", transcript, canOperate: true, connected: true },
      openThread() {},
      announce: (text: string) => void said.push(text),
    };
    const message = messageOf(transcript, messageId);
    const children = createElement(MessageUnit, { message, children: "Greenhouse" });
    return createElement(BridgeProvider, {
      bridge,
      children: createElement(MessageProvider, { env, children }),
    });
  };
  let tree: Renderer;
  await act(() => {
    tree = create(reply());
  });
  const more = async () => {
    const button = tree.root.findAll(
      (node) => node.type === "button" && String(node.props["aria-label"]).startsWith("More for"),
    )[0]!;
    const currentTarget = {
      getBoundingClientRect: () => ({}),
      isConnected: true,
      focus() {},
    };
    await act(() => (button.props.onClick as (event: unknown) => void)({ currentTarget }));
    const entries = tree.root.findAll((node) => node.type === Menu)[0]!.props
      .entries as MenuEntry[];
    const found = entries.find((entry) => entry.kind === "item" && entry.label === "Save answer");
    await act(() =>
      (tree.root.findAll((node) => node.type === Menu)[0]!.props.onClose as () => void)(),
    );
    return found?.kind === "item" ? found : null;
  };
  state = { ...state, connection: { ...state.connection, canOperate: false } };
  expect(await more()).toBeNull();
  state = me.client.state;
  const refused = vi.spyOn(bridge, "invoke").mockRejectedValueOnce(new Error("Timed out"));
  const save = await more();
  await act(() => save!.onSelect());
  refused.mockRestore();
  expect(drawnText(tree!.root)).toContain("Couldn't save this answer.");
  const retry = await more();
  await act(() => retry!.onSelect());
  await waitUntil(() => said.length > 0, "the answer is saved");
  expect(drawnText(tree!.root)).toContain(said[0]!);
  expect(drawnText(tree!.root)).not.toContain("Couldn't save this answer.");
  await act(() => tree!.unmount());
  await me.apply({ type: "sendMessage", key, text: "Second", mode: "auto", attachmentIds: [] });
  await answered(2);

  // Search on another device, where nothing of that chat is loaded.
  const viewer = await peer(address);
  await until(viewer.client, (now) => now.tasksByBot[botId]?.length);
  const at = await search(viewer);
  expect(reads(at.calls)).toEqual([]);
  await at.saved();
  await at.has("Garden, Ada, saved");
  expect(at.answers()).toHaveLength(1);
  expect(at.answers()[0]).toMatch(/: Greenhouse$/);
  expect(viewer.client.state.transcripts[key]).toBeUndefined();
  await at.press("Garden, Ada, saved");
  await waitUntil(() => at.opened.length > 0, "the chat opens");
  expect(at.opened).toMatchObject([{ kind: "message", botId, key, messageId }]);
  expect(agent.started).toHaveLength(2);
  expect(readDraft(draft)).toBe("Half a thought");
  // Kept in the engine's record alone.
  expect(JSON.stringify([...storage])).not.toContain("Greenhouse");
  writeDraft(draft, "");
});

it("#6512: a saved answer in a settled chat says so, and its chat is restored before it opens there", async () => {
  const { viewer, botId, beds } = await garden(1, true);
  const at = await search(viewer);
  await at.saved();
  await at.has("Bed 1, settled, Ada, saved");
  expect(at.shown()).toContain("Reopen");
  await at.press("Bed 1, settled");
  await waitUntil(() => at.opened.length > 0, "the chat opens");
  expect(at.opened).toMatchObject([{ kind: "message", botId, ...beds[0] }]);
  expect(
    viewer.client.state.tasksByBot[botId]?.filter((task) => !task.isMain).map((task) => task.key),
  ).toEqual([beds[0]!.key]);
});

it("#6512: Remove takes only the mark away and Put back returns it, each in the row's own place", async () => {
  const { viewer, botId, beds, saves, agent } = await garden(2);
  const [one, two] = beds.map((bed) => bed.messageId);
  const at = await search(viewer);
  await at.saved();
  await at.press("Remove, Bed 2, Ada");
  await at.has("Put back, Bed 2, Ada");
  expect(at.shown()).toContain("Removed from saved answers.");
  expect(await saves()).toEqual([one]);
  expect(at.answers().map((name) => name.slice(0, 5))).toEqual(["Bed 2", "Bed 1"]);
  await at.press("Put back, Bed 2");
  await at.has("Remove, Bed 2");
  expect(at.shown()).not.toContain("Removed from saved answers.");
  expect(await saves()).toEqual([two, one]);
  // The save it made is the one the next Remove goes by.
  await at.press("Remove, Bed 2");
  await at.has("Put back, Bed 2");
  expect(await saves()).toEqual([one]);
  const kept = viewer.client.state.tasksByBot[botId]?.filter((task) => !task.isMain);
  expect(kept?.map((task) => task.key).sort()).toEqual(beds.map((bed) => bed.key).sort());
  expect(at.opened).toEqual([]);
  expect(agent.started).toHaveLength(2);
  // Listed again, only what is saved is there.
  await at.saved();
  await at.saved();
  await at.has("Bed 1");
  expect(at.answers()).toHaveLength(1);
});

it("#6512: an answer saved again on another device isn't removed by an older list, and says so", async () => {
  const { me, viewer, beds, saves } = await garden(1);
  const { messageId } = beds[0]!;
  const at = await search(viewer);
  await at.saved();
  await at.has("Remove, Bed 1");
  const { answers } = await me.apply({ type: "readSavedAnswers", stamp: here(me) });
  const { saveId } = answers[0]!;
  await me.apply({ type: "saveAnswer", messageId, saved: false, saveId, stamp: here(me) });
  await me.apply({ type: "saveAnswer", messageId, saved: true, stamp: here(me) });
  await at.press("Remove, Bed 1");
  await waitUntil(() => at.shown().includes("Couldn't remove this answer."), "the refusal");
  expect(await saves()).toEqual([messageId]);
  await at.press("Remove, Bed 1");
  await at.has("Put back, Bed 1");
  expect(await saves()).toEqual([]);
});

it("#6512: the right arrow reaches Remove, and up and down go from answer to answer", async () => {
  const { viewer, saves } = await garden(2);
  const at = await search(viewer);
  await at.saved();
  await at.has("Bed 1");
  expect(at.selected()).toContain("Bed 2, Ada, saved");
  await at.key("ArrowRight");
  expect(at.selected()).toContain("Remove, Bed 2");
  await at.key("ArrowLeft");
  expect(at.selected()).toContain("Bed 2, Ada, saved");
  await at.key("ArrowRight");
  await at.key("ArrowDown");
  expect(at.selected()).toContain("Bed 1, Ada, saved");
  await at.key("ArrowRight");
  await at.key("Enter");
  await at.has("Put back, Bed 1");
  expect(at.selected()).toContain("Put back, Bed 1");
  // Enter still held puts nothing back.
  await at.key("Enter", true);
  expect(await saves()).toHaveLength(1);
  expect(at.opened).toEqual([]);
});

it("#6512: words typed search as ever, and Escape leaves the saved answers before it closes Search", async () => {
  const { viewer } = await garden(1);
  const at = await search(viewer);
  await at.saved();
  await at.has("Bed 1");
  await at.type("b");
  expect(at.button()).toBeUndefined();
  expect(at.answers()).toEqual([]);
  await at.type("");
  expect(at.button()?.props["aria-pressed"]).toBe(false);
  expect(at.answers()).toEqual([]);
  await at.saved();
  await at.has("Bed 1");
  await at.escape();
  expect(at.closed()).toBe(0);
  expect(at.answers()).toEqual([]);
  await at.escape();
  expect(at.closed()).toBe(1);
});

it("#6512: more than a page is listed when asked for, and a deleted settled chat takes its answer along", async () => {
  const { me, viewer, botId, beds } = await garden(21, true);
  const at = await search(viewer);
  await at.saved();
  await at.press("Show more saved answers");
  await at.has("Bed 1,");
  expect(at.answers()).toHaveLength(21);
  const before = reads(at.calls).length;
  await me.apply({ type: "deleteTask", key: beds[20]!.key, stamp: stamp(me.client) });
  await until(
    viewer.client,
    (state) => state.bots.find((each) => each.id === botId)?.archivedTasks === 20,
  );
  await waitUntil(() => at.answers().length === 20, "the deleted chat's answer goes");
  expect(at.answers()[0]).toContain("Bed 20,");
  expect(at.answers().at(-1)).toContain("Bed 1,");
  expect(reads(at.calls).length - before).toBeLessThanOrEqual(2);
});

it("#6512: with nothing saved, or when the list can't be read, Search says so", async () => {
  const { me, viewer, beds } = await garden(1);
  const at = await search(viewer);
  at.fail(true);
  await at.saved();
  await waitUntil(() => at.shown().includes("Couldn't load saved answers."), "the failure");
  at.fail(false);
  await at.press("Try again");
  await at.has("Bed 1");
  await me.apply({ type: "deleteTask", key: beds[0]!.key, stamp: stamp(me.client) });
  await waitUntil(() => at.shown().includes("Choose Save answer"), "the empty list");
  expect(at.answers()).toEqual([]);
});

it("#6512: an answer with 200 newer messages after it is read in Search, whole, and Escape goes back to the list", async () => {
  const words = `Water daily. ${"x".repeat(40_000)} And feed weekly.`;
  let messageId = "";
  const { key, owner } = await team(true, "member", (db) => {
    const [first, reply] = db.prepare("SELECT * FROM messages ORDER BY ordinal").all();
    messageId = String(reply!.id);
    db.prepare("UPDATE messages SET text = ? WHERE id = ?").run(words, messageId);
    for (let n = 1; n <= 200; n += 1) {
      const note = {
        ...first,
        turn_id: null,
        command_id: null,
        text: `Note ${n}`,
        id: `note-${n}`,
      };
      const row = { ...note, ordinal: Number(reply!.ordinal) + n } as Record<string, SQLInputValue>;
      const names = Object.keys(row);
      const marks = names.map(() => "?").join(", ");
      db.prepare(`INSERT INTO messages (${names.join(", ")}) VALUES (${marks})`).run(
        ...Object.values(row),
      );
    }
  });
  await owner.apply({ type: "saveAnswer", messageId, saved: true, stamp: here(owner) });
  const at = await search(owner);
  await at.saved();
  await at.press("Plan, Ada, saved");
  await waitUntil(() => at.shown().includes("Show more of this answer"), "the answer is read here");
  expect(at.shown()).toContain("Water daily.");
  expect(at.shown()).toContain("The chat can't show this answer in place");
  expect(at.shown()).not.toContain("And feed weekly.");
  await at.choose("Show more of this answer");
  await waitUntil(() => at.shown().includes("And feed weekly."), "the rest of it");
  expect(at.labels()).toEqual([]);
  await at.escape();
  expect(at.closed()).toBe(0);
  expect(at.answers()).toHaveLength(1);
  expect(at.selected()).toContain("Plan, Ada, saved");
  expect(at.opened).toEqual([]);
  expect(owner.client.state.transcripts[key]?.items.length).toBeLessThanOrEqual(200);
});

it("#6512: a Member reads a saved answer whose settled chat only others can restore, and the chat stays settled", async () => {
  const { key, botId, owner, sam } = await team();
  await sam.apply({ type: "openSession", key });
  const messageId = await until(
    sam.client,
    (state) => state.transcripts[key]?.items.find((item) => item.role === "assistant")?.messageId,
  );
  await sam.apply({ type: "closeSession", key });
  await sam.apply({ type: "saveAnswer", messageId, saved: true, stamp: here(sam) });
  await owner.apply({ type: "archiveTask", key, stop: false, stamp: stamp(owner.client) });
  const listed = (me: Peer) => me.client.state.tasksByBot[botId]?.some((task) => task.key === key);
  await until(sam.client, () => !listed(sam));
  const at = await search(sam);
  await at.saved();
  await at.press("Plan, settled, Ada, saved");
  await waitUntil(
    () => at.shown().includes("You can't reopen this chat"),
    "the answer is read here",
  );
  await waitUntil(() => at.shown().includes("Done."), "its words");
  expect(at.calls.mock.calls.some(([command]) => command.type === "restoreTask")).toBe(false);
  expect(at.opened).toEqual([]);
  expect(listed(sam)).toBe(false);
});

it("#6512: a saved answer stays listed and opens when its chat is past those this device lists", async () => {
  const { viewer, botId, beds } = await garden(2);
  const at = await search(viewer, (state) => ({
    ...state,
    tasksByBot: {
      ...state.tasksByBot,
      [botId]: (state.tasksByBot[botId] ?? []).filter((task) => task.key !== beds[0]!.key),
    },
  }));
  await at.saved();
  await at.press("Bed 1, Ada, saved");
  await waitUntil(() => at.opened.length > 0, "the chat opens");
  expect(at.opened).toMatchObject([{ kind: "message", botId, ...beds[0] }]);
  expect(at.calls.mock.calls.some(([command]) => command.type === "restoreTask")).toBe(false);
});

it("#6512: a removed answer can still be put back after the list is read again, until its chat is deleted", async () => {
  const { me, viewer, beds, saves } = await garden(3);
  const at = await search(viewer);
  await at.saved();
  await at.press("Remove, Bed 2");
  await at.has("Put back, Bed 2");
  const before = reads(at.calls).length;
  const { key } = beds[0]!;
  await me.apply({ type: "archiveTask", key, stop: false, stamp: stamp(me.client) });
  await at.has("Bed 1, settled");
  expect(reads(at.calls).length).toBeGreaterThan(before);
  expect(at.answers().map((name) => name.slice(0, 5))).toEqual(["Bed 3", "Bed 2", "Bed 1"]);
  await at.press("Put back, Bed 2");
  await at.has("Remove, Bed 2");
  expect(await saves()).toContain(beds[1]!.messageId);
  await at.press("Remove, Bed 2");
  await at.has("Put back, Bed 2");
  await me.apply({ type: "deleteTask", key: beds[1]!.key, stamp: stamp(me.client) });
  await waitUntil(() => at.answers().length === 2, "the deleted chat's answer goes");
  expect(at.labels().some((name) => name.includes("Bed 2"))).toBe(false);
});

it("#6512: the second click of a double-click on Remove or Put back does nothing", async () => {
  const { viewer, beds, saves } = await garden(1);
  const at = await search(viewer);
  await at.saved();
  await at.press("Remove, Bed 1");
  await at.press("Put back, Bed 1", 2);
  expect(at.labels()).toContainEqual(expect.stringMatching(/^Put back, Bed 1/));
  expect(await saves()).toEqual([]);
  await at.press("Put back, Bed 1");
  await at.press("Remove, Bed 1", 2);
  expect(at.labels()).toContainEqual(expect.stringMatching(/^Remove, Bed 1/));
  expect(await saves()).toEqual([beds[0]!.messageId]);
});

it("#6512: an answer whose chat doesn't load, or can't be reopened, is read in Search, which says why", async () => {
  for (const [settled, type, why] of [
    [false, "openSession", "Couldn't load this conversation: Timed out. You can read"],
    [true, "restoreTask", "Couldn't reopen Bed 1. Timed out. You can read"],
  ] as const) {
    const { viewer } = await garden(1, settled);
    const at = await search(viewer);
    at.fail(true, type);
    await at.saved();
    await at.press("Bed 1, ");
    await waitUntil(() => at.shown().includes("You can read its answer here."), "the answer");
    expect(at.shown()).toContain(why);
    expect(at.shown()).toContain("Water daily.");
    expect(at.opened).toEqual([]);
    // Back in the list, the chat opens once it can.
    at.fail(false, type);
    await at.escape();
    await at.press("Bed 1, ");
    await waitUntil(() => at.opened.length > 0, "the chat opens");
  }
});

it("#6512: the answers listed stay to read while their computer is away, and the one being read goes on once it is back", async () => {
  const { me, viewer, beds, saves } = await garden(2);
  const at = await search(viewer);
  await at.saved();
  await at.has("Bed 1, ");
  const before = reads(at.calls).length;
  viewer.sockets.at(-1)!.socket.terminate();
  await waitUntil(() => at.shown().includes("These are the saved answers it last sent."), "away");
  expect(at.answers()).toHaveLength(2);
  expect(at.labels().some((name) => name.startsWith("Remove"))).toBe(false);
  expect(at.button()).toBeDefined();
  await at.press("Bed 1, ");
  expect(at.shown()).toContain("Its chat opens once it is connected again.");
  expect(at.shown()).toContain("Water daily.");
  expect(reads(at.calls)).toHaveLength(before);
  // Meanwhile the other one is taken away elsewhere.
  const [two] = (await me.apply({ type: "readSavedAnswers", stamp: here(me) })).answers;
  const { messageId, saveId } = two!;
  await me.apply({ type: "saveAnswer", messageId, saved: false, saveId, stamp: here(me) });
  viewer.clock.advance(60_000);
  await connected(viewer.client);
  await waitUntil(() => reads(at.calls).length > before, "the list is read again");
  expect(at.shown()).toContain("Water daily.");
  await at.escape();
  await waitUntil(() => at.answers().length === 1, "only what is still saved");
  await at.has("Remove, Bed 1");
  expect(await saves()).toEqual([beds[0]!.messageId]);
  await at.press("Bed 1, ");
  await waitUntil(() => at.opened.length > 0, "the chat opens");
});

it("#6512: a long answer opened while its computer is away shows its beginning, says where the rest is, and reads it once back", async () => {
  const { me, viewer, beds } = await garden(
    1,
    false,
    `Water daily. ${"x".repeat(400)} Feed weekly.`,
  );
  expect(beds).toHaveLength(1);
  const at = await search(viewer);
  await at.saved();
  await at.has("Bed 1, ");
  viewer.sockets.at(-1)!.socket.terminate();
  await waitUntil(() => at.shown().includes("These are the saved answers it last sent."), "away");
  await at.press("Bed 1, ");
  expect(at.shown()).toContain("Water daily.");
  expect(at.shown()).toContain("The rest is on ");
  expect(at.shown()).not.toContain("Feed weekly.");
  viewer.clock.advance(60_000);
  await waitUntil(() => at.shown().includes("Feed weekly."), "the rest of it");
  expect(at.shown()).not.toContain("The rest is on ");
  // Its chat deleted, the answer goes too.
  await me.apply({ type: "deleteTask", key: beds[0]!.key, stamp: stamp(me.client) });
  await waitUntil(() => !at.shown().includes("Feed weekly."), "the deleted chat's answer goes");
});

it("#6512: saved answers go from Search when this device may no longer read, not only when it is away", async () => {
  const { viewer } = await garden(1);
  let status: "connected" | "error" = "connected";
  const at = await search(viewer, (state) => ({
    ...state,
    connection: { ...state.connection, status },
  }));
  await at.saved();
  await at.has("Bed 1, ");
  status = "error";
  viewer.sockets.at(-1)!.socket.terminate();
  await waitUntil(() => at.answers().length === 0, "the answers go");
  expect(at.button()).toBeUndefined();
  expect(at.shown()).not.toContain("Water daily.");
});

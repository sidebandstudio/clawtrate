// Settle on the desktop: a task settles with one press of the circle at its row's left, the notice
// says so with Undo, Undo puts it back, and the Settled group reopens it. Underneath it is the
// engine's archive and restore.
// Runs the real Rail and useSelection over a real in-process engine.
import { createElement, useEffect } from "react";
import { RailNoticeLine, useActionRunner } from "../src/RailActions.tsx";
import {
  ACTIVE_RUN_MESSAGE,
  refusedActiveRun,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { keptFilesOf } from "../src/kept-files.ts";
import { quotesAt } from "../src/quotes.ts";
import { takeBackBeforeSettling } from "../src/settle-waiting.ts";
import { TEAM_CHAT_WORDS } from "../src/team-chat/words.ts";
import { undoOnOffer } from "../src/undo-shortcut.ts";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { OutcomeUnknownError } from "../../engine-client/src/errors.ts";
import { bot, engine, peer, stamp, until, type Peer } from "../../engine-client/test/engine.ts";
import {
  SETTLED_WORDS,
  SETTLE_BUSY,
  couldnt,
  settleNote,
  settleWords,
  stopAndSettleQuestion,
  TASK_FAILED,
  TASK_MENU_WORDS,
  TASK_SAID,
} from "../src/task-menu.ts";
import {
  act,
  byClass,
  changingRail,
  create,
  drawRail,
  pressBot,
  setUpRailWorld,
  storage,
  taskBlock,
  textOf,
  waitUntil,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

// A question is drawn over the whole app: here in its place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

it("#8366: a Stop whose answer was lost never says it failed", () => {
  const lost = new OutcomeUnknownError();
  expect(couldnt("settle Orders", lost)).toBe(lost.message);
  expect(couldnt("settle Orders", new Error("It's busy."))).toBe(
    "Couldn't settle Orders. It's busy.",
  );
  expect(TEAM_CHAT_WORDS.notStopped("Garden", lost)).toBe("Garden may still be working.");
  expect(TEAM_CHAT_WORDS.notStopped("Garden", new Error("It's busy."))).toBe(
    "Couldn't stop everyone in Garden.",
  );
});

describe("F-769: the desktop's settle words", () => {
  it("say Settle and Reopen for the engine's archive and restore", () => {
    expect(settleWords({ status: "done" })).toBe("Settle");
    expect(settleNote({ status: "done" })).toBe("Find it again under Settled.");
    for (const status of ["running", "waiting", "queued"] as const) {
      expect(settleWords({ status })).toBe("Stop and settle…");
      expect(settleNote({ status })).toBe("Ends anything running in this task.");
    }
    // On a working task the circle says only why, with no name: nothing failed.
    expect(SETTLE_BUSY).toBe("This task is still working. Stop it first.");
    expect(TASK_MENU_WORDS.restore).toBe("Reopen");
    expect(stopAndSettleQuestion("Disk space", "Otto")).toEqual({
      title: "Stop and settle “Disk space”?",
      body: ["Otto is still working on this task. Settling it will stop this run."],
      confirm: "Stop and settle",
    });
    expect(TASK_SAID.archived("Disk space")).toBe("Settled “Disk space”");
    expect(TASK_SAID.restored("Disk space")).toBe("Reopened Disk space.");
    expect(TASK_SAID.stoppedByArchive).toBe("Settled. A run that had just started was stopped.");
    expect(TASK_FAILED.archive("Disk space")).toBe("settle Disk space");
    expect(TASK_FAILED.restore("Disk space")).toBe("reopen Disk space");
    expect(SETTLED_WORDS.group).toBe("Settled");
    expect(SETTLED_WORDS.list("Otto")).toBe("Otto's settled tasks");
    expect(SETTLED_WORDS.row("Disk space")).toBe("Reopen Disk space");
    expect(SETTLED_WORDS.none).toBe("Use the circle beside a task to settle it.");
    expect(SETTLED_WORDS.control("Disk space")).toBe("Settle Disk space");
    expect(TASK_MENU_WORDS.delete).toBe("Delete…");
    expect(TASK_SAID.deleted("Disk space")).toBe("Deleted Disk space.");
  });
});

it("#5883: Stop and settle counts only what goes back in this chat's message box", () => {
  expect(stopAndSettleQuestion("Beds", "Otto", 1).body[1]).toBe(
    "Your waiting message goes back into this chat's message box.",
  );
  expect(stopAndSettleQuestion("Beds", "Otto", 2).body[1]).toBe(
    "Your 2 waiting messages go back into this chat's message box.",
  );
});

it("#6649: Stop and settle says where waiting messages go beside a draft for another bot", () => {
  const said = (waiting: number) => stopAndSettleQuestion("Beds", "Otto", waiting, true).body[1];
  expect(said(0)).toBeUndefined();
  expect(said(1)).toBe(
    "Your draft stays in the message box. Your waiting message appears above it.",
  );
  expect(said(2)).toBe(
    "Your draft stays in the message box. Your 2 waiting messages appear above it.",
  );
});

it("#5883: on an older engine the rail checks again when Stop and settle is confirmed", async () => {
  const stamp = { gatewayId: "garden", target: 1 };
  const asked = { count: 0, last: null, older: true } as const;
  const calls: string[] = [];
  const invoke = async ({ type }: { type: string }) => {
    calls.push(type);
    throw new Error(ACTIVE_RUN_MESSAGE);
  };
  const bridge = { invoke, getState: () => ({ connection: stamp }) } as unknown as ClawtrateBridge;
  await expect(takeBackBeforeSettling(bridge, "beds", stamp, asked)).rejects.toThrow(
    ACTIVE_RUN_MESSAGE,
  );
  expect(calls).toEqual(["waitingToSettle"]);
});

it("#5883: after a failed settle, words, files, links and quotes stay in order once", async () => {
  const stamp = { gatewayId: "garden", target: 1 };
  const place = { gatewayId: "garden", taskKey: "beds" };
  const home = "engine:garden|beds";
  writeDraft(home, "New words");
  const queue = ["First", "Second"];
  const read = () => ({ count: queue.length, last: queue.at(-1) ?? null });
  const invoke = async ({ type, ...rest }: { type: string; messageId?: string; look?: true }) => {
    if (type === "waitingToSettle") return read();
    const text = rest.look ? queue.at(-1)! : queue.pop()!;
    expect(rest.messageId).toBe(text);
    return {
      text,
      attachments: [{ id: text, fileName: text, sizeBytes: 1, mimeType: "text/plain" }],
      links: [text],
      quotes: [{ messageId: text, text, comment: text, at: 0 }],
    };
  };
  const bridge = { invoke, getState: () => ({ connection: stamp }) } as unknown as ClawtrateBridge;
  const settle = async () => {
    await takeBackBeforeSettling(bridge, "beds", stamp, read());
    throw new Error("Disconnected");
  };
  await expect(settle()).rejects.toThrow("Disconnected");
  await expect(settle()).rejects.toThrow("Disconnected");
  expect(readDraft(home)).toBe("First\n\nSecond\n\nNew words");
  const names = keptFilesOf("engine:garden", "beds").map((file) => file.name);
  expect(names).toEqual(["First", "Second"]);
  expect(storage.get(`clawtrate.draft-tasks.${home}`)).toBe(JSON.stringify(["First", "Second"]));
  expect(quotesAt(place).map((quote) => quote.reply?.comment)).toEqual(["First", "Second"]);
});

const ROW = { getBoundingClientRect: () => ({ left: 0, right: 200, top: 0, bottom: 30 }) };
const rows = (tree: Renderer) => taskBlock(tree)!.findAllByProps({ "data-testid": "task" });
const rowOf = (tree: Renderer, key: string) =>
  taskBlock(tree)!.findAllByProps({ "data-testid": "task", "data-key": key });
const circleOf = (tree: Renderer, title: string) =>
  taskBlock(tree)!.findAllByProps({
    "data-testid": "task-settle",
    "aria-label": `Settle ${title}`,
  });
const notice = (tree: Renderer): Instance | undefined =>
  tree.root.findAllByProps({ "data-testid": "rail-notice" })[0];
const press = (node: Instance, event: unknown = {}) =>
  act(async () => {
    (node.props.onClick as (event: unknown) => void)(event);
  });

it("keeps the confirmation that replaces a rail notice when Undo is pressed", async () => {
  function Example() {
    const { show, notice, dismiss } = useActionRunner(() => {});
    useEffect(() => {
      show({
        text: "Scene on",
        tone: "info",
        action: { label: "Undo", onSelect: () => show({ text: "Colors only", tone: "info" }) },
      });
    }, [show]);
    return notice && createElement(RailNoticeLine, { notice, dismiss });
  }
  let tree!: Renderer;
  await act(() => {
    tree = create(createElement(Example));
  });
  try {
    await press(notice(tree)!.findAllByProps({ children: "Undo" })[0]!);
    expect(notice(tree)).toBeDefined();
    expect(textOf(notice(tree)!)).toBe("Colors only");
    await press(notice(tree)!.findAllByProps({ "aria-label": "Dismiss notice" })[0]!);
    expect(notice(tree)).toBeUndefined();
  } finally {
    await act(() => tree.unmount());
  }
});

describe("F-769: Settle in the rail's task block", () => {
  it("settles with one press, says so with Undo, puts it back, and Settled reopens it", async () => {
    storage.clear();
    const { address } = await engine([
      [{ type: "say", pieces: ["Checked."] }],
      [{ type: "say", pieces: ["Read."] }],
    ]);
    const me = await peer(address);
    const ottoId = await bot(me, "Otto");
    const keys: string[] = [];
    for (const label of ["Check the logs", "Read the report"]) {
      const { key } = await me.apply({ type: "createTask", botId: ottoId, text: label, label });
      keys.push(key);
      await until(
        me.client,
        (state) =>
          state.tasksByBot[ottoId]?.some((t) => t.key === key && t.status === "done") ?? false,
      );
    }
    const [logs] = keys as [string, string];

    const tree = await drawRail(me);
    await pressBot(tree, ottoId);
    expect(rows(tree)).toHaveLength(2);
    // Every task but Main has its circle; Main has none.
    expect(taskBlock(tree)!.findAllByProps({ "data-testid": "task-settle" })).toHaveLength(2);
    expect(circleOf(tree, "Check the logs")).toHaveLength(1);

    // One press settles it: the row leaves, and the notice says so with Undo.
    await press(circleOf(tree, "Check the logs")[0]!, { currentTarget: ROW });
    await waitUntil(() => rowOf(tree, logs).length === 0, "the settled row to leave");
    expect(textOf(notice(tree)!)).toContain("Settled “Check the logs”");
    expect(notice(tree)!.props.role).toBe("status");
    const undo = notice(tree)!
      .findAllByProps({ type: "button" })
      .find((button) => textOf(button) === "Undo")!;
    expect(undo).toBeDefined();
    expect(me.client.state.tasksByBot[ottoId]?.some((t) => t.key === logs)).toBe(false);

    // Undo puts it back, and the notice goes.
    await press(undo);
    await waitUntil(() => rowOf(tree, logs).length === 1, "Undo to put the task back");
    expect(notice(tree)).toBeUndefined();

    // Settled again, it is counted in the closed Settled group.
    await press(circleOf(tree, "Check the logs")[0]!, { currentTarget: ROW });
    await waitUntil(() => rowOf(tree, logs).length === 0, "the row to leave again");
    const toggle = () => byClass(taskBlock(tree)!, "task task-more archived-toggle")[0]!;
    expect(toggle().props["aria-expanded"]).toBe(false);
    await waitUntil(() => textOf(toggle()) === "Settled1", "Settled to count the task");

    // Opened, a press on its row reopens it and opens its conversation.
    await press(toggle());
    await waitUntil(
      () => taskBlock(tree)!.findAllByProps({ "data-testid": "archived-task" }).length === 1,
      "the settled row to show",
    );
    const settled = taskBlock(tree)!.findAllByProps({ "data-testid": "archived-task" })[0]!;
    expect(settled.props["aria-label"]).toBe("Reopen Check the logs");
    await press(settled);
    await waitUntil(() => rowOf(tree, logs).length === 1, "Reopen to bring it back");
    await waitUntil(
      () => rowOf(tree, logs)[0]!.props["aria-current"] === "true",
      "the reopened task to be open",
    );
    expect(me.client.state.bots.find((b) => b.id === ottoId)?.archivedTasks).toBeUndefined();

    await act(async () => {
      tree.unmount();
    });
  });
  it("#8882: Undo puts a settled chat back unread when it was, and read when it was read", async () => {
    storage.clear();
    const { address } = await engine([
      [{ type: "say", pieces: ["Read."] }],
      [{ type: "say", pieces: ["Checked."] }],
    ]);
    const me = await peer(address);
    const ottoId = await bot(me, "Otto");
    const task = (key: string) => me.client.state.tasksByBot[ottoId]?.find((t) => t.key === key);
    const keys: string[] = [];
    for (const label of ["Read the report", "Check the logs"]) {
      const { key } = await me.apply({ type: "createTask", botId: ottoId, text: label, label });
      keys.push(key);
      await until(me.client, () => task(key)?.status === "done");
    }
    const [report, logs] = keys as [string, string];
    await me.apply({
      ...{ type: "markTask", key: logs, unread: true, opened: false },
      stamp: stamp(me.client),
    });
    await until(me.client, () => task(logs)?.unread === true);

    const tree = await drawRail(me);
    await pressBot(tree, ottoId);
    const unread = (key: string) => rowOf(tree, key)[0]?.props["data-unread"];
    expect([unread(report), unread(logs)]).toEqual([false, true]);
    for (const [key, title] of [
      [report, "Read the report"],
      [logs, "Check the logs"],
    ] as const) {
      await press(circleOf(tree, title)[0]!, { currentTarget: ROW });
      await waitUntil(() => rowOf(tree, key).length === 0, "the settled row to leave");
      const undo = notice(tree)!
        .findAllByProps({ type: "button" })
        .find((button) => textOf(button) === "Undo")!;
      await press(undo);
      await waitUntil(() => rowOf(tree, key).length === 1, "Undo to put the task back");
    }
    await waitUntil(() => unread(logs) === true, "the chat to be unread again");
    expect(unread(report)).toBe(false);
    expect(notice(tree)).toBeUndefined();

    await act(async () => {
      tree.unmount();
    });
  });
  it("#7169: settling keeps the chat chosen before the answer arrives and leaves focus there", async () => {
    storage.clear();
    const { address, clock } = await engine([
      [{ type: "say", pieces: ["Done."] }],
      [{ type: "say", pieces: ["Done."] }],
      [{ type: "say", pieces: ["Done."] }],
    ]);
    const me = await peer(address);
    const botId = await bot(me, "Otto");
    for (const label of ["First", "Second", "Third"]) {
      clock.advance(1);
      const { key } = await me.apply({ type: "createTask", botId, text: label, label });
      await until(me.client, (state) =>
        state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
      );
    }
    let release!: () => void;
    const wait = new Promise<void>((resolve) => {
      release = resolve;
    });
    const focus = vi.fn();
    vi.stubGlobal("CSS", { escape: (key: string) => key });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const createNodeMock = ({ props }: Instance) =>
      props["data-testid"] === "bot-list" ? { querySelector: () => ({ focus }) } : null;
    const tree = await drawRail(
      {
        ...me,
        apply: async (command) => {
          if (command.type === "archiveTask") await wait;
          return me.apply(command);
        },
      },
      {},
      { createNodeMock },
    );
    await pressBot(tree, botId);
    const [first, middle, last] = rows(tree) as [Instance, Instance, Instance];
    await press(first);
    const circle = () =>
      taskBlock(tree)!.findAllByProps({ "data-testid": "task-settle", "data-current": true })[0]!;
    await press(circle(), { currentTarget: ROW });
    expect(first.props["data-settling"]).toBe(true);
    await press(last);
    expect(last.props["aria-current"]).toBe("true");
    focus.mockClear();
    release();
    await waitUntil(() => !!notice(tree) && rows(tree).length === 2, "the first chat to settle");
    expect(last.props["aria-current"]).toBe("true");
    expect(focus).not.toHaveBeenCalled();
    // Without a later choice the neighbouring row still opens.
    await press(circle(), { currentTarget: ROW });
    await waitUntil(() => rows(tree).length === 1, "the last chat to settle");
    expect(middle.props["aria-current"]).toBe("true");
    expect(focus).toHaveBeenCalledOnce();
    await act(async () => tree.unmount());
  });

  it("#7422: a renamed chat's row takes the keyboard back only while nobody moved it elsewhere", async () => {
    storage.clear();
    const { address } = await engine([[{ type: "say", pieces: ["Done."] }]]);
    const me = await peer(address);
    const botId = await bot(me, "Otto");
    const { key } = await me.apply({ type: "createTask", botId, text: "Beds", label: "Beds" });
    await until(me.client, (state) =>
      state.tasksByBot[botId]?.some((task) => task.key === key && task.status === "done"),
    );
    let release!: () => void;
    let refused = false;
    const focus = vi.fn();
    vi.stubGlobal("CSS", { escape: (text: string) => text });
    const page = document as unknown as { activeElement: unknown };
    const at = (element: unknown) => (page.activeElement = element);
    onTestFinished(() => {
      at(null);
      vi.unstubAllGlobals();
    });
    const field = { focus: vi.fn(), select: () => {} };
    const createNodeMock = ({ type, props }: Instance) =>
      props["data-testid"] === "bot-list"
        ? { querySelector: () => ({ focus }) }
        : type === "input"
          ? field
          : null;
    const tree = await drawRail(
      {
        ...me,
        apply: async (command) => {
          if (command.type !== "renameTask") return me.apply(command);
          await new Promise<void>((resolve) => (release = resolve));
          if (refused) throw new Error("Another task of this bot is already called that.");
          return me.apply(command);
        },
      },
      {},
      { createNodeMock },
    );
    await pressBot(tree, botId);
    const box = { closest: () => null };
    const input = () =>
      tree.root
        .findAllByProps({ "data-testid": "task-rename" })[0]
        ?.findAll(({ type }) => type === "input")[0];
    const rename = async (label: string) => {
      const [row] = rowOf(tree, key);
      await act(async () => (row!.props.onDoubleClick as () => void)());
      at(field);
      await act(async () =>
        (input()!.props.onChange as (event: object) => void)({ target: { value: label } }),
      );
      focus.mockClear();
      field.focus.mockClear();
    };
    /** A press in the message box: the field loses the keyboard first. */
    const leave = async () => {
      at(null);
      await act(async () => (input()!.props.onBlur as () => void)());
      at(box);
    };
    const answer = () => act(async () => release());

    await rename("Borders");
    await leave();
    await answer();
    await waitUntil(() => input() === undefined, "the new name");
    expect(focus).not.toHaveBeenCalled();

    // Left as it was, it gives way at once.
    await rename("Borders");
    await leave();
    expect(input()).toBeUndefined();
    expect(focus).not.toHaveBeenCalled();

    // By Enter, with the keyboard still there, the row has it back.
    await rename("Hedges");
    await act(async () =>
      (input()!.props.onKeyDown as (event: object) => void)({
        ...{ key: "Enter", nativeEvent: {}, stopPropagation() {}, preventDefault() {} },
      }),
    );
    await answer();
    await waitUntil(() => focus.mock.calls.length > 0, "the row to have the keyboard");
    expect(focus).toHaveBeenCalledTimes(1);

    // A refusal is said in the field, and takes no keyboard from the message box.
    refused = true;
    await rename("Taken");
    await leave();
    await answer();
    await waitUntil(
      () => tree.root.findAllByProps({ className: "task-rename-error" }).length > 0,
      "the refusal",
    );
    expect(field.focus).not.toHaveBeenCalled();
    expect(focus).not.toHaveBeenCalled();
    await act(async () => tree.unmount());
  });

  it("#6744: a settled task reopened from Search takes its notice and its Undo with it, and no other task's", async () => {
    storage.clear();
    const { address } = await engine([
      [{ type: "say", pieces: ["Checked."] }],
      [{ type: "say", pieces: ["Read."] }],
      [{ type: "say", pieces: ["Watered."] }],
    ]);
    const me = await peer(address);
    const ottoId = await bot(me, "Otto");
    const keys: string[] = [];
    for (const label of ["Check the logs", "Read the report", "Water the beans"]) {
      const { key } = await me.apply({ type: "createTask", botId: ottoId, text: label, label });
      keys.push(key);
      await until(
        me.client,
        (state) =>
          state.tasksByBot[ottoId]?.some((t) => t.key === key && t.status === "done") ?? false,
      );
    }
    const [logs, report, beans] = keys as [string, string, string];
    const restores = () =>
      me.sockets
        .flatMap((socket) => socket.sent)
        .filter((frame) => frame.t === "command" && frame.kind === "task.restore");
    /** What Search sends as a result in a settled chat is pressed (`reopen`). */
    const reopenFromSearch = async (key: string) => {
      const { gatewayId, target, hello } = me.client.state.connection;
      const stamp = { gatewayId, target, hello };
      await act(async () => {
        await me.apply({ type: "restoreTask", key, stamp });
      });
      await waitUntil(() => rowOf(tree, key).length === 1, "the reopened row");
    };

    // The notice is in sight, as Cmd/Ctrl+Z asks before it runs its Undo.
    const inSight = { getClientRects: () => [{}], closest: () => null, contains: () => false };
    const createNodeMock = ({ props }: Instance) =>
      props["data-testid"] === "rail-notice" ? inSight : null;
    const tree = await drawRail(me, {}, { createNodeMock });
    await pressBot(tree, ottoId);
    const other = "engine:garden|report";
    writeDraft(other, "Half a thought");
    for (const [key, title] of [
      [report, "Read the report"],
      [logs, "Check the logs"],
    ] as const) {
      await press(circleOf(tree, title)[0]!, { currentTarget: ROW });
      await waitUntil(() => rowOf(tree, key).length === 0, `${title} to leave`);
    }
    expect(textOf(notice(tree)!)).toContain("Settled “Check the logs”");
    expect(undoOnOffer()).toBeDefined();

    // Another chat reopened leaves this one's Undo as it is.
    await reopenFromSearch(report);
    expect(textOf(notice(tree)!)).toContain("Settled “Check the logs”");
    expect(undoOnOffer()).toBeDefined();

    // This one reopened: it isn't settled any more, and there is nothing to put back.
    await reopenFromSearch(logs);
    expect(notice(tree)).toBeUndefined();
    expect(undoOnOffer()).toBeUndefined();
    expect(restores()).toHaveLength(2);
    expect(readDraft(other)).toBe("Half a thought");

    // The next one settled has its own, which puts that one back.
    await press(circleOf(tree, "Water the beans")[0]!, { currentTarget: ROW });
    await waitUntil(() => rowOf(tree, beans).length === 0, "the last row to leave");
    expect(textOf(notice(tree)!)).toContain("Settled “Water the beans”");
    await act(async () => undoOnOffer()!());
    await waitUntil(() => rowOf(tree, beans).length === 1, "Undo to put it back");
    expect(restores()).toHaveLength(3);

    await act(async () => {
      tree.unmount();
    });
  });
  it.each([
    ["stays in front", "mac"],
    ["is no longer in front", "studio"],
  ])(
    "#7111: a task settled on a computer that %s by the time it answers says so with Undo only where the task is",
    async (_, then) => {
      storage.clear();
      const { address } = await engine([[{ type: "say", pieces: ["Checked."] }]]);
      const me = await peer(address);
      const ottoId = await bot(me, "Otto");
      const label = "Check the logs";
      const { key } = await me.apply({ type: "createTask", botId: ottoId, text: label, label });
      const listed = () => me.client.state.tasksByBot[ottoId] ?? [];
      await until(me.client, () =>
        listed().some((task) => task.key === key && task.status === "done"),
      );

      // The app's own state says which computer is in front, and the settle's answer waits.
      let home = "mac";
      let shown: ClawtrateState | undefined;
      const answered = Promise.withResolvers<void>();
      const app = {
        ...me,
        client: {
          store: me.client.store,
          get state() {
            const { state } = me.client;
            if (shown?.botHomeId !== home || shown.tasksByBot !== state.tasksByBot)
              shown = { ...state, botHomeId: home };
            return shown;
          },
        },
        async apply(command: { type: string }) {
          const answer = await me.apply(command as never);
          if (command.type === "archiveTask") await answered.promise;
          return answer;
        },
      } as unknown as Peer;
      const { tree, change } = await changingRail(app, { botHomeId: home });
      await pressBot(tree, ottoId);
      await press(circleOf(tree, label)[0]!, { currentTarget: ROW });
      await until(me.client, () => !listed().some((task) => task.key === key));

      home = then;
      await change({ botHomeId: home });
      await act(async () => answered.resolve());
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
      });
      const said = notice(tree);
      expect(said && textOf(said)).toEqual(
        then === "mac" ? expect.stringContaining("Settled “Check the logs”") : undefined,
      );
      await act(async () => {
        tree.unmount();
      });
    },
  );

  it("#8366: Stop and settle whose answer is lost closes its question, so a second press can't stop later work", async () => {
    storage.clear();
    const ask = { type: "ask", id: "q", kind: "question", prompt: "Which log?" } as const;
    const { address } = await engine([[ask]]);
    const me = await peer(address);
    const ottoId = await bot(me, "Otto");
    const { key } = await me.apply({
      type: "createTask",
      botId: ottoId,
      text: "Check the logs",
      label: "Check the logs",
    });
    await until(me.client, (state) =>
      state.tasksByBot[ottoId]?.some((t) => t.key === key && t.status === "waiting"),
    );
    vi.stubGlobal("CSS", { escape: (value: string) => value });
    onTestFinished(() => void vi.unstubAllGlobals());
    const focus = vi.fn();
    const createNodeMock = ({ props }: Instance) =>
      props["data-testid"] === "bot-list" ? { querySelector: () => ({ focus }) } : null;
    const tree = await drawRail(me, {}, { createNodeMock });
    await pressBot(tree, ottoId);
    const at = {
      currentTarget: { ...ROW, closest: () => null },
      clientX: 1,
      clientY: 1,
      preventDefault() {},
      stopPropagation() {},
    };
    const button = (label: string) =>
      tree.root.findAll((node) => node.type === "button" && textOf(node).startsWith(label))[0]!;
    const question = () => tree.root.findAllByProps({ "data-testid": "rail-dialog" });
    await act(async () =>
      (rowOf(tree, key)[0]!.props.onContextMenu as (event: unknown) => void)(at),
    );
    await press(button("Stop and settle…"), at);
    await waitUntil(() => question().length > 0, "the question");
    const apply = me.apply.bind(me);
    me.apply = (async (command: Parameters<typeof me.apply>[0]) => {
      const answer = await apply(command);
      if (command.type === "archiveTask") throw new OutcomeUnknownError();
      return answer;
    }) as typeof me.apply;
    focus.mockClear();
    await press(button("Stop and settle"), at);
    await waitUntil(() => notice(tree) !== undefined, "the notice");
    expect(question()).toHaveLength(0);
    expect(textOf(notice(tree)!)).toContain("didn't confirm this");
    expect(textOf(notice(tree)!)).not.toContain("Couldn't settle");
    expect(focus).toHaveBeenCalled();
    await act(async () => tree.unmount());
  });
  it("F-770: a task that starts working as the circle's settle goes out is refused by its kind: the ordinary notice, nothing stopped", async () => {
    storage.clear();
    let release = () => {};
    const waiting = new Promise<void>((resolve) => (release = resolve));
    // The second turn holds until the test lets it go: the task is working when its settle arrives.
    const { address } = await engine(
      [
        [{ type: "say", pieces: ["Checked."] }],
        [
          { type: "pause", ms: 1 },
          { type: "say", pieces: ["Done."] },
        ],
      ],
      { agent: { clock: { sleep: () => waiting } } },
    );
    const me = await peer(address);
    const ottoId = await bot(me, "Otto");
    const { key } = await me.apply({
      type: "createTask",
      botId: ottoId,
      text: "Check the logs",
      label: "Check the logs",
    });
    const working = (status: string) => (state: typeof me.client.state) =>
      state.tasksByBot[ottoId]?.some((t) => t.key === key && t.status === status) ?? false;
    await until(me.client, working("done"));

    const tree = await drawRail(me);
    await pressBot(tree, ottoId);
    // The row was drawn idle; the task starts working while its settle is on the way, so the
    // engine itself refuses it, with its kind.
    const apply = me.apply.bind(me);
    let refused: unknown = null;
    me.apply = (async (command: Parameters<typeof me.apply>[0]) => {
      if (command.type !== "archiveTask") return apply(command);
      await apply({ type: "sendMessage", key, text: "Again.", mode: "auto", attachmentIds: [] });
      await until(me.client, (state) => !working("done")(state));
      return apply(command).catch((error: unknown) => {
        refused = error;
        throw error;
      });
    }) as typeof me.apply;
    await press(circleOf(tree, "Check the logs")[0]!, { currentTarget: ROW });
    await waitUntil(() => notice(tree) !== undefined, "the notice");
    expect(refusedActiveRun(refused)).toBe(true);
    // The same ordinary notice as a task already known to be working: the line alone, a status,
    // no Undo, no name; the row stays, and the run goes on.
    expect(textOf(notice(tree)!)).toContain(SETTLE_BUSY);
    expect(textOf(notice(tree)!)).not.toContain("Couldn't");
    expect(notice(tree)!.props.role).toBe("status");
    expect(
      notice(tree)!
        .findAllByProps({ type: "button" })
        .map((button) => textOf(button)),
    ).not.toContain("Undo");
    expect(rowOf(tree, key)).toHaveLength(1);
    expect(working("done")(me.client.state)).toBe(false);

    release();
    await act(async () => {
      tree.unmount();
    });
  });
});

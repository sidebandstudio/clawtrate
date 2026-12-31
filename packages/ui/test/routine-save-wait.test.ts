// Create pressed while the chat's files are still looked at (#6571): the press stands for the draft
// it was made on. Leaving, editing or another connection ends it, and only a new press saves.
import {
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type Routine,
  type RoutineFile,
  type RoutineFilesNamed,
  type Task,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type * as AvatarParts from "../src/Avatar.tsx";
import type * as DialogParts from "../src/bots/Dialog.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { forgetSheets } from "../src/kept-sheets.ts";
import { Editor } from "../src/routines/Editor.tsx";
import { newDraft, nextRuns, problems, type Draft } from "../src/routines/draft.ts";

// The dialog's own focus and layer need a page; what the editor puts in it doesn't.
vi.mock("../src/bots/Dialog.tsx", async (actual) => ({
  ...(await actual<typeof DialogParts>()),
  Dialog: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../src/Avatar.tsx", async (actual) => ({
  ...(await actual<typeof AvatarParts>()),
  Avatar: () => null,
}));

type Instance = {
  type: unknown;
  children: (Instance | string)[];
  props: Record<string, unknown>;
  findAll(match: (each: Instance) => boolean): Instance[];
};
type Renderer = { root: Instance; update(element: unknown): void; unmount(): void };
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): Renderer;
  act(work: () => Promise<void> | void): Promise<void>;
};

const NOTHING: RoutineFilesNamed = { uses: [], choose: [] };
const bot = { id: "otto", name: "Otto", isDefault: true, permissions: "full" } as unknown as Bot;
const main = { key: "chat-1", botId: "otto", title: "Otto", isMain: true } as unknown as Task;

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", (run: () => void) => setTimeout(run, 0));
  const nothing = () => null;
  const listens = { addEventListener: nothing, removeEventListener: nothing };
  vi.stubGlobal("document", {
    ...{ activeElement: null, body: {}, getElementById: nothing, querySelector: nothing },
    ...listens,
  });
  vi.stubGlobal("window", { ...listens, matchMedia: () => ({ matches: false, ...listens }) });
});
// An unfinished sheet is kept until the app quits.
afterEach(() => forgetSheets("engine-1"));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function stateOf(over: Partial<ClawtrateState["connection"]> = {}): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", canOperate: true, canManage: true, engine: true },
      ...{ routineFiles: true, gatewayId: "engine-1", connectedAt: 1, scopes: ["owner"] },
      ...over,
    },
    bots: [bot],
    tasksByBot: { otto: [main] },
    routines: { ...initialState.routines, status: "loaded", schedulerOn: true },
  } as ClawtrateState;
}

/** The editor with a draft the person edited, whose files are looked at until `answer`. */
async function opened(
  saved?: object,
  chats: {
    open?: Task;
    main?: Task;
    files?: RoutineFile[];
    edit?: Routine;
    draft?: Partial<Draft>;
  } = {},
) {
  const looks: ((found: RoutineFilesNamed) => void)[] = [];
  const looked: string[] = [];
  const asked: unknown[] = [];
  const created = vi.fn();
  const updated = vi.fn();
  const closed = vi.fn();
  const invoke = (command: { type: string; input?: unknown; key?: string }) => {
    if (command.type === "readRoutineFiles") {
      looked.push(command.key!);
      asked.push(command);
      return new Promise((resolve) => looks.push(resolve as never));
    }
    if (command.type === "createRoutine") {
      created(command.input);
      if (saved !== undefined) return Promise.resolve(saved);
    }
    if (command.type === "updateRoutine") updated(command);
    return new Promise(() => {});
  };
  let state = stateOf();
  const { edit } = chats;
  if (edit) state = { ...state, routines: { ...state.routines, routines: [edit] } };
  if (chats.main) state = { ...state, tasksByBot: { otto: [chats.main] } };
  const bridge = {
    info: { platform: "darwin" },
    getState: () => state,
    subscribe: () => () => {},
    send: invoke,
    invoke,
  } as unknown as ClawtrateBridge;
  const from = {
    ...{ ...newDraft("otto", [], 0), name: "Stock", text: "Count the delivery." },
    ...(chats.files && { files: chats.files }),
    ...chats.draft,
  };
  const element = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Editor, {
        ...{ state, onClose: closed },
        target: edit ? { mode: "edit", routine: edit } : { mode: "new", botId: "otto", from },
        openChat: chats.open ?? null,
        onSaved: () => {},
      }),
    });
  let made!: Renderer;
  await act(() => {
    made = create(element());
  });
  const words = (each: Instance | string): string =>
    typeof each === "string" ? each : each.children.map(words).join("");
  const button = (label: string) => {
    const found = made.root.findAll((each) => each.type === "button" && words(each) === label);
    expect(found, label).toHaveLength(1);
    return found[0]!;
  };
  const press = (label: string) => act(() => (button(label).props.onClick as () => void)());
  const type = (id: string, value: string) =>
    act(() => {
      const [field] = made.root.findAll(
        (each) => typeof each.type === "string" && each.props.id === id,
      );
      (field!.props.onChange as (event: unknown) => void)({ target: { value } });
    });
  /** The person stops typing, and the look at the chat's files begins. */
  const pause = () => act(() => void vi.advanceTimersByTime(400));
  const answer = (found = NOTHING) =>
    act(async () => {
      looks.at(-1)!(found);
      await Promise.resolve();
    });
  await type("e-name", "Daily stock");
  await pause();
  if (chats.main === undefined && !edit) expect(looks).toHaveLength(1);
  const files = () => made.root.findAll((each) => each.props["data-testid"] === "files").length;
  return {
    ...{ press, type, pause, answer, created, updated, closed, looks, looked, asked, files },
    /** How often the sentence is drawn. */
    times: (said: string) =>
      made.root.findAll((each) => each.type === "p" && words(each) === said).length,
    footer: () => made.root.findAll((each) => each.props["data-testid"] === "routine-summary"),
    /** The bot's chats are these from now. */
    chats: (...tasks: Task[]) =>
      act(() => {
        state = { ...state, tasksByBot: { otto: tasks } };
        made.update(element());
      }),
    summary: () =>
      words(made.root.findAll((each) => each.props["data-testid"] === "routine-summary")[0]!),
    bots: (...bots: Bot[]) =>
      act(() => {
        state = { ...state, bots };
        made.update(element());
      }),
    runsOn: (model: string) =>
      act(() => {
        state = { ...state, bots: [{ ...bot, model }] };
        made.update(element());
      }),
    reconnect: (over: Partial<ClawtrateState["connection"]>) =>
      act(() => {
        state = stateOf(over);
        made.update(element());
      }),
  };
}

it("#7780: New routine only mentions messaging without asking when another bot exists", async () => {
  const e = await opened();
  expect(e.summary()).toContain("Otto");
  expect(e.summary()).not.toMatch(/another bot|Bot settings|wait for approval/);
  await e.bots(bot, { ...bot, id: "second", name: "Second", isDefault: false });
  expect(e.summary()).toContain("Otto can message another bot without asking. Bot settings");
  await e.bots({ ...bot, permissions: "ask" });
  expect(e.summary()).toContain(
    "Otto asks before changes, so the run may wait for you. Bot settings",
  );
});

it("#6571: Create waits for a slow look at the chat's files, and saves once when it finds nothing", async () => {
  const e = await opened();
  await e.press("Create routine");
  expect(e.created).not.toHaveBeenCalled();
  await e.answer();
  expect(e.created).toHaveBeenCalledTimes(1);
  expect(e.created.mock.calls[0]![0]).toMatchObject({ name: "Daily stock" });
});

it("#6571: a look that ends while Discard changes? is open saves nothing, nor does Keep editing", async () => {
  const e = await opened();
  await e.press("Create routine");
  await e.press("Cancel");
  await e.answer();
  expect(e.created).not.toHaveBeenCalled();
  await e.press("Keep editing");
  await e.pause();
  expect(e.created).not.toHaveBeenCalled();
  await e.press("Create routine");
  expect(e.created).toHaveBeenCalledTimes(1);
});

it.each(["e-name", "e-text"])(
  "#6571: an edit of %s after Create ends that press, and only a new one saves the words as they are",
  async (id) => {
    const e = await opened();
    await e.press("Create routine");
    await e.type(id, "Something else");
    await e.pause();
    await e.answer();
    expect(e.created).not.toHaveBeenCalled();
    await e.press("Create routine");
    expect(e.created).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(e.created.mock.calls[0]![0])).toContain("Something else");
  },
);

it("#6571: a press made before a reconnect saves nothing on the new connection by itself", async () => {
  const e = await opened();
  await e.press("Create routine");
  await e.reconnect({ status: "reconnecting" });
  await e.reconnect({ connectedAt: 2 });
  // The chat is looked at again there, and that look ends too.
  await e.pause();
  expect(e.looks).toHaveLength(2);
  await e.answer();
  expect(e.created).not.toHaveBeenCalled();
  await e.press("Create routine");
  expect(e.created).toHaveBeenCalledTimes(1);
});

it("#6571: a save refused for a file that left the chat looks again, and only a new press saves", async () => {
  const reason = "Delivery.xlsx isn't in this chat any more. Choose it again or remove it.";
  const e = await opened({ status: "refused", error: reason });
  const file = {
    id: "f-1",
    name: "Delivery.xlsx",
    type: "",
    size: 5,
    at: 1,
    by: "person",
  } as const;
  await e.answer({ uses: [file], choose: [] });
  await e.press("Create routine");
  expect(e.created.mock.calls[0]![0]).toMatchObject({ files: [{ id: "f-1" }] });
  await e.pause();
  expect(e.looks).toHaveLength(2);
  await e.answer();
  expect(e.created).toHaveBeenCalledTimes(1);
  await e.press("Create routine");
  expect(e.created).toHaveBeenCalledTimes(2);
  expect(e.created.mock.calls[1]![0]).not.toHaveProperty("files");
});

const HELD = "Otto may have seen your Gmail, so it can't run on Free One. Choose another model.";
const chosen = { id: "f-1", name: "Delivery.xlsx", type: "", size: 5 };

it("#6571: a file the bot can't run with is said once as it is chosen, and no save goes until it is out", async () => {
  const e = await opened();
  const found = { uses: [{ ...chosen, at: 1, by: "person" as const }], choose: [] };
  await e.answer({ ...found, held: { why: HELD, files: ["f-1"] } });
  expect(e.times(HELD)).toBe(1);
  // Save asks once more, and is told the same.
  await e.press("Create routine");
  await e.pause();
  await e.answer({ ...found, held: { why: HELD, files: ["f-1"] } });
  expect([e.created.mock.calls.length, e.times(HELD), e.looks.length]).toEqual([0, 1, 2]);
  await e.press("Remove");
  expect(e.times(HELD)).toBe(0);
  await e.press("Create routine");
  expect(e.created).toHaveBeenCalledTimes(1);
  expect(e.created.mock.calls[0]![0]).not.toHaveProperty("files");
});

it("#6571: a duplicate's file is asked about too, and again once its bot runs on something else", async () => {
  const e = await opened(undefined, { files: [chosen] });
  expect(e.asked[0]).toMatchObject({ files: ["f-1"] });
  await e.answer({ ...NOTHING, held: { why: HELD, files: ["f-1"] } });
  expect(e.times(HELD)).toBe(1);
  await e.runsOn("paid");
  await e.pause();
  expect(e.looks).toHaveLength(2);
  await e.answer();
  expect(e.times(HELD)).toBe(0);
  await e.press("Create routine");
  expect(e.created.mock.calls[0]![0]).toMatchObject({ files: [{ id: "f-1" }] });
});

it("#6571: a sentence that no longer holds never stops a save, whatever changed since", async () => {
  const e = await opened(undefined, { files: [chosen] });
  await e.answer({ ...NOTHING, held: { why: HELD, files: ["f-1"] } });
  await e.press("Create routine");
  await e.pause();
  await e.answer();
  expect(e.created).toHaveBeenCalledTimes(1);
  expect(e.created.mock.calls[0]![0]).toMatchObject({ files: [{ id: "f-1" }] });
});

it("#6571: a routine that keeps one chat goes by that chat's own model, as it changes", async () => {
  const stock = { ...{ key: "stock", botId: "otto", title: "Stock" }, modelOverride: "free" };
  const edit = {
    ...{ id: "r-1", botId: "otto", name: "Stock", text: "Count the delivery.", enabled: true },
    ...{ schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null } },
    ...{ target: "other", sharedSessionKey: "stock", delivery: "none", payload: "agentTurn" },
  } as unknown as Routine;
  const e = await opened(undefined, { edit });
  await e.chats(main, stock as unknown as Task);
  await e.type("e-text", "Count Delivery.xlsx.");
  await e.pause();
  const looks = e.looks.length;
  expect(e.asked.at(-1)).toMatchObject({ routineId: "r-1" });
  const found = { uses: [{ ...chosen, at: 1, by: "person" as const }], choose: [] };
  await e.answer({ ...found, held: { why: HELD, files: ["f-1"] } });
  expect(e.times(HELD)).toBe(1);
  await e.chats(main, { ...stock, modelOverride: "paid" } as unknown as Task);
  await e.pause();
  expect(e.looks).toHaveLength(looks + 1);
  await e.answer(found);
  expect(e.times(HELD)).toBe(0);
  await e.press("Save changes");
  expect(e.updated).toHaveBeenCalledTimes(1);
});

it("#6571: a file's warning stands beside the line above Save, and the engine's clock still decides the save", async () => {
  // Half past two on the day the clocks go forward: the engine moves that run, a gateway has none.
  const draft: Partial<Draft> = { cron: "30 2 * 3 0#2", tz: "America/New_York" };
  const whole: Draft = { ...newDraft("otto", [], 0), name: "Stock", text: "Count it.", ...draft };
  const day = Date.UTC(2027, 2, 14);
  expect(nextRuns(whole, day, true)[0]).toBe(day + 7.5 * 3_600_000);
  expect(problems(whole, day, true)).toEqual({});
  expect(problems(whole, day)).toEqual({ cron: "This never runs in the next eight years." });
  const e = await opened(undefined, { files: [chosen], draft });
  await e.answer({ ...NOTHING, held: { why: HELD, files: ["f-1"] } });
  const seen = () => [e.times(HELD), e.footer().length, e.created.mock.calls.length];
  expect(seen()).toEqual([1, 1, 0]);
  await e.press("Create routine");
  await e.pause();
  await e.answer({ ...NOTHING, held: { why: HELD, files: ["f-1"] } });
  expect(seen()).toEqual([1, 1, 0]);
  await e.press("Remove");
  await e.press("Create routine");
  await e.pause();
  await e.answer();
  expect(seen()).toEqual([0, 1, 1]);
  const [made] = e.created.mock.calls[0]!;
  expect(made).toMatchObject({ schedule: { expr: draft.cron, tz: draft.tz } });
});

it("#6571: with no chat of the person's own, a duplicate's file is still asked about, and none is offered", async () => {
  const theirMain = { ...main, cantWrite: true } as Task;
  const e = await opened(undefined, { main: theirMain, files: [chosen] });
  expect(e.asked).toMatchObject([{ key: "chat-1", text: "", files: ["f-1"] }]);
  await e.answer({ ...NOTHING, held: { why: HELD, files: ["f-1"] } });
  expect(e.times(HELD)).toBe(1);
  await e.press("Create routine");
  await e.pause();
  await e.answer({ ...NOTHING, held: { why: HELD, files: ["f-1"] } });
  expect([e.created.mock.calls.length, e.times(HELD)]).toEqual([0, 1]);
  await e.press("Remove");
  expect(e.times(HELD)).toBe(0);
  await e.press("Create routine");
  expect(e.created).toHaveBeenCalledTimes(1);
});

it("#6571: files come from a chat the person may write in, never one that is someone else's", async () => {
  const mine = { key: "mine", botId: "otto", title: "Stock" } as unknown as Task;
  const theirs = { ...mine, key: "theirs", cantWrite: true } as Task;
  const theirMain = { ...main, cantWrite: true } as Task;
  // Their open chat gives way to the bot's main one, when that is the person's own.
  expect((await opened(undefined, { open: theirs, main })).looked).toEqual(["chat-1"]);
  expect((await opened(undefined, { open: mine, main: theirMain })).looked).toEqual(["mine"]);
  // With neither, none is offered, and the routine is saved as before.
  const e = await opened(undefined, { open: theirs, main: theirMain });
  expect([e.looked, e.files()]).toEqual([[], 0]);
  await e.press("Create routine");
  expect(e.created).toHaveBeenCalledTimes(1);
  expect(e.created.mock.calls[0]![0]).not.toHaveProperty("files");
});

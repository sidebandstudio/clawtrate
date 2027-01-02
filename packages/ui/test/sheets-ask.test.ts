// The sheets for a routine, a bot team and a suggested bot (#5912): a way out the person takes asks
// before changed words go, and an unchanged sheet closes at once. What something else closes is there
// again when the same sheet opens next. Every name is made up.
import {
  initialAccountsState,
  initialRoutinesState,
  initialState,
  botMainConversationKey,
  isCopiedDraft,
  parseBridgeCommand,
  type Bot,
  type BotTeam,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type EngineLine,
  type GatewayAccount,
  type GoogleAccount,
  type Routine,
  type Task,
} from "@clawtrate/core";
import { createElement, useCallback, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lostWords, whereLost } from "../../../apps/desktop/src/main/lost-words.ts";
import { openedDraft, openSuggested } from "../src/bots/first-request-window.ts";
import { recall, remember } from "../src/bots/memory.ts";
import { ModelPair } from "../src/bots/ModelPair.tsx";
import { NewBot } from "../src/bots/NewBot.tsx";
import { TeamProposal } from "../src/bots/TeamProposal.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext } from "../src/cards/context.tsx";
import { dropDrafts } from "../src/kept-drafts.ts";
import { forgetRemovedSheets, forgetSheets } from "../src/kept-sheets.ts";
import { takeLinkWords } from "../src/link-words.ts";
import { newDraft, type Draft } from "../src/routines/draft.ts";
import { Editor, type EditorTarget } from "../src/routines/Editor.tsx";
import { BotTeamsSection } from "../src/settings/BotTeams.tsx";
import { teamPlaceOf } from "../src/team-chat/schedule.ts";
import { TeamSchedule } from "../src/team-chat/TeamSchedule.tsx";
import { followUnsent } from "../src/unsent-here.ts";
import {
  act,
  create,
  setUpRailWorld,
  storage,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

const drawn: Renderer[] = [];
const leaveAll = () => act(async () => drawn.splice(0).forEach((tree) => tree.unmount()));
beforeEach(() => void vi.stubGlobal("innerHeight", 900));
afterEach(async () => {
  await leaveAll();
  for (const engine of ["e1", "e2"]) forgetSheets(engine);
  while (openedDraft() !== null) remember("new-bot", null);
  vi.unstubAllGlobals();
});

const bot = (id: string, name: string) => ({ id, name, theme: null, permissions: "ask" }) as Bot;
const PIP = bot("pip", "Pip");
const JUNE = bot("june", "June");
const TEAM: BotTeam = {
  ...{ id: "homes", name: "Homes", goal: null, example: null, leadBotId: "pip", revision: 1 },
  ...{ route: "lead", chatKey: null },
  members: [
    { botId: "pip", role: "Decides" },
    { botId: "june", role: "" },
  ],
};
const TRIPS: BotTeam = { ...TEAM, id: "trips", name: "Trips" };
const ROUTINE: Routine = {
  ...{ id: "r1", botId: "pip", name: "Morning beds", enabled: true, payload: "agentTurn" },
  ...{ text: "Water the beds.", textCut: false, canRecreate: true, target: "isolated" },
  schedule: {
    ...{ kind: "cron", expr: "0 8 * * *", tz: "UTC", everyMs: null, at: null, name: null },
  },
  ...{ delivery: "none", deliveryChannel: null, nextRunAt: null, lastRunAt: null },
  ...{ lastStatus: null },
} as Routine;
const EVENING: Routine = { ...ROUTINE, id: "r2", name: "Evening beds" };

const stateOf = (
  connection: Partial<ClawtrateState["connection"]> = {},
  more: Partial<ClawtrateState> = {},
): ClawtrateState => {
  const read = { gatewayId: connection.gatewayId ?? "e1", target: 1, connectedAt: 1 };
  return {
    ...initialState,
    bots: [PIP, JUNE],
    botTeams: [TEAM, TRIPS],
    discovery: { ...initialState.discovery, botsRead: read },
    accounts: {
      ...{ ...initialAccountsState, status: "ready", modelsStatus: "ready", readOn: read },
    },
    routines: { ...initialRoutinesState, status: "loaded", routines: [ROUTINE, EVENING] },
    ...more,
    connection: {
      ...{ ...initialState.connection, ...read, status: "connected", engine: true },
      ...{ computer: "studio", botTeams: true, botTeamProposals: true, botTeamOpen: true },
      ...{ scopes: ["read", "operate", "manage"], canOperate: true, canManage: true },
      ...connection,
    },
  };
};
const AWAY = { status: "reconnecting" as const, canManage: false, canOperate: false };

/** `element` on a bridge whose state a check can change, and what stands on it. */
async function show(
  element: (state: ClawtrateState) => unknown,
  start = stateOf(),
  answer: (command: BridgeCommand) => Promise<unknown> = () => new Promise(() => {}),
) {
  let state = start;
  const sent: BridgeCommand[] = [];
  const watchers = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: (watcher: () => void) => (watchers.add(watcher), () => watchers.delete(watcher)),
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) => (sent.push(command), answer(command)),
    attach: () => Promise.resolve({ id: "a1" }),
  } as unknown as ClawtrateBridge;
  const page = () => createElement(BridgeProvider, { bridge, children: element(state) as never });
  let tree!: Renderer;
  await act(async () => void (tree = create(page())));
  drawn.push(tree);
  const all = (test: (node: Instance) => boolean) =>
    tree.root.findAll((node) => typeof node.type === "string" && test(node));
  const byId = (id: string) => all((node) => node.props["data-testid"] === id);
  const field = (at: string) =>
    all(
      ({ type, props }) =>
        (type === "input" || type === "textarea") && (props.id === at || props.placeholder === at),
    )[0];
  const call = (node: Instance | undefined, handler: string, event: object = {}) =>
    act(async () => {
      expect(node, handler).toBeDefined();
      (node!.props[handler] as (event: object) => void)({
        ...{ detail: 1, preventDefault() {}, stopPropagation() {}, ...event },
      });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  const button = (name: string) =>
    all(
      (node) =>
        node.type === "button" && (node.props["aria-label"] === name || textOf(node) === name),
    ).at(-1);
  return {
    ...{ sent, all, byId, button, call },
    drawn: (component: unknown) => tree.root.findAll(({ type }) => type === component)[0]!,
    press: (name: string) => call(button(name), "onClick"),
    /** Escape in the dialog on top. */
    escape: () => {
      const top = all((node) => node.type === "dialog").at(-1);
      return call(top, "onCancel", { target: top, currentTarget: top });
    },
    value: (at: string) => field(at)?.props.value,
    type: (at: string, value: string) => call(field(at), "onChange", { target: { value } }),
    submit: () => call(all((node) => node.type === "form")[0], "onSubmit"),
    asks: () =>
      all(({ type }) => type === "h2").some((each) => textOf(each) === "Discard changes?"),
    text: () =>
      all(({ type }) => type === "p")
        .map(textOf)
        .join("\n"),
    now: (next: ClawtrateState) =>
      act(async () => {
        state = next;
        tree.update(page());
        for (const watcher of watchers) watcher();
      }),
  };
}
type Shown = Awaited<ReturnType<typeof show>>;

const editor = (
  target: EditorTarget,
  state = stateOf(),
  answer?: (command: BridgeCommand) => Promise<unknown>,
) => {
  const gone = { closed: 0, details: 0, saved: 0 };
  // As Routines and a chat do: whatever way it goes, the sheet isn't drawn again.
  const Sheet = ({ state: now }: { state: ClawtrateState }) => {
    const [open, setOpen] = useState(true);
    const go = (how: keyof typeof gone) => () => {
      gone[how]++;
      setOpen(false);
    };
    return open
      ? createElement(Editor, {
          ...{ state: now, target },
          ...{
            onClose: go("closed"),
            onSaved: go("saved"),
            onDetails: go("details"),
            onRecovered: go("details"),
          },
        })
      : null;
  };
  const page = show((now) => createElement(Sheet, { state: now }), state, answer);
  return page.then((shown) => ({ ...shown, gone }));
};
const EDIT: EditorTarget = { mode: "edit", routine: ROUTINE };
const NEW: EditorTarget = { mode: "new", botId: "pip" };

type Way = [name: string, take: (page: Shown) => Promise<void>];
const ESCAPE: Way = ["Escape", (page) => page.escape()];
const CLOSE: Way = ["the ×", (page) => page.press("Close")];
const CANCEL: Way = ["Cancel", (page) => page.press("Cancel")];

describe("a routine's sheet", () => {
  const states = [
    ["connected", stateOf()],
    ["its computer away", stateOf(AWAY)],
    ["no permission to manage", stateOf({ canManage: false })],
  ] as const;
  for (const [when, state] of states)
    for (const [target, words] of [
      [EDIT, "an open routine"],
      [NEW, "a new routine"],
    ] as const)
      for (const [way, take] of [
        ESCAPE,
        CLOSE,
        ...(when === "connected" ? [CANCEL] : []),
        ...(target === EDIT
          ? [["Runs and details", (page) => page.press("Runs and details")] as Way]
          : []),
      ]) {
        const left = way === "Runs and details" ? "details" : "closed";
        it(`#5912: ${way} on ${words} asks before changed words go, ${when}`, async () => {
          const page = await editor(target, state);
          await page.type("e-text", "Water only bed three.");
          await take(page);
          expect(page.asks()).toBe(true);
          expect(page.text()).toContain("Your changes to this routine haven't been saved.");
          await page.press("Keep editing");
          expect(page.asks()).toBe(false);
          expect(page.value("e-text")).toBe("Water only bed three.");
          expect(page.gone).toEqual({ closed: 0, details: 0, saved: 0 });
          await take(page);
          await page.press("Discard");
          expect(page.gone).toEqual({ closed: 0, details: 0, saved: 0, [left]: 1 });
          await leaveAll();
          // Discarded: nothing of it comes back.
          expect((await editor(target)).value("e-text")).toBe(target === EDIT ? ROUTINE.text : "");
        });

        it(`#5912: ${way} closes ${words} with nothing changed at once, ${when}`, async () => {
          const page = await editor(target, state);
          await take(page);
          expect(page.asks()).toBe(false);
          expect(page.gone).toEqual({ closed: 0, details: 0, saved: 0, [left]: 1 });
        });
      }

  it("#5912: words over a routine deleted elsewhere are asked about while they can be saved as a new one", async () => {
    const removed = (routine: Routine) =>
      stateOf(
        {},
        {
          routines: {
            ...{ ...initialRoutinesState, status: "loaded", routines: [EVENING] },
            removed: { id: routine.id, ranOnce: false, runAt: null },
          },
        },
      );
    const page = await editor(EDIT);
    await page.type("e-text", "Water only bed three.");
    await page.now(removed(ROUTINE));
    expect(page.byId("editor-deleted")).toHaveLength(1);
    await page.escape();
    expect(page.asks()).toBe(true);
    await page.press("Keep editing");
    expect(page.value("e-text")).toBe("Water only bed three.");
    await leaveAll();

    const shared = { ...ROUTINE, canRecreate: false };
    const other = await editor({ mode: "edit", routine: shared });
    await other.type("e-text", "Water only bed three.");
    await other.now(removed(shared));
    await other.escape();
    expect(other.asks()).toBe(false);
    expect(other.gone.closed).toBe(1);
  });

  it("#5912: what something else closes is there when that routine opens again, and in no other sheet", async () => {
    await (await editor(EDIT)).type("e-text", "Water only bed three.");
    await leaveAll();
    expect((await editor({ mode: "edit", routine: EVENING })).value("e-text")).toBe(EVENING.text);
    await leaveAll();
    expect((await editor(NEW)).value("e-text")).toBe("");
    await leaveAll();
    expect((await editor(EDIT, stateOf({ gatewayId: "e2" }))).value("e-text")).toBe(ROUTINE.text);
    await leaveAll();
    const back = await editor(EDIT);
    expect(back.value("e-text")).toBe("Water only bed three.");
    // Not saved still, so it asks as it did.
    await back.escape();
    expect(back.asks()).toBe(true);
  });

  it("#5912: another engine coming into use keeps what was typed for the one before", async () => {
    const page = await editor(NEW);
    await page.type("e-text", "Water only bed three.");
    await page.now(stateOf({ gatewayId: "e2", connectedAt: 2 }, { bots: [bot("otto", "Otto")] }));
    expect(page.gone.closed).toBeGreaterThan(0);
    await leaveAll();
    expect((await editor(NEW)).value("e-text")).toBe("Water only bed three.");
  });

  it("#5912: kept changes to a routine changed since say so, and a save is held to the version that was seen", async () => {
    await (await editor(EDIT)).type("e-text", "Water only bed three.");
    await leaveAll();
    const now = { ...ROUTINE, name: "Early beds", updatedAt: 9 };
    const page = await editor(
      { mode: "edit", routine: now },
      stateOf({}, { routines: { ...initialRoutinesState, status: "loaded", routines: [now] } }),
    );
    expect(page.byId("editor-changed")).toHaveLength(1);
    expect(page.value("e-text")).toBe("Water only bed three.");
    expect(page.button("Save changes")).toBeUndefined();
  });

  for (const [target, action, write, check] of [
    [NEW, "Create routine", "createRoutine", "checkRoutineCreate"],
    [EDIT, "Save changes", "updateRoutine", "checkRoutineUpdate"],
  ] as const)
    it(`#7049: ${action} and Check now follow the same engine across new connections`, async () => {
      const page = await editor(target, stateOf(), async ({ type }) =>
        type === write ? { status: "unknown", error: "Offline" } : { status: "missing" },
      );
      if (target.mode === "new") await page.type("e-name", "Beds");
      await page.type("e-text", "Water only bed three.");
      await page.now(stateOf(AWAY));
      await page.now(stateOf({ target: 2, connectedAt: 2 }));
      await page.press(action);
      expect.soft(page.sent.find((each) => each.type === write)).toMatchObject({
        stamp: { gatewayId: "e1", target: 2 },
        ...(target.mode === "edit" && { expected: { text: ROUTINE.text } }),
      });
      await page.now(stateOf({ target: 3, connectedAt: 3 }));
      await page.press("Check now");
      expect(page.sent.find((each) => each.type === check)).toMatchObject({
        stamp: { gatewayId: "e1", target: 3 },
      });
    });

  it("#7049: another engine at the new connection closes the editor without a save", async () => {
    const page = await editor(EDIT);
    await page.type("e-text", "Water only bed three.");
    await page.now(stateOf({ gatewayId: "e2", target: 2, connectedAt: 2 }));
    expect(page.gone.closed).toBe(1);
    expect(page.button("Save changes")).toBeUndefined();
    expect(page.sent).toEqual([]);
  });

  it("#5912: a save leaves nothing kept, also when its answer comes after something else closed the sheet", async () => {
    let answer: (result: unknown) => void = () => {};
    const page = await editor(EDIT, stateOf(), ({ type }) =>
      type === "updateRoutine"
        ? new Promise((resolve) => (answer = resolve))
        : new Promise(() => {}),
    );
    await page.type("e-text", "Water only bed three.");
    await page.press("Save changes");
    await leaveAll();
    await act(async () => answer({ status: "saved", routine: ROUTINE }));
    expect((await editor(EDIT)).value("e-text")).toBe(ROUTINE.text);
  });

  const PLAN = { id: "f1", name: "Beds.txt", type: "text/plain", size: 4 };
  /** The sheet on an engine that keeps a routine's files. The upload waits for the check. */
  const withFiles = async (target: EditorTarget = EDIT, key = "main") => {
    const main = { botId: "pip", key, title: "Pip", isMain: true } as Task;
    const upload = Promise.withResolvers<object>();
    const page = await editor(
      target,
      stateOf({ routineFiles: true }, { tasksByBot: { pip: [main] } }),
      ({ type }) => {
        if (type === "addRoutineFile") return upload.promise;
        if (type === "readRoutineFiles") return Promise.resolve({ uses: [], choose: [] });
        return new Promise(() => {});
      },
    );
    const choose = () =>
      act(async () => {
        const [input] = page.byId("routine-file");
        const file = new File(["beds"], PLAN.name, { type: PLAN.type });
        (input!.props.onChange as (event: object) => void)({
          target: { files: [file], value: "" },
        });
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    const arrive = () => act(async () => upload.resolve(PLAN));
    const refuse = () => act(async () => upload.reject(new Error("Couldn't add Beds.txt.")));
    return { ...page, choose, arrive, refuse };
  };

  it("#7344: Keep editing waits for the file before another can be added or the routine created", async () => {
    const page = await withFiles(NEW);
    await page.type("e-name", "Beds");
    await page.type("e-text", "Water them.");
    await page.choose();
    await page.escape();
    await page.press("Keep editing");
    expect(page.text()).toContain("Adding Beds.txt…");
    expect(page.button("Add a file")!.props.disabled).toBe(true);
    expect(page.button("Create routine")!.props.disabled).toBe(true);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await page.arrive();
      await act(async () => void vi.advanceTimersByTime(400));
    } finally {
      vi.useRealTimers();
    }
    expect(page.button("Add a file")!.props.disabled).toBe(false);
    expect(page.button("Create routine")!.props.disabled).toBe(false);
    await page.press("Create routine");
    expect(page.sent.filter(({ type }) => type === "createRoutine")).toMatchObject([
      { input: { files: [PLAN] } },
    ]);
  });

  it.each(["before", "after"])(
    "#7344: an upload refused %s Keep editing says why and allows another try",
    async (when) => {
      const page = await withFiles();
      await page.choose();
      await page.escape();
      if (when === "before") await page.refuse();
      await page.press("Keep editing");
      if (when === "after") await page.refuse();
      expect(page.text()).toContain("Couldn't add Beds.txt.");
      expect(page.button("Add a file")!.props.disabled).toBe(false);
      expect(page.sent.some(({ type }) => type === "updateRoutine")).toBe(false);
    },
  );

  it("#7255: a file that moved before a routine could read it says so, and another try adds it", async () => {
    const page = await withFiles();
    const moved = Object.assign(new File([], PLAN.name), {
      arrayBuffer: async () => {
        throw new DOMException("The object could not be found.", "NotFoundError");
      },
    });
    await act(async () => {
      const [input] = page.byId("routine-file");
      (input!.props.onChange as (event: object) => void)({
        target: { files: [moved], value: "" },
      });
    });
    expect(page.text()).toContain("Beds.txt couldn't be read. It may have moved.");
    expect(page.text()).not.toContain("The object could not be found.");
    expect(page.sent.some(({ type }) => type === "addRoutineFile")).toBe(false);
    await page.choose();
    await page.arrive();
    expect(page.text()).not.toContain("It may have moved.");
    expect(page.sent.filter(({ type }) => type === "addRoutineFile")).toHaveLength(1);
  });

  // Only what was already written survives a forced end. An orderly quit unmounts first.
  const restart = async (forced = true) => {
    if (!forced) await leaveAll();
    const copy = [...storage].filter(([name]) => isCopiedDraft(name));
    await leaveAll();
    forgetSheets("e1");
    dropDrafts(() => true);
    storage.clear();
    for (const [name, value] of copy) storage.set(name, value);
    vi.stubGlobal("localStorage", {
      ...localStorage,
      get length() {
        return storage.size;
      },
      key: (at: number) => [...storage.keys()][at] ?? null,
    });
  };

  const createLater = async () => {
    let answer!: (result: unknown) => void;
    const first = await editor(NEW, stateOf(), ({ type }) =>
      type === "createRoutine"
        ? new Promise((resolve) => (answer = resolve))
        : new Promise(() => {}),
    );
    await first.type("e-name", "Water");
    await first.type("e-text", "Water the beds.");
    await first.press("Create routine");
    expect(first.sent.some((command) => command.type === "createRoutine")).toBe(true);
    return () => act(async () => answer({ status: "saved", routine: ROUTINE }));
  };

  it("#7036: a late Create reply leaves newer words in a second window on disk", async () => {
    const second = await editor(NEW);
    const saved = await createLater();
    await second.type("e-name", "Prune");
    await second.type("e-text", "Prune the vines.");
    await saved();
    expect(second.value("e-text")).toBe("Prune the vines.");
    await restart();
    expect((await editor(NEW)).value("e-text")).toBe("Prune the vines.");
  });

  it("#7036: a late reply after leaving a sheet does not erase the next routine", async () => {
    const saved = await createLater();
    await leaveAll();
    const back = await editor(NEW);
    await back.escape();
    await back.press("Discard");
    const next = await editor(NEW);
    await next.type("e-text", "Prune the vines.");
    await saved();
    await leaveAll();
    expect.soft((await editor(NEW)).value("e-text")).toBe("Prune the vines.");
    await restart();
    expect((await editor(NEW)).value("e-text")).toBe("Prune the vines.");
  });

  it("#7036: a late reply clears its own sheet but leaves another window’s stored words", async () => {
    await (await editor(NEW)).type("e-text", "Prune the vines.");
    const other = [...storage].find(([key]) => key.includes("|routine-form|"))!;
    await leaveAll();
    forgetSheets("e1");
    const saved = await createLater();
    // Another window shares storage but has its own in-memory sheets.
    storage.set(...other);
    await saved();
    await leaveAll();
    expect((await editor(NEW)).value("e-text")).toBe("Prune the vines.");
  });

  it("#7036: a late reply clears its disk copy but leaves a newer sheet that storage refused", async () => {
    const second = await editor(NEW);
    const saved = await createLater();
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(full);
    await second.type("e-text", "Prune the vines.");
    await saved();
    write.mockRestore();
    expect([...storage.keys()].some((key) => key.includes("|routine-form|"))).toBe(false);
    await leaveAll();
    expect((await editor(NEW)).value("e-text")).toBe("Prune the vines.");
  });

  for (const forced of [true, false])
    it(`#7036: New routine keeps its words and time over a ${forced ? "forced end" : "quit"} until discarded`, async () => {
      const page = await editor(NEW);
      await page.type("e-name", "Early beds");
      await page.type("e-text", "Water only bed three.");
      await page.type("e-time", "07:15");
      await restart(forced);
      const back = await editor(NEW);
      expect(back.value("e-name")).toBe("Early beds");
      expect(back.value("e-text")).toBe("Water only bed three.");
      expect(back.value("e-time")).toBe("07:15");
      await back.escape();
      await back.press("Discard");
      await restart();
      expect((await editor(NEW)).value("e-name")).toBe("");
    });

  it("#7036: a change of version alone is still caught after a restart", async () => {
    const old = { ...ROUTINE, change: "first" };
    const open = (routine: Routine) =>
      editor(
        { mode: "edit", routine },
        stateOf(
          { routineGuards: true },
          { routines: { ...initialRoutinesState, status: "loaded", routines: [routine] } },
        ),
        async () => ({ status: "saved", routine }),
      );
    await (await open(old)).type("e-text", "Water only bed three.");
    await restart();
    const current = { ...old, change: "second" };
    const page = await open(current);
    expect(page.value("e-text")).toBe("Water only bed three.");
    expect(page.byId("editor-changed")).toHaveLength(1);
    expect(page.button("Save changes")).toBeUndefined();
    await page.press("Show the new version");
    await restart();
    const back = await open(current);
    await back.press("Use my version");
    expect(back.value("e-text")).toBe("Water only bed three.");
    await back.press("Save changes");
    expect(back.sent).toMatchObject([{ type: "updateRoutine", expected: { change: "second" } }]);
    await restart();
    expect((await open(current)).value("e-text")).toBe(ROUTINE.text);
  });

  const full = () => {
    throw new Error("QuotaExceededError");
  };
  it("#7036: a full store warns without losing the open form and the next change tries again", async () => {
    const page = await editor(NEW);
    const write = vi.spyOn(localStorage, "setItem").mockImplementationOnce(full);
    await page.type("e-name", "Early beds");
    write.mockRestore();
    expect(page.value("e-name")).toBe("Early beds");
    expect(page.byId("editor-unkept")).toHaveLength(1);
    await page.type("e-text", "Water only bed three.");
    expect(page.byId("editor-unkept")).toHaveLength(0);
    await restart();
    expect((await editor(NEW)).value("e-name")).toBe("Early beds");
  });

  it("#7036: a quit asks about a routine's words only while the disk doesn't have them", async () => {
    let lost: readonly string[] = [];
    const stop = followUnsent((_unsent, keys) => (lost = keys), undefined);
    const where = () => whereLost(lostWords(lost, stateOf()));
    const page = await editor(EDIT, stateOf(), () => new Promise(() => {}));
    await page.type("e-text", "Water bed three.");
    expect(lost).toEqual([]);
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(full);
    await page.type("e-text", "Water the beds and the pots.");
    expect(where()).toBe("They're in a routine for Pip.");
    write.mockRestore();
    // More than the disk copy may hold is refused before any write.
    await page.type("e-text", "x".repeat(1024 * 1024));
    expect(where()).toBe("They're in a routine for Pip.");
    await page.type("e-text", "Water the pots.");
    expect(lost).toEqual([]);
    await page.press("Save changes");
    expect(lost).toEqual([]);
    await leaveAll();
    expect(lost).toEqual([]);
    stop();
  });

  it("#6499 #7036: a message for a team's chat is there after a restart, and gone once discarded", async () => {
    await (await schedule()).type("e-text", WORDS);
    await restart();
    const back = await schedule();
    expect(back.value("e-text")).toBe(WORDS);
    await back.escape();
    await back.press("Discard");
    await restart();
    expect((await schedule()).value("e-text")).toBe("");
  });

  it("#7562: after a restart a draft stays reachable only in its own chat when its team changes", async () => {
    await (await schedule()).type("e-text", WORDS);
    await restart();
    const changed = inTeam({ leadBotId: "june", revision: 2 });
    const at = { key: "newest" };
    const page = await show(
      () =>
        createElement(TeamSchedule, {
          key: at.key,
          botId: "pip",
          taskId: at.key,
          onSaved: () => {},
        }),
      changed,
    );
    const open = "Schedule a message…";
    expect(page.button(open)).toBeUndefined();
    at.key = "here";
    await page.now(changed);
    await page.press(open);
    expect(page.value("e-text")).toBe(WORDS);
    expect(page.button(CREATE)!.props.disabled).toBe(true);
    expect(madeBy(page)).toEqual([]);
    await page.escape();
    await page.press("Discard");
    expect(page.button(open)).toBeUndefined();
  });

  it("#6499 #7036: a create for a team's chat still out as the app closes is never sent again after the restart", async () => {
    const page = await schedule({ from: { text: WORDS } });
    await page.press(CREATE);
    expect(madeBy(page)).toHaveLength(1);
    await restart();
    const back = await schedule({ from: { text: WORDS } });
    expect(back.text()).toContain("Clawtrate closed while this was being saved.");
    expect(back.button(CREATE)).toBeUndefined();
    expect(madeBy(back)).toEqual([]);
  });

  it("#6499 #7036: a quit doesn't ask about a message for a team's chat that the disk has", async () => {
    let lost: readonly string[] = [];
    const stop = followUnsent((_unsent, keys) => (lost = keys), undefined);
    const page = await schedule();
    await page.type("e-text", WORDS);
    expect(lost).toEqual([]);
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(full);
    await page.type("e-text", `${WORDS} And next week?`);
    expect(whereLost(lostWords(lost, stateOf()))).toBe("They're in a routine for Pip.");
    write.mockRestore();
    await page.type("e-text", `${WORDS} Or later?`);
    expect(lost).toEqual([]);
    stop();
  });

  it("#7792: words changed back to what the disk already has aren't asked about after a refused write", async () => {
    let lost: readonly string[] = [];
    const stop = followUnsent((_unsent, keys) => (lost = keys), undefined);
    const page = await editor(EDIT);
    await page.type("e-text", "Water bed three.");
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(full);
    await page.type("e-text", "Water bed four.");
    expect(lost).not.toEqual([]);
    await page.type("e-text", "Water bed three.");
    expect(lost).toEqual([]);
    write.mockRestore();
    await restart();
    expect((await editor(EDIT)).value("e-text")).toBe("Water bed three.");
    stop();
  });

  it("#7036: only a complete current list removes an unopened edit after a restart", async () => {
    await (await editor(EDIT)).type("e-text", "Water only bed three.");
    await restart();
    const list = { ...initialRoutinesState, status: "loaded" as const, listedOn: 2 };
    const remove = (hello: number, omitted: number) =>
      forgetRemovedSheets(stateOf({ hello }, { routines: { ...list, omitted } }));
    remove(1, 0);
    remove(2, 1);
    expect((await editor(EDIT)).value("e-text")).toBe("Water only bed three.");
    await restart();
    remove(2, 0);
    expect((await editor(EDIT)).value("e-text")).toBe(ROUTINE.text);
  });

  it("#7817: with 33 bots, an edit goes with its deleted bot by the engine's own list alone", async () => {
    await (await editor(EDIT)).type("e-text", "Water only bed three.");
    await leaveAll();
    const others = Array.from({ length: 33 }, (_, at) => bot(`bot-${at}`, `Bot ${at}`));
    const read = { gatewayId: "e1", target: 1, connectedAt: 1 };
    const list = { ...initialState.discovery, status: "ready" as const, botsRead: read };
    const look = async (bots: Bot[], discovery: Partial<typeof list> = {}, connection = {}) => {
      forgetRemovedSheets(stateOf(connection, { bots, discovery: { ...list, ...discovery } }));
      const text = (await editor(EDIT)).value("e-text");
      await leaveAll();
      return text;
    };
    // Listed last, it is there.
    expect(await look([...others, PIP])).toBe("Water only bed three.");
    expect(await look(others, { partial: true })).toBe("Water only bed three.");
    expect(await look([JUNE], { botsRead: { ...read, connectedAt: 0 } })).toBe(
      "Water only bed three.",
    );
    // A device that waits to be marked is shown none.
    expect(await look([], {}, { hello: 1, scopes: [] })).toBe("Water only bed three.");
    expect(await look(others)).toBe(ROUTINE.text);
  });

  for (const what of ["bot", "computer"])
    it(`#7036: removing the ${what} also removes a new routine left unopened since restart`, async () => {
      const allBots: EditorTarget = { mode: "new", botId: null, from: newDraft("pip", [], 0) };
      await (await editor(allBots)).type("e-name", "Early beds");
      await restart();
      if (what === "bot") forgetRemovedSheets(stateOf({}, { bots: [JUNE] }));
      else forgetSheets("e1");
      expect((await editor(allBots)).value("e-name")).toBe("");
    });

  for (const what of ["bot", "computer"])
    it(`#6499 #7036: removing the ${what} also removes a message for a team's chat left since a restart`, async () => {
      await (await schedule()).type("e-text", WORDS);
      await restart();
      if (what === "bot") forgetRemovedSheets(stateOf({}, { bots: [JUNE] }));
      else forgetSheets("e1");
      expect((await schedule()).value("e-text")).toBe("");
    });

  it("#7172: Save again keeps the first command and interval through an interrupted retry", async () => {
    const from = { ...newDraft("pip", [], Date.now()), when: "every" as const };
    const target = { mode: "new" as const, botId: "pip", from };
    const state = stateOf({ routineGuards: true });
    const page = await editor(target, state, async () => ({ status: "unknown", error: "Away" }));
    await page.type("e-name", "Beds");
    await page.type("e-text", "Water.");
    await page.press("Create routine");
    const first = page.sent.find((each) => each.type === "createRoutine")!;
    await leaveAll();
    const back = await editor(target, state, async ({ type }) =>
      type === "checkRoutineCreate"
        ? { status: "missing" }
        : { status: "not-sent", reason: "offline" },
    );
    await back.press("Check now");
    expect(back.sent.some((each) => each.type === "createRoutine")).toBe(false);
    await back.press("Save again");
    expect(back.sent.find((each) => each.type === "createRoutine")).toEqual(first);
    expect(first.input.schedule.anchorMs).toEqual(expect.any(Number));
    expect(back.button("Create routine")).toBeUndefined();
    expect(back.byId("editor-unknown")).toHaveLength(1);
  });

  it("#7036: a create is marked before sending and comes back only to copy or discard", async () => {
    let marked = false;
    const page = await editor(NEW, stateOf(), async () => {
      marked = [...storage.values()].some((value) => value.includes('"pending":true'));
      return { status: "unknown", error: "Offline" };
    });
    await page.type("e-name", "Beds");
    await page.type("e-text", "Water.");
    await page.press("Create routine");
    expect.soft(marked).toBe(true);
    await restart();
    const back = await editor(NEW);
    expect(back.value("e-text")).toBe("Water.");
    expect(back.text()).toContain("Your draft is still here.");
    expect(back.button("Check now") ?? back.button("Create routine")).toBeUndefined();
    await back.press("Discard");
    await restart();
    expect((await editor(NEW)).value("e-text")).toBe("");
  });

  it("#7172: after restarting, only this create’s receipt can confirm it and nothing is resent", async () => {
    const state = stateOf({ routineGuards: true });
    const page = await editor(NEW, state);
    await page.type("e-name", "Beds");
    await page.type("e-text", "Water.");
    await page.press("Create routine");
    const first = page.sent.find((each) => each.type === "createRoutine")!;
    await restart();
    const back = await editor(NEW, state, async () => null);
    expect(back.text()).toContain("Clawtrate closed while this was being saved.");
    expect(back.sent).toEqual([
      { type: "readRoutineCreate", commandId: first.key, stamp: first.stamp },
    ]);
    await restart();
    const confirmed = await editor(NEW, state, async ({ type }) =>
      type === "readRoutineCreate" ? "r9" : { ...ROUTINE, id: "r9" },
    );
    expect(confirmed.text()).toContain("This routine was created.");
    expect(confirmed.sent).toEqual([
      ...back.sent,
      { type: "readRoutine", id: "r9", stamp: first.stamp },
    ]);
    expect(confirmed.button("Save again") ?? confirmed.button("Create routine")).toBeUndefined();
  });

  it("#8662: Check again keeps a crashed draft and opens only its confirmed routine without a second create", async () => {
    const state = stateOf({ routineGuards: true });
    const page = await editor(NEW, state);
    await page.type("e-name", ROUTINE.name);
    await page.type("e-text", ROUTINE.text);
    await page.press("Create routine");
    const first = page.sent.find((each) => each.type === "createRoutine")!;
    await restart();
    let answer: Routine | undefined;
    const back = await editor(NEW, state, async ({ type }) =>
      type === "readRoutineCreate" ? (answer ? "r9" : null) : answer,
    );
    expect(back.value("e-text")).toBe(ROUTINE.text);
    expect(back.button("Open in Routines")).toBeUndefined();
    answer = { ...ROUTINE, id: "r9", botId: "june" };
    await back.press("Check again");
    expect(back.button("Open in Routines")).toBeUndefined();
    answer = { ...ROUTINE, id: "r9", name: "Renamed" };
    await back.press("Check again");
    expect(back.sent.map((command) => command.type)).toEqual([
      "readRoutineCreate",
      "readRoutineCreate",
      "readRoutine",
      "readRoutineCreate",
      "readRoutine",
    ]);
    for (const command of back.sent) {
      if (command.type === "readRoutineCreate") expect(command.commandId).toBe(first.key);
      if (command.type === "readRoutine") expect(command.id).toBe("r9");
    }
    await back.press("Open in Routines");
    expect(back.gone).toEqual({ closed: 0, details: 1, saved: 0 });
  });

  it("#8662: a receipt for a deleted routine leaves the words and no way to send or open it", async () => {
    const state = stateOf({ routineGuards: true });
    const page = await editor(NEW, state);
    await page.type("e-name", "Beds");
    await page.type("e-text", "Water.");
    await page.press("Create routine");
    await restart();
    const back = await editor(NEW, state, async ({ type }) =>
      type === "readRoutineCreate" ? "removed" : null,
    );
    expect(back.text()).toContain("no longer available");
    expect(back.value("e-text")).toBe("Water.");
    expect(back.sent.map((command) => command.type)).toEqual(["readRoutineCreate", "readRoutine"]);
    for (const label of ["Open in Routines", "Save again", "Create routine"])
      expect(back.button(label)).toBeUndefined();
  });

  it("#7036: an unwritable create marker leaves no draft to send again", async () => {
    const page = await editor(NEW);
    await page.type("e-name", "Beds");
    await page.type("e-text", "Water.");
    const write = vi.spyOn(localStorage, "setItem").mockImplementation(full);
    await page.press("Create routine");
    write.mockRestore();
    await restart();
    expect((await editor(NEW)).value("e-text")).toBe("");
  });

  it("#7036: an untouched window leaves another's draft and Discard survives a failed removal", async () => {
    const blank = await editor(NEW);
    await (await editor(NEW)).type("e-name", "Beds");
    await blank.press("Cancel");
    await restart();
    const back = await editor(NEW);
    expect(back.value("e-name")).toBe("Beds");
    await back.escape();
    const remove = vi.spyOn(localStorage, "removeItem").mockImplementation(full);
    await back.press("Discard");
    remove.mockRestore();
    await restart();
    expect((await editor(NEW)).value("e-name")).toBe("");
  });

  it("#7036: a draft started on a saved computer stays through its first welcome and a restart", async () => {
    const saved = { at: 1, tasks: [], url: null, engineId: "e1" };
    const page = await editor(
      NEW,
      stateOf({ ...AWAY, pairingId: "one", gatewayId: null, connectedAt: null, saved }),
    );
    await page.type("e-name", "Beds");
    await page.now(stateOf({ pairingId: "one" }));
    expect(page.value("e-name")).toBe("Beds");
    await restart();
    const back = await editor(NEW, stateOf({ pairingId: "one" }));
    expect(back.value("e-name")).toBe("Beds");
    await back.now(stateOf({ pairingId: "two" }));
    expect(back.gone.closed).toBe(1);
  });

  it("#7036: only the same pairing and the same source routine reopen a copy", async () => {
    const copy = (source: string, pairingId: string) =>
      editor({ mode: "new", botId: "pip", source: { routine: source } }, stateOf({ pairingId }));
    await (await copy("r1", "one")).type("e-name", "Beds");
    await restart();
    expect((await copy("r1", "two")).value("e-name")).toBe("");
    expect((await copy("r2", "one")).value("e-name")).toBe("");
    expect((await copy("r1", "one")).value("e-name")).toBe("Beds");
  });

  it("#7348: a form from a message outlives a restart for its own chat, and Discard ends it", async () => {
    const from = { ...newDraft("pip", [], 0), text: "Water the beds." };
    const make = (chat: string) =>
      editor({ mode: "new", botId: "pip", from, source: { chat } }, stateOf());
    await (await make("beds")).type("e-name", "Beds");
    await restart();
    expect((await make("garden")).value("e-name")).toBe("");
    const back = await make("beds");
    expect(back.value("e-name")).toBe("Beds");
    await back.escape();
    await back.press("Discard");
    await restart();
    expect((await make("beds")).value("e-name")).toBe("");
  });

  it("#5961: after a restart a form from a message still has the files the message carried", async () => {
    const from = { ...newDraft("pip", [], 0), text: "Read it.", files: [PLAN] };
    const target: EditorTarget = { mode: "new", botId: "pip", from, source: { chat: "beds" } };
    await (await editor(target)).type("e-name", "Beds");
    await restart();
    const back = await editor(target);
    expect(back.value("e-name")).toBe("Beds");
    expect(back.byId("files").map(textOf).join(" ")).toContain("Uses Beds.txt");
    expect(back.text()).not.toContain("Choose the files again");
  });

  it("#8413: restarting before the file lookup keeps a new routine's words without a missing file warning", async () => {
    const main = { botId: "pip", key: "main", isMain: true } as Task;
    const state = stateOf({ routineFiles: true }, { tasksByBot: { pip: [main] } });
    const page = await editor(NEW, state);
    await page.type("e-name", "Beds");
    await page.type("e-text", "Water the beds.");
    await restart();
    const back = await editor(NEW, state);
    expect(back.value("e-name")).toBe("Beds");
    expect(back.value("e-text")).toBe("Water the beds.");
    expect(back.text()).not.toContain("Choose the files again");
  });

  it.each([false, true])(
    "#8500: a restored routine warns about an interrupted file search (finished: %s)",
    async (finished) => {
      const main = { botId: "pip", key: "main", isMain: true } as Task;
      const state = stateOf({ routineFiles: true }, { tasksByBot: { pip: [main] } });
      const lookup = Promise.withResolvers<object>();
      const page = await editor(NEW, state, () => lookup.promise);
      await page.type("e-name", "Beds");
      await page.type("e-text", "Read Beds.txt");
      await vi.waitFor(() =>
        expect(page.sent).toMatchObject([{ type: "readRoutineFiles", text: "Read Beds.txt" }]),
      );
      if (finished) await act(async () => lookup.resolve({ uses: [], choose: [] }));
      expect(page.byId("editor-files-unchecked")).toHaveLength(0);
      await restart();
      vi.useFakeTimers();
      try {
        const back = await editor(NEW, state);
        await act(async () => void vi.advanceTimersByTime(400));
        expect(back.value("e-text")).toBe("Read Beds.txt");
        const warning =
          "Clawtrate couldn't look up files in the chat. If the instructions name any, check the list and add what's missing.";
        expect(back.byId("editor-files-unchecked").map(textOf)).toEqual(finished ? [] : [warning]);
        expect(back.text()).not.toContain("Choose the files again");
        expect(back.button("Remove Beds.txt")).toBeUndefined();
        expect(back.sent).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("#8500: a restored routine warns about files its words name when its own were still being read", async () => {
    const main = { botId: "pip", key: "main", isMain: true } as Task;
    const routine = { ...ROUTINE, fileIds: ["p1"] };
    const routines = { ...initialRoutinesState, status: "loaded" as const, routines: [routine] };
    const state = stateOf({ routineFiles: true }, { tasksByBot: { pip: [main] }, routines });
    const target: EditorTarget = { mode: "edit", routine };
    const page = await editor(target, state);
    await page.type("e-text", "Read Beds.txt");
    expect(page.sent.some(({ type }) => type === "readRoutineFiles")).toBe(false);
    await restart();
    const back = await editor(target, state);
    expect(back.value("e-text")).toBe("Read Beds.txt");
    expect(back.byId("editor-files-unchecked")).toHaveLength(1);
  });

  it("#7036: after a restart the form says when a file needs choosing again", async () => {
    const page = await withFiles();
    await page.type("e-text", "Read Beds.txt");
    await page.choose();
    await page.arrive();
    await restart();
    vi.useFakeTimers();
    const back = await withFiles(EDIT, "other");
    try {
      await vi.runOnlyPendingTimersAsync();
      expect(back.sent).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
    expect(back.button("Remove Beds.txt")).toBeUndefined();
    expect(back.text()).toContain("Choose the files again");
    await back.choose();
    await back.arrive();
    expect(back.text()).not.toContain("Choose the files again");
  });

  it("#5912: a file chosen for a routine counts as a change, is there when the sheet opens again, and none once it is taken out", async () => {
    const page = await withFiles();
    await page.choose();
    await page.arrive();
    await page.escape();
    expect(page.asks()).toBe(true);
    await page.press("Keep editing");
    expect(page.button("Remove Beds.txt")).toBeDefined();
    await leaveAll();
    const back = await withFiles();
    expect(back.button("Remove Beds.txt")).toBeDefined();
    await back.press("Remove Beds.txt");
    await back.escape();
    expect(back.asks()).toBe(false);
    expect(back.gone.closed).toBe(1);
  });

  it("#5912: a file still on its way is asked about, and one that arrives meanwhile is there after Keep editing, to save", async () => {
    const page = await withFiles();
    await page.choose();
    expect(page.button("Save changes")!.props.disabled).toBe(true);
    await page.escape();
    expect(page.asks()).toBe(true);
    await page.arrive();
    expect(page.asks()).toBe(true);
    await page.press("Keep editing");
    expect(page.button("Remove Beds.txt")).toBeDefined();
    expect(page.button("Save changes")!.props.disabled).toBe(false);
  });

  for (const [what, change] of [
    ["a new routine", true],
    ["one filled in and left as it was", false],
  ] as const)
    it(`#5912: a create still out as something else closes the sheet comes back in doubt, and isn't made twice: ${what}`, async () => {
      const filled = { ...newDraft("pip", [], Date.now(), true), name: "Beds", text: "Water." };
      const from: EditorTarget = change ? NEW : { mode: "new", botId: "pip", from: filled };
      const made = { ...ROUTINE, id: "r9" };
      const page = await editor(from);
      if (change) await page.type("e-name", "Beds");
      if (change) await page.type("e-text", "Water.");
      await page.press("Create routine");
      const creates = (shown: Shown) => shown.sent.filter(({ type }) => type === "createRoutine");
      expect(creates(page)).toHaveLength(1);
      await leaveAll();
      const back = await editor(from, stateOf(), ({ type }) =>
        type === "checkRoutineCreate"
          ? Promise.resolve({ status: "matches", routine: made })
          : new Promise(() => {}),
      );
      expect(back.value("e-text")).toBe("Water.");
      expect(back.byId("editor-unknown")).toHaveLength(1);
      expect(back.text()).toContain("Not confirmed. No answer before this closed.");
      expect(back.button("Create routine")).toBeUndefined();
      await back.press("Check now");
      expect(back.gone.saved).toBe(1);
      expect(creates(back)).toEqual([]);
      await leaveAll();
      expect((await editor(from)).byId("editor-unknown")).toHaveLength(0);
    });
});

/** Two chats of the same team with the same name: a routine belongs to the one it was made in. */
const teamChat = (key: string, botIds = ["pip", "june"]) =>
  ({
    ...{ key, botId: "pip", title: "Weekend plans" },
    teamChat: { teamId: "homes", route: "lead", botIds, atWork: false },
  }) as Task;
const inTeam = (
  team: Partial<BotTeam> = {},
  connection: Partial<ClawtrateState["connection"]> = {},
  chats = [teamChat("newest"), teamChat("here")],
) =>
  stateOf(
    { teamRoutines: true, ...connection },
    { botTeams: [{ ...TEAM, ...team }, TRIPS], tasksByBot: { pip: chats } },
  );
const WORDS = "What is worth a tour this week?";
const guardOf = (revision: number) => String(revision).repeat(64);
const HOMES = { id: "f2", name: "Homes.txt", type: "text/plain", size: 4, by: "person", at: 1 };

/** The form in the chat `key`, on an engine that answers each create as `create` does. */
const schedule = (
  { state = inTeam(), from = {} }: { state?: ClawtrateState; from?: Partial<Draft> } = {},
  create: () => Promise<unknown> = () => new Promise(() => {}),
  receipt: () => string | null = () => null,
  deleted = false,
) => {
  const draft = { ...newDraft("pip", [], Date.now(), true), name: "Homes", target: "other" };
  const team = teamPlaceOf(inTeam(), "pip", "here")!;
  const target = { mode: "new", botId: "pip", team, from: { ...draft, ...from } } as EditorTarget;
  return editor(target, state, async (command) => {
    if (command.type === "readTeamRoutine") return { guard: guardOf(command.teamRevision) };
    if (command.type === "createTeamRoutine") return create();
    // A file of that name is in the lead's own chat.
    if (command.type === "readRoutineFiles") return { uses: [HOMES], choose: [] };
    if (command.type === "readRoutineCreate") return receipt();
    if (command.type === "readRoutine") return deleted ? null : { ...ROUTINE, id: command.id };
    return new Promise(() => {});
  });
};
/** What was sent to be made, each as the host takes it. */
const madeBy = (page: Shown) =>
  page.sent.flatMap((command) => {
    if (command.type === "createRoutine") throw new Error("An ordinary routine was made.");
    return command.type === "createTeamRoutine" ? [parseBridgeCommand(command)] : [];
  });
const CREATE = "Create routine";

describe("a message scheduled in a bot team's chat", () => {
  it("#6499: after a lost answer, Save again sends exactly what went out the first time, also once the team changed", async () => {
    const lost = () => Promise.reject(new Error("The connection was lost."));
    const page = await schedule({ from: { when: "every", text: WORDS } }, lost);
    await page.press(CREATE);
    expect(page.text()).toContain("Not confirmed.");
    // A new name and a new goal: another revision, whose guard is another one.
    await page.now(inTeam({ name: "Flats", goal: "Sell two flats", revision: 2 }));
    await page.press("Check now");
    expect(page.text()).toContain("Saving again won’t make a second routine.");
    await page.press("Save again");
    const [first, again] = madeBy(page);
    expect(first).toMatchObject({ teamRevision: 1, guard: guardOf(1) });
    expect(again).toEqual({ ...first, again: true });
    // Left and opened again, it is still the same one.
    await leaveAll();
    const back = await schedule({ state: inTeam({ revision: 2 }) }, lost);
    await back.press("Check now");
    await back.press("Save again");
    expect(madeBy(back)).toEqual([{ ...first, again: true }]);
  });

  it("#6499: sent again and refused, a routine the first try made is found by its receipt and never made twice", async () => {
    let tries = 0;
    let receipt: string | null = null;
    const page = await schedule(
      { from: { text: WORDS } },
      () =>
        ++tries === 1
          ? Promise.reject(new Error("The connection was lost."))
          : ((receipt = "r9"), Promise.resolve({ status: "refused", error: "The team changed." })),
      () => receipt,
    );
    await page.press(CREATE);
    await page.press("Check now");
    expect(page.gone.saved).toBe(0);
    await page.press("Save again");
    expect(page.gone.saved).toBe(1);
    expect(tries).toBe(2);
  });

  for (const [way, take] of [ESCAPE, CLOSE, CANCEL])
    it(`#6499: ${way} asks before a message for the team's chat goes`, async () => {
      const page = await schedule();
      await page.type("e-text", WORDS);
      await take(page);
      expect(page.asks()).toBe(true);
      await page.press("Keep editing");
      expect(page.value("e-text")).toBe(WORDS);
      expect(page.gone.closed).toBe(0);
    });

  it("#7561: the reminder above Create points to this chat without repeating the team", async () => {
    const page = await schedule();
    expect(textOf(page.byId("routine-team-chat")[0]!)).toContain("Homes: Pip leads, with June.");
    const summary = textOf(page.byId("routine-summary")[0]!);
    expect(summary).toContain("The next answer will be in this team chat.");
    expect(summary).not.toContain("Weekend plans");
    expect(summary).not.toContain("June");
  });

  it("#6499: the form names this chat, its team, who leads and who else is in it, and sends nothing until Create", async () => {
    const page = await schedule();
    expect(page.text()).toContain("In this chat: “Weekend plans”");
    expect(page.text()).toContain("Homes: Pip leads, with June.");
    expect(page.text()).toContain("This team chat");
    expect(page.button("Bot")).toBeUndefined();
    await page.type("e-text", WORDS);
    expect(page.sent.map(({ type }) => type)).toEqual(["readTeamRoutine"]);
    await page.press(CREATE);
    expect(madeBy(page)).toMatchObject([
      {
        ...{ taskId: "here", teamId: "homes", teamRevision: 1, guard: guardOf(1) },
        input: { botId: "pip", text: WORDS, target: "other", delivery: "none" },
      },
    ]);
  });

  it("#7989: scheduling shows this team chat's own model and leaves the lead's model alone", async () => {
    const newest = { ...teamChat("newest"), modelOverride: "codex/stone" };
    const here = { ...teamChat("here"), modelOverride: "codex/clay" };
    const state = inTeam({}, {}, [newest, here]);
    const accounts = {
      ...state.accounts,
      bindings: [
        { botId: "pip", provider: "codex", model: "loam", account: null, effort: null },
      ] as ClawtrateState["accounts"]["bindings"],
    };
    const page = await schedule({ state: { ...state, accounts } });
    expect(page.text()).toContain("clay");
    expect(page.text()).toContain("The task it runs in has a model of its own.");
    expect(page.button("Change model")).toBeUndefined();
    await page.now({ ...inTeam({}, {}, [newest, teamChat("here")]), accounts });
    expect(page.text()).toContain("loam");
    expect(page.button("Change model")).toBeDefined();
  });

  it("#6499: a file the message names isn't looked for, offered or sent, also when the lead's own chat has one", async () => {
    const main = { botId: "pip", key: "main", title: "Pip", isMain: true } as Task;
    const state = inTeam({}, { routineFiles: true }, [main, teamChat("here")]);
    const page = await schedule({ state, from: { text: "Read Homes.txt and say what is new." } });
    expect(page.byId("routine-file")).toHaveLength(0);
    // The press waits for no look at another chat's files.
    await page.press(CREATE);
    const [made, ...more] = madeBy(page);
    expect(more).toEqual([]);
    expect(made).toMatchObject({ taskId: "here", input: { text: expect.any(String) } });
    expect((made as { input: object }).input).not.toHaveProperty("files");
    expect(page.sent.filter(({ type }) => type === "readRoutineFiles")).toEqual([]);
  });

  for (const [kind, from] of [
    ["at", { when: "once" }],
    ["every", { when: "every" }],
    ["cron", { when: "daily" }],
    ["cron", { cron: "0 8 1 * *" }],
  ] as [string, Partial<Draft>][])
    it(`#6499: the team's chat takes the form's own times: ${from.cron ?? from.when}`, async () => {
      const page = await schedule({ from: { ...from, text: WORDS } });
      await page.press(CREATE);
      expect(madeBy(page)).toMatchObject([{ input: { schedule: { kind } } }]);
    });

  it("#6499: a team changed during the review says what changed, and is used only once the person says so", async () => {
    const page = await schedule({ from: { text: WORDS } });
    await page.now(inTeam({ goal: "Sell two homes", revision: 2 }));
    expect(textOf(page.byId("editor-team")[0]!)).toContain("What the team is for changed.");
    expect(page.button(CREATE)!.props.disabled).toBe(true);
    await page.press("Use the team as it is now");
    expect(page.byId("editor-team")).toHaveLength(0);
    await page.press(CREATE);
    expect(madeBy(page)).toMatchObject([{ teamRevision: 2, guard: guardOf(2) }]);
  });

  it("#6499: a chat its team has left can't take the message: the words stay and no other chat gets it", async () => {
    const page = await schedule({ from: { text: WORDS } });
    await page.now(inTeam({ leadBotId: "june", revision: 2 }));
    expect(textOf(page.byId("editor-team")[0]!)).toContain("June leads the team now.");
    expect(page.button("Use the team as it is now")).toBeUndefined();
    expect(page.button(CREATE)!.props.disabled).toBe(true);
    expect(page.value("e-text")).toBe(WORDS);
    expect(madeBy(page)).toEqual([]);
  });

  const NOT_OFFERED: [string, ClawtrateState][] = [
    ["an engine that can't", inTeam({}, { teamRoutines: false })],
    ["a person who can't manage", inTeam({}, { canManage: false })],
    ["its computer away", inTeam({}, AWAY)],
    ["another person's chat", inTeam({}, {}, [{ ...teamChat("here"), cantWrite: true } as Task])],
    ["a chat from before a bot joined", inTeam({}, {}, [teamChat("here", ["pip"])])],
    ["a chat with a bot that left", inTeam({}, {}, [teamChat("here", ["pip", "june", "otto"])])],
    ["a team that is gone", stateOf({ teamRoutines: true }, { botTeams: [] })],
  ];
  /** The button of the chat `at` names, which another press can change, as its heading draws it. */
  const button = (
    state: ClawtrateState,
    at = { key: "here" },
    answer?: (command: BridgeCommand) => Promise<unknown>,
  ) =>
    show(
      () =>
        createElement(TeamSchedule, {
          ...{ key: at.key, botId: "pip", taskId: at.key, onSaved: () => {} },
        }),
      state,
      answer,
    );
  const OPEN = "Schedule a message…";
  it("#6499: Schedule a message is offered in a team's chat this person can schedule in, and in no other", async () => {
    await (await button(inTeam())).press(OPEN);
    await leaveAll();
    const offered: string[] = [];
    for (const [when, state] of NOT_OFFERED)
      if ((await button(state)).button(OPEN)) offered.push(when);
    expect(offered).toEqual([]);
  });

  it("#8077: a switch after the receipt keeps a team routine unconfirmed until checked on the original computer", async () => {
    let switched = false;
    let first = true;
    const page = await button(inTeam(), undefined, async (command) => {
      if (command.type === "readTeamRoutine") return { guard: guardOf(command.teamRevision) };
      if (command.type === "createTeamRoutine") throw new Error("The reply was lost.");
      if (command.type === "readRoutineCreate") {
        switched = first;
        first = false;
        return "r9";
      }
      if (command.type === "readRoutine") {
        // The host changed computers after answering the receipt, before the next call.
        if (switched && command.stamp?.gatewayId === "e1") throw new Error("Computer changed.");
        return switched ? null : { ...ROUTINE, id: command.id };
      }
      return new Promise(() => {});
    });
    await page.press(OPEN);
    await page.type("e-text", WORDS);
    await page.press(CREATE);
    await page.press("Check now");
    expect(page.text()).toContain("Not confirmed.");
    expect(page.value("e-text")).toBe(WORDS);
    await page.press("Check again");
    expect(page.byId("routine-editor")).toHaveLength(0);
    expect(madeBy(page)).toHaveLength(1);
  });

  it("#6499: another chat coming on screen keeps the words for the chat they were written in, not for one with the same name", async () => {
    const at = { key: "here" };
    const page = await button(inTeam(), at);
    await page.press(OPEN);
    await page.type("e-text", WORDS);
    at.key = "newest";
    await page.now(inTeam());
    expect(page.byId("routine-editor")).toHaveLength(0);
    await page.press(OPEN);
    expect(page.value("e-text")).toBe("");
    at.key = "here";
    await page.now(inTeam());
    await page.press(OPEN);
    expect(page.value("e-text")).toBe(WORDS);
  });

  for (const [way, take] of [ESCAPE, CLOSE, CANCEL])
    for (const arrives of [true, false])
      it(`#6499: ${way} after a lost answer keeps the create that ${arrives ? "was accepted" : "never arrived"}, so opened again there is one routine`, async () => {
        // As the engine does: a routine for each id it accepted, found by that id's receipt.
        const made = new Map<string, string>();
        let tries = 0;
        const page = await button(inTeam(), undefined, async (command) => {
          if (command.type === "readTeamRoutine") return { guard: guardOf(command.teamRevision) };
          if (command.type === "readRoutineCreate") return made.get(command.commandId) ?? null;
          if (command.type === "readRoutine") return { ...ROUTINE, id: command.id };
          if (command.type !== "createTeamRoutine") return new Promise(() => {});
          const { commandId } = command;
          if (++tries > 1 || arrives)
            made.set(commandId, made.get(commandId) ?? `made-${made.size + 1}`);
          if (tries === 1) throw new Error("The connection was lost.");
          return { status: "saved", routine: { ...ROUTINE, id: made.get(commandId)! } };
        });
        await page.press(OPEN);
        await page.type("e-text", WORDS);
        await page.press(CREATE);
        expect(page.text()).toContain("Not confirmed.");
        await take(page);
        // Nothing says that what was sent hasn't been saved.
        expect(page.asks()).toBe(false);
        expect(page.byId("routine-editor")).toHaveLength(0);
        await page.press(OPEN);
        expect(page.text()).toContain("Not confirmed.");
        expect(page.value("e-text")).toBe(WORDS);
        expect(page.button(CREATE)).toBeUndefined();
        await page.press("Check now");
        if (!arrives) await page.press("Save again");
        expect(page.byId("routine-editor")).toHaveLength(0);
        expect(made.size).toBe(1);
        expect(
          new Set(madeBy(page).map((each) => (each as { commandId: string }).commandId)).size,
        ).toBe(1);
        // Settled: the next one starts empty.
        await page.press(OPEN);
        expect(page.value("e-text")).toBe("");
      });

  // As the engine says it of each chat: one of a team that is gone is an ordinary task again.
  const plain = { key: "here", botId: "pip", title: "Weekend plans" } as Task;
  for (const [what, changed, says] of [
    [
      "its team was removed",
      stateOf({ teamRoutines: true }, { botTeams: [TRIPS], tasksByBot: { pip: [plain] } }),
      "Its team was removed.",
    ],
    ["another bot leads", inTeam({ leadBotId: "june", revision: 2 }), "June leads the team now."],
    [
      "a bot left",
      inTeam({ members: [TEAM.members[0]!], revision: 2 }),
      "June isn't in the team now.",
    ],
  ] as const)
    it(`#6499: the form stays when ${what}, and its words are reached again after leaving the chat`, async () => {
      const page = await button(inTeam());
      await page.press(OPEN);
      await page.type("e-text", WORDS);
      await page.now(changed);
      expect(textOf(page.byId("editor-team")[0]!)).toContain(says);
      expect(page.value("e-text")).toBe(WORDS);
      await leaveAll();
      const back = await button(changed);
      await back.press(OPEN);
      expect(back.value("e-text")).toBe(WORDS);
      expect(back.button(CREATE)!.props.disabled).toBe(true);
      await back.escape();
      await back.press("Discard");
      // Nothing is left here, and this chat can't take another.
      expect(back.button(OPEN)).toBeUndefined();
    });

  for (const how of ["Check now", "Save again"])
    it(`#6499: a routine made and deleted since is said plainly after ${how}, and the form is free again`, async () => {
      let receipt: string | null = how === "Check now" ? "r9" : null;
      const lost = async () => ({ status: "unknown", error: "The connection was lost." });
      const page = await schedule({ from: { text: WORDS } }, lost, () => receipt, true);
      await page.press(CREATE);
      await page.press("Check now");
      if (how === "Save again") {
        receipt = "r9";
        await page.press(how);
      }
      expect(page.text()).toContain("The routine was made, and has been deleted since.");
      expect(page.text()).not.toContain("may or may not");
      expect(page.gone.saved).toBe(0);
      expect(page.value("e-text")).toBe(WORDS);
      expect(page.button(CREATE)!.props.disabled).toBe(false);
      await page.press(CREATE);
      const [first, ...later] = madeBy(page);
      const next = later.at(-1) as { commandId: string; again?: true };
      expect(next.commandId).not.toBe((first as typeof next).commandId);
      expect(next.again).toBeUndefined();
    });
});

const NAME = "e.g. Real estate";
const settings = (state = stateOf(), answer?: (command: BridgeCommand) => Promise<unknown>) =>
  show(
    () => createElement(BotTeamsSection, { announce: () => {}, onOpenTask: null }),
    state,
    answer,
  );
const LINE = {
  ...{ kind: "bot-team-proposed", botId: "pip", proposalId: "p1", teamId: null, revision: null },
  ...{ receipt: null },
  team: {
    ...{ name: "Garden", goal: null, example: null, leadBotId: "pip" },
    members: [
      { botId: "pip", name: "Pip", role: "Decides" },
      { botId: "june", name: "June", role: "Digs" },
    ],
  },
} as unknown as Extract<EngineLine, { kind: "bot-team-proposed" }>;
const chat = (line = LINE) =>
  show((state) =>
    createElement(CardEnvContext.Provider, {
      value: {
        ...{ connection: state.connection, connected: true, bots: state.bots },
        ...{ transcript: { items: [{ engineLine: line }] }, invoke: () => new Promise(() => {}) },
      } as never,
      children: createElement(TeamProposal, { line, bot: "Pip", messageId: "m1" }),
    }),
  );

describe("a bot team's sheet", () => {
  it("#8428: a new team is announced when listed and unavailable only after it goes away", async () => {
    const team = { ...TEAM, id: "new", name: "Orchard" };
    const page = await settings(stateOf(), async () => ({ teamId: team.id }));
    const status = () => page.all(({ props }) => props.role === "status").map(textOf);
    await page.press("New team");
    await page.type(NAME, team.name);
    await page.press("Select all");
    await page.submit();
    await page.submit();
    expect(status()).toEqual([]);
    await page.now(stateOf({}, { botTeams: [TEAM, team] }));
    expect(status()).toEqual(["Created Orchard"]);
    await page.now(stateOf());
    expect(status().join(" ")).toContain("That team is unavailable.");
  });

  it("#8428: a team gone before its first listing leaves a way back while waiting and after the read", async () => {
    const before = stateOf();
    const page = await settings(before, async () => ({ teamId: "new" }));
    await page.press("New team");
    await page.type(NAME, "Orchard");
    await page.press("Select all");
    await page.submit();
    await page.submit();
    await page.now({ ...before });
    expect(page.all(({ type }) => type === "h4").map(textOf)).toContain("Waiting for the team…");
    expect(page.button("Show other teams")).toBeDefined();
    await page.now(stateOf());
    expect(page.all(({ props }) => props.role === "status").map(textOf)).toEqual([
      "That team is unavailable.Show other teams",
    ]);
    await page.press("Show other teams");
    expect(page.byId("team-roles")).toHaveLength(1);
  });

  it("#8112: ready teams return only when both name and goal are empty and undo the suggested picks", async () => {
    const page = await settings();
    const goal = "What should the team deliver?";
    const choice = () => page.button("Research and write");
    await page.press("New team");
    expect(choice()).toBeDefined();
    await page.type(NAME, " ");
    expect(choice()).toBeUndefined();
    await page.type(NAME, "");
    await page.type(goal, "My goal");
    expect(choice()).toBeUndefined();
    await page.type(goal, "");
    await page.press("Research and write");
    expect(choice()).toBeUndefined();
    await page.type(goal, "");
    expect(choice()).toBeUndefined();
    await page.type(NAME, "");
    expect(choice()).toBeDefined();
    expect(
      page.all(({ props }) => props.type === "checkbox" && props.checked === true),
    ).toHaveLength(0);
    await page.escape();
    expect(page.asks()).toBe(false);
    expect(page.sent).toEqual([]);
  });

  it("#8112: clearing a ready team after reopening keeps my example and edited roles", async () => {
    const goal = "What should the team deliver?";
    const example = (page: Shown) =>
      page.all(({ type, props }) => type === "textarea" && props.placeholder === undefined)[0]!;
    const page = await settings();
    await page.press("New team");
    await page.call(example(page), "onChange", { target: { value: "Check the ferries." } });
    await page.press("Research and write");
    await page.submit();
    await page.type("Give June a job", "Check the return trip.");
    await leaveAll();

    const back = await settings();
    await back.press("New team");
    expect(back.value("Give Pip a job")).toContain("draft");
    await back.press("Back");
    await back.type(NAME, "");
    expect(back.button("Plan a trip")).toBeUndefined();
    await back.type(goal, "");
    await back.press("Plan a trip");
    expect(example(back).props.value).toBe("Check the ferries.");
    await back.submit();
    expect(back.value("Give Pip a job")).toContain("itinerary");
    expect(back.value("Give June a job")).toBe("Check the return trip.");
    expect([...page.sent, ...back.sent]).toEqual([]);
  });

  it("#8112: a ready team keeps a chosen lead and skips helpers that cannot hear from it", async () => {
    const moss = bot("moss", "Moss");
    const page = await settings(stateOf({}, { bots: [{ ...PIP, closedTo: "all" }, JUNE, moss] }));
    await page.press("New team");
    await page.call(page.all(({ props }) => props["aria-label"] === "June")[0], "onChange");
    await page.press("Plan a trip");
    await page.submit();
    expect(page.value("Give June a job")).toContain("itinerary");
    expect(page.value("Give Moss a job")).toContain("travel times");
    expect(page.value("Give Pip a job")).toBeUndefined();
  });

  const sheets = [
    ["New team", settings, "New team", ""],
    ["Edit team", settings, "Edit team", "Homes"],
    ["Review team", chat, "Review", "Garden"],
  ] as const;
  for (const [name, page, opener, was] of sheets)
    for (const [way, take] of [ESCAPE, CLOSE, ...(name === "Review team" ? [] : [CANCEL])]) {
      it(`#5912: ${way} on ${name} asks before changed words go`, async () => {
        const shown = await page();
        await shown.press(opener);
        await shown.type(NAME, "Orchard");
        await take(shown);
        expect(shown.asks()).toBe(true);
        expect(shown.text()).toContain("Your changes to this bot team haven't been saved.");
        await shown.press("Keep editing");
        expect(shown.asks()).toBe(false);
        expect(shown.value(NAME)).toBe("Orchard");
        await take(shown);
        await shown.press("Discard");
        expect(shown.byId("bot-team-sheet")).toHaveLength(0);
        await shown.press(opener);
        expect(shown.value(NAME)).toBe(was);
      });

      it(`#5912: ${way} closes ${name} with nothing changed at once`, async () => {
        const shown = await page();
        await shown.press(opener);
        await take(shown);
        expect(shown.asks()).toBe(false);
        expect(shown.byId("bot-team-sheet")).toHaveLength(0);
      });
    }

  for (const [name, page, opener, was] of sheets)
    it(`#5912: ${name} closed by something else opens again as it was left`, async () => {
      const shown = await page();
      await shown.press(opener);
      await shown.type(NAME, "Orchard");
      await leaveAll();
      const back = await page();
      await back.press(opener);
      expect(back.value(NAME)).toBe("Orchard");
      await back.type(NAME, was);
      await back.escape();
      expect(back.asks()).toBe(false);
    });

  it("#8019: a removed bot and a new one with its name have distinct choices and roles", async () => {
    const team = {
      ...TEAM,
      members: [TEAM.members[0]!, { botId: "old", role: "Dig", removed: "June" }],
    };
    const page = await settings(stateOf({}, { botTeams: [team] }));
    await page.press("Edit team");
    const boxes = page.all(({ props }) => props.type === "checkbox");
    expect(boxes.map(({ props }) => props["aria-label"])).toEqual([
      "Pip",
      "June",
      "June was removed.",
    ]);
    await page.call(boxes[1], "onChange");
    await page.submit();
    const roles = page.all(
      ({ type, props }) => type === "label" && props.className === "b-field sp-team-role",
    );
    expect(roles.map(textOf)).toEqual(["Pip", "June was removed.", "June"]);
    const live = roles[2]!.findAll(({ type }) => type === "textarea")[0];
    await page.call(live, "onChange", { target: { value: "Plant" } });
    await page.submit();
    expect(page.sent.find(({ type }) => type === "updateBotTeam")).toMatchObject({
      team: {
        members: [
          { botId: "pip" },
          { botId: "old", role: "Dig" },
          { botId: "june", role: "Plant" },
        ],
      },
    });
  });

  it.each(["draws Settings afresh, as ⌘, does", "closes Settings, as a notification does"])(
    "#5912: a new team at Set roles is there whole after something %s, and is made as it was entered",
    async (what) => {
      let opened = 1;
      const section = () =>
        createElement(BotTeamsSection, { key: opened, announce: () => {}, onOpenTask: null });
      let page = await show(section);
      const example = () =>
        page.all(({ type, props }) => type === "textarea" && props.placeholder === undefined)[0];
      const open = () =>
        page.all(({ type, props }) => type === "input" && props.value === "open")[0];
      await page.press("New team");
      await page.type(NAME, "Orchard");
      await page.type("What should the team deliver?", "Pick the pears");
      await page.call(example(), "onChange", { target: { value: "Which row is ripe?" } });
      await page.press("Select all");
      await page.submit();
      await page.type("Give June a job", "Climbs");
      await page.call(open(), "onChange");
      if (what.startsWith("draws")) {
        opened += 1;
        await page.now(stateOf());
      } else {
        await leaveAll();
        page = await show(section);
      }
      expect(page.byId("bot-team-sheet")).toHaveLength(0);
      await page.press("New team");
      // On the step it was left on, and the one before.
      expect(page.value("Give June a job")).toBe("Climbs");
      expect(open()!.props.checked).toBe(true);
      await page.press("Back");
      expect(page.value(NAME)).toBe("Orchard");
      expect(example()!.props.value).toBe("Which row is ripe?");
      await page.submit();
      await page.submit();
      expect(page.sent.filter(({ type }) => type === "createBotTeam")).toMatchObject([
        {
          team: {
            ...{ name: "Orchard", goal: "Pick the pears", example: "Which row is ripe?" },
            ...{ leadBotId: "pip", route: "open" },
            members: [
              { botId: "pip", role: "" },
              { botId: "june", role: "Climbs" },
            ],
          },
        },
      ]);
    },
  );

  it("#5912: what was left of one team is in no other team's sheet, nor on another engine", async () => {
    const shown = await settings();
    await shown.press("Edit team");
    await shown.type(NAME, "Orchard");
    await leaveAll();
    const other = await settings(stateOf({}, { botTeams: [TRIPS, TEAM] }));
    await other.press("Edit team");
    expect(other.value(NAME)).toBe("Trips");
    await other.escape();
    await other.press("New team");
    expect(other.value(NAME)).toBe("");
    await leaveAll();
    const engine = await settings(stateOf({ gatewayId: "e2" }));
    await engine.press("Edit team");
    expect(engine.value(NAME)).toBe("Homes");
    await leaveAll();
    const card = await chat({ ...LINE, proposalId: "p2" });
    await card.press("Review");
    expect(card.value(NAME)).toBe("Garden");
  });

  it("#5912: kept changes to a team changed since are saved over the version that was seen, which the engine can refuse", async () => {
    const shown = await settings();
    await shown.press("Edit team");
    await shown.type(NAME, "Orchard");
    await leaveAll();
    const now = { ...TEAM, goal: "Sell two homes", revision: 2 };
    const back = await settings(stateOf({}, { botTeams: [now, TRIPS] }), ({ type }) =>
      type === "updateBotTeam" ? Promise.reject(new Error("It changed.")) : new Promise(() => {}),
    );
    await back.press("Edit team");
    await back.submit();
    await back.submit();
    expect(back.sent.filter(({ type }) => type === "updateBotTeam")).toMatchObject([
      { revision: 1, team: { name: "Orchard" } },
    ]);
    expect(back.text()).toContain("It changed.");
    expect(back.text()).toContain("Shared goal: Sell two homes");
  });
});

const GOAL = "Find prospects, check the fit and draft introductions. Don't send anything.";
/** Bot teams with its Describe a team, and the chats it opened: Settings closes with the first. */
const teamsPage = async (
  state = stateOf(),
  answer?: (command: BridgeCommand) => Promise<unknown>,
  stays = false,
) => {
  const opened: string[] = [];
  const Settings = () => {
    const [shown, setShown] = useState(true);
    const go = useCallback((to: string) => {
      opened.push(to);
      setShown(stays);
    }, []);
    const goTask = useCallback((_id: string, key: string) => go(key), [go]);
    return shown
      ? createElement(BotTeamsSection, { announce: () => {}, onOpenBot: go, onOpenTask: goTask })
      : null;
  };
  const page = await show(() => createElement(Settings), state, answer);
  const sheet = () => page.byId("describe-team-sheet");
  return { ...page, opened, sheet, open: () => page.press("Describe a team") };
};

describe("Describe a team", () => {
  it("#7982: examples can replace each other but never a description you edited", async () => {
    const page = await teamsPage();
    await page.open();
    await page.press("Real estate");
    expect(page.button("Release check")!.props.disabled).toBe(false);
    await page.press("Release check");
    expect(page.value(GOAL)).toMatch(/^Check what still needs testing/);
    const mine = "Check the release and include the fixes from Tuesday.";
    await page.type(GOAL, mine);
    for (const example of ["Sales outreach", "Release check", "Real estate"])
      expect(page.button(example)!.props.disabled).toBe(true);
    await leaveAll();
    const back = await teamsPage();
    await back.open();
    expect(back.value(GOAL)).toBe(mine);
    expect(back.button("Real estate")!.props.disabled).toBe(true);
    await back.type(GOAL, "");
    expect(back.button("Real estate")!.props.disabled).toBe(false);
    await back.press("Real estate");
    expect(back.value(GOAL)).toMatch(/^Find listings/);
  });

  for (const [way, take] of [ESCAPE, CLOSE, CANCEL]) {
    it(`#5912: ${way} on Describe a team asks before a description goes`, async () => {
      const page = await teamsPage();
      await page.open();
      await page.type(GOAL, "Find a flat");
      await take(page);
      expect(page.asks()).toBe(true);
      expect(page.text()).toContain("Your description isn't in a chat yet.");
      await page.press("Keep editing");
      expect(page.asks()).toBe(false);
      expect(page.value(GOAL)).toBe("Find a flat");
      await take(page);
      await page.press("Discard");
      expect(page.sheet()).toHaveLength(0);
      await page.open();
      expect(page.value(GOAL)).toBe("");
    });

    it(`#5912: ${way} closes Describe a team at once with nothing written, or an example left as it is`, async () => {
      const page = await teamsPage();
      for (const example of [null, "Real estate"]) {
        await page.open();
        if (example) await page.press(example);
        await take(page);
        expect(page.asks()).toBe(false);
        expect(page.sheet()).toHaveLength(0);
      }
    });
  }

  it("#5912: a description is there again after its computer went away, on that engine only", async () => {
    const page = await teamsPage();
    await page.open();
    await page.type(GOAL, "Find a flat");
    await page.now(stateOf(AWAY));
    expect(page.sheet()).toHaveLength(0);
    await leaveAll();
    const other = await teamsPage(stateOf({ gatewayId: "e2" }));
    await other.open();
    expect(other.value(GOAL)).toBe("");
    await leaveAll();
    const back = await teamsPage();
    await back.open();
    expect(back.value(GOAL)).toBe("Find a flat");
  });

  it("#7754: Describe a team speaks of Google only where an account is connected", async () => {
    const said = "Nothing is sent until you send it.";
    const google = "After a bot reads Google in a chat, ask for a team in a new chat.";
    const account = (state: GoogleAccount["state"]) => ({ id: "a1", state }) as GoogleAccount;
    for (const [accounts, speaks] of [
      [undefined, false],
      [[], false],
      [[account("needs-reconnect")], false],
      [[account("connected")], true],
    ] as const) {
      const connections = accounts && { reviewed: 1, accounts: [...accounts] };
      const page = await teamsPage(stateOf({}, connections && { connections }));
      await page.open();
      expect(page.text()).toContain(said);
      expect(page.text().includes(google)).toBe(speaks);
      await leaveAll();
    }
  });

  it("#5912: a description that went to a new chat isn't kept, and one that didn't is", async () => {
    for (const made of [false, true]) {
      const task = { key: "t9", botId: "pip", title: "New task", status: "idle", noMessages: true };
      const page = await teamsPage(stateOf(), ({ type }) =>
        type !== "newTask"
          ? new Promise(() => {})
          : made
            ? Promise.resolve({ key: "t9" })
            : Promise.reject(new Error("Busy.")),
      );
      await page.open();
      await page.type(GOAL, "Find a flat");
      await page.press("Open a new chat");
      if (made) await page.now(stateOf({}, { tasksByBot: { pip: [task as Task] } }));
      expect(page.opened).toEqual(made ? ["t9"] : []);
      await leaveAll();
      const back = await teamsPage();
      await back.open();
      expect(back.value(GOAL)).toBe(made ? "" : "Find a flat");
      await leaveAll();
    }
  });

  it("#5912: a description in a chat isn't kept again, however often its sheet is drawn before it goes", async () => {
    for (const fresh of [false, true]) {
      const page = await teamsPage(
        stateOf(),
        ({ type }) => (type === "newTask" ? Promise.resolve({ key: "t9" }) : new Promise(() => {})),
        true,
      );
      await page.open();
      await page.type(GOAL, "Find a flat");
      const task = { key: "t9", botId: "pip", title: "New task", status: "idle", noMessages: true };
      const listed = stateOf({}, { tasksByBot: { pip: [task as Task] } });
      if (fresh) await page.press("Open a new chat");
      else await page.submit();
      await page.now(listed);
      expect(page.opened).toEqual([fresh ? "t9" : "pip"]);
      expect(page.sheet()).toHaveLength(1);
      await page.now({ ...listed });
      await leaveAll();
      takeLinkWords("e1", botMainConversationKey("pip", undefined));
      const back = await teamsPage();
      await back.open();
      expect(back.value(GOAL)).toBe("");
      await leaveAll();
    }
  });

  it("#5912: a second description never takes the place of the first in the message box, and nothing is kept of one that is in a chat", async () => {
    const describeOne = async (goal: string) => {
      const page = await teamsPage();
      await page.open();
      expect(page.value(GOAL)).toBe("");
      await page.type(GOAL, goal);
      await page.submit();
      expect(page.opened).toEqual(["pip"]);
      await leaveAll();
      return takeLinkWords("e1", botMainConversationKey("pip", undefined));
    };
    const first = await describeOne("Find a flat");
    const second = await describeOne("Find a house");
    expect(second?.text).toBe("Set up a bot team: Find a house");
    // The same one again is left alone; another goes after what is there.
    expect(second?.once).toBe(true);
    expect(second?.onlyEmpty).toBeUndefined();
    expect(second?.over).not.toContain(first!.text);
  });
});

const suggestion = (name: string, proposalId: string) => ({
  ...{ name, job: "Plans the week.", on: "e1", proposal: { messageId: "m1", proposalId } },
});
const MAPLE = suggestion("Maple", "p1");
const suggested = async (from: typeof MAPLE | null = MAPLE, start = stateOf()) => {
  if (from) openSuggested(from);
  const onClose = vi.fn();
  const page = await show(
    (state) =>
      createElement(NewBot, {
        ...{ state, first: false, canSetUp: true, onClose, onCreated: () => {} },
      } as never),
    start,
  );
  return { ...page, onClose };
};
/** Two subscriptions that can answer, on an agent that lists two models with efforts. */
const plans = () => {
  const plan = (id: string, title: string): GatewayAccount => ({
    ...{ id, title, provider: "codex", label: title, type: null, status: "ok", expiresAt: null },
    ...{ kind: "subscription", made: null, keptBy: null, logoutSupported: false },
    ...{ subscription: id.split(":")[1]!, ownSignIn: "ready" },
  });
  const model = (id: string) => ({
    ...{ provider: "codex", id, name: id, available: true, levels: ["low", "high"] },
    defaultLevel: "high",
  });
  const start = stateOf();
  const accounts = [plan("codex:codex", "Codex"), plan("codex:w1", "Work")];
  const models = [model("default"), model("gpt-a")];
  return { ...start, accounts: { ...start.accounts, labels: true, accounts, models } };
};

describe("a suggested bot's sheet", () => {
  for (const [way, take] of [ESCAPE, CLOSE]) {
    it(`#5912: ${way} on a suggested bot asks before changed words go`, async () => {
      const page = await suggested();
      await page.type("b-job", "Plans only Mondays.");
      await take(page);
      expect(page.asks()).toBe(true);
      expect(page.text()).toContain("Your changes to this new bot haven't been saved.");
      await page.press("Keep editing");
      expect(page.asks()).toBe(false);
      expect(page.value("b-job")).toBe("Plans only Mondays.");
      expect(page.onClose).not.toHaveBeenCalled();
      await take(page);
      await page.press("Discard");
      expect(page.onClose).toHaveBeenCalledTimes(1);
      expect(recall("new-bot")).toBeNull();
      await leaveAll();
      expect((await suggested()).value("b-job")).toBe(MAPLE.job);
    });

    it(`#5912: ${way} closes a suggested bot with nothing changed at once`, async () => {
      const page = await suggested();
      await take(page);
      expect(page.asks()).toBe(false);
      expect(page.onClose).toHaveBeenCalledTimes(1);
    });
  }

  const row = (page: Shown, id: string) =>
    page
      .drawn(NewBot)
      .findAll(({ type, props }) => type === "button" && props["data-value"] === id);
  type Pair = {
    onModel(model: string, row: object | undefined): void;
    onEffort(effort: string): void;
  };
  const pair = (page: Shown) => page.drawn(ModelPair).props as unknown as Pair;
  for (const [what, pick] of [
    ["subscription", (page) => (row(page, "codex:w1")[0]!.props.onClick as () => void)()],
    ["model", (page) => pair(page).onModel("gpt-a", { id: "gpt-a", levels: ["low", "high"] })],
    ["typed model id", (page) => pair(page).onModel("gpt-made-up", undefined)],
    ["changed effort", (page) => pair(page).onEffort("low")],
  ] as [string, (page: Shown) => void][])
    it(`#5912: a chosen ${what} on a suggested bot asks before it goes, and is there after something else closed it`, async () => {
      const page = await suggested(MAPLE, plans());
      await page.press("Next");
      await act(async () => pick(page));
      const chosen = (recall("new-bot") as { draft: object }).draft;
      await leaveAll();
      const back = await suggested(MAPLE, plans());
      expect((recall("new-bot") as { draft: object }).draft).toMatchObject(chosen);
      await back.escape();
      expect(back.asks()).toBe(true);
      await back.press("Discard");
      expect(back.onClose).toHaveBeenCalledTimes(1);
      expect(recall("new-bot")).toBeNull();
    });

  it("#5912: the subscription a suggested bot starts on by itself is no change: it closes at once", async () => {
    const page = await suggested(MAPLE, plans());
    await page.press("Next");
    expect(row(page, "codex:codex")[0]!.props["aria-checked"]).toBe(true);
    expect(recall("new-bot")).toMatchObject({ draft: { account: "codex:codex", preset: true } });
    await page.escape();
    expect(page.asks()).toBe(false);
    expect(page.onClose).toHaveBeenCalledTimes(1);
  });

  it("#5912: a changed suggestion waits for its own card while another card, or New bot, is opened", async () => {
    await (await suggested()).type("b-job", "Plans only Mondays.");
    await leaveAll();
    const other = await suggested(suggestion("Fern", "p2"));
    expect(other.value("b-job")).toBe(MAPLE.job);
    await other.escape();
    expect(other.onClose).toHaveBeenCalledTimes(1);
    await leaveAll();
    const own = await suggested(null);
    expect(own.value("b-job")).toBe("");
    await leaveAll();
    const back = await suggested();
    expect(back.value("b-job")).toBe("Plans only Mondays.");
    await back.escape();
    await back.press("Discard");
  });

  it("#5912: New bot's own form closes without a question, as it is kept", async () => {
    const page = await suggested(null);
    await page.type("b-job", "Waters the beds.");
    await page.escape();
    expect(page.asks()).toBe(false);
    expect(page.onClose).toHaveBeenCalledTimes(1);
    remember("new-bot", null);
  });
});

describe("what a sheet left", () => {
  it("#5912: an update waits for it, the sheet open or closed, until it is discarded", async () => {
    const told: (boolean | number)[] = [];
    const stop = followUnsent((unsent) => told.push(unsent), undefined);
    for (const [page, opener, at] of [
      [() => editor(EDIT), null, "e-text"],
      [settings, "Edit team", NAME],
      [suggested, null, "b-job"],
    ] as const) {
      const shown = await page();
      if (opener) await shown.press(opener);
      expect(told.at(-1)).toBe(false);
      await shown.type(at, "Bed three");
      expect(told.at(-1)).toEqual(expect.any(Number));
      await leaveAll();
      expect(told.at(-1)).toEqual(expect.any(Number));
      const back = await page();
      if (opener) await back.press(opener);
      await back.escape();
      await back.press("Discard");
      await leaveAll();
      expect(told.at(-1)).toBe(false);
    }
    stop();
  });

  it("#5912: it goes with its routine, team, bot or computer, and stays while a computer is only away", async () => {
    const leave = async () => {
      await (await editor(EDIT)).type("e-text", "Bed three");
      await leaveAll();
      const shown = await settings();
      await shown.press("Edit team");
      await shown.type(NAME, "Orchard");
      await leaveAll();
    };
    const left = async () => {
      const routine = (await editor(EDIT)).value("e-text") === "Bed three";
      await leaveAll();
      const shown = await settings();
      await shown.press("Edit team");
      const team = shown.value(NAME) === "Orchard";
      await leaveAll();
      return { routine, team };
    };
    await leave();
    forgetRemovedSheets(stateOf());
    forgetRemovedSheets(stateOf(AWAY, { bots: [], botTeams: [] }));
    forgetRemovedSheets(stateOf({ gatewayId: "e2" }, { bots: [], botTeams: [] }));
    expect(await left()).toEqual({ routine: true, team: true });
    forgetRemovedSheets(stateOf({}, { botTeams: [TRIPS] }));
    expect(await left()).toEqual({ routine: true, team: false });
    const removed = { id: "r1", ranOnce: false, runAt: null };
    // Undo brought it back.
    const back = { ...initialRoutinesState, routines: [ROUTINE], removed };
    forgetRemovedSheets(stateOf({}, { routines: back }));
    expect(await left()).toEqual({ routine: true, team: false });
    forgetRemovedSheets(stateOf({}, { routines: { ...initialRoutinesState, removed } }));
    expect(await left()).toEqual({ routine: false, team: false });
    await leave();
    forgetRemovedSheets(stateOf({}, { bots: [JUNE] }));
    expect(await left()).toEqual({ routine: false, team: true });
    await leave();
    forgetSheets("e1");
    expect(await left()).toEqual({ routine: false, team: false });
  });
});

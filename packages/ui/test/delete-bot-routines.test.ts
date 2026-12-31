// The routines a delete on the engine stops: what the Delete bot… dialog says of them, and what the
// window says of them after Undo. Made-up bots, and a stand-in for the engine.
import {
  initialState,
  type BotDeleteOutcome,
  type BotDeleteRead,
  type BotRestoreOutcome,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type RoutineSchedule,
} from "@clawtrate/core";
import { createElement } from "react";
import { beforeAll, expect, it, vi } from "vitest";
import { backWords } from "../src/bots/delete-words.ts";
import { DeleteBot } from "../src/bots/DeleteBot.tsx";
import { BridgeProvider } from "../src/bridge.tsx";
import { isHeld, openedHere } from "../src/gone-chat.ts";
import { Shell } from "../src/Shell.tsx";
import {
  act,
  create,
  setUpRailWorld,
  storage,
  textOf,
  waitUntil,
  type Renderer,
} from "./rail-harness.ts";

// A native <dialog> is a browser's own: here only what it holds, and what is read out with it.
vi.mock("../src/bots/Dialog.tsx", async (actual) => ({
  ...(await actual<object>()),
  Dialog: ({ children, describedBy }: { children: unknown; describedBy?: string }) =>
    createElement("dialog", { "aria-describedby": describedBy }, children as never),
}));
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();
// The composer is drawn into an element of its own.
beforeAll(() => {
  const element = () => ({ style: {}, dataset: {}, append: () => {}, remove: () => {} });
  Object.assign(globalThis.document, { createElement: element });
});

const state: ClawtrateState = {
  ...initialState,
  connection: {
    ...initialState.connection,
    ...{ status: "connected", engine: true, computer: "this Mac", canManage: true },
    ...{ gatewayId: "engine-a", target: 1 },
  },
};

const facts = (over: Partial<BotDeleteRead> = {}): BotDeleteRead => ({
  stamp: { gatewayId: "engine-a", target: 1 },
  ...{ botId: "moss", listed: true, main: false, name: "Moss", nameDigest: "0".repeat(64) },
  confirm: { text: "Moss", by: "name" },
  ...{ createdAt: 2, workspace: null, folder: "own", sharedWith: [], sharedOmitted: 0 },
  ...{ restorable: true, ends: { accounts: false, links: false } },
  ...over,
});

async function opened(read: BotDeleteRead) {
  const sent: BridgeCommand[] = [];
  const bridge = {
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      return read;
    },
  } as unknown as ClawtrateBridge;
  const bot = { id: "moss", name: "Moss", isDefault: false };
  let tree!: Renderer;
  await act(async () => {
    tree = create(
      createElement(
        BridgeProvider,
        { bridge } as never,
        createElement(DeleteBot, { bot, connection: state.connection, onClose: () => {} }),
      ),
      { createNodeMock: () => ({ focus() {}, querySelector: () => null }) },
    );
  });
  const part = (testId: string) => tree.root.findAllByProps({ "data-testid": testId })[0];
  const lines = (testId: string) =>
    (part(testId)?.findAll(({ type }) => type === "p" || type === "li") ?? []).map(textOf);
  const describedBy = () =>
    String(tree.root.findAll(({ type }) => type === "dialog")[0]!.props["aria-describedby"]);
  const tick = () =>
    act(async () => {
      const box = tree.root.findAllByProps({ type: "checkbox" })[0]!;
      (box.props.onChange as (event: unknown) => void)({ target: { checked: true } });
    });
  return { sent, part, lines, describedBy, tick };
}

const HERE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const daily = (tz: string): RoutineSchedule => ({
  ...{ kind: "cron", expr: "15 8 * * *", tz, everyMs: null, at: null, name: null },
});
const ONCE: RoutineSchedule = {
  ...{ kind: "at", expr: null, tz: null, everyMs: null, at: "2026-12-29T13:15:00Z", name: null },
};
/** 8:15 in the morning here, `days` from today. */
const morning = (days: number) => {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, 8, 15).getTime();
};
const report = (name: string, nextRunAt: number | null, tz = HERE) => ({
  ...{ id: name, name, schedule: daily(tz), nextRunAt },
});

it("#6708: the dialog lists each routine that stops with when it is due, and what Undo resumes", async () => {
  const on = [report("Morning report", morning(1)), report("Stock check", null)];
  const dialog = await opened(facts({ routines: { on, paused: 1 } }));
  expect(dialog.lines("delete-routines")).toEqual([
    "Morning report, due tomorrow at 8:15 AM",
    "Stock check",
    "Undo puts them back on schedule and skips any run due before that. Paused routines stay paused.",
  ]);
  expect(dialog.describedBy().split(" ")).toContain("b-delete-routines");
  // With the folder gone too there is no Undo, and nothing is said of one.
  await dialog.tick();
  expect(dialog.lines("delete-routines")).toEqual([
    "Morning report, due tomorrow at 8:15 AM",
    "Stock check",
  ]);
  expect(dialog.sent.map(({ type }) => type)).toEqual(["readBotDelete"]);
});

it("#6708: one routine is said as one, a paused one stops nothing, and a time elsewhere names its place", async () => {
  const far = HERE === "Asia/Tokyo" ? "Europe/Paris" : "Asia/Tokyo";
  const one = await opened(
    facts({ routines: { on: [report("Report", morning(1), far)], paused: 0 } }),
  );
  const [due, undo] = one.lines("delete-routines");
  expect(due).toMatch(/^Report, due .+ at \d+:\d\d [AP]M (?:Tokyo|Paris) time$/u);
  expect(undo).toBe("Undo puts it back on schedule and skips any run due before that.");
  // One that runs once has nothing to go back to when its time went by first.
  const vet = { ...report("Call the vet", morning(1)), schedule: ONCE };
  const once = await opened(facts({ routines: { on: [vet], paused: 1 } }));
  expect(once.lines("delete-routines")).toEqual([
    "Call the vet, due tomorrow at 8:15 AM",
    "Undo puts it back on schedule and skips any run due before that. A one-time routine whose time has passed by then stays off. Paused routines stay paused.",
  ]);
  for (const routines of [{ on: [], paused: 2 }, undefined])
    expect((await opened(facts(routines && { routines }))).part("delete-routines")).toBeUndefined();
});

it("#6680: a bot waited for that also has routines is asked about with both, each read out", async () => {
  const dialog = await opened(
    facts({
      waiting: [{ bot: "Lark", by: "bot", team: "Shop" }],
      leads: [{ team: "Flats", chats: 0 }],
      routines: { on: [{ ...report("Call the vet", morning(1)), schedule: ONCE }], paused: 0 },
    }),
  );
  const teams = [
    "Lark is waiting for Moss's answer in the team Shop, and won't get it.",
    "Moss leads the team Flats. The team stays and needs a new lead.",
  ];
  const stops = "Call the vet, due tomorrow at 8:15 AM";
  expect(dialog.lines("delete-teams")).toEqual(teams);
  expect(dialog.lines("delete-routines")).toEqual([
    stops,
    "Undo puts it back on schedule and skips any run due before that. A one-time routine whose time has passed by then stays off.",
  ]);
  expect(dialog.describedBy().split(" ")).toEqual([
    ...["b-delete-lead", "b-delete-teams", "b-delete-routines", "b-delete-stops"],
  ]);
  // With the folder gone too, both still stop, and nothing is said of Undo.
  await dialog.tick();
  expect(dialog.lines("delete-teams")).toEqual(teams);
  expect(dialog.lines("delete-routines")).toEqual([stops]);
});

it("#6708: after Undo the bot is said to be back with the routine that comes next, and when", () => {
  const now = Date.now();
  const on = [report("Morning report", morning(1)), report("Weekly report", morning(3))];
  expect(backWords("Moss is back", { on, paused: 0 }, now)).toBe(
    "Moss is back. Its next routine is Morning report, due tomorrow at 8:15 AM.",
  );
  for (const routines of [
    { on: [], paused: 1 },
    { on: [report("Once", null)], paused: 0 },
  ])
    expect(backWords("Moss is back", routines, now)).toBeNull();
});

const READ = { gatewayId: "engine-a", target: 1, connectedAt: 9 };
const bot = (id: string, name: string, isDefault: boolean) => ({
  ...{ id, name, isDefault, emoji: null, avatarUrl: null, theme: null, model: null, createdAt: 2 },
});
const WREN = bot("wren", "Wren", true);

const RESTORED = { kind: "restored" } as const;

/** Moss deleted in the window with its routine listed, then Undo pressed; `after` is read then. */
async function undone(
  after: () => BotDeleteRead,
  answer: Extract<BotRestoreOutcome, { kind: "restored" }> = RESTORED,
) {
  storage.clear();
  let now: ClawtrateState = {
    ...state,
    connection: { ...state.connection, ...READ },
    discovery: {
      ...initialState.discovery,
      ...{ status: "ready", partial: false, tasksRead: READ, botsRead: READ },
    },
    bots: [WREN, bot("moss", "Moss", false)],
    tasksByBot: { wren: [], moss: [] },
  };
  const gone: BotDeleteOutcome = {
    ...{ kind: "answered", deleteFiles: false, removedBindings: 0, removed: [], failed: [] },
    ...{ removedOmitted: 0, missingOmitted: 0, failedOmitted: 0, purgeFailed: false },
    listed: false,
  };
  const listeners = new Set<(state: ClawtrateState) => void>();
  const sent: string[] = [];
  let tree!: Renderer;
  const bridge = {
    send: async () => {},
    invoke: async ({ type }: BridgeCommand) => {
      if (!["readBotDelete", "deleteBot", "restoreBot"].includes(type))
        return new Promise(() => {});
      sent.push(type);
      if (type === "deleteBot") return show([WREN], gone);
      if (type === "restoreBot")
        return show([WREN, bot("moss", answer.name ?? "Moss", false)], answer);
      if (sent.includes("restoreBot")) return after();
      return facts({ routines: { on: [report("Morning report", morning(0))], paused: 0 } });
    },
    getState: () => now,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    info: { kind: "desktop", readOnly: false },
  } as unknown as ClawtrateBridge;
  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        ...{ state: now, info: { readOnly: false }, theme: "dark", bubbles: "on" },
        ...{ onTheme: () => {}, onBubbles: () => {}, onOpenSettings: () => {} },
      } as never),
    });
  /** The engine's list of bots changes, and then it answers. */
  const show = <Answer>(bots: ClawtrateState["bots"], answer: Answer) => {
    now = { ...now, bots };
    for (const listener of listeners) listener(now);
    tree.update(draw());
    return answer;
  };
  await act(async () => {
    tree = create(draw());
  });
  const at = (testId: string) => tree.root.findAll((node) => node.props["data-testid"] === testId);
  const press = (words: string) =>
    act(async () =>
      (
        tree.root.findAll((node) => node.type === "button" && textOf(node) === words)[0]!.props
          .onClick as () => void
      )(),
    );
  await act(async () =>
    (
      tree.root.findAll((node) => typeof node.props.onDeleteBot === "function")[0]!.props
        .onDeleteBot as (bot: object) => void
    )({ id: "moss", name: "Moss", isDefault: false }),
  );
  await act(async () =>
    (at("delete-type")[0]!.props.onChange as (event: unknown) => void)({
      target: { value: "Moss" },
    }),
  );
  await press("Delete Moss");
  const notices = () =>
    at("rail-notice").map((node) => textOf(node.findAll((each) => each.type === "span")[0]!));
  expect(notices()).toEqual(["Moss was deleted"]);
  await press("Undo");
  await waitUntil(() => sent.length === 4, "the read after Undo");
  await act(async () => {});
  expect(sent).toEqual(["readBotDelete", "deleteBot", "restoreBot", "readBotDelete"]);
  const said = { notices: notices(), chat: textOf(at("chat-link-announcer")[0]!) };
  await act(async () => tree.unmount());
  return said;
}

it("#6708: Undo pressed in the sidebar says the bot is back and which routine comes next, as read once it is back", async () => {
  // The run due today went by while Moss was deleted.
  const on = [report("Morning report", morning(1))];
  const back = "Moss is back. Its next routine is Morning report, due tomorrow at 8:15 AM.";
  // Shown, and read out.
  expect(await undone(() => facts({ routines: { on, paused: 0 } }))).toEqual({
    notices: [back],
    chat: back,
  });
});

it("#6708: Undo of a bot with no routine to run, or whose routines can't be read, says only that it is back", async () => {
  const none = () => facts({ routines: { on: [], paused: 1 } });
  const lost = () => {
    throw new Error("The engine is away.");
  };
  for (const after of [none, lost])
    expect(await undone(after)).toEqual({ notices: [], chat: "Moss is back" });
});

it("#7389: Undo of a bot whose name another one took says what it is called now", async () => {
  const as = { kind: "restored", name: "Moss 2" } as const;
  const back = "Moss is back as Moss 2.";
  expect(await undone(() => facts({ routines: { on: [], paused: 0 } }), as)).toEqual({
    notices: [back],
    chat: back,
  });
  const on = [report("Morning report", morning(1))];
  expect((await undone(() => facts({ routines: { on, paused: 0 } }), as)).notices).toEqual([
    `${back} Its next routine is Morning report, due tomorrow at 8:15 AM.`,
  ]);
});

it("#6783: the delete dialog names the lead, explains the team check and describes Undo only when offered", async () => {
  const team = { ...report("Totals", morning(1)), lead: "Pip" };
  const routines = { on: [team, report("Stock", morning(2))], paused: 1 };
  const dialog = await opened(facts({ routines }));
  const lines = dialog.lines("delete-routines");
  expect(lines[0]).toBe("Pip’s team routine Totals, due tomorrow at 8:15 AM");
  expect(lines[1]).toMatch(/^Stock, due /);
  expect(lines.join(" ")).toContain("Team routines pause until you check the team.");
  expect(lines.join(" ")).toContain("Undo");
  expect(lines.join(" ")).toContain("original team and chat");
  expect(dialog.describedBy().split(" ")).toContain("b-delete-routines");
  await dialog.tick();
  expect(dialog.lines("delete-routines").join(" ")).toContain(
    "Team routines pause until you check the team.",
  );
  expect(dialog.lines("delete-routines").join(" ")).not.toContain("Undo");
  expect(backWords("Moss is back", routines, Date.now())).toBe(
    "Moss is back. Pip’s team routine Totals is due tomorrow at 8:15 AM.",
  );
});

it.each([
  ["left the list, and only its folder was refused", true],
  ["is still there", false],
])(
  "#7342: the open chat of a bot that %s goes by this press, never as deleted on another device",
  async (_, left) => {
    const moss = bot("moss", "Moss", false);
    let now = { ...state, bots: [moss] } as ClawtrateState;
    const bridge = {
      getState: () => now,
      subscribe: () => () => {},
      invoke: async ({ type }: BridgeCommand) => {
        if (type !== "deleteBot") return facts();
        if (left) now = { ...now, bots: [] };
        return {
          kind: "not-sent",
          message: "This would delete 1 unsaved app and its entries. Saved apps stay in Apps.",
        };
      },
    } as unknown as ClawtrateBridge;
    let tree!: Renderer;
    await act(async () => {
      tree = create(
        createElement(
          BridgeProvider,
          { bridge } as never,
          createElement(DeleteBot, {
            bot: { id: "moss", name: "Moss", isDefault: false },
            ...{ connection: state.connection, onClose: () => {} },
          }),
        ),
        { createNodeMock: () => ({ focus() {}, querySelector: () => null }) },
      );
    });
    const field = tree.root.findAllByProps({ "data-testid": "delete-type" })[0]!;
    await act(async () =>
      (field.props.onChange as (event: unknown) => void)({ target: { value: "Moss" } }),
    );
    const button = tree.root.findAll(
      (node) => node.type === "button" && textOf(node) === "Delete Moss",
    )[0]!;
    await act(async () => (button.props.onClick as () => void)());
    const chat = {
      ...{ gatewayId: "engine-a", bot: moss, task: { key: "t1", title: "Beds" } },
      ...{ listed: true, on: 9, read: true },
    } as unknown as Parameters<typeof isHeld>[0];
    // Held is what #7283 says to be deleted elsewhere.
    expect(isHeld(chat, { ...now, bots: [] })).toBe(!left);
    openedHere("engine-a", ["moss"]);
    await act(async () => tree.unmount());
  },
);

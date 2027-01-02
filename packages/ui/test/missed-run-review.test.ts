// What a missed run's line shows before Run now (#6501): the routine as the engine has it, whole,
// and the guard its one press carries. `missed-run-now.test.ts` has when the line offers it.
import {
  initialState,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type MissedRun,
  type Routine,
  type RoutineWhole,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { expect, it, onTestFinished } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { BriefShellContext } from "../src/brief/BriefReply.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { MissedRunLine } from "../src/EngineLine.tsx";
import { RunNow } from "../src/routines/RunNow.tsx";
import { failedRunOffer } from "../src/routines/runnable.ts";
import {
  act,
  create,
  setUpRailWorld,
  textOf,
  type Instance,
  type Renderer,
} from "./rail-harness.ts";

setUpRailWorld();

const line: MissedRun = {
  kind: "routine-missed",
  routineId: "stock",
  name: "Old stock check",
  dueAt: Date.UTC(2026, 11, 27, 16, 25),
  timeZone: "UTC",
  wallAt: null,
};
const listed = {
  id: "stock",
  botId: "sol",
  name: "Opening stock",
  text: "Count blue pots only.",
  textCut: false,
  target: "isolated",
  schedule: { kind: "every", everyMs: 3_600_000, expr: null, tz: null, at: null, name: null },
  enabled: true,
  change: "c1",
  lastStatus: "skipped",
  lastSkip: "missed",
  runningAt: null,
} as unknown as Routine;
const [A, B] = ["a".repeat(64), "b".repeat(64)];
const connection = {
  ...initialState.connection,
  ...{ status: "connected" as const, engine: true as const, computer: "this Mac" },
  ...{ canOperate: true, canManage: true, gatewayId: "engine-a", target: 1, connectedAt: 10 },
  routineFiles: true,
};
type Detail = { [K in keyof RoutineWhole]?: RoutineWhole[K] | undefined } & { runGuard?: unknown };
type Sent = BridgeCommand & Record<string, unknown>;

/** A click as the page gives it: the elements around it hear it first, and can stop it. */
const click = (node: Instance, detail = 1) => {
  let stopped = false;
  const event = { detail, preventDefault() {}, stopPropagation: () => (stopped = true) };
  const around: Instance[] = [];
  for (
    let at = (node as { parent?: Instance }).parent;
    at;
    at = (at as typeof node & { parent?: Instance }).parent
  )
    if (typeof at.type === "string") around.unshift(at);
  for (const each of around) {
    (each.props.onClickCapture as ((event: unknown) => void) | undefined)?.(event);
    if (stopped) return;
  }
  if (!node.props.disabled) (node.props.onClick as (event: unknown) => void)(event);
};

async function drawn(
  more: Partial<ClawtrateState> = {},
  failedCard = false,
  /** The card's element, where a test has a keyboard. */
  cardNode?: object,
) {
  let state = {
    ...initialState,
    connection,
    bots: [{ id: "sol", name: "Sol" }],
    routines: { ...initialState.routines, routines: [listed], listedOn: 4 },
    ...more,
  } as unknown as ClawtrateState;
  let connected = true;
  const reads: {
    command: Sent;
    answer: (detail: Detail | null) => void;
    fail: (e: Error) => void;
  }[] = [];
  const runs: { command: Sent; answer: (result: unknown) => void }[] = [];
  const others: string[] = [];
  const listeners = new Set<(state: ClawtrateState) => void>();
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: (listener: (state: ClawtrateState) => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invoke: (command: Sent) =>
      new Promise((answer, fail) => {
        if (command.type === "readRoutine") reads.push({ command, answer, fail });
        else if (command.type === "runRoutineNow") runs.push({ command, answer });
        else others.push(command.type);
      }),
  } as unknown as ClawtrateBridge;
  const opened: string[] = [];
  const pages: { id: string; botId: string }[] = [];
  const focused: unknown[] = [];
  const announce = () => {};
  const element = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(CardEnvContext.Provider, {
        value: {
          ...{ connection: state.connection, connected, taskKey: "chat-1" },
          transcript: { items: [{ id: "m", missedRun: line }] },
          openTask: (_bot: string, key: string) => opened.push(key),
        } as unknown as CardEnv,
        children: failedCard
          ? createElement(RunNow, {
              routineId: "stock",
              offers: (routines, on) => failedRunOffer("stock", 1, routines, on),
              ...{ announce, taskKey: "chat-1", connected, onOpenTask: undefined, look: "primary" },
              children: ({ button, review, under }) =>
                createElement("div", null, button, review, under),
            })
          : createElement(BriefShellContext.Provider, {
              value: { openRoutine: (routine) => void pages.push(routine), closeTask() {} },
              children: createElement(MissedRunLine, { line, announce }),
            }),
      }),
    });
  let tree!: Renderer;
  await act(async () => {
    tree = create(element(), {
      createNodeMock: ({ props }: { props: Record<string, unknown> }) =>
        cardNode && props["data-testid"] === "run-review"
          ? cardNode
          : { focus: () => focused.push(props["data-testid"]), querySelector: () => null },
    });
  });
  const part = (id: string) =>
    tree.root.findAll(
      (node) => typeof node.type === "string" && node.props["data-testid"] === id,
    )[0];
  const said = (id: string) => (part(id) ? textOf(part(id)!) : null);
  const button = (label: string) =>
    tree.root.findAll((node) => node.type === "button" && textOf(node) === label)[0];
  return {
    ...{ reads, runs, others, opened, pages, focused, said, button },
    buttons: () => tree.root.findAll((node) => node.type === "button"),
    card: () => part("run-review"),
    status: () => part("run-review")?.props["data-status"],
    notice: () => part("missed-run-note"),
    all: () =>
      tree.root
        .findAll((node) => node.type === "p")
        .map(textOf)
        .join("\n"),
    press: (label = "Run now", detail = 1) => act(async () => click(button(label)!, detail)),
    /** The last read answered with the routine as `now`, guarded by `A` unless it says otherwise. */
    detail: (now: Detail | null = {}) =>
      act(async () => reads.at(-1)!.answer(now && { ...(listed as Detail), runGuard: A, ...now })),
    ran: (result: unknown) => act(async () => runs.at(-1)!.answer(result)),
    list: (now: Detail, tasks: Partial<Task>[] = []) =>
      act(async () => {
        state = {
          ...state,
          tasksByBot: { sol: tasks as Task[] },
          routines: { ...state.routines, routines: [{ ...listed, ...now } as Routine] },
        };
        for (const listener of listeners) listener(state);
      }),
    connect: (now: Partial<typeof connection>, listedOn: number, live = true) =>
      act(async () => {
        connected = live;
        state = {
          ...state,
          connection: { ...state.connection, ...now } as ClawtrateState["connection"],
          routines: { ...state.routines, listedOn },
        };
        for (const listener of listeners) listener(state);
        tree.update(element());
      }),
  };
}

const stamp = { gatewayId: "engine-a", target: 1 };
const runs = { type: "runRoutineNow", id: "stock", listedOn: 4, stamp, runGuard: A };

it("#6501: a missed run's line shows the saved instruction to its last byte, its name and where it runs before one Run now", async () => {
  const text = `Count green pots only.\n\n  - ${"shelf ".repeat(10_000)}\n\tthen the last: “žluťoučký 🌱”.  \n`;
  const view = await drawn();
  expect(view.status()).toBe("checking");
  expect(view.button("Run now")).toBeUndefined();
  expect(view.reads.map(({ command }) => command)).toEqual([
    { type: "readRoutine", id: "stock", review: true, stamp },
  ]);
  await view.detail({ text });
  expect(view.said("run-review-text")).toBe(text);
  expect(view.said("run-review-name")).toBe("Opening stock");
  expect(view.said("run-review-where")).toBe("Runs in a new chat with Sol");
  expect(view.all()).toContain("Runs the saved routine once and leaves its schedule as it is.");
  expect(view.runs).toHaveLength(0);
  await view.press();
  expect(view.runs.map(({ command }) => command)).toEqual([runs]);
  await view.ran({ status: "started", runId: "r1", sessionKey: "chat-2" });
  expect(view.button("Run now")).toBeUndefined();
  expect(view.status()).toBeUndefined();
  // The composer, its draft and the routine are left alone.
  expect(view.others).toEqual([]);
});

it.each([
  ["a new chat", { target: "isolated" }, "Runs in a new chat with Sol"],
  ["this chat", { target: "other", sharedSessionKey: "chat-1" }, "Runs in this chat with Sol"],
  ["another chat", { target: "other", sharedSessionKey: "chat-9" }, "Runs in “Stock” with Sol"],
  [
    "a chat not listed",
    { target: "other", sharedSessionKey: "gone" },
    "Runs in a chat with Sol that isn't listed here",
  ],
  ["no chat yet", { target: "other" }, "Runs in its own chat with Sol, made at its first run"],
  [
    "a chat and the phone",
    { target: "other", sharedSessionKey: "chat-1", deliver: { chat: true, phone: true } },
    "Runs in this chat with Sol and tells your phone",
  ],
] as [string, Detail, string][])(
  "#6501: the review names %s as where the run goes",
  async (_, now, words) => {
    const view = await drawn();
    await view.list({}, [{ key: "chat-9", botId: "sol", title: "Stock" }]);
    await view.detail(now);
    expect(view.said("run-review-where")).toBe(words);
  },
);

it("#9615: the review calls the bot's main chat Main, whatever its first message was", async () => {
  const view = await drawn();
  await view.list({}, [{ key: "chat-9", botId: "sol", title: "Count the pots", isMain: true }]);
  await view.detail({ target: "other", sharedSessionKey: "chat-9" });
  expect(view.said("run-review-where")).toBe("Runs in “Main” with Sol");
});

it("#6571: the review names the files its run is given, and offers no run while one is missing", async () => {
  const file = (name: string) => ({ id: name, name, type: "text/plain", size: 5 });
  const files = [file("Delivery.xlsx"), file("Shelves.csv")];
  const view = await drawn();
  await view.detail({ files });
  expect(view.said("run-review-files")).toBe("Files: Delivery.xlsx, Shelves.csv");
  // Another file in its place is another review, though the list tells of no other change.
  await view.list({ fileIds: ["Delivery.xlsx"] });
  expect(view.reads).toHaveLength(2);
  await view.detail({ files: [{ ...files[0]!, lost: true }], runGuard: B });
  expect(view.status()).toBe("blocked");
  expect(view.all()).toContain(
    "Delivery.xlsx is missing. This routine won't run until you choose it again.",
  );
  expect(view.button("Run now")).toBeUndefined();
  const none = await drawn();
  await none.detail();
  expect(none.said("run-review-files")).toBeNull();
});

it("#6501: a refused stale press explains the change once beside Review and clears on review", async () => {
  const view = await drawn();
  await view.detail();
  await view.press();
  const notice = view.notice()!;
  await view.ran({ status: "refused", error: "the routine has changed since." });
  await view.detail({ text: "Count green pots only.", runGuard: B });
  // Keep the focused element in place with Review next in tab order, even after a late refusal.
  expect(view.notice()).toBe(notice);
  expect(notice.findAll((each) => each.type === "button")[0]).toBe(view.button("Review"));
  expect(view.focused).toEqual(["missed-run-note"]);
  expect(view.said("run-note")).toBe("This routine changed, so the run didn't start.");
  expect(view.said("run-review")).toContain(view.said("run-note"));
  expect(view.all()).not.toContain("the routine has changed since.");
  expect(view.buttons().map(textOf)).toEqual(["Review"]);
  await view.press("Review");
  expect(view.said("run-note")).toBeNull();
  expect(view.said("run-review-text")).toBe("Count green pots only.");
  expect(view.runs).toHaveLength(1);
});

it("#6501: another reason for a refusal stays visible after the routine changes", async () => {
  const view = await drawn();
  await view.detail();
  await view.press();
  await view.ran({ status: "refused", error: "The bot is closed." });
  await view.detail({ text: "Count green pots only.", runGuard: B });
  expect(view.said("run-note")).toBe("Couldn't start a run: The bot is closed.");
  await view.press("Review");
  expect(view.said("run-note")).toBe("Couldn't start a run: The bot is closed.");
  expect(view.runs).toHaveLength(1);
});

it("#6501: an edit made while the review is open is read again and said, and only its own guard is sent", async () => {
  const view = await drawn();
  await view.detail();
  await view.list({ change: "c2", text: "Count green pots only." });
  expect(view.button("Run now")).toBeUndefined();
  expect(view.all()).not.toContain("Count blue pots only.");
  await view.detail({ change: "c2", text: "Count green pots only.", runGuard: B });
  expect(view.status()).toBe("held");
  expect(view.all()).toContain("This routine changed. Review it before you run it.");
  expect(view.button("Run now")).toBeUndefined();
  await view.press("Review");
  expect(view.said("run-review-text")).toBe("Count green pots only.");
  expect(view.runs).toHaveLength(0);
  await view.press();
  expect(view.runs.map(({ command }) => command)).toEqual([{ ...runs, runGuard: B }]);
});

it.each([
  { status: "refused", error: "That routine changed." },
  { status: "not-sent", reason: "changed" },
  { status: "unknown", error: "The engine didn't answer." },
  { status: "already-running" },
])(
  "#6501: a press answered $status reads the routine again and waits for another press",
  async (result) => {
    const view = await drawn();
    await view.detail();
    await view.press();
    await view.ran(result);
    expect(view.said("run-note")).not.toBeNull();
    expect(view.status()).toBe("checking");
    expect(view.reads).toHaveLength(2);
    expect(view.reads[1]!.command).toMatchObject({ review: true, stamp });
    await view.detail({ text: "Count green pots only.", runGuard: B });
    expect(view.status()).toBe("held");
    expect(view.runs).toHaveLength(1);
    await view.press("Review");
    expect(view.said("run-review-text")).toBe("Count green pots only.");
    expect(view.runs).toHaveLength(1);
    await view.press();
    expect(view.runs[1]!.command).toEqual({ ...runs, runGuard: B });
  },
);

it.each([
  [
    "a routine given without a guard",
    { runGuard: undefined },
    "Clawtrate couldn't confirm that this routine can run here.",
  ],
  [
    "a guard in capitals",
    { runGuard: "A".repeat(64) },
    "Clawtrate couldn't confirm that this routine can run here.",
  ],
  [
    "a short guard",
    { runGuard: "a".repeat(63) },
    "Clawtrate couldn't confirm that this routine can run here.",
  ],
  [
    "a guard with a line after it",
    { runGuard: `${A}\n` },
    "Clawtrate couldn't confirm that this routine can run here.",
  ],
  ["a cut instruction", { textCut: true }, "too long to show in full"],
  ["no routine read", null, "couldn't be read."],
  ["another person's routine", { cantReword: true }, "can't be run from here now"],
  ["another routine", { id: "other" }, "can't be run from here now"],
  ["a routine that ran since", { lastStatus: "ok" }, "can't be run from here now"],
  ["a routine that runs now", { lastTurn: "running" }, "can't be run from here now"],
] as [string, Detail | null, string][])(
  "#6501: %s offers no run and shows no instruction",
  async (_, now, words) => {
    const view = await drawn();
    await view.detail(now);
    expect(view.status()).toBe("blocked");
    expect(view.all()).toContain(words);
    expect(view.all()).not.toContain("Count blue pots only.");
    expect(view.button("Run now")).toBeUndefined();
    expect(view.runs).toHaveLength(0);
  },
);

it.each([
  ["Studio", "Studio"],
  [undefined, "your computer"],
])(
  "#7061: an engine from before reviews (%s) identifies the computer that cannot run from chat",
  async (computer, named) => {
    const older = { ...connection, computer, routineFiles: false };
    const view = await drawn({ connection: older } as Partial<ClawtrateState>);
    await view.detail({ runGuard: undefined });
    expect(view.all()).toContain(
      `The engine on ${named} needs an update to run this routine from here.`,
    );
    expect(view.button("Open in Routines")).toBeDefined();
    expect(view.button("Run now")).toBeUndefined();
    expect(view.runs).toHaveLength(0);
  },
);

it.each([true, false])(
  "#8620: a blocked missed run opens only the routine just reviewed (routine files %s)",
  async (routineFiles) => {
    const view = await drawn({
      connection: { ...connection, routineFiles },
    } as Partial<ClawtrateState>);
    await view.detail({ runGuard: undefined });
    await view.press("Open in Routines");
    expect(view.pages).toEqual([{ id: "stock", botId: "sol" }]);
    expect(Boolean(view.button("Check again"))).toBe(routineFiles);
    expect(view.runs).toEqual([]);
    const gone = await drawn();
    await gone.detail(null);
    expect(gone.button("Open in Routines")).toBeUndefined();
    const other = await drawn();
    await other.detail({ id: "other", runGuard: undefined });
    expect(other.button("Open in Routines")).toBeUndefined();
  },
);

it("#7116: an engine from before reviews offers no Check again, and once it is updated the review comes by itself", async () => {
  const view = await drawn({ connection: { ...connection, routineFiles: false } } as never);
  await view.detail({ runGuard: undefined });
  expect(view.all()).toContain(
    "The engine on this Mac needs an update to run this routine from here.",
  );
  expect(view.button("Check again")).toBeUndefined();
  await view.connect({ routineFiles: true, connectedAt: 20 }, 5);
  expect(view.reads).toHaveLength(2);
  await view.detail();
  expect(view.button("Run now")).toBeDefined();
  // Where the routine's chat is in the way, a look after it was put right helps: that one stays.
  const chat = await drawn();
  await chat.detail({ runGuard: undefined });
  expect(chat.button("Check again")).toBeDefined();
});

it.each([
  { pausedReason: "team" },
  { pausedReason: "team-lost", runGuard: undefined },
  { unconfirmedTeam: true },
] as const)(
  "#7115: a missed run held for its team explains the pause and opens that routine (%#)",
  async (hold) => {
    const view = await drawn();
    await view.detail({ ...hold, enabled: false, target: "other", sharedSessionKey: "chat-1" });
    expect(view.all()).toContain("Paused.");
    expect(view.all()).toContain(
      "pausedReason" in hold && hold.pausedReason === "team"
        ? "The team or its chat changed."
        : "Its original team chat is gone or couldn't be confirmed.",
    );
    expect(view.buttons().map(textOf)).toEqual(["Open in Routines"]);
    await view.press("Open in Routines");
    expect(view.pages).toEqual([{ id: "stock", botId: "sol" }]);
    expect(view.runs).toEqual([]);
  },
);

it("#7115: a team hold replaces a missed run's open review until a fresh check clears it", async () => {
  const view = await drawn();
  const chat = { target: "other", sharedSessionKey: "chat-1" } as const;
  await view.detail(chat);
  expect(view.button("Run now")).toBeDefined();
  await view.list({ ...chat, enabled: false, pausedReason: "team" });
  expect(view.buttons().map(textOf)).toEqual(["Open in Routines"]);
  await view.list({ ...chat, enabled: false });
  expect(view.button("Run once now")).toBeUndefined();
  await view.detail({ ...chat, enabled: false });
  expect(view.button("Run once now")).toBeDefined();
  expect(view.button("Open in Routines")).toBeUndefined();
  expect(view.runs).toEqual([]);
});

it("#6501: a review that can't be read says why, offers no run and can be read again", async () => {
  const view = await drawn();
  await act(async () => view.reads[0]!.fail(new Error("You can't read that.")));
  expect(view.all()).toContain("Couldn't check this routine: You can't read that.");
  expect(view.button("Run now")).toBeUndefined();
  await view.press("Check again");
  await view.detail(null);
  await view.press("Check again");
  await view.detail({ runGuard: undefined });
  expect(view.button("Run now")).toBeUndefined();
  await view.press("Check again");
  await view.detail();
  // Another press where Check again was runs nothing: it only shows the review.
  expect(view.buttons().map(textOf)).toEqual(["Review"]);
  expect(view.all()).toContain("Review this routine before you run it.");
  await view.press("Review");
  expect(view.said("run-review-text")).toBe("Count blue pots only.");
  expect(view.button("Run now")).toBeDefined();
  expect(view.runs).toHaveLength(0);
});

it("#6501: nothing is read for a person who may not run it, or before the engine is known", async () => {
  for (const now of [{ canManage: false }, { status: "offline" as const }, { gatewayId: null }]) {
    const view = await drawn({ connection: { ...connection, ...now } as never });
    expect(view.reads).toHaveLength(0);
    expect(view.button("Run now")).toBeUndefined();
  }
  const theirs = { ...listed, cantReword: true } as Routine;
  const view = await drawn({
    routines: { ...initialState.routines, routines: [theirs], listedOn: 4 },
  });
  expect(view.reads).toHaveLength(0);
  expect(view.all()).not.toContain("Count blue pots only.");
});

it("#6501: a disconnect takes the review away, and a late answer from another machine's routine of the same name never shows", async () => {
  const view = await drawn();
  await view.detail();
  await view.connect({}, 4, false);
  expect(view.button("Run now")).toBeUndefined();
  expect(view.all()).not.toContain("Count blue pots only.");
  await view.connect({ connectedAt: 11 }, 5);
  const late = view.reads.at(-1)!;
  await view.connect({ gatewayId: "engine-b", target: 2, connectedAt: 20 }, 6);
  await act(async () => late.answer({ ...(listed as Detail), runGuard: A }));
  expect(view.status()).toBe("checking");
  await view.detail({ text: "Count another shop's pots.", runGuard: B });
  await view.press("Review");
  expect(view.said("run-review-text")).toBe("Count another shop's pots.");
  await view.press();
  expect(view.runs.map(({ command }) => command)).toEqual([
    { ...runs, listedOn: 6, stamp: { gatewayId: "engine-b", target: 2 }, runGuard: B },
  ]);
});

it("#6501: two presses of Run now at once start one run, and the keyboard is off it", async () => {
  const view = await drawn();
  await view.detail();
  const button = view.button("Run now")!;
  await act(async () => {
    click(button);
    click(button);
  });
  expect(view.runs).toHaveLength(1);
  expect(view.focused).toEqual(["missed-run-note"]);
  expect(view.button("Run now")!.props.disabled).toBe(true);
  await view.ran({ status: "started", runId: "r1" });
  expect(view.button("Run now")).toBeUndefined();
  expect(view.runs).toHaveLength(1);
});

const week = {
  status: "refused",
  error: "Sol used its tokens for the week.",
  weekLimit: { botId: "sol", resetsAt: Date.now() + 86_400_000, mayChange: true },
};
const labels = (view: Awaited<ReturnType<typeof drawn>>) => view.buttons().map(textOf);

it.each([
  ["a refused press", { status: "refused", error: "That routine changed." }],
  ["a weekly limit", week],
] as [string, object][])(
  "#6501: after %s and an edit, further presses run nothing until the new instruction is reviewed",
  async (_, result) => {
    const view = await drawn();
    await view.detail();
    await view.press();
    // Each moment another press can land in: while it is refused, read again and drawn again.
    expect(view.buttons().every((each) => each.props.disabled)).toBe(true);
    await view.ran(result);
    expect(labels(view)).toEqual([]);
    await view.detail({ text: "Count green pots only.", runGuard: B });
    expect(labels(view)).toEqual(["Review"]);
    expect(view.all()).toContain("This routine changed. Review it before you run it.");
    // The second click of a double click isn't a press, and a separate one only shows the review.
    await view.press("Review", 2);
    expect(view.status()).toBe("held");
    await view.press("Review");
    expect(view.said("run-review-text")).toBe("Count green pots only.");
    expect(labels(view)).toEqual(["Run now"]);
    // Another Enter has no button under it.
    expect(view.focused).toEqual(["missed-run-note", "run-review"]);
    expect(view.runs).toHaveLength(1);
    await view.press("Run now", 2);
    expect(view.runs).toHaveLength(1);
    await view.press();
    expect(view.runs[1]!.command).toEqual({ ...runs, runGuard: B });
  },
);

it("#6501: a weekly limit offers Run once anyway only after another review, with the guard reviewed", async () => {
  const view = await drawn();
  await view.detail();
  await view.press();
  await view.ran(week);
  await view.detail();
  // The reason is said at once; a rapid press finds only the way to the review.
  expect(labels(view)).toEqual(["Review"]);
  expect(view.said("run-note")).toBe("Couldn't start a run: Sol used its tokens for the week.");
  await view.press("Review");
  expect(view.said("run-review-text")).toBe("Count blue pots only.");
  expect(labels(view)).toEqual(["Run now", "Run once anyway"]);
  await view.press("Run once anyway", 2);
  expect(view.runs).toHaveLength(1);
  await view.press("Run once anyway");
  expect(view.runs[1]!.command).toEqual({ ...runs, pastWeekLimit: true });
  // Refused as changed: the same rule again, and nothing of the limit is left to press.
  await view.ran({ status: "refused", error: "That routine changed." });
  await view.detail({ text: "Count green pots only.", runGuard: B });
  expect(labels(view)).toEqual(["Review"]);
  await view.press("Review");
  expect(labels(view)).toEqual(["Run now"]);
  expect(view.runs).toHaveLength(2);
});

it("#6501: an edit while the weekly limit's Run once anyway is shown takes it away", async () => {
  const view = await drawn();
  await view.detail();
  await view.press();
  await view.ran(week);
  await view.detail();
  await view.press("Review");
  await view.list({ change: "c2", text: "Count green pots only." });
  expect(labels(view)).toEqual([]);
  await view.detail({ change: "c2", text: "Count green pots only.", runGuard: B });
  expect(labels(view)).toEqual(["Review"]);
  await view.press("Review");
  expect(labels(view)).toEqual(["Run now"]);
  expect(view.runs).toHaveLength(1);
});

it("#6501: an edit from another device needs its own weekly limit refusal and review to run anyway", async () => {
  const view = await drawn();
  const edit = { change: "c2", text: "Count green pots only." };
  const current = { ...edit, runGuard: B };
  const commands = () => view.runs.map(({ command }) => command);
  const green = { ...runs, runGuard: B };
  await view.detail();
  await view.press();
  await view.ran(week);
  expect(view.reads).toHaveLength(2);
  const late = view.reads.at(-1)!;
  // Another device saves the edit before the first refusal's review comes back.
  await view.list(edit, [{ key: "chat-2", botId: "sol", title: "Stock" }]);
  expect(view.reads).toHaveLength(3);
  await view.detail(current);
  expect(labels(view)).toEqual(["Review"]);
  await view.press("Review", 2);
  expect(view.status()).toBe("held");
  await view.press("Review");
  await act(async () => late.answer({ ...(listed as Detail), runGuard: A }));
  expect(view.said("run-review-text")).toBe(edit.text);
  expect(view.said("week-refusal")).toBeNull();
  expect(labels(view)).toEqual(["Run now"]);
  await view.press("Run now", 2);
  expect(commands()).toStrictEqual([runs]);

  await view.press();
  expect(commands()).toStrictEqual([runs, green]);
  await view.ran(week);
  await view.detail(current);
  expect(labels(view)).toEqual(["Review"]);
  await view.press("Review", 2);
  expect(view.status()).toBe("held");
  await view.press("Review");
  expect(view.said("run-review-text")).toBe(edit.text);
  expect(labels(view)).toEqual(["Run now", "Run once anyway"]);
  await view.press("Run once anyway", 2);
  expect(commands()).toStrictEqual([runs, green]);
  const once = view.button("Run once anyway")!;
  await act(async () => {
    click(once);
    click(once);
  });
  const expected = [runs, green, { ...green, pastWeekLimit: true }];
  expect(commands()).toStrictEqual(expected);
  await view.ran({ status: "started", runId: "r1", sessionKey: "chat-2" });
  expect(labels(view)).toEqual(["Open chat"]);
  await view.press("Open chat", 2);
  expect(view.opened).toEqual([]);
  expect(commands()).toStrictEqual(expected);
  expect(view.others).toEqual([]);
  expect(view.reads.map(({ command }) => command)).toStrictEqual(
    Array(4).fill({ type: "readRoutine", id: "stock", review: true, stamp }),
  );
  await view.press("Open chat");
  expect(view.opened).toEqual(["chat-2"]);
});

it("#6501: a failed run's Run now reads nothing first and sends what it did", async () => {
  const failed = { ...listed, lastStatus: "error" } as Routine;
  const view = await drawn(
    { routines: { ...initialState.routines, routines: [failed], listedOn: 4 } },
    true,
  );
  expect(view.reads).toHaveLength(0);
  expect(view.status()).toBeUndefined();
  await view.press();
  const { runGuard: _, ...plain } = runs;
  expect(view.runs.map(({ command }) => command)).toEqual([plain]);
});

/**
 * The page's one keyboard, over the drawn card: "card", a button's `data-place`, or "draft", which
 * is elsewhere. A button that goes leaves it on the page's body with no word of that, as a browser does.
 */
async function withKeyboard() {
  const body = document.body;
  type At = { dataset: { place?: string }; focus(): void };
  let at: object = body;
  const drawnAt = (place: string) =>
    view.buttons().some(({ props }) => props["data-place"] === place);
  const now = () => {
    const place = (at as Partial<At>).dataset?.place;
    return place !== undefined && !drawnAt(place) ? body : at;
  };
  const moveTo = (next: object): void => {
    const from = now();
    if (from === next) return;
    type Hears = (event: object) => void;
    const heard = view.card()?.props as { onFocus?: Hears; onBlur?: Hears };
    const inside = (one: object) => one !== body && one !== draft;
    at = body;
    if (inside(from)) heard.onBlur?.({ target: from });
    at = next;
    if (inside(next)) heard.onFocus?.({ target: next });
  };
  const button = (place: string): At => {
    const made: At = { dataset: { place }, focus: () => moveTo(made) };
    return made;
  };
  const draft = {};
  const card: At & { querySelector(selector: string): At | null } = {
    dataset: {},
    focus: () => moveTo(card),
    querySelector(selector) {
      const place = /data-place="(\w+)"/u.exec(selector)![1]!;
      return drawnAt(place) ? button(place) : null;
    },
  };
  Object.defineProperty(document, "activeElement", { configurable: true, get: now });
  onTestFinished(() => {
    Object.defineProperty(document, "activeElement", {
      ...{ configurable: true, writable: true, value: null },
    });
  });
  const view = await drawn({}, false, card);
  return {
    ...view,
    keyboard: () => {
      const one = now();
      if (one === body) return "nowhere";
      return one === draft ? "draft" : ((one as At).dataset.place ?? "card");
    },
    goes: (to: "draft" | "review" | "again") =>
      act(async () => moveTo(to === "draft" ? draft : button(to))),
  };
}
const C = "c".repeat(64);

it("#6501: the keyboard is on Review again once the routine was read again, and never on Run now", async () => {
  const view = await withKeyboard();
  await view.detail();
  await view.list({ text: "Count green pots only.", change: "c2" });
  await view.detail({ text: "Count green pots only.", runGuard: B });
  await view.goes("review");
  // It changes once more. Until that is read, nothing of either instruction stands there.
  await view.list({ text: "Count red pots only.", change: "c3" });
  expect([view.status(), view.keyboard(), view.buttons().length]).toEqual(["checking", "card", 0]);
  expect(view.all()).not.toMatch(/green|blue/u);
  await view.detail({ text: "Count red pots only.", runGuard: C });
  expect([view.status(), view.keyboard()]).toEqual(["held", "review"]);
  expect(view.said("run-review-text")).toBeNull();
  await view.press("Review");
  expect(view.said("run-review-text")).toBe("Count red pots only.");
  expect(view.keyboard()).toBe("card");
  expect(view.runs).toEqual([]);
});

it("#6501: Check again has the keyboard again when it is still needed, and else the card has it", async () => {
  const view = await withKeyboard();
  await act(async () => view.reads.at(-1)!.fail(new Error("No answer.")));
  await view.goes("again");
  await view.press("Check again");
  expect([view.status(), view.keyboard()]).toEqual(["checking", "card"]);
  await act(async () => view.reads.at(-1)!.fail(new Error("No answer.")));
  expect(view.keyboard()).toBe("again");
  await view.press("Check again");
  await view.detail();
  expect(view.button("Check again")).toBeUndefined();
  expect(view.keyboard()).toBe("card");
});

it("#6501: whoever went back to the draft while the routine was read again stays there", async () => {
  const view = await withKeyboard();
  await view.detail();
  await view.list({ text: "Count green pots only.", change: "c2" });
  await view.detail({ text: "Count green pots only.", runGuard: B });
  await view.goes("review");
  await view.list({ text: "Count red pots only.", change: "c3" });
  await view.goes("draft");
  await view.detail({ text: "Count red pots only.", runGuard: C });
  expect([view.status(), view.keyboard()]).toEqual(["held", "draft"]);
  // Nor does one more reading call it back.
  await view.list({ text: "Count pink pots only.", change: "c4" });
  await view.detail({ text: "Count pink pots only.", runGuard: "d".repeat(64) });
  expect(view.keyboard()).toBe("draft");
});

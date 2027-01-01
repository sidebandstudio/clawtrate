// The page of a routine held for its bot team's chat, on an engine that can check that chat (#6496):
// why it is paused, what is so now, and the one next step that works. The engine here is a stand-in
// that answers what each test gives it. Made-up routines.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type Routine,
  type RoutineTeamCheck,
  type Task,
} from "@clawtrate/core";
import { createElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ROUTINES_HOME, RoutinesView, type RoutinesNav } from "../src/routines/RoutinesView.tsx";
import { OpenSettings } from "../src/settings-close.ts";
import { act, create, drawnText, setUpRailWorld, textOf, type Instance } from "./rail-harness.ts";

// No page here: a dialog is drawn in place.
vi.mock("react-dom", async (actual) => ({
  ...(await actual<object>()),
  createPortal: (children: unknown) => children,
}));
setUpRailWorld();

/** The same as a person reads it: a link's words where they stand in the sentence. */
const inOrder = (node: Instance | string): string =>
  typeof node === "string"
    ? node
    : (node as Instance & { children: (Instance | string)[] }).children.map(inOrder).join("");

/** Sat Dec 26, noon in New York. */
const NOW = Date.UTC(2026, 11, 26, 17);
const DUE = Date.UTC(2026, 11, 26, 13);
const NEXT = Date.UTC(2026, 11, 27, 13);
beforeEach(() => void vi.spyOn(Date, "now").mockReturnValue(NOW));

const CHANGED =
  "The team or its chat changed. Check the original team chat before running this routine again.";
const GONE = "The original team chat is gone. Make a new routine in the team chat you want.";
const STILL = "Nothing changed. It's still paused.";
const DIDNT_START = "Its run due Sat Dec 26, 8:00 AM New York time didn't start.";
const HELD = `Paused. ${DIDNT_START} The team or its chat changed.`;
const daily = {
  ...{ kind: "cron" as const, everyMs: null, expr: "0 8 * * *" },
  ...{ tz: "America/New_York", at: null, name: null },
};
const held: Routine = {
  ...{ id: "r1", change: "c1", botId: "otto", name: "Morning check", enabled: false },
  ...{ pausedReason: "team", schedule: daily, payload: "agentTurn", text: "Look at the beds." },
  ...{ textCut: false, canRecreate: false, target: "other", sharedSessionKey: "garden" },
  ...{ delivery: "none", deliveryChannel: null, nextRunAt: null, lastRunAt: DUE + 900 },
  ...{ lastStatus: "error", lastFailure: "not-started", lastDueAt: DUE, lastError: CHANGED },
  ...{ runningAt: null, deleteAfterRun: false, gated: false, updatedAt: null },
};
const garden = { botId: "otto", key: "garden", title: "Garden" } as Task;
/** A newer chat of the same name. */
const newer = { ...garden, key: "garden-2" };

type Checked = Extract<RoutineTeamCheck, { status: "read" }>;
const chat = { key: "garden", botId: "otto", settled: false, mayReopen: false };
const refused = { refused: CHANGED };
const team: Checked = {
  ...{ status: "read", hold: { kind: "team", reason: CHANGED }, changes: [], chat },
  ...{ resume: refused, mayRun: false },
};
const settled: Checked = { ...team, chat: { ...chat, settled: true, mayReopen: true } };
const usable: Checked = { ...team, hold: null, resume: { at: NEXT }, mayRun: true };

function stateOf(
  routine: Routine = held,
  tasks: Task[] = [newer, garden],
  may: { admin?: boolean; operate?: boolean } = {},
): ClawtrateState {
  const { admin = true, operate = true } = may;
  const bots = ["Otto", "June", "Poppy"].map((name) => ({ id: name.toLowerCase(), name }));
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      ...{ status: "connected", canOperate: operate, canManage: admin, engine: true },
      ...{ scopes: [], gatewayId: "engine-1", connectedAt: 1, computer: "this Mac" },
    } as ConnectionState,
    bots: bots.map((bot) => ({ ...bot, role: "", status: "idle" }) as unknown as Bot),
    tasksByBot: { otto: tasks },
    routines: {
      ...initialState.routines,
      status: "loaded",
      schedulerOn: true,
      routines: [routine],
    },
  };
}

type Answer = (command: BridgeCommand) => unknown;
/** Where Settings was opened. */
const settings: unknown[][] = [];

/** The page of the routine, on an engine that answers its check with `check`. */
async function shown(
  check: RoutineTeamCheck | Error | Promise<RoutineTeamCheck>,
  { state: first = stateOf(), narrow = false, answer = (() => undefined) as Answer } = {},
) {
  let state = first;
  let now: RoutineTeamCheck | Error | Promise<RoutineTeamCheck> = check;
  const sent: BridgeCommand[] = [];
  const chats: string[] = [];
  const focused: string[] = [];
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      sent.push(command);
      if (command.type === "readRoutineTeam") {
        if (now instanceof Error) throw now;
        return now;
      }
      const given = answer(command);
      if (given instanceof Error) throw given;
      if (given !== undefined) return given;
      if (command.type === "readUnreadRoutines") return [];
      if (command.type === "readRoutineRuns") return { runs: [], nextOffset: null };
      return new Promise(() => {});
    },
  } as unknown as ClawtrateBridge;
  const nav: RoutinesNav = { ...ROUTINES_HOME, routine: "r1" };
  const element = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(
        OpenSettings.Provider,
        { value: (...at: unknown[]) => void settings.push(at) },
        createElement(RoutinesView, {
          ...{ state, nav, owner: "engine-1", narrow, phone: narrow },
          onNav: () => {},
          onClose: () => {},
          onOpenTask: (botId: string, key: string) => void chats.push(`${botId}:${key}`),
          reading: { shown: true, kept: new Set<string>(), read: () => {} },
        }),
      ),
    });
  const createNodeMock = ({ type }: { type: string }) => ({
    ...{ focus: () => void focused.push(type), contains: () => false, style: {}, dataset: {} },
    ...{ closest: () => null, querySelector: () => null, querySelectorAll: () => [] },
    ...{ addEventListener: () => {}, removeEventListener: () => {} },
    ...{ showModal: () => {}, close: () => {}, hasAttribute: () => false },
    getClientRects: () => [],
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => void (tree = create(element(), { createNodeMock })));
  const draw = () => act(async () => tree.update(element()));
  const all = (id: string) =>
    tree.root.findAll((node) => typeof node.type === "string" && node.props["data-testid"] === id);
  const buttons = (id: string) =>
    all(id).flatMap((each) => each.findAll(({ type }) => type === "button"));
  return {
    ...{ sent, chats, focused, draw, all },
    words: () =>
      all("routine-state").map((each) => each.findAll(({ type }) => type === "p").map(textOf))[0],
    /** The section's buttons in order, the primary one marked. */
    steps: () =>
      buttons("routine-state").map(
        (each) => `${each.props["data-variant"] === "primary" ? "* " : ""}${textOf(each)}`,
      ),
    header: () => buttons("routine-actions").map((each) => textOf(each)),
    notes: () => [...all("switch-note"), ...all("run-note")].map(textOf),
    text: () => drawnText(tree.root),
    press: async (label: string) => {
      const button = buttons("routine-state").find((each) => textOf(each) === label)!;
      await act(async () => (button.props.onClick as () => void)());
      await draw();
    },
    answers: (next: typeof now) => void (now = next),
    become: (next: ClawtrateState) => {
      state = next;
      return draw();
    },
    checks: () => sent.filter(({ type }) => type === "readRoutineTeam").length,
    writes: () =>
      sent.filter(({ type }) => /^(?:set|run|restore|create|update|remove|confirm)/u.test(type)),
  };
}

describe("a held team routine's page, where the engine can check its chat", () => {
  it("#6496: says which run didn't start, what changed and that it waits for its team, with Review changes to its very chat", async () => {
    const changes: Checked["changes"] = [
      ...[{ kind: "left" as const, botId: "june" }],
      ...[{ kind: "job" as const, botId: "poppy" }, { kind: "goal" as const }],
    ];
    const view = await shown({ ...team, changes });
    expect(view.words()).toEqual([
      HELD,
      "June isn't in the team now. What Poppy does in the team changed. What the team is for changed. It can't run until the team is as it was.",
    ]);
    expect(view.steps()).toEqual(["* Review changes"]);
    // Resume and Run once now would only be refused.
    expect(view.header()).toEqual(["Edit", ""]);
    await view.press("Review changes");
    expect(view.chats).toEqual(["otto:garden"]);
    expect(view.writes()).toEqual([]);
  });

  it("#6496: says a run didn't start only where the record has that run and that it never started", async () => {
    const { lastDueAt: _, ...undated } = held;
    for (const routine of [
      undated,
      { ...held, lastFailure: "other" as const, lastError: "Something else went wrong." },
      { ...held, lastStatus: "ok" as const, lastError: null },
    ])
      expect((await shown(team, { state: stateOf(routine as Routine) })).words()![0]).toBe(
        "Paused. The team or its chat changed.",
      );
  });

  it("#6496: a settled chat is reopened by its own id, and the routine stays paused until Resume", async () => {
    const view = await shown(settled, {
      state: stateOf(held, [newer]),
      answer: ({ type }) => {
        if (type !== "restoreTask") return undefined;
        view.answers(usable);
        return null;
      },
    });
    expect(view.words()).toEqual([HELD, "Its original chat is settled."]);
    expect(view.steps()).toEqual(["* Reopen original chat"]);
    await view.press("Reopen original chat");
    expect(view.writes()).toEqual([
      { type: "restoreTask", key: "garden", stamp: { gatewayId: "engine-1", target: 0 } },
    ]);
    expect(view.checks()).toBe(2);
    expect(view.focused.at(-1)).toBe("section");
    await view.become(stateOf());
    expect(view.steps()).toEqual(["* Resume schedule", "Run once now", "Open original chat"]);
    expect(view.chats).toEqual([]);
  });

  it("#6496: a reopen that fails says so once and offers it again", async () => {
    const view = await shown(settled, {
      answer: ({ type }) => (type === "restoreTask" ? new Error("Not here.") : undefined),
    });
    await view.press("Reopen original chat");
    expect(view.words()!.at(-1)).toBe("Couldn't reopen the original chat. Not here.");
    expect(view.steps()[0]).toBe("* Reopen original chat");
    expect(view.checks()).toBe(2);
  });

  it("#6496: Resume names its next date and zone, Run once now that it stays paused, and each goes only as pressed", async () => {
    const view = await shown(usable, { answer: () => undefined });
    expect(view.words()).toEqual([
      `Paused. ${DIDNT_START} The team or its chat had changed.`,
      "The original team chat can be used again. Resume runs it next Sun Dec 27, 8:00 AM New York time. It sends nothing for the time it was paused. Run once now leaves it paused.",
    ]);
    expect(view.writes()).toEqual([]);
    await view.press("Resume schedule");
    expect(view.writes()).toMatchObject([
      { type: "setRoutineEnabled", id: "r1", enabled: true, ifChange: "c1" },
    ]);
    const once = await shown(usable, {
      answer: ({ type }) =>
        type === "runRoutineNow" ? { status: "started", runId: "manual" } : undefined,
    });
    await once.press("Run once now");
    expect(once.writes()).toMatchObject([{ type: "runRoutineNow", id: "r1" }]);
    expect(once.checks()).toBe(1);
    expect(once.words()![0]).toContain("Paused.");
    expect(once.steps()[0]).toBe("* Resume schedule");
  });

  it("#6496: a press refused because the chat changed again checks it, and gives its reason once", async () => {
    for (const [label, type] of [
      ["Resume schedule", "setRoutineEnabled"],
      ["Run once now", "runRoutineNow"],
    ] as const) {
      const view = await shown(usable, {
        answer: (command) => {
          if (command.type !== type) return undefined;
          view.answers(settled);
          return { status: "refused", error: CHANGED };
        },
      });
      await view.press(label);
      expect(view.notes()).toEqual([STILL]);
      expect(view.words()).toEqual([HELD, "Its original chat is settled."]);
      expect(view.steps()[0]).toBe("* Reopen original chat");
      expect(view.text()).not.toContain(CHANGED);
    }
  });

  it("#6496: a press nobody can confirm, or that lost to another change, keeps its own words", async () => {
    for (const [result, words] of [
      [{ status: "unknown", error: "No answer." }, "Not confirmed. No answer."],
      [{ status: "conflict" }, "Couldn't resume: it changed meanwhile."],
      [{ status: "refused", error: "Otto isn't ready." }, "Couldn't resume: Otto isn't ready."],
    ] as const) {
      const view = await shown(usable, {
        answer: ({ type }) => (type === "setRoutineEnabled" ? result : undefined),
      });
      await view.press("Resume schedule");
      expect(view.notes()).toEqual([words]);
      expect(view.checks()).toBe(2);
    }
  });

  it("#6496: a one-time routine can only be run once by hand", async () => {
    const at = {
      ...daily,
      kind: "at" as const,
      expr: null,
      tz: null,
      at: new Date(DUE).toISOString(),
    };
    const past = "It has already run at that time.";
    const view = await shown(
      { ...usable, resume: { refused: past } },
      { state: stateOf({ ...held, schedule: at }) },
    );
    expect(view.words()![1]).toBe(
      "The original team chat can be used again. Its one time has passed, so it can't be resumed. Run once now leaves it paused.",
    );
    expect(view.text()).not.toContain(past);
    expect(view.steps()).toEqual(["* Run once now", "Open original chat"]);
  });

  it("#8015: a read-only device never suggests resuming a one-time team routine after its time", async () => {
    const schedule = {
      ...daily,
      kind: "at" as const,
      expr: null,
      tz: null,
      at: new Date(DUE).toISOString(),
    };
    const view = await shown(
      { ...usable, resume: { refused: "not allowed" }, mayRun: false },
      { state: stateOf({ ...held, schedule }, [garden], { admin: false, operate: false }) },
    );
    expect(view.words()![1]).toBe(
      "The original team chat can be used again. Its one time has passed, so it can't be resumed.",
    );
    expect(view.steps()).toEqual(["Open original chat"]);
    expect(view.writes()).toEqual([]);
  });

  it("#8020: a page whose team check failed offers no Resume for a one-time routine after its time", async () => {
    const at = (ms: number) => ({
      ...daily,
      ...{ kind: "at" as const, expr: null, tz: null, at: new Date(ms).toISOString() },
    });
    for (const [due, header] of [
      [DUE, ["Run once now", "Edit", ""]],
      [NEXT, ["Run once now", "Resume", "Edit", ""]],
    ] as const) {
      const state = stateOf({ ...held, schedule: at(due) });
      const view = await shown(new Error("Not connected."), { state });
      expect(view.header()).toEqual(header);
    }
  });

  it("#6496: a team that is gone for good gives the engine's words and nothing to press that would fail", async () => {
    const view = await shown(
      { ...team, hold: { kind: "team-lost", reason: GONE }, chat: null, resume: { refused: GONE } },
      { state: stateOf({ ...held, pausedReason: "team-lost", lastError: GONE }) },
    );
    expect(view.words()).toEqual([`Paused. ${DIDNT_START} ${GONE}`]);
    expect(view.steps()).toEqual([]);
    expect(view.header()).toEqual(["Edit", ""]);
  });

  it("#6496: a removed team's settled chat isn't offered to be reopened", async () => {
    const view = await shown({ ...settled, changes: [{ kind: "removed" }] });
    expect(view.words()![1]).toBe(
      "Its original chat is settled. Its team was removed. It can't run until the team is as it was.",
    );
    expect(view.steps()).toEqual(["* Review changes"]);
  });

  it("#6496: someone who may only look is told who can go on, and rights that go take the buttons along", async () => {
    const view = await shown(usable);
    expect(view.steps()).toHaveLength(3);
    view.answers({ ...usable, resume: { refused: "not allowed" }, mayRun: false });
    await view.become(stateOf(held, [garden], { admin: false, operate: false }));
    expect(view.words()![1]).toBe(
      "The original team chat can be used again. Someone who can change this routine can resume it.",
    );
    expect(view.steps()).toEqual(["Open original chat"]);
    expect(view.text()).not.toContain("not allowed");
    const closed = { ...settled, chat: { ...settled.chat!, mayReopen: false } };
    const looks = await shown(closed, { state: stateOf(held, [newer], { admin: false }) });
    expect(looks.words()![1]).toBe("Its original chat is settled. You can't reopen it here.");
    expect(looks.steps()).toEqual([]);
  });

  it("#6496: a chat that isn't among the person's is never swapped for a newer one of its name", async () => {
    const view = await shown(team, { state: stateOf(held, [newer]) });
    expect(view.steps()).toEqual([]);
    expect(view.text()).not.toContain("Garden");
  });

  it("#6496: it is checked again once its team changes, its chat is back, or its next time has passed", async () => {
    const view = await shown(team);
    const teamAt = (revision: number) =>
      ({ ...stateOf(), botTeams: [{ id: "t1", revision }] }) as unknown as ClawtrateState;
    await view.become(teamAt(1));
    await view.become(teamAt(2));
    expect(view.checks()).toBe(3);
    await view.become(stateOf(held, [newer]));
    expect(view.checks()).toBe(4);
    const late = await shown({ ...usable, resume: { at: NOW - 1 } });
    expect(late.checks()).toBe(2);
  });

  it("#6496: while it is checked, no press that may fail is offered, and the last answer stays on a later check", async () => {
    const view = await shown(team);
    let settle!: (check: RoutineTeamCheck) => void;
    view.answers(new Promise<RoutineTeamCheck>((resolve) => (settle = resolve)));
    await view.become(stateOf(held, [garden], { operate: false }));
    expect(view.steps()).toEqual(["* Review changes"]);
    await act(async () => settle(usable));
    expect(view.steps()[0]).toBe("* Resume schedule");
    const waiting = await shown(new Promise(() => {}) as never);
    expect(waiting.words()).toEqual([HELD]);
    expect([waiting.steps(), waiting.header()]).toEqual([[], ["Edit", ""]]);
  });

  it("#6658: a teammate that may be reached by its lead again, or can work again, is checked at once and brings Resume", async () => {
    const [otto, june, poppy] = stateOf().bots;
    const withJune = (fields: Partial<Bot>): ClawtrateState => ({
      ...stateOf(),
      bots: [otto!, { ...june!, ...fields }, poppy!],
    });
    for (const gone of [
      { closedTo: ["otto"] },
      { closedTo: "all" as const },
      { worksOn: "elsewhere" },
      { missingFolder: "~/bots/june" },
      { needsSubscription: true as const },
      { needsModel: true as const },
      { arriving: true as const },
    ]) {
      const view = await shown(team, { state: withJune(gone) });
      expect(view.steps()).toEqual(["* Review changes"]);
      view.answers(usable);
      // Its name and its last run say nothing of that.
      await view.become(withJune({ ...gone, name: "Juniper", usedAt: NOW }));
      expect(view.checks()).toBe(1);
      await view.become(withJune({}));
      expect(view.checks(), JSON.stringify(gone)).toBe(2);
      expect(view.steps()[0]).toBe("* Resume schedule");
      expect(view.writes()).toEqual([]);
    }
    // One that was deleted and is put back.
    const view = await shown(team, { state: { ...stateOf(), bots: [otto!, poppy!] } });
    view.answers(usable);
    await view.become(stateOf());
    expect(view.steps()[0]).toBe("* Resume schedule");
  });

  it("#6658: its bot moved to an agent that runs here is checked at once and brings Resume", async () => {
    const onAgent = (primary: string) =>
      ({
        ...stateOf(),
        accounts: { ...initialState.accounts, bindings: [{ botId: "otto", primary }] },
      }) as unknown as ClawtrateState;
    const refusal = "This version of Clawtrate can't run that agent.";
    const view = await shown(
      { ...usable, resume: { refused: refusal }, mayRun: false },
      { state: onAgent("copilot/default@copilot") },
    );
    expect(view.words()![1]).toContain(refusal);
    expect(view.steps()).toEqual(["Open original chat"]);
    view.answers(usable);
    await view.become(onAgent("codex/default@codex"));
    expect(view.checks()).toBe(2);
    expect(view.text()).not.toContain(refusal);
    expect(view.steps()[0]).toBe("* Resume schedule");
  });

  it("#6658: a one-time routine whose time is still to come says why Resume is refused, and one whose time has passed that it has", async () => {
    const unsupported = "This version of Clawtrate can't run that agent.";
    const check = { ...usable, resume: { refused: unsupported }, mayRun: false };
    const passed = "Its one time has passed, so it can't be resumed.";
    const base = { ...daily, kind: "at" as const, expr: null, tz: null };
    for (const [at, says, not] of [
      [NEXT, unsupported, passed],
      [DUE, passed, unsupported],
    ] as const) {
      const schedule = { ...base, at: new Date(at).toISOString() };
      const view = await shown(check, { state: stateOf({ ...held, schedule }) });
      expect(view.words()![1]).toBe(`The original team chat can be used again. ${says}`);
      expect(view.text()).not.toContain(not);
      expect(view.steps()).toEqual(["Open original chat"]);
    }
  });

  it("#6658: a check that fails keeps the page's own words and buttons, says so, and can be tried again", async () => {
    for (const narrow of [false, true]) {
      const view = await shown(new Error("Not connected."), { narrow });
      const failed = () => view.all("read-error");
      const retry = async () => {
        const [button] = failed()[0]!.findAll(({ type }) => type === "button");
        await act(async () => (button!.props.onClick as () => void)());
        await view.draw();
      };
      expect(view.text()).toContain(`Paused. ${CHANGED}`);
      expect(view.steps()).toEqual(["Open chat"]);
      expect(view.header()).toEqual(
        narrow ? ["Run once now", ""] : ["Run once now", "Resume", "Edit", ""],
      );
      expect(failed().map(textOf)).toEqual([
        "Couldn't check the original team chat. Not connected. Try again",
      ]);
      // It fails again, and is offered again.
      await retry();
      expect([view.checks(), failed().length]).toEqual([2, 1]);
      // Its button went with the answer: the keyboard is at the heading.
      expect(view.focused.at(-1)).toBe("h1");
      view.answers(usable);
      await retry();
      expect([view.checks(), failed().length]).toEqual([3, 0]);
      expect(view.steps()[0]).toBe("* Resume schedule");
      expect(view.writes()).toEqual([]);
    }
  });

  it("#6496: an engine that can't check leaves the page and its buttons as before", async () => {
    for (const check of [{ status: "unsupported" } as const, { status: "not-held" } as const])
      for (const narrow of [false, true]) {
        const view = await shown(check, { narrow });
        expect(view.text()).toContain(`Paused. ${CHANGED}`);
        expect(view.all("read-error")).toEqual([]);
        expect(view.steps()).toEqual(["Open chat"]);
        expect(view.header()).toEqual(
          narrow ? ["Run once now", ""] : ["Run once now", "Resume", "Edit", ""],
        );
      }
  });
});

it("#6496: Keep using this team shows the reviewed chat and lead, then asks again when the team changed", async () => {
  const confirmation = { chat: "Garden", lead: "Otto", proof: "first" };
  const checked: Checked = {
    ...team,
    chat: null,
    hold: { kind: "team-lost", reason: GONE },
    confirmation,
  };
  const view = await shown(checked, {
    answer: (command) =>
      command.type === "confirmRoutineTeam"
        ? { status: "refused", error: "Check the team again." }
        : undefined,
  });
  expect(view.words()?.join(" ")).toContain(
    "Check the team before this runs again. It posts in Garden, and Otto leads. The team may have changed since you scheduled it.",
  );
  expect(view.steps()).toEqual(["* Keep using this team"]);
  let settle!: (check: RoutineTeamCheck) => void;
  view.answers(new Promise<RoutineTeamCheck>((resolve) => (settle = resolve)));
  await view.press("Keep using this team");
  expect(view.writes()).toMatchObject([{ type: "confirmRoutineTeam", id: "r1", proof: "first" }]);
  expect(view.steps()).toEqual([]);
  await act(async () =>
    settle({ ...checked, confirmation: { ...confirmation, lead: "June", proof: "second" } }),
  );
  expect(view.words()?.join(" ")).toContain("June leads.");
  expect(view.steps()).toEqual(["* Keep using this team"]);
  await view.press("Keep using this team");
  expect(view.writes()[1]).toMatchObject({ type: "confirmRoutineTeam", proof: "second" });
});

const { pausedReason: _hold, lastFailure: _failure, lastDueAt: _due, ...plain } = held;
const paused = { ...plain, lastRunAt: null, lastStatus: null, lastError: null };
const needsReview = { ...paused, unconfirmedTeam: true as const };
const unknown = "The original team chat couldn't be confirmed, so nothing was sent.";
const lost: Checked = { ...team, chat: null, hold: { kind: "team-lost", reason: unknown } };

it("#6775: keeping a personally paused routine's team confirms only the chat and says it stays paused", async () => {
  const confirmation = { chat: "Garden", lead: "Otto", proof: "reviewed" };
  const view = await shown(
    { ...lost, confirmation },
    {
      state: stateOf(needsReview),
      answer: (command) =>
        command.type === "confirmRoutineTeam" ? { status: "saved", routine: paused } : undefined,
    },
  );
  expect(view.words()?.join(" ")).toContain(
    "Keeping this team leaves the routine paused. It posts in Garden, and Otto leads.",
  );
  expect(view.text()).not.toContain("Make a new routine");
  expect(view.steps()).toEqual(["* Keep using this team"]);
  expect(view.header()).toEqual(["Edit", ""]);
  await view.press("Keep using this team");
  await view.become(stateOf(paused));
  expect(view.writes()).toMatchObject([
    { type: "confirmRoutineTeam", id: "r1", proof: "reviewed" },
  ]);
  const notice = view.all("routine-notice-band")[0]!;
  expect(drawnText(notice)).toContain("Team confirmed. The routine is still paused.");
  const dismiss = notice.findAllByProps({ "aria-label": "Dismiss notice" })[0]!;
  await act(async () => (dismiss.props.onClick as () => void)());
  expect(view.all("routine-notice-band")).toHaveLength(0);
  expect(view.text()).toContain("Paused. It won't run until resumed.");
  expect(view.header()).toEqual(["Run once now", "Resume", "Edit", ""]);
});

it("#6709: a personally paused team routine names no chat until its team is confirmed, then stays paused and opens its own", async () => {
  const confirmation = { chat: "Garden", lead: "Otto", proof: "reviewed" };
  for (const narrow of [false, true])
    for (const target of ["other", "isolated"] as const) {
      const view = await shown(
        { ...lost, confirmation },
        {
          ...{ narrow, state: stateOf({ ...needsReview, target }) },
          answer: (command) =>
            command.type === "confirmRoutineTeam"
              ? { status: "saved", routine: paused }
              : undefined,
        },
      );
      // Where it would answer isn't known: only the team's own question stands there.
      const places = () => [...view.all("routine-task"), ...view.all("routine-next-answer")];
      expect(places().map(textOf)).toEqual([]);
      expect(view.text()).not.toMatch(/Runs in|The next answer|Open latest chat/u);
      expect(view.steps()).toEqual(["* Keep using this team"]);

      await view.press("Keep using this team");
      await view.become(stateOf(paused));
      expect(view.writes()).toMatchObject([
        { type: "confirmRoutineTeam", id: "r1", proof: "reviewed" },
      ]);
      expect(view.text()).toContain("Paused. It won't run until resumed.");
      expect(places().map((each) => drawnText(each))).toEqual([
        expect.stringMatching(/Runs in.*Garden/u),
      ]);
      // Another chat has the same name and stands first in the list.
      await act(async () => (places()[0]!.props.onClick as () => void)());
      expect(view.chats).toEqual(["otto:garden"]);
      expect(view.writes()).toHaveLength(1);
    }
});

it("#6775: only a team check without confirmation advises a new routine on the page", async () => {
  for (const item of [needsReview, { ...held, pausedReason: "team-lost" as const }]) {
    const view = await shown(lost, { state: stateOf(item), narrow: true });
    expect(view.words()?.join(" ")).toContain(
      `${unknown} Make a new routine in the team chat you want.`,
    );
    expect(view.steps()).toEqual([]);
    expect(view.header()).toEqual([""]);
  }
});

it("#6658: a first check that failed is tried again on the page, and then offers Keep using this team", async () => {
  const confirmation = { chat: "Garden", lead: "Otto", proof: "reviewed" };
  for (const routine of [needsReview, { ...held, pausedReason: "team-lost" as const }]) {
    const view = await shown(new Error("Not connected."), { state: stateOf(routine) });
    const [failed] = view.all("read-error");
    expect(textOf(failed!)).toContain("Couldn't check the original team chat.");
    expect(view.text()).not.toContain("Keep using this team");
    view.answers({ ...lost, confirmation });
    const [again] = failed!.findAll(({ type }) => type === "button");
    await act(async () => (again!.props.onClick as () => void)());
    expect(view.all("read-error")).toEqual([]);
    expect(view.steps()).toEqual(["* Keep using this team"]);
    expect(view.writes()).toEqual([]);
  }
});

it("#6762: before saving, a held routine names the helper that changed", async () => {
  const original = {
    ...garden,
    teamChat: { teamId: "garden", route: "lead" as const, botIds: ["otto", "june"], atWork: false },
  };
  const changes: Checked["changes"] = [
    { kind: "left", botId: "june" },
    { kind: "joined", botId: "poppy" },
  ];
  const view = await shown({ ...team, changes }, { state: stateOf(held, [newer, original]) });
  const edit = view
    .all("routine-actions")[0]!
    .findAll((node) => node.type === "button" && textOf(node) === "Edit")[0]!;
  await act(async () => (edit.props.onClick as () => void)());
  const summary = drawnText(view.all("routine-summary")[0]!);
  expect(summary).toContain("This can't run because its team changed: June left and Poppy joined.");
  expect(summary).not.toContain("The next answer will be");
  expect(view.writes()).toEqual([]);
});

describe("#6762: the line above Save, for a routine that is still on", () => {
  const on: Routine = {
    ...held,
    ...{ enabled: true, nextRunAt: NEXT, lastStatus: "ok", lastError: null },
  };
  delete on.pausedReason;
  delete on.lastFailure;
  const teamChat = {
    ...{ teamId: "garden", route: "lead" as const, botIds: ["otto", "june"], atWork: false },
  };
  /** Edit pressed on its page, on an engine that answers `check`: the line, and its links. */
  const editing = async (
    check: Parameters<typeof shown>[0],
    chat: Task = { ...garden, teamChat },
    given: Routine = on,
  ) => {
    settings.length = 0;
    const view = await shown(check, { state: stateOf(given, [newer, chat]) });
    const edit = view
      .all("routine-actions")[0]!
      .findAll((node) => node.type === "button" && textOf(node) === "Edit")[0]!;
    await act(async () => (edit.props.onClick as () => void)());
    const links = () => view.all("routine-summary")[0]!.findAll((node) => node.type === "button");
    return {
      ...view,
      line: () => inOrder(view.all("routine-summary")[0]!).trim(),
      links: () => links().map(textOf),
      follow: (name: string) =>
        act(async () =>
          (links().find((node) => textOf(node) === name)!.props.onClick as () => void)(),
        ),
    };
  };
  const PROMISE = "The next answer will be";
  const BACK = "Put the team back as it was in Bot teams, or make a new routine.";

  it("#6762: with nothing changed it says where the next answer will be, once the engine has said so", async () => {
    let say!: (check: RoutineTeamCheck) => void;
    const view = await editing(new Promise<RoutineTeamCheck>((done) => (say = done)));
    expect(view.line()).toContain("It uses “Garden”, with Otto and June.");
    expect(view.line()).not.toContain(PROMISE);
    await act(async () => say({ status: "not-held" }));
    expect(view.line()).toBe(
      `${PROMISE} in “Garden”, with Otto and June. The run may wait for approval. Bot settings`,
    );
    expect(view.links()).toEqual(["Bot settings"]);
    expect(view.sent).toContainEqual({ type: "readRoutineTeam", id: "r1", next: true });
    expect(view.writes()).toEqual([]);
  });

  const swap: Checked["changes"] = [
    { kind: "left", botId: "june" },
    { kind: "joined", botId: "poppy" },
  ];
  it.each<[string, Checked["changes"], string]>([
    ["a helper was replaced", swap, "its team changed: June left and Poppy joined"],
    ["a bot left", swap.slice(0, 1), "its team changed: June left"],
    ["a bot joined", swap.slice(1), "its team changed: Poppy joined"],
    ["another bot leads", [{ kind: "lead", botId: "june" }], "Otto no longer leads the team"],
    ["a bot's job changed", [{ kind: "job", botId: "june" }], "June's job in the team changed"],
    ["the goal changed", [{ kind: "goal" }], "the team's goal changed"],
    ["the route changed", [{ kind: "route" }], "the team's Messages setting changed"],
    [
      "several things changed",
      [{ kind: "lead", botId: "june" }, ...swap, { kind: "goal" }],
      "Otto no longer leads the team and more changed",
    ],
    [
      "a replaced helper isn't all",
      [...swap, { kind: "route" }],
      "its team changed: June left and Poppy joined, and more changed",
    ],
  ])(
    "#6762: when %s it gives that one reason and what to do, and nothing else",
    async (_what, changes, why) => {
      const view = await editing({ ...team, changes });
      expect(view.line()).toBe(`This can't run because ${why}. ${BACK}`);
      expect(view.links()).toEqual(["Bot teams"]);
      await view.follow("Bot teams");
      expect(settings).toEqual([["teams", false, "garden"]]);
      // The form would stand over Settings.
      expect(view.all("routine-summary")).toEqual([]);
      expect(view.writes()).toEqual([]);
    },
  );

  it("#6762: with its team removed, or its chat gone, it says so and to make a new one, with no link", async () => {
    // A removed team's chat has no team on it any more.
    const removed = await editing({ ...team, changes: [{ kind: "removed" }] }, garden);
    expect(removed.line()).toBe("This can't run because its team was removed. Make a new routine.");
    const hold = { kind: "team-lost" as const, reason: GONE };
    const lost = await editing({ ...team, hold, chat: null });
    expect(lost.line()).toBe(
      "This can't run because its team chat is gone or couldn't be confirmed. Make a new routine.",
    );
    for (const view of [removed, lost]) expect(view.links()).toEqual([]);
  });

  it("#6762: long or many names never crowd out what to do", async () => {
    const changes: Checked["changes"] = [
      { kind: "left", botId: "june" },
      { kind: "left", botId: "otto" },
      { kind: "left", botId: "gone-1" },
      { kind: "joined", botId: "poppy" },
    ];
    const view = await editing({ ...team, changes });
    expect(view.line()).toBe(
      `This can't run because its team changed: 3 bots left and Poppy joined. ${BACK}`,
    );
    const title = "Review of all regional deliveries and outstanding orders";
    const long = await editing({ status: "not-held" }, { ...garden, title, teamChat });
    expect(long.line()).toContain("in “Review of all regional…”, with Otto and June.");
  });

  it("#6762: a team the engine only wants confirmed is kept from here, by the page's own press", async () => {
    const confirmation = { proof: "review-1", chat: "Garden", lead: "Otto" };
    const hold = { kind: "team-lost" as const, reason: GONE };
    const view = await editing({ ...team, hold, confirmation });
    expect(view.line()).toBe(
      "Check the team before this runs again: Otto and June. Keep using this team",
    );
    expect(view.links()).toEqual(["Keep using this team"]);
    expect(view.writes()).toEqual([]);
    await view.follow("Keep using this team");
    expect(view.writes()).toMatchObject([
      { type: "confirmRoutineTeam", id: "r1", proof: "review-1" },
    ]);
    // The form is left first: what it confirms changes the routine under it.
    expect(view.all("routine-summary")).toEqual([]);
  });

  it("#6762: a settled chat, a change with no kind and an engine that can't say each say only what is known", async () => {
    const shut = await editing({ ...team, chat: { ...chat, settled: true } });
    expect(shut.line()).toBe(
      "This can't run because its team chat is settled. Reopen the chat, or make a new routine.",
    );
    const other = await editing(team);
    expect(other.line()).toBe(
      "This can't run because its team or chat changed. Check the team in Bot teams, or make a new routine.",
    );
    for (const check of [{ status: "unsupported" } as const, new Error("Not connected.")]) {
      const view = await editing(check);
      expect(view.line()).toContain("It uses “Garden”, with Otto and June.");
      expect(view.line()).not.toContain("can't run");
      expect(view.line()).not.toContain(PROMISE);
    }
  });

  it("#6762: a team that changes while the editor is open takes the promise back", async () => {
    const view = await editing({ status: "not-held" });
    expect(view.line()).toContain(PROMISE);
    view.answers({ ...team, changes: [{ kind: "route" }] });
    const next = stateOf(on, [newer, { ...garden, teamChat }]);
    await view.become({
      ...next,
      botTeams: [{ id: "garden", name: "Garden", revision: 2, members: [] } as never],
    });
    expect(view.line()).toBe(`This can't run because the team's Messages setting changed. ${BACK}`);
  });
});

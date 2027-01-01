// Update for an OpenCode too old for a bot, as its row carries it: the button and what it says while
// the update waits for bots at work or runs, and after one that failed, the person's own command behind Other ways, the line
// for a copy from Homebrew, and who sees none of it; on the first-run page and on a failed run's card.
import {
  CONNECTION_CHANGED,
  emptyActivity,
  helloStamp,
  initialAccountsState,
  initialState,
  newRun,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ConnectionState,
  type EngineAgent,
  type Run,
  type TaskStatus,
  type Transcript,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { CardEnvContext, type CardEnv } from "../src/cards/context.tsx";
import { RunEnding } from "../src/LiveTurn.tsx";
import { agentUpdate, updateByHand } from "../src/setup/agent-update.ts";
import { AgentUpdate, FirstRun } from "../src/setup/FirstRun.tsx";
import { act, create, setUpRailWorld, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();

const COMMAND = "the person's own command";
const UPDATING = "Updating OpenCode…";
const FAILED = "OpenCode didn't update.";
const BY_HAND = "After the update, press Check again.";
const HOMEBREW = "Homebrew offers OpenCode 2, but bots need OpenCode 1.";

const old: EngineAgent = {
  ...{ agent: "opencode", state: "ready", programNeeds: "runs" },
  ...{ canUpdate: true, updateCommand: COMMAND },
  ...{ canInstall: true, canSignIn: false, installCommand: null },
  ...{ installing: false, installUnfinished: false, signingIn: false, lastSignIn: null },
};
const { canUpdate: _canUpdate, ...byHand } = old;
/** As an engine from before `updateTo` has one it can't tell how it was installed. */
const { updateCommand: _updateCommand, ...untold } = byHand;
const ahead = { ...untold, homebrewAhead: true as const };
const unknown = { ...untold, updateTo: "1.19.6" };
const YOURSELF = "Clawtrate can't update this copy of OpenCode to version 1.19.6.";

const connection: ConnectionState = {
  ...initialState.connection,
  ...{ status: "connected", engine: true, computer: "this Mac", gatewayId: "engine-a" },
  ...{ canOperate: true, canManage: true },
};

type End = { result: "installed" } | { result: "failed"; reason: "installer-failed" };

/** A bot by name, what it runs on, the computer it works on when that is another, its tasks. */
type AtWork = [name: string, provider: string, worksOn: string | undefined, ...tasks: TaskStatus[]];

/** `children` drawn with OpenCode's row as given; each update pressed ends when the test says. */
async function drawn(
  row: EngineAgent,
  children: ReactNode,
  more: Partial<ConnectionState> = {},
  atWork: AtWork[] = [["ada", row.agent, undefined]],
) {
  let state = {
    ...{ ...initialState, connection: { ...connection, ...more }, engineAgents: [row] },
    bots: atWork.map(([name, , worksOn]) => ({
      ...{ id: name, name },
      ...(worksOn !== undefined && { worksOn }),
    })) as Bot[],
    tasksByBot: Object.fromEntries(
      atWork.map(([name, , , ...tasks]) => [name, tasks.map((status) => ({ status }))]),
    ) as never,
    accounts: {
      ...initialAccountsState,
      bindings: atWork.map(([botId, provider]) => ({
        ...{ botId, provider, account: `${provider}:${provider}` },
      })) as never,
    },
  };
  const sent: BridgeCommand[] = [];
  const ends: { resolve(end: End): void; reject(error: Error): void }[] = [];
  const listeners = new Set<() => void>();
  const bridge = {
    info: { kind: "desktop", version: "0.1.0" },
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    send: () => {},
    invoke: (command: BridgeCommand) => {
      sent.push(command);
      return new Promise((resolve, reject) => ends.push({ resolve, reject } as never));
    },
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
  });
  const texts = (type: string) =>
    tree.root.findAll((node) => node.type === type).map((node) => textOf(node));
  return {
    sent,
    buttons: () => texts("button"),
    lines: () => texts("p"),
    states: () => texts("span"),
    folds: () => texts("summary"),
    /** The blocks drawn with nothing in them. */
    empty: () =>
      tree.root.findAll(
        (node) =>
          node.type === "div" &&
          textOf(node) === "" &&
          node.findAll((each) => typeof each.type === "string").length === 1,
      ).length,
    commands: () =>
      tree.root
        .findAll((node) => node.type === "code")
        .map((node) => node.findAll((each) => each.props.className === "command-word"))
        .map((words) => words.map(textOf).join(" ")),
    press: (name: string) =>
      act(async () => {
        const all = tree.root.findAll((node) => node.type === "button" && textOf(node) === name);
        (all[0]!.props.onClick as () => void)();
      }),
    end: (end: End) => act(async () => ends.shift()!.resolve(end)),
    /** The connection is gone before the update's answer. */
    cutOff: (why = "not connected") => act(async () => ends.shift()!.reject(new Error(why))),
    move: () =>
      act(async () => {
        state = {
          ...state,
          connection: { ...state.connection, gatewayId: "engine-b", target: 5, hello: 9 },
        };
        for (const listener of listeners) listener();
      }),
    joinsAgain: () =>
      act(async () => {
        const { hello } = state.connection;
        state = { ...state, connection: { ...state.connection, hello: hello + 1 } };
        for (const listener of listeners) listener();
      }),
    /** The engine says OpenCode's row is now `next`. */
    turns: (next: EngineAgent) =>
      act(async () => {
        state = { ...state, engineAgents: [next] };
        for (const listener of listeners) listener();
      }),
  };
}

const OLD_COPY =
  "Clawtrate still finds the old copy first. Update it the way you installed it, or remove it.";

/** Check again as the engine does it: the row looks until the look is over, then is `next`. */
async function looksAgain(shown: Awaited<ReturnType<typeof drawn>>, next: EngineAgent) {
  await shown.press("Check again");
  expect(shown.sent.at(-1)).toEqual({ type: "refreshAccounts", fresh: true });
  const { programNeeds: _needs, updateCommand: _line, sameCopy: _same, ...looking } = next;
  await shown.turns({ ...looking, state: "looking" });
  await shown.end(undefined as never);
  await shown.turns(next);
}

const update = createElement(AgentUpdate, { agent: "opencode" });
const failedEnd = { result: "failed", reason: "installer-failed" } as const;
const page = (row: EngineAgent) =>
  createElement(FirstRun, {
    ...{ agents: [row], accounts: [], computer: "this Mac", first: true },
    ...{ onStart: () => {}, onClose: () => {} },
  });
const FIRST = "OpenCode on this Mac needs an update.";
/** Of a version whose own chats the new one doesn't show. */
const losing = { ...old, updateLosesChats: true as const };
const losesOn = (computer: string) =>
  `Any chats you had in OpenCode itself won't show there after this update. Their files stay on ${computer}.`;

describe("Update under the line of an old OpenCode", () => {
  it("#7948: Update says nothing was sent and Try again uses the computer now shown", async () => {
    const shown = await drawn(old, update);
    await shown.press("Update");
    await shown.move();
    await shown.cutOff(CONNECTION_CHANGED);
    expect(shown.lines()).toContain(CONNECTION_CHANGED);
    await shown.press("Try again");
    expect(shown.sent[1]).toMatchObject({ stamp: { gatewayId: "engine-b", target: 5, hello: 9 } });
    await shown.end({ result: "installed" });
    expect(shown.lines()).toEqual([]);
  });

  it("#5658: one press updates it, says so while it runs, and leaves nothing once it worked", async () => {
    const shown = await drawn(old, update);
    expect(shown.buttons()).toEqual(["Update"]);
    expect(shown.commands()).toEqual([]);
    await shown.press("Update");
    expect(shown.sent).toEqual([
      { type: "updateAgent", agent: "opencode", stamp: helloStamp(connection) },
    ]);
    expect(shown.lines()).toEqual([UPDATING]);
    expect(shown.buttons()).toEqual([]);
    await shown.end({ result: "installed" });
    expect(shown.lines()).toEqual([]);
  });

  it("#5658: one that failed says so, with Try again and the person's own command under Other ways", async () => {
    const shown = await drawn(old, update);
    await shown.press("Update");
    await shown.end(failedEnd);
    expect(shown.lines()).toEqual([FAILED, BY_HAND]);
    expect(shown.commands()).toEqual([COMMAND]);
    expect(shown.buttons()).toEqual(expect.arrayContaining(["Try again", "Check again"]));
    await shown.press("Try again");
    expect(shown.sent).toHaveLength(2);
    expect(shown.lines()).toEqual([UPDATING]);
  });

  it("#5658: says before the press that the chats of OpenCode itself won't show there after it, and not once pressed", async () => {
    for (const computer of ["this Mac", "studio"]) {
      const shown = await drawn(losing, update, { computer });
      expect(shown.lines()).toEqual([losesOn(computer)]);
      await shown.press("Update");
      expect(shown.lines()).toEqual([UPDATING]);
      await shown.end(failedEnd);
      expect(shown.lines()).not.toContain(losesOn(computer));
    }
    expect((await drawn(old, update)).lines()).toEqual([]);
    const waits = await drawn({ ...losing, updateWaits: true }, update);
    expect(waits.lines()).not.toContain(losesOn("this Mac"));
  });

  it("#5658: an update started elsewhere shows here too", async () => {
    const shown = await drawn({ ...old, updating: true, installing: true }, update);
    expect(shown.lines()).toEqual([UPDATING]);
    expect(shown.buttons()).toEqual([]);
  });

  it.each<[string, AtWork[]]>([
    ["OpenCode updates once Pip finishes.", [["Pip", "opencode", undefined, "done", "running"]]],
    [
      "OpenCode updates once Pip and Otto finish.",
      [
        ["Pip", "opencode", undefined, "running"],
        ["Otto", "opencode", undefined, "running"],
        // Its run is only queued: it begins after the update.
        ["Milo", "opencode", undefined, "queued"],
        ["Ada", "codex", undefined, "running"],
        ["Viral", "opencode", "studio", "running"],
        ["Juno", "opencode", undefined, "done"],
      ],
    ],
    [
      "OpenCode updates once Pip finishes. Pip is waiting for an answer.",
      [["Pip", "opencode", undefined, "waiting"]],
    ],
    [
      "OpenCode updates once Pip, Otto and 1 more finish. Pip and Otto are waiting for an answer.",
      [
        ["Pip", "opencode", undefined, "waiting"],
        ["Otto", "opencode", undefined, "waiting"],
        ["Juno", "opencode", undefined, "running"],
      ],
    ],
    // Bots at work that this person doesn't see.
    ["OpenCode updates once the bots finish.", [["Ada", "codex", undefined, "running"]]],
  ])("#5658: one that waits for bots at work says so: %s", async (line, bots) => {
    const waits = { ...old, updateWaits: true as const };
    const shown = await drawn(waits, update, {}, bots);
    expect(shown.lines()).toEqual([line]);
    expect([shown.buttons(), shown.commands()]).toEqual([[], []]);
    expect((await drawn(waits, page(waits), {}, bots)).lines()).toContain(line);
  });

  it("#5658: one cut off while it waited has Update again, and one that waits on still says so", async () => {
    const shown = await drawn(old, update);
    const waits = "OpenCode updates once the bots finish.";
    await shown.press("Update");
    await shown.turns({ ...old, updateWaits: true });
    expect(shown.lines()).toEqual([waits]);
    await shown.cutOff();
    expect(shown.lines()).toEqual([waits]);
    await shown.turns(old);
    expect(shown.lines()).toEqual([]);
    expect(shown.buttons()).toEqual(["Update"]);
    await shown.press("Update");
    expect(shown.lines()).toEqual([UPDATING]);
    await shown.cutOff();
    expect(shown.lines()).toEqual([FAILED, BY_HAND]);
  });

  it("#5658: one that left nothing that starts says so to everyone, with Try again", async () => {
    const broke = { ...old, programNeeds: "asks" as const, updateBroke: true as const };
    const line = "OpenCode didn't update, and now it doesn't start.";
    const shown = await drawn(broke, update);
    expect(shown.lines()).toEqual([line, BY_HAND]);
    expect(shown.buttons()).toEqual(expect.arrayContaining(["Try again", "Check again"]));
    const first = await drawn(broke, page(broke));
    expect(first.lines()).toContain(line);
    expect(first.lines()).not.toContain("Ready");
    expect(first.buttons()).toContain("Try again");
    // Its own command stays under Other ways in each place.
    expect([shown.commands(), first.commands()]).toEqual([[COMMAND], [COMMAND]]);
    expect(first.lines()).toContain(BY_HAND);
    await shown.press("Try again");
    expect(shown.lines()).toEqual([UPDATING]);
  });

  it("#5658: where the engine can't, Get OpenCode and Check again stand above Other ways", async () => {
    const shown = await drawn(byHand, update);
    expect(shown.buttons().slice(0, 2)).toEqual(["Get OpenCode", "Check again"]);
    expect(shown.lines()).toEqual([BY_HAND]);
    expect(shown.commands()).toEqual([COMMAND]);
    await shown.press("Check again");
    expect(shown.sent).toEqual([{ type: "refreshAccounts", fresh: true }]);
  });

  it("#5741: where any later version will do, the person's own update says so", async () => {
    const { updateTo: _updateTo, ...none } = unknown;
    const claude = { ...none, agent: "claude" as const, updateFrom: "2.1.331" };
    const line = "Clawtrate can't update this copy of Claude Code to version 2.1.331 or later.";
    expect((await drawn(claude, page(claude))).lines()).toContain(line);
    const shown = await drawn(claude, createElement(AgentUpdate, { agent: "claude" }));
    expect(shown.lines()).toEqual([line]);
    expect(shown.buttons()).toEqual(["Get Claude Code", "Check again"]);
  });

  it.each([
    // From an engine that doesn't name its system.
    ["as its install command says", { installCommand: "irm https://claude.ai/install.ps1 | iex" }],
    ["as its row says, with no command to install it", { windows: true as const }],
  ])(
    "#8992 #2109: on Windows, %s, the command that updates this copy stands open, with no Get and nothing folded",
    async (_, pc) => {
      const claude = { ...byHand, agent: "claude" as const, canInstall: false, ...pc };
      const line = "Run this in PowerShell to update it, then press Check again.";
      const bots = await drawn(claude, createElement(AgentUpdate, { agent: "claude" }));
      expect(bots.lines()).toEqual([line]);
      expect(bots.commands()).toEqual([COMMAND]);
      expect(bots.buttons()).toEqual(["Copy", "Check again"]);
      const setup = await drawn(claude, page(claude));
      expect(setup.lines()).toContain(line);
      expect(setup.commands()).toEqual([COMMAND]);
      expect(setup.buttons()).not.toContain("Get Claude Code");
      expect([...bots.folds(), ...setup.folds()]).toEqual([]);
      // How it came can't be told: Get and Check again, and no command.
      const { updateCommand: _command, ...told } = claude;
      const without = await drawn(told, createElement(AgentUpdate, { agent: "claude" }));
      expect(without.commands()).toEqual([]);
      expect(without.buttons()).toEqual(["Get Claude Code", "Check again"]);
    },
  );

  it("#2109: an update by hand names PowerShell on a Windows PC, whether the row or its command says so", () => {
    const line = (row: Partial<EngineAgent>) => updateByHand({ ...byHand, ...row })?.line;
    const powershell = "Run this in PowerShell to update it, then press Check again.";
    const irm = "irm https://claude.ai/install.ps1 | iex";
    expect(line({ windows: true, installCommand: null })).toBe(powershell);
    expect(line({ windows: true, installCommand: irm })).toBe(powershell);
    // From an engine that doesn't name its system.
    expect(line({ installCommand: irm })).toBe(powershell);
    expect(line({ installCommand: "curl -fsSL https://claude.ai/install.sh | bash" })).not.toBe(
      powershell,
    );
    expect(line({ installCommand: null })).not.toBe(powershell);
  });

  it("#2109: a Windows PC's row with no command to install it names PowerShell for its sign-in, and says to open Clawtrate again once Check again finds nothing", async () => {
    const codex = { ...untold, agent: "codex" as const, canInstall: false, windows: true as const };
    const { programNeeds: _needs, ...row } = codex;
    const signedOut = { ...row, state: "not-signed-in" as const, signInCommand: "codex.cmd login" };
    const signIn = await drawn(signedOut, page(signedOut));
    expect(signIn.lines()).toContain("Run OpenAI's command in PowerShell, then press Check again.");
    const missing = { ...row, state: "not-found" as const };
    const open = /^If you just installed it, quit Clawtrate/u;
    const shown = await drawn(missing, page(missing));
    expect(shown.lines().filter((line) => open.test(line))).toEqual([]);
    await shown.press("Check again");
    await shown.end({} as never);
    expect(shown.lines().filter((line) => open.test(line))).toHaveLength(1);
  });

  it("#8992: on a bot's page too, Check again names an old copy found again, until a look finds another", async () => {
    const codex = {
      ...{ ...byHand, agent: "codex" as const, canInstall: false, programNeeds: "asks" as const },
      installCommand: "irm https://chatgpt.com/codex/install.ps1 | iex",
    };
    const same = { ...codex, sameCopy: true as const };
    const shown = await drawn(same, createElement(AgentUpdate, { agent: "codex" }));
    // Another look found it again: nobody pressed here.
    expect(shown.lines()).not.toContain(OLD_COPY);
    await looksAgain(shown, same);
    expect(shown.lines()).toContain(OLD_COPY);
    expect(shown.commands()).toEqual([COMMAND]);
    // What was answered on another connection, as after a change of computer, counts no more.
    await shown.joinsAgain();
    expect(shown.lines()).not.toContain(OLD_COPY);
    await looksAgain(shown, same);
    expect(shown.lines()).toContain(OLD_COPY);
    // One that didn't answer says nothing of the copy.
    await looksAgain(shown, codex);
    expect(shown.lines()).not.toContain(OLD_COPY);
    await shown.press("Check again");
    await shown.cutOff();
    await shown.turns(same);
    expect(shown.lines()).not.toContain(OLD_COPY);
  });

  // Engines up to v0.2.243 gave npm's line for OpenCode there too.
  it("#8992: an old engine on a Mac keeps today's words, for an OpenCode that is missing or too old", async () => {
    const npm = "npm install -g opencode-ai@1";
    const tooOld = { ...byHand, canInstall: false, installCommand: npm, updateCommand: npm };
    const { programNeeds: _needs, updateCommand: _command, ...rest } = tooOld;
    const missing = { ...rest, state: "not-found" as const };
    // Opened at its row, which is folded away while it is missing.
    const opened = createElement(FirstRun, {
      ...{ agents: [missing], accounts: [], computer: "this Mac", first: false, machine: null },
      ...{ opened: "opencode" as const, onStart: () => {}, onClose: () => {} },
    });
    for (const [row, drawnAs, line] of [
      [tooOld, update, BY_HAND],
      [tooOld, page(tooOld), BY_HAND],
      [missing, opened, "Run OpenCode's command in Terminal, then press Check again."],
    ] as const) {
      const shown = await drawn(row, drawnAs);
      expect(shown.lines()).toContain(line);
      expect(shown.lines().join()).not.toMatch(/PowerShell|Node\.js/u);
      expect(shown.commands()).toEqual([npm]);
      expect(shown.buttons()).toEqual(expect.arrayContaining(["Get OpenCode", "Check again"]));
      expect(shown.folds()).toEqual(["Other ways"]);
    }
  });

  it("#5741: an agent no bot runs on says so on the first-run page, whichever it is", async () => {
    const { programNeeds: _needs, ...current } = old;
    for (const [row, line, button] of [
      [{ ...old, agent: "claude" }, "Claude Code on this Mac needs an update.", "Update"],
      [{ ...old, agent: "codex" }, "Codex on this Mac needs an update.", "Update"],
      [
        { ...old, agent: "codex", programNeeds: "asks", updateBroke: true },
        "Codex didn't update, and now it doesn't start.",
        "Try again",
      ],
      [
        { ...current, agent: "codex", programUntried: 1 },
        "Codex 1 doesn't work with Clawtrate yet.",
        "Check again",
      ],
    ] as [EngineAgent, string, string][]) {
      const first = await drawn(row, page(row));
      expect(first.lines(), line).toContain(line);
      expect(first.buttons(), line).toContain(button);
      expect(first.states(), line).not.toContain("Ready");
    }
    // Too old only for a bot that asks first, it keeps its own row there.
    const asks = { ...old, agent: "claude", programNeeds: "asks" } as const;
    const first = await drawn(asks, page(asks));
    expect(first.states()).toContain("Ready");
    expect(first.buttons()).not.toContain("Update");
  });

  it("#5658: a copy from Homebrew's own formula has a line that says why, and no command", async () => {
    const shown = await drawn(ahead, update);
    expect(shown.lines()).toEqual([HOMEBREW]);
    expect(shown.commands()).toEqual([]);
    expect(shown.buttons()).toEqual(["Get OpenCode", "Check again"]);
  });

  it("#8258: without Get, the update explains how to reach the required version before checking again", () => {
    const row = { ...unknown, agent: "claude", updateTo: "3.1" } as const;
    expect(agentUpdate(row, initialState, null).byHand).toEqual({
      line: "Clawtrate can't update this copy of Claude Code. Update it to version 3.1 the way you installed it, then press Check again.",
      check: true,
    });
  });

  it("#5658: a copy the engine can't tell the way of has a line with the version, Get OpenCode and Check again", async () => {
    const shown = await drawn(unknown, update);
    expect(shown.lines()).toEqual([YOURSELF]);
    expect(shown.commands()).toEqual([]);
    expect(shown.buttons()).toEqual(["Get OpenCode", "Check again"]);
    await shown.press("Check again");
    expect(shown.sent).toEqual([{ type: "refreshAccounts", fresh: true }]);
  });

  it("#5658: an older engine with no update details still offers the maker’s page", async () => {
    const shown = await drawn(untold, update);
    expect(shown.buttons()).toEqual(["Get OpenCode", "Check again"]);
    expect([shown.lines(), shown.commands()]).toEqual([[], []]);
    const first = await drawn(untold, page(untold));
    expect(first.lines()).toContain(FIRST);
    expect(first.lines()).not.toContain(YOURSELF);
    expect([shown.empty(), first.empty()]).toEqual([0, 0]);
    expect(first.buttons()).toContain("Check again");
  });

  it("#5658: nothing stands there for one that needs nothing, or for a person who may not change it", async () => {
    const { programNeeds: _needs, ...current } = old;
    for (const [row, more] of [
      [current, {}],
      [old, { canManage: false }],
      [old, { cantRunComputer: true }],
      [old, { onlyReads: true }],
    ] as const) {
      const shown = await drawn(row, update, more);
      expect([shown.buttons(), shown.lines(), shown.commands()]).toEqual([[], [], []]);
    }
  });
});

describe("an old OpenCode's row on the first-run page", () => {
  it("#5658: has Update in place of Check again; one that failed says so, with Try again and Other ways", async () => {
    const shown = await drawn(old, page(old));
    expect(shown.lines()).toContain(FIRST);
    expect(shown.buttons()).toContain("Update");
    expect(shown.buttons()).not.toContain("Check again");
    await shown.press("Update");
    expect(shown.lines()).toContain(UPDATING);
    expect(shown.buttons()).not.toContain("Update");
    await shown.end(failedEnd);
    expect(shown.lines()).toContain(FAILED);
    expect(shown.buttons()).toContain("Try again");
    expect(shown.commands()).toEqual([COMMAND]);
  });

  it("#5658: says there too that the chats of OpenCode itself won't show after it, until it is pressed", async () => {
    const shown = await drawn(losing, page(losing));
    expect(shown.lines()).toEqual(expect.arrayContaining([FIRST, losesOn("this Mac")]));
    await shown.press("Update");
    expect(shown.lines()).not.toContain(losesOn("this Mac"));
    expect((await drawn(old, page(old))).lines()).not.toContain(losesOn("this Mac"));
  });

  it("#5658: where the engine can't, keeps Check again, with the command or Homebrew's line below", async () => {
    const shown = await drawn(byHand, page(byHand));
    expect(shown.lines()).toEqual(expect.arrayContaining([FIRST, BY_HAND]));
    expect(shown.commands()).toEqual([COMMAND]);
    expect(shown.buttons()).toContain("Check again");
    const homebrew = await drawn(ahead, page(ahead));
    expect(homebrew.lines()).toEqual(expect.arrayContaining([FIRST, HOMEBREW]));
    expect(homebrew.commands()).toEqual([]);
    expect(homebrew.buttons()).toContain("Check again");
    const yourself = await drawn(unknown, page(unknown));
    expect(yourself.lines()).toEqual(expect.arrayContaining([FIRST, YOURSELF]));
    expect(yourself.commands()).toEqual([]);
    expect(yourself.buttons().filter((name) => name === "Check again")).toHaveLength(1);
  });
});

describe("the card of a run an old OpenCode couldn't start", () => {
  const failed: Run = {
    ...newRun("run-1", { state: "running", origin: "local", bound: true }, 11),
    ...{ state: "failed", outcomeKnown: true, anchorItemId: "m1", startedAt: 11, endedAt: 12 },
    error: { message: "Update OpenCode on this Mac to use this bot.", kind: "other" },
  };
  const card = (bot: Partial<Bot> = {}, later: Run[] = []) => {
    const transcript = {
      ...{ ...emptyActivity, sessionKey: "chat-1", outbox: [], runs: [failed, ...later] },
      items: [{ id: "m1", role: "user", timestamp: 9, blocks: [], model: null }],
    } as unknown as Transcript;
    const env = { connection, connected: true, transcript, taskKey: "chat-1" };
    const ada = { id: "ada", name: "Ada", ...bot } as Bot;
    return createElement(CardEnvContext.Provider, {
      value: env as unknown as CardEnv,
      children: createElement(RunEnding, { run: failed, bot: ada, transcript, taskKey: "chat-1" }),
    });
  };

  it("#5658: has Update for the last run, of a bot that works on the engine's computer", async () => {
    expect((await drawn(old, card())).buttons()).toContain("Update");
    expect((await drawn(old, card({ worksOn: "m1" }))).buttons()).not.toContain("Update");
    const broken = await drawn({ ...old, updateBroke: true }, card());
    expect(broken.buttons()).toContain("Try again");
    expect(broken.commands()).toEqual([COMMAND]);
    const later = [{ ...failed, id: "run-2" }];
    expect((await drawn(old, card({}, later))).buttons()).not.toContain("Update");
    const { programNeeds: _needs, ...current } = old;
    expect((await drawn(current, card())).buttons()).not.toContain("Update");
  });

  it("#8992: names an old copy that Check again on it found again", async () => {
    const same = { ...byHand, canInstall: false, sameCopy: true as const };
    const shown = await drawn(same, card());
    expect(shown.lines()).not.toContain(OLD_COPY);
    await looksAgain(shown, same);
    expect(shown.lines()).toContain(OLD_COPY);
  });

  it("#5658: has no empty block where the engine says no way to update, as for an old Claude Code", async () => {
    const claude = { ...untold, agent: "claude", programNeeds: "asks" } as const;
    const shown = await drawn(claude, card({ permissions: "ask" }));
    expect(shown.lines()).toContain(failed.error!.message);
    expect(shown.buttons()).not.toContain("Update");
    expect(shown.empty()).toBe(0);
  });

  it("#5658: too old only to ask first, has it only for a bot that asks", async () => {
    const asks = { ...old, programNeeds: "asks" as const };
    expect((await drawn(asks, card({ permissions: "ask" }))).buttons()).toContain("Update");
    expect((await drawn(asks, card({ permissions: "full" }))).buttons()).not.toContain("Update");
  });
});

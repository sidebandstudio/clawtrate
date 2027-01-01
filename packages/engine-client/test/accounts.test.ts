// New bot's accounts on the engine: its subscriptions as accounts, each with the agent's default
// model, and a bot made through one of them, against a real engine in this process.
import { realpathSync } from "node:fs";
import type { AgentLook } from "@clawtrate/agents";
import {
  enforceState,
  initialState,
  type CatalogModel,
  type ClawtrateState,
  type Transcript,
} from "@clawtrate/core";
import type { Shell, ShellAgent, ShellBot, ShellSubscription } from "@clawtrate/engine/wire";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOOK_AGAIN_MS } from "../../engine/src/agents/setup.ts";
import {
  cantAskLine,
  ENGINE_AGENT_NAMES,
  engineCreateLine,
  engineState,
  firstBotModel,
  newBotState,
  stateWord,
  uncheckedLine,
} from "../../ui/src/bots/words.ts";
import { providerRowState } from "../../ui/src/bots/runs-on-words.ts";
import { toSetUp } from "../../ui/src/setup/first-run-words.ts";
import { foldAccounts, machineCatalog } from "../src/fold/accounts.ts";
import { welcomed } from "../src/fold/connection.ts";
import { foldShell } from "../src/fold/shell.ts";
import { accountIdOf, AGENT_NAMES, DEFAULT_MODEL, defaultModelName } from "../src/index.ts";
import { connected, engine, peer, stamp, until } from "./engine.ts";

const READ = { gatewayId: "engine", target: 1, connectedAt: 9 };

const subscription = (
  agent: ShellSubscription["agent"],
  more: Partial<ShellSubscription> = {},
): ShellSubscription => ({
  id: agent,
  agent,
  name: "Default",
  isDefault: true,
  homeChanged: false,
  limits: null,
  out: null,
  models: [],
  modelsListed: false,
  modelsAt: null,
  ...more,
});

const agentRow = (agent: ShellAgent["agent"], more: Partial<ShellAgent> = {}): ShellAgent => ({
  agent,
  state: "ready",
  models: [],
  modelsListed: false,
  modelsAt: null,
  lookedAt: 1,
  canInstall: false,
  canSignIn: false,
  installCommand: null,
  signInCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  ...more,
});

const shellOf = (subscriptions: ShellSubscription[], agents: ShellAgent[]): Shell => ({
  sequence: 1,
  tasks: [],
  bots: [],
  subscriptions,
  agents,
});

/** The state after a welcome from an engine on `computer`, to a client with `scopes`. */
function welcomedOn(
  computer: { host: string; os: string; arch: string } | undefined,
  scopes: ("read" | "operate" | "manage" | "owner")[] = ["read", "operate", "manage", "owner"],
): ClawtrateState {
  const frame = {
    t: "welcome" as const,
    protocol: 1,
    engineId: "engine",
    startId: "s",
    version: "0.0.0",
    scopes,
    ...(computer ? { computer } : {}),
  };
  return { ...initialState, connection: welcomed(initialState.connection, frame, 9) };
}

const MAC = { host: "studio", os: "macOS (Darwin 24.6.0)", arch: "arm64" };

const replied = (transcript: Transcript | undefined, text: string) =>
  transcript?.items.some(
    (item) =>
      item.role === "assistant" && item.blocks[0]?.kind === "text" && item.blocks[0].text === text,
  ) === true;

describe("accounts' words on the engine", () => {
  const rows = (state: ClawtrateState) =>
    state.accounts.accounts.map((each) => [each.id, each.title, each.detail, each.status]);

  it("titles each default plan, a Max plan and a named subscription, said on the engine's computer", () => {
    const shell = shellOf(
      [
        subscription("codex"),
        subscription("claude"),
        subscription("codex", { id: "w1", name: "Work", isDefault: false, home: "/w" }),
      ],
      [agentRow("codex", { plan: "plus" }), agentRow("claude")],
    );
    const state = foldAccounts(welcomedOn(MAC), shell, READ, 10);
    expect(rows(state)).toEqual([
      ["codex:codex", "Your ChatGPT plan", "Through Codex on this Mac.", "ok"],
      ["claude:claude", "Your Claude plan", "Through Claude Code on this Mac.", "ok"],
      ["codex:w1", "Work", "Through Codex on this Mac.", "ok"],
    ]);

    const max = shellOf(shell.subscriptions, [
      agentRow("codex"),
      agentRow("claude", { plan: "max" }),
    ]);
    const onMax = foldAccounts(state, max, READ, 11);
    expect(onMax.accounts.accounts[1]?.title).toBe("Your Claude Max plan");
    // A look under way reports no plan: the title stays until the look ends.
    const looking = shellOf(shell.subscriptions, [
      agentRow("codex"),
      agentRow("claude", { state: "looking" }),
    ]);
    expect(foldAccounts(onMax, looking, READ, 12).accounts.accounts[1]?.title).toBe(
      "Your Claude Max plan",
    );
  });

  it("#6461: only OpenCode's own pick names the model it starts on, whole in every list the app keeps", () => {
    // As many as the engine lists, each with the longest id it takes: 100 characters, escaped.
    const models = Array.from({ length: 50 }, (_, at) => ({
      id: `${"\u0001".repeat(98)}${String(at).padStart(2, "0")}`,
      name: `Model ${at}`,
      isDefault: false,
      efforts: [],
      defaultEffort: null,
      fast: false,
    }));
    const lists = { models, modelsListed: true, modelsAt: 1 };
    const shell = shellOf(
      [
        subscription("opencode"),
        subscription("opencode", {
          ...lists,
          id: "w1",
          name: "Work",
          isDefault: false,
          home: "/w",
          models: models.toReversed(),
        }),
        subscription("codex"),
      ],
      [agentRow("opencode", lists), agentRow("codex", lists)],
    );
    const there = machineCatalog([
      { agent: "codex", models },
      { agent: "opencode", models },
    ] as Parameters<typeof machineCatalog>[0]);
    const folded = foldAccounts(welcomedOn(MAC), shell, READ, 10);
    const kept = enforceState({
      ...folded,
      workMachines: [{ id: "m1", name: "Den", connected: true, lastSeenAt: 1, models: there }],
    });
    expect(kept.accounts).toEqual(folded.accounts);
    expect(kept.workMachines?.[0]?.models).toEqual(there);
    const starts = (rows: readonly CatalogModel[] | undefined) =>
      rows
        ?.filter((row) => row.startingModelId !== undefined)
        .map((row) => [row.provider, row.id, row.startingModelId]);
    expect(starts(kept.accounts.models)).toEqual([["opencode", DEFAULT_MODEL, models[0]!.id]]);
    expect(
      starts(kept.accounts.accounts.find((each) => each.subscription === "w1")?.models),
    ).toEqual([["opencode", DEFAULT_MODEL, models[49]!.id]]);
    expect(starts(kept.workMachines?.[0]?.models)).toEqual([
      ["opencode", DEFAULT_MODEL, models[0]!.id],
    ]);
  });

  it("names the computer as this Mac or this PC to its owner, by its name to a paired app, and as this computer when not told", () => {
    const where = (state: ClawtrateState) => state.connection.computer;
    expect(where(welcomedOn(MAC))).toBe("this Mac");
    expect(
      where(welcomedOn({ host: "tower", os: "Windows (Windows_NT 10.0.26100)", arch: "x64" })),
    ).toBe("this PC");
    expect(where(welcomedOn(MAC, ["read", "operate"]))).toBe("studio");
    expect(where(welcomedOn(undefined))).toBe("this computer");
    // A computer with no name is never "Not on ".
    expect(where(welcomedOn({ ...MAC, host: " " }, ["read", "operate"]))).toBe("this computer");

    const shell = shellOf([subscription("claude")], [agentRow("claude")]);
    const paired = foldAccounts(welcomedOn(MAC, ["read", "operate"]), shell, READ, 10);
    expect(paired.accounts.accounts[0]?.detail).toBe("Through Claude Code on studio.");
  });

  it("tells a program that isn't there from one that isn't signed in", () => {
    const shell = shellOf(
      [subscription("codex"), subscription("claude")],
      [agentRow("codex", { state: "not-found" }), agentRow("claude", { state: "not-signed-in" })],
    );
    const { accounts } = foldAccounts(welcomedOn(MAC), shell, READ, 10);
    expect(accounts.accounts.map((each) => each.status)).toEqual(["not-found", "missing"]);
    expect(accounts.accounts.map((each) => engineState(each, "this Mac"))).toEqual([
      "Not on this Mac",
      "Not signed in",
    ]);
    // The line under a program that isn't there doesn't place it on this Mac.
    expect(accounts.accounts.map((each) => each.detail)).toEqual([
      "Through Codex.",
      "Through Claude Code on this Mac.",
    ]);
    // Neither is offered to the first bot.
    expect(firstBotModel(accounts, null)).toBeNull();
    // New bot names the agents as the client does.
    expect(ENGINE_AGENT_NAMES).toEqual(AGENT_NAMES);
  });

  it("#5467: OpenCode waits in New bot while nobody chose its free models, also while a look runs", () => {
    const seen = (row: Parameters<typeof agentRow>[1], from = welcomedOn(MAC)) =>
      foldAccounts(
        from,
        shellOf([subscription("opencode")], [agentRow("opencode", row)]),
        READ,
        10,
      );
    const waits = (state: ClawtrateState) => {
      const [account] = state.accounts.accounts;
      return [account?.freeModels, engineState(account!, "this Mac")];
    };
    const offered = seen({ state: "unknown", freeModels: "offered" });
    expect(waits(offered)).toEqual(["offered", "Not set up"]);
    expect(firstBotModel(offered.accounts, null)).toBeNull();
    expect(waits(seen({ state: "looking" }, offered))).toEqual(["offered", "Not set up"]);
    for (const row of [
      { state: "unknown", freeModels: "chosen" },
      { state: "unknown" },
      { state: "ready" },
    ] as const) {
      const now = seen(row, offered);
      expect(waits(now)).toEqual(["freeModels" in row ? row.freeModels : undefined, null]);
      expect(firstBotModel(now.accounts, null)?.account.id).toBe("opencode:opencode");
    }
  });

  it("#5467: an OpenCode too old for any bot waits for an update in New bot, also while a look runs", () => {
    const seen = (row: Parameters<typeof agentRow>[1], from = welcomedOn(MAC)) =>
      foldAccounts(
        from,
        shellOf([subscription("opencode")], [agentRow("opencode", row)]),
        READ,
        10,
      );
    const says = (state: ClawtrateState) => {
      const [account] = state.accounts.accounts;
      return [
        engineState(account!, "this Mac"),
        cantAskLine(account!, "this Mac"),
        firstBotModel(state.accounts, null) !== null,
      ];
    };
    const old = seen({ state: "ready", programNeeds: "runs" });
    expect(says(old)).toEqual(["Needs an update", null, false]);
    expect(says(seen({ state: "looking" }, old))).toEqual(["Needs an update", null, false]);
    expect(says(seen({ state: "not-found" }, old))[0]).toBe("Not on this Mac");
    expect(says(seen({ state: "ready", programNeeds: "asks" }, old))).toEqual([
      null,
      "Update OpenCode on this Mac to use Ask before changes.",
      true,
    ]);
    expect(says(seen({ state: "ready" }, old))).toEqual([null, null, true]);
  });

  it("#2109: each agent's row says that its engine runs on Windows, also without a command, and no other's does", () => {
    const rowOn = (computer: Parameters<typeof welcomedOn>[0], from?: ClawtrateState) => {
      const shell = shellOf([subscription("codex")], [agentRow("codex", { installCommand: null })]);
      const on = welcomedOn(computer);
      const state = from ? { ...from, connection: on.connection } : on;
      return enforceState(foldShell(state, shell, READ));
    };
    const pc = rowOn({ host: "tower", os: "Windows (Windows_NT 10.0.26100)", arch: "x64" });
    expect(pc.connection.windows).toBe(true);
    expect(pc.engineAgents).toMatchObject([{ agent: "codex", windows: true }]);
    // Another computer after it, or an engine that doesn't name its system, leaves none.
    for (const computer of [MAC, { host: "box", os: "Linux 6.8.0", arch: "x64" }, undefined]) {
      const other = rowOn(computer, pc);
      expect(other.connection.windows).toBe(false);
      expect(other.engineAgents?.[0]).not.toHaveProperty("windows");
    }
  });

  it.each([
    ["blocked-by-policy", "blocked-by-policy"],
    ["could-not-check", "could-not-check"],
    ["check-too-long", "check-too-long"],
    ["a-new-reason", "unknown"],
  ] as const)(
    "#2109: %s hides the install command and reads as %s until the engine drops the refusal",
    (reason, expected) => {
      const pc = welcomedOn({ host: "tower", os: "Windows 11", arch: "x64" });
      const row = agentRow("codex", {
        state: "not-found",
        canInstall: true,
        installCommand: "install by hand",
      });
      const seen = (agent: ShellAgent, from = pc) =>
        enforceState(foldShell(from, shellOf([subscription("codex")], [agent]), READ));
      const refused = seen({
        ...row,
        installRefused: reason as NonNullable<ShellAgent["installRefused"]>,
      });
      expect(refused.engineAgents).toMatchObject([
        { canInstall: true, installCommand: null, installRefused: expected },
      ]);
      const after = seen(row, refused);
      expect(after.engineAgents?.[0]?.installCommand).toBe(row.installCommand);
      expect(after.engineAgents?.[0]).not.toHaveProperty("installRefused");
    },
  );

  it("#5684: a Codex launcher Clawtrate can't start says so wherever it said not there, for its own and a named subscription, and an engine that doesn't send it reads as before", () => {
    const PC = { host: "studio", os: "Windows 11", arch: "x64" };
    const named = { id: "work", name: "Work", isDefault: false, state: "not-found" } as const;
    const seen = (row: Partial<ShellAgent>, from = welcomedOn(PC)) => {
      const shell = shellOf(
        [subscription("codex"), subscription("codex", named)],
        [agentRow("codex", row)],
      );
      // Also what the page is let keep of it: a field no bound names would be dropped.
      return enforceState(foldShell(foldAccounts(from, shell, READ, 10), shell, READ));
    };
    const says = (state: ClawtrateState) =>
      state.accounts.accounts.map((account, _, all) => [
        engineState(account, "this PC"),
        newBotState(account, "this PC"),
        stateWord(account, 0, "this PC").word,
        engineCreateLine(account, true, "this PC"),
        providerRowState(account, all, 0, "this PC", 0).line,
      ]);
    const refused = seen({ state: "not-found", launcherRefused: true });
    const cant = "Can't start on this PC";
    const line = "Clawtrate can't start Codex on this PC, so it can't run this bot.";
    expect(refused.engineAgents?.[0]).toMatchObject({ launcherRefused: true });
    expect(says(refused)).toEqual([
      [cant, cant, cant, line, cant],
      [cant, cant, cant, line, cant],
    ]);
    expect(firstBotModel(refused.accounts, null)).toBeNull();
    // A look under way says nothing new of it.
    expect(says(seen({ state: "looking" }, refused))[0]![4]).toBe(cant);
    const gone = "Not on this PC";
    const before = "Codex isn't on this PC, so it can't run this bot.";
    const without = seen({ state: "not-found" }, refused);
    expect(without.engineAgents?.[0]).not.toHaveProperty("launcherRefused");
    expect(says(without)).toEqual([
      [gone, gone, gone, before, gone],
      [gone, gone, gone, before, gone],
    ]);
    expect(seen({ state: "ready" }, refused).accounts.accounts[0]).not.toHaveProperty(
      "launcherRefused",
    );
    expect(toSetUp("codex", "this PC", true)).toBe(
      "Works with any ChatGPT plan, even the free one. Clawtrate can't start the copy on this PC.",
    );
    expect(toSetUp("codex", "this PC")).toBe(
      "Works with any ChatGPT plan, even the free one. Not on this PC.",
    );
  });

  it("#8989: Claude Code that is there and doesn't start says so on its page and in New bot, where one that couldn't be looked at still says that", () => {
    const PC = { host: "studio", os: "Windows 11", arch: "x64" };
    const seen = (row: Partial<ShellAgent>, from = welcomedOn(PC)) => {
      const shell = shellOf([subscription("claude")], [agentRow("claude", row)]);
      // Also what the page is let keep of it: a field no bound names would be dropped.
      return enforceState(foldShell(foldAccounts(from, shell, READ, 10), shell, READ));
    };
    const says = (state: ClawtrateState) => {
      const [account] = state.accounts.accounts;
      return [
        uncheckedLine(account!),
        engineCreateLine(account!, true, "this PC"),
        providerRowState(account!, [account!], 0, "this PC", 0).line,
      ];
    };
    const broken = seen({ state: "unchecked", doesntStart: true });
    const line = "Claude Code is installed, but it doesn't start.";
    expect(broken.engineAgents?.[0]).toMatchObject({ doesntStart: true });
    expect(says(broken)).toEqual([
      line,
      "Claude Code doesn't start on this PC, so it can't run this bot.",
      line,
    ]);
    expect(firstBotModel(broken.accounts, null)).toBeNull();
    // A look under way says nothing new of it.
    const again = seen({ state: "looking" }, broken);
    expect(again.accounts.accounts[0]).toMatchObject({ doesntStart: true });
    expect(says(again)).toEqual(says(broken));
    // As an engine from before it says it, too.
    const before = seen({ state: "unchecked" }, broken);
    expect(before.engineAgents?.[0]).not.toHaveProperty("doesntStart");
    expect(says(before)).toEqual(Array(3).fill("Couldn't check Claude Code."));
    expect(seen({ state: "ready" }, broken).accounts.accounts[0]).not.toHaveProperty("doesntStart");
  });

  it("#5467: an OpenCode no bot runs on yet can't be chosen in New bot, also while a look runs", () => {
    const seen = (row: Parameters<typeof agentRow>[1], from = welcomedOn(MAC)) =>
      foldAccounts(
        from,
        shellOf([subscription("opencode")], [agentRow("opencode", row)]),
        READ,
        10,
      );
    const says = (state: ClawtrateState) => [
      engineState(state.accounts.accounts[0]!, "this Mac"),
      firstBotModel(state.accounts, null) !== null,
    ];
    const second = seen({ state: "unknown", programUntried: 2 });
    expect(says(second)).toEqual(["Version 2 doesn't work yet", false]);
    expect(says(seen({ state: "looking" }, second))).toEqual(["Version 2 doesn't work yet", false]);
    expect(says(seen({ state: "not-found" }, second))[0]).toBe("Not on this Mac");
    expect(says(seen({ state: "ready" }, second))).toEqual([null, true]);
  });

  it("OpenCode where its bots can't ask before changes yet says so to New bot, and can still be chosen", () => {
    const seen = (more: Partial<ShellAgent>) => {
      const shell = shellOf([subscription("opencode")], [agentRow("opencode", more)]);
      return foldShell(foldAccounts(welcomedOn(MAC), shell, READ, 10), shell, READ);
    };
    const cant = seen({ state: "ready", asksNotYet: true });
    expect(cant.engineAgents?.[0]).toMatchObject({ asksNotYet: true });
    const [account] = cant.accounts.accounts;
    expect(engineState(account!, "this PC")).toBeNull();
    expect(cantAskLine(account!, "this PC", "Ada")).toBe(
      "Asking before changes doesn't work with OpenCode on Windows yet. Choose another agent, or give Ada full access.",
    );
    const can = seen({ state: "ready" });
    expect(can.engineAgents?.[0]).not.toHaveProperty("asksNotYet");
    expect(cantAskLine(can.accounts.accounts[0]!, "this PC", "Ada")).toBeNull();
  });

  it("#5658: an old OpenCode's row carries how it is updated, and where that stands", () => {
    const seen = (more: Partial<ShellAgent>) =>
      foldShell(
        welcomedOn(MAC),
        shellOf([subscription("opencode")], [agentRow("opencode", more)]),
        READ,
      ).engineAgents?.[0];
    const old = { programNeeds: "runs", canUpdate: true, updateCommand: "a command" } as const;
    expect(seen(old)).toMatchObject(old);
    for (const stands of ["updateWaits", "updating", "updateBroke", "updateLosesChats"])
      expect(seen({ ...old, [stands]: true })).toMatchObject({ [stands]: true });
    expect(seen({ programNeeds: "asks", homebrewAhead: true })).toMatchObject({
      homebrewAhead: true,
    });
    expect(seen({ programNeeds: "asks", updateTo: "1.19.6" })).toMatchObject({
      updateTo: "1.19.6",
    });
    expect(seen({ programNeeds: "asks", updateFrom: "2.1.331" })).toMatchObject({
      updateFrom: "2.1.331",
    });
    const theirs = ["updateCommand", "homebrewAhead", "updateTo", "updateFrom"];
    for (const none of ["canUpdate", "updateWaits", "updating", "updateBroke", ...theirs])
      expect(seen({})).not.toHaveProperty(none);
  });

  it("#8992: that a look found the same old copy again reaches the row only when the engine says so", () => {
    const seen = (more: Partial<ShellAgent>) =>
      foldShell(
        welcomedOn(MAC),
        shellOf([subscription("claude")], [agentRow("claude", more)]),
        READ,
      ).engineAgents?.[0];
    expect(seen({ programNeeds: "runs", sameCopy: true })).toMatchObject({ sameCopy: true });
    expect(seen({ programNeeds: "runs" })).not.toHaveProperty("sameCopy");
  });

  it("#6602: an install's step, its download's size and that it goes on reach the row only when the engine gives them", () => {
    const seen = (more: Partial<ShellAgent>) =>
      foldShell(welcomedOn(MAC), shellOf([subscription("codex")], [agentRow("codex", more)]), READ)
        .engineAgents?.[0];
    const steps = { installStep: "download", installSize: "187 MB", installSlow: true } as const;
    expect(seen(steps)).toMatchObject(steps);
    for (const none of Object.keys(steps)) expect(seen({})).not.toHaveProperty(none);
  });

  it("places a program on the computer only once a look has found it there", () => {
    const defaults = [subscription("codex"), subscription("claude")];
    const lines = (state: ClawtrateState) =>
      state.accounts.accounts.map((each) => [each.status, each.detail]);
    // The first look still runs for Codex; Claude Code's was cut short.
    const first = foldAccounts(
      welcomedOn(MAC),
      shellOf(defaults, [
        agentRow("codex", { state: "looking" }),
        agentRow("claude", { state: "unchecked" }),
      ]),
      READ,
      10,
    );
    expect(lines(first)).toEqual([
      [null, "Through Codex."],
      ["unchecked", "Through Claude Code."],
    ]);
    // Codex is found; a look at Claude Code runs again, and keeps it unchecked meanwhile.
    const found = foldAccounts(
      first,
      shellOf(defaults, [agentRow("codex"), agentRow("claude", { state: "looking" })]),
      READ,
      11,
    );
    expect(lines(found)).toEqual([
      ["ok", "Through Codex on this Mac."],
      ["unchecked", "Through Claude Code."],
    ]);
    // A look again keeps what the last one found.
    const again = foldAccounts(
      found,
      shellOf(defaults, [agentRow("codex", { state: "looking" }), agentRow("claude")]),
      READ,
      12,
    );
    expect(lines(again)).toEqual([
      ["ok", "Through Codex on this Mac."],
      ["ok", "Through Claude Code on this Mac."],
    ]);
  });

  it("stays ready when a subscription is added while a look runs: the new account takes its agent's state", () => {
    const defaults = [subscription("codex"), subscription("claude")];
    const ready = foldAccounts(
      welcomedOn(MAC),
      shellOf(defaults, [agentRow("codex"), agentRow("claude", { state: "not-signed-in" })]),
      READ,
      10,
    );
    expect(ready.accounts.status).toBe("ready");
    const added = foldAccounts(
      ready,
      shellOf(
        [...defaults, subscription("claude", { id: "w1", name: "Work", isDefault: false })],
        [agentRow("codex", { state: "looking" }), agentRow("claude", { state: "looking" })],
      ),
      READ,
      11,
    );
    expect(added.accounts.status).toBe("ready");
    expect(added.accounts.accounts.map((each) => each.status)).toEqual([
      "ok",
      "missing",
      "missing",
    ]);
  });
});

it("F-775: refreshes accounts when only a named subscription's model list changes", () => {
  const shell = (modelsAt: number) =>
    shellOf(
      [subscription("codex", { id: "work", isDefault: false, modelsListed: true, modelsAt })],
      [agentRow("codex")],
    );
  const before = shell(10);
  const first = foldAccounts(welcomedOn(MAC), before, READ, 10);
  expect(foldAccounts(first, before, READ, 11, before.subscriptions)).toBe(first);
  const after = foldAccounts(first, shell(12), READ, 12, before.subscriptions);
  expect(after.accounts.readAt).toBe(12);
  expect(after.accounts.models).toBe(first.accounts.models);
});

it("#4279: a bot's binding says the levels its model offers now, by its own subscription's list first", () => {
  const model = (id: string, efforts: string[], isDefault = false) => ({
    ...{ id, name: id, isDefault, efforts },
    ...{ defaultEffort: null, fast: false },
  });
  const levels = (
    bot: Partial<ShellBot>,
    agents: ShellAgent[],
    own: Partial<ShellSubscription> = {},
  ) => {
    const work = subscription("codex", { id: "work", isDefault: false, ...own });
    const shell = shellOf([subscription("codex"), work], agents);
    const row = { id: "ada", name: "Ada", status: "ready", agent: "codex", effort: null };
    const given = { ...row, subscription: "codex", model: "big", ...bot };
    shell.bots = [given as unknown as (typeof shell.bots)[number]];
    return foldAccounts(welcomedOn(MAC), shell, READ, 10).accounts.bindings[0]?.levels;
  };
  const listed = agentRow("codex", {
    modelsListed: true,
    models: [model("big", ["low", "high"]), model("small", ["low"], true)],
  });
  expect(levels({}, [listed])).toEqual(["low", "high"]);
  // With none chosen, the list's default; a model the list doesn't have offers none.
  expect(levels({ model: null }, [listed])).toEqual(["low"]);
  expect(levels({ model: "gone" }, [listed])).toEqual([]);
  // A named subscription's own list, and its agent's while it has none.
  const own = { modelsListed: true, models: [model("big", ["max"])] };
  expect(levels({ subscription: "work" }, [listed], own)).toEqual(["max"]);
  expect(levels({ subscription: "work" }, [listed])).toEqual(["low", "high"]);
  // An agent the engine says nothing of.
  expect(levels({}, [])).toBeUndefined();
});

describe("accounts on the engine", () => {
  it("lists each default subscription as an account with the agent's default model", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const accounts = await until(
      me.client,
      (state) => state.accounts.status === "ready" && state.accounts,
    );

    expect(accounts.modelsStatus).toBe("ready");
    expect(accounts.readOn).toEqual({ ...stamp(me.client), connectedAt: expect.any(Number) });
    expect(accounts.accounts.map((each) => [each.id, each.provider, each.status])).toEqual([
      ["codex:codex", "codex", "ok"],
      ["claude:claude", "claude", "ok"],
      ["opencode:opencode", "opencode", "ok"],
      ["kiro:kiro", "kiro", "ok"],
    ]);
    expect(accounts.models).toEqual([
      expect.objectContaining({ provider: "codex", id: DEFAULT_MODEL, name: "Codex picks" }),
      expect.objectContaining({
        provider: "claude",
        id: DEFAULT_MODEL,
        name: "Claude Code picks",
      }),
      expect.objectContaining({
        provider: "opencode",
        id: DEFAULT_MODEL,
        name: "OpenCode picks",
      }),
      expect.objectContaining({ provider: "kiro", id: DEFAULT_MODEL, name: "Kiro picks" }),
    ]);
    expect(defaultModelName("claude")).toBe("Claude Code picks");
  });

  it("makes a bot on an added subscription as New bot sends it, with no model, and it answers", async () => {
    const { address, agent } = await engine([[{ type: "say", pieces: ["Hello", " there"] }]]);
    const me = await peer(address);
    await connected(me.client);
    const home = realpathSync(tempDir("engine-client-codex-"));
    const { made } = await me.client.command("subscription.add", {
      agent: "codex",
      name: "Work",
      home,
    });
    const added = accountIdOf({ agent: "codex", id: made[0]! });
    const account = await until(me.client, (state) =>
      state.accounts.accounts.find((each) => each.id === added),
    );
    expect(account).toMatchObject({ provider: "codex", label: "Work", status: "ok" });
    expect(me.client.state.accounts.accounts).toHaveLength(5);

    // New bot's own Create: the account, its provider and the one model it offers.
    const { botId } = await me.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: added,
      provider: "codex",
      model: DEFAULT_MODEL,
      effort: null,
      job: "Helps with the garden.",
      stamp: stamp(me.client),
    });
    expect(me.client.bot(botId)).toMatchObject({
      agent: "codex",
      subscription: made[0],
      model: null,
    });
    // An account named for another agent is refused before anything is sent.
    await expect(
      me.apply({
        type: "createBot",
        name: "Bea",
        avatar: null,
        account: added,
        provider: "claude",
        model: DEFAULT_MODEL,
        effort: null,
        stamp: stamp(me.client),
      }),
    ).rejects.toThrow("That account isn't listed any more.");

    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await me.apply({ type: "openSession", key });
    await until(me.client, (state) => replied(state.transcripts[key], "Hello there"));
    expect(agent.opened[0]).toMatchObject({ home });
    expect(agent.opened[0]?.model).toBeUndefined();
  });

  it("reads the agents again for Refresh, and an agent not signed in can't be chosen first", async () => {
    let found: AgentLook = { found: true, signedIn: false };
    const { address, clock } = await engine([], { look: async () => found });
    const me = await peer(address);
    const codex = () =>
      me.client.state.accounts.accounts.find((each) => each.id === "codex:codex")?.status;
    await until(me.client, (state) => state.accounts.status === "ready");
    expect(codex()).toBe("missing");
    // First setup takes only an account that can run: the signed-out one is not offered.
    expect(firstBotModel(me.client.state.accounts, "codex:codex")).toBeNull();

    // A look a moment old is answered as it was: these are later.
    found = { found: true, signedIn: true };
    clock.advance(LOOK_AGAIN_MS);
    await expect(me.apply({ type: "refreshAccounts" })).resolves.toBeUndefined();
    await until(me.client, () => codex() === "ok");
    expect(firstBotModel(me.client.state.accounts, "codex:codex")).toMatchObject({
      account: { id: "codex:codex" },
      model: DEFAULT_MODEL,
    });

    found = { found: false };
    clock.advance(LOOK_AGAIN_MS);
    await me.apply({ type: "findAccounts" });
    await until(me.client, () => codex() === "not-found");
  });

  it("shows an agent whose look was cut short as unchecked, not missing, until a look again finds it", async () => {
    let look: () => Promise<AgentLook> = async () => {
      throw new Error("The look was cut short.");
    };
    const { address } = await engine([], { look: () => look() });
    const me = await peer(address);
    const codex = () => me.client.state.accounts.accounts.find((each) => each.id === "codex:codex");
    await until(me.client, () => codex()?.status === "unchecked");
    expect(engineState(codex()!, "this Mac")).toBe("Couldn't check Codex.");

    look = async () => ({ found: true, signedIn: true });
    await me.apply({ type: "refreshAccounts" });
    await until(me.client, () => codex()?.status === "ok");
  });

  it("shows a turn that ended because the agent's program is missing as that failure", async () => {
    const { address } = await engine([
      [{ type: "end", outcome: "failed", failure: { kind: "not_found", message: "No codex." } }],
    ]);
    const me = await peer(address);
    await until(me.client, (state) => state.accounts.status === "ready");
    const { botId } = await me.apply({
      type: "createBot",
      name: "Ada",
      avatar: null,
      account: "codex:codex",
      provider: "codex",
      model: DEFAULT_MODEL,
      effort: null,
      job: "Helps.",
      stamp: stamp(me.client),
    });
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Garden" });
    await me.apply({ type: "openSession", key });
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find((each) => each.state === "failed"),
    );
    // On the agent's default, the one it was to run on.
    expect(run.error).toEqual({ message: "No codex.", kind: "not-found", subscription: "codex" });
  });
});

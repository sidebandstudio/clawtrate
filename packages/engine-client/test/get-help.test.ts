// Get help on the engine (#1649): `helpCheck` reads `help.check` from a real engine in this process
// and puts each fact in one fixed sentence; with no engine to ask, it says so and asks nothing.
import { type ClawtrateState, folderWords, initialState } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  engineHelpChecks,
  HELP_COMMANDS,
  helpViewer,
  type HelpViewer,
} from "../src/commands/help.ts";
import { bot, engine, peer, stamp, until } from "./engine.ts";

const OWNER: HelpViewer = { computer: "this Mac", manage: true, owner: true };

describe("Get help on the engine", () => {
  it("#1649: a failed run's Get help says why, from the engine's record, and Check again checks the same run", async () => {
    const { address } = await engine([
      [{ type: "end", outcome: "failed", failure: { kind: "not_signed_in" } }],
    ]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: null });
    const run = await until(me.client, (state) =>
      state.transcripts[key]?.runs.find((each) => each.state === "failed"),
    );
    const subject = { botId, run: { key, runId: run.id } };

    await me.apply({ type: "helpCheck", subject });
    const help = me.client.state.help!;
    expect(help).toMatchObject({ status: "ready", subject, attempts: [], repair: null });
    expect(help.checks.map(({ id, outcome }) => [id, outcome])).toEqual([
      ["engine", "ok"],
      ["program", expect.any(String)],
      ["subscription", "ok"],
      ["folder", "ok"],
      ["space", expect.any(String)],
      ["attempt", "problem"],
    ]);
    expect(help.checks.at(-1)!.line).toBe("Codex was signed out for this run.");
    expect(help.checks.every((check) => check.words === null)).toBe(true);

    // Check again names no subject: the panel's own is checked again.
    await me.apply({ type: "helpCheck" });
    expect(me.client.state.help).toMatchObject({ status: "ready", subject });

    await me.apply({ type: "helpClose" });
    expect(me.client.state.help).toBeNull();
  });

  it("#1649: with the engine out of reach, Get help says so and sends nothing", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    me.client.pause();
    const sent = me.sockets.flatMap((each) => each.sent).length;
    await me.apply({ type: "helpCheck", subject: { botId } });
    expect(me.client.state.help!.checks).toEqual([
      expect.objectContaining({
        id: "engine",
        outcome: "problem",
        line: "Clawtrate isn't connected to your bots' engine.",
        reason: "Nothing else can be checked until it connects again.",
      }),
    ]);
    expect(me.sockets.flatMap((each) => each.sent)).toHaveLength(sent);
  });

  it("#1649: a client let go loses the panel's checks with everything held, and answers a new check", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const subject = { botId };
    await me.apply({ type: "helpCheck", subject });
    const { target } = me.client.state.connection;
    // As after a start that failed: the panel checks again, told by the checks or by the target.
    me.client.disconnect();
    expect(me.client.state.help ?? null).toBeNull();
    expect(me.client.state.connection.target).not.toBe(target);
    await me.apply({ type: "helpCheck", subject });
    expect(me.client.state.help).toMatchObject({
      status: "ready",
      subject,
      checks: [{ id: "engine", outcome: "problem", fix: "reconnect" }],
    });
  });

  it("#1649: Check again has the engine look at the program again; opening the panel doesn't", async () => {
    const { address } = await engine([]);
    const me = await peer(address);
    const botId = await bot(me);
    const asked = () =>
      me.sockets
        .flatMap((each) => each.sent)
        .filter((frame) => frame.kind === "help.check")
        .map((frame) => frame.payload);

    await me.apply({ type: "helpCheck", subject: { botId } });
    await me.apply({ type: "helpCheck" });
    expect(asked()).toEqual([{ botId }, { botId, fresh: true }]);
    expect(me.client.state.help).toMatchObject({ status: "ready", subject: { botId } });
  });

  it("#1649: an engine from before these checks says so, and to update it", async () => {
    const { address } = await engine([]);
    // An older engine has no `help.check`: it answers it as a read it doesn't know.
    const me = await peer(address, {
      rewrite: (frame) => {
        if (frame.kind === "help.check") frame.kind = "help.unknown";
      },
    });
    const botId = await bot(me);
    await me.apply({ type: "helpCheck", subject: { botId } });
    const [only, ...rest] = me.client.state.help!.checks;
    expect(rest).toEqual([]);
    expect(only).toMatchObject({ id: "engine", outcome: "problem" });
    const { computer } = me.client.state.connection;
    expect(only!.line).toBe(
      `${computer!.replace(/^this /, "This ")} runs an older Clawtrate that can't do these checks. Update it, then choose Check again.`,
    );
  });

  it("#1649: a bot on another computer is said by that computer, with none of this one's program or subscription", () => {
    const answer = (connected: boolean) => ({
      agents: [{ agent: "codex" as const, state: "unknown" as const, signInCommand: null }],
      bot: {
        id: "bot-1",
        folderMissing: false,
        subscription: { id: "codex", name: "Codex", homeChanged: false, out: null },
        computer: { name: "Spare laptop", connected },
      },
    });
    const lines = (connected: boolean) =>
      engineHelpChecks(answer(connected), OWNER).map(({ id, outcome, line }) => [
        id,
        outcome,
        line,
      ]);
    expect(lines(false)).toEqual([
      ["engine", "ok", "Clawtrate is connected to your bots' engine."],
      ["computer", "problem", "This bot works on Spare laptop, which isn't connected."],
      ["program", "unknown", "Clawtrate can't check Codex on Spare laptop from here."],
      ["folder", "ok", "This bot's folder is in place."],
    ]);
    expect(lines(true)[1]).toEqual(["computer", "ok", "Spare laptop is connected."]);
  });

  it("#7464: Get help says a signed-in program needs a plan without offering sign-in again", () => {
    const checks = engineHelpChecks(
      {
        agents: [{ agent: "claude", state: "needs-plan", signInCommand: null }],
      },
      OWNER,
    );
    const program = checks.find((each) => each.id === "program");
    expect(program).toMatchObject({ outcome: "problem" });
    expect(program).not.toHaveProperty("fix");
  });

  it("#8989: Get help says that a program doesn't start, and offers to install it again", () => {
    const program = (more: object, viewer = OWNER) =>
      engineHelpChecks(
        { agents: [{ agent: "claude", signInCommand: null, ...more }] } as never,
        viewer,
      ).find((each) => each.id === "program")!;
    const broken = { state: "unknown", doesntStart: true };
    expect(program(broken)).toMatchObject({
      outcome: "problem",
      line: "Claude Code is installed on this Mac, but it doesn't start.",
      reason: "Bots on it can't answer until it's installed again.",
      fix: "install",
    });
    expect(program(broken, { ...OWNER, cantRunComputer: true })).toMatchObject({
      instead: "Fix this on this Mac.",
    });
    expect(program({ state: "unknown" })).not.toHaveProperty("fix");
  });

  it("#8867: a missing paid plan is said in the line beside its problem mark, not only behind its i", () => {
    const { line, reason } = engineHelpChecks(
      { agents: [{ agent: "claude", state: "needs-plan", signInCommand: null }] },
      OWNER,
    ).find((each) => each.id === "program")!;
    expect(line).toBe(`Claude Code is signed in on ${OWNER.computer} but needs a paid plan.`);
    expect(reason).toBe("Bots on it can't answer without one.");
  });

  it("#1649: a subscription goes by the name Providers shows, in each of its lines", () => {
    const line = (subscription: { id: string; name: string }, more: object = {}) =>
      engineHelpChecks(
        {
          agents: [{ agent: "codex", state: "ready", signInCommand: null }],
          bot: {
            id: "bot-1",
            folderMissing: false,
            subscription: { ...subscription, homeChanged: false, out: null, ...more },
          },
          lowOnSpace: false,
        },
        OWNER,
      ).find(({ id }) => id === "subscription")?.line;
    // The engine's record calls the agent's own "Default".
    const own = { id: "codex", name: "Default" };
    const work = { id: "sub-1", name: "Work" };
    expect(line(own)).toBe("Codex isn't at a usage limit.");
    expect(line(own, { out: { until: null } })).toBe("Codex is at its usage limit.");
    expect(line(work)).toBe("Codex\u00a0·\u00a0Work isn't at a usage limit.");
    expect(line(work, { homeChanged: true })).toBe(
      "Codex\u00a0·\u00a0Work's folder moved or changed, so nothing starts on it.",
    );
  });

  it("#2531: Get help says two computers have connected as the one a bot works on, connected or not, and where to choose one", async () => {
    const computerOf = async (
      connected: boolean,
      twoConnected?: true,
      named = "Studio",
      // As that computer calls itself; the answer has it as it is shown.
      name = "Studio.local",
    ) => {
      let state = {
        ...initialState,
        bots: [{ id: "bot-1", worksOn: "m-1" }],
        workMachines: [
          {
            id: "m-1",
            name,
            connected,
            lastSeenAt: 1,
            ...(twoConnected && { twoConnected }),
          },
        ],
      } as unknown as ClawtrateState;
      const answer = {
        agents: [{ agent: "codex", state: "unknown", signInCommand: null }],
        bot: {
          id: "bot-1",
          folderMissing: false,
          subscription: null,
          computer: { name: named, connected },
        },
      };
      const client = {
        get state() {
          return state;
        },
        store: {
          update: (change: (was: ClawtrateState) => ClawtrateState) => (state = change(state)),
        },
        readNow: async () => answer,
      };
      const context = { client, clock: { now: () => 1 } } as unknown as Parameters<
        typeof HELP_COMMANDS.helpCheck
      >[1];
      await HELP_COMMANDS.helpCheck({ type: "helpCheck", subject: { botId: "bot-1" } }, context);
      const { outcome, line, reason } = state.help!.checks.find(({ id }) => id === "computer")!;
      return [outcome, line, reason];
    };
    const two = [
      "problem",
      "Two computers have connected as Studio, where this bot works.",
      "Its runs wait until you choose one in Settings › Computers.",
    ];
    expect(await computerOf(true, true)).toEqual(two);
    expect(await computerOf(false, true)).toEqual(two);
    expect(await computerOf(true)).toEqual(["ok", "Studio is connected.", "Its runs start there."]);
    // Shown whole, as beside another computer that reads the same; and a name that ends so twice.
    for (const [name, shown] of [
      ["Studio.local", "Studio.local"],
      ["Studio.local.local", "Studio.local"],
    ] as const)
      expect((await computerOf(true, true, shown, name))[0]).toBe("problem");
    // The answer is about another computer than the list has for the bot, as while it is moved.
    expect(await computerOf(true, true, "Attic")).toEqual([
      "ok",
      "Attic is connected.",
      "Its runs start there.",
    ]);
  });

  it("#8570: Help offers the owner confirmation for the named subscription whose folder changed", () => {
    const answer = {
      agents: [{ agent: "codex" as const, state: "ready" as const, signInCommand: null }],
      bot: {
        id: "bot-1",
        folderMissing: false,
        subscription: { id: "work", name: "Work", homeChanged: true, out: null },
      },
    };
    const check = (viewer: HelpViewer) =>
      engineHelpChecks(answer, viewer).find(({ id }) => id === "subscription");
    expect(check(OWNER)).toMatchObject({
      fix: "confirm-folder",
      account: "codex:work",
      reason: "Only the owner can confirm that the folder still belongs to this subscription.",
    });
    expect(check({ ...OWNER, owner: false })).not.toHaveProperty("fix");
  });

  it("#1649: each repair is offered to someone who may make it, and who can or where is said in its place", () => {
    const subscription = { id: "codex", name: "Codex", homeChanged: false, out: null };
    const bot = { id: "bot-1", folderMissing: false, subscription };
    const signedOut = {
      agents: [{ agent: "codex" as const, state: "not-signed-in" as const, signInCommand: null }],
      bot,
      lowOnSpace: true,
    };
    const shown = (answer: Parameters<typeof engineHelpChecks>[0], viewer: HelpViewer) =>
      engineHelpChecks(answer, viewer).map(({ id, line, fix, account, instead }) => ({
        id,
        line,
        ...(fix && { fix }),
        ...(account && { account }),
        ...(instead && { instead }),
      }));
    const NOT_YOURS = "Only someone who can change this bot's settings can fix this.";

    expect(shown(signedOut, OWNER)).toEqual([
      { id: "engine", line: "Clawtrate is connected to your bots' engine." },
      {
        id: "program",
        line: "Codex is signed out on this Mac.",
        fix: "sign-in",
        account: "codex:codex",
      },
      { id: "subscription", line: "Codex isn't at a usage limit." },
      { id: "folder", line: "This bot's folder is in place." },
      { id: "space", line: "This Mac is almost out of space." },
    ]);
    // Someone who can't change the bot reads who can.
    const reader = { computer: "studio", manage: false, owner: false };
    expect(shown(signedOut, reader)[1]).toEqual({
      id: "program",
      line: "Codex is signed out on studio.",
      instead: NOT_YOURS,
    });

    // A moved folder is confirmed on the owner's own app; someone who manages does it there.
    const moved = {
      ...signedOut,
      bot: { ...bot, subscription: { ...subscription, homeChanged: true } },
    };
    expect(shown(moved, OWNER)[2]).toMatchObject({ fix: "confirm-folder", account: "codex:codex" });
    expect(shown(moved, { computer: "studio", manage: true, owner: false })[2]).toMatchObject({
      instead: "Fix this on studio.",
    });
    expect(shown(moved, reader)[2]).toMatchObject({ instead: NOT_YOURS });

    // A subscription at its limit, or gone: another, from the bot's settings.
    const out = {
      ...signedOut,
      bot: { ...bot, subscription: { ...subscription, out: { until: null } } },
    };
    expect(shown(out, OWNER)[2]).toMatchObject({ fix: "subscription" });
    expect(shown({ ...signedOut, bot: { ...bot, subscription: null } }, reader)[2]).toMatchObject({
      instead: NOT_YOURS,
    });

    // On the bot's own computer, as that computer last said it: only there can it sign in.
    const there = {
      agents: [{ agent: "codex" as const, state: "unknown" as const, signInCommand: null }],
      bot: {
        ...bot,
        elsewhere: true as const,
        computer: { name: "Spare laptop", connected: true, program: "not-signed-in" as const },
      },
    };
    expect(shown(there, OWNER)).toEqual([
      { id: "engine", line: "Clawtrate is connected to your bots' engine." },
      { id: "computer", line: "Spare laptop is connected." },
      {
        id: "program",
        line: "Codex is signed out on Spare laptop.",
        instead: "Fix this on Spare laptop.",
      },
      { id: "folder", line: "This bot's folder is in place." },
    ]);
    expect(engineHelpChecks(there, OWNER)[2]!.source).toBe(
      "What Spare laptop last said of its programs.",
    );
    // Told only that it works elsewhere: neither this computer's program nor its subscription.
    const { computer: _, ...unnamed } = there.bot;
    expect(shown({ ...there, bot: unnamed }, reader)).toEqual([
      { id: "engine", line: "Clawtrate is connected to your bots' engine." },
      {
        id: "program",
        line: "This bot works on another computer. You can't check Codex there from this device.",
      },
      { id: "folder", line: "This bot's folder is in place." },
    ]);
    // Room on the engine's computer says nothing of a bot that works elsewhere; too little does.
    const space = (lowOnSpace: boolean) =>
      shown({ ...there, lowOnSpace }, OWNER).find(({ id }) => id === "space")?.line;
    expect(space(false)).toBeUndefined();
    expect(space(true)).toBe("This Mac is almost out of space.");
    expect(engineHelpChecks(signedOut, OWNER)[1]!.reason).toBe(
      "Bots on it can't answer until it's signed in.",
    );
    expect(shown({ agents: [], lowOnSpace: false }, OWNER)).toEqual([
      { id: "engine", line: "Clawtrate is connected to your bots' engine." },
      { id: "space", line: "This Mac has room for the bots' work." },
    ]);
  });

  it("#1649: a run whose program wasn't there names the computer the run was on", () => {
    const subscription = { id: "codex", name: "Codex", homeChanged: false, out: null };
    const line = (
      turn: { computer?: string; elsewhere?: boolean },
      viewer = OWNER,
      bot: { elsewhere?: true } = {},
    ) =>
      engineHelpChecks(
        {
          agents: [{ agent: "codex", state: "unknown", signInCommand: null }],
          bot: { id: "bot-1", folderMissing: false, subscription, ...bot },
          turn: {
            id: "run-1",
            status: "failed",
            failureKind: "not-found",
            resetsAt: null,
            ...turn,
          },
        },
        viewer,
      ).at(-1)!.line;
    expect(line({})).toBe("Codex wasn't on this Mac for this run.");
    expect(line({}, { computer: "studio", manage: true, owner: false })).toBe(
      "Codex wasn't on studio for this run.",
    );
    // The run's computer, wherever its bot works since.
    expect(line({ elsewhere: true, computer: "Spare laptop" })).toBe(
      "Codex wasn't on Spare laptop for this run.",
    );
    // Told only that it was another one, or by an engine from before it told either.
    const unnamed = "Codex wasn't on the other computer for this run.";
    expect(line({ elsewhere: true })).toBe(unnamed);
    expect(line({}, OWNER, { elsewhere: true })).toBe(unnamed);
    // One here, before its bot went to work on another.
    expect(line({ elsewhere: false }, OWNER, { elsewhere: true })).toBe(
      "Codex wasn't on this Mac for this run.",
    );
  });

  it("#1649: a run its model or a missing choice of one stopped offers the bot's model", () => {
    const attempt = (failureKind: "model-refused" | "choice-needed", manage = true) =>
      engineHelpChecks(
        {
          agents: [{ agent: "opencode", state: "ready", signInCommand: null }],
          turn: { id: "run-1", status: "failed", failureKind, resetsAt: null },
        },
        { ...OWNER, manage },
      ).at(-1)!;
    for (const kind of ["model-refused", "choice-needed"] as const) {
      expect(attempt(kind)).toMatchObject({ id: "attempt", fix: "model" });
      expect(attempt(kind, false)).toMatchObject({
        instead: "Only someone who can change this bot's settings can fix this.",
      });
      expect(attempt(kind, false)).not.toHaveProperty("fix");
    }
  });

  it("#5230: a refused model is said to be the chat's when the chat has one of its own, else the bot's", async () => {
    const refused = [
      { type: "end", outcome: "failed", failure: { kind: "model_refused" } },
    ] as const;
    const { address } = await engine([refused, refused]);
    const me = await peer(address);
    const botId = await bot(me);
    const { key } = await me.apply({ type: "createTask", botId, text: "Hi", label: "Notes" });
    await me.apply({ type: "openSession", key });
    /** What Get help says of the chat's `n`th run, once it has failed. */
    const line = async (n: number) => {
      const run = await until(me.client, (state) => {
        const each = state.transcripts[key]?.runs[n];
        return each?.state === "failed" && each;
      });
      await me.apply({ type: "helpCheck", subject: { botId, run: { key, runId: run.id } } });
      return me.client.state.help!.checks.at(-1)!.line;
    };
    expect(await line(0)).toBe("Codex wouldn't run this bot's model.");
    const task = { key, botId, sessionId: key };
    const patch = { model: "codex/gpt-b" };
    await me.apply({ type: "setTaskModel", task, stamp: stamp(me.client), patch });
    await me.apply({ type: "sendMessage", key, text: "Again", mode: "auto", attachmentIds: [] });
    expect(await line(1)).toBe("Codex wouldn't run this chat's model.");
    // The first run was refused the bot's, before the chat had one.
    expect(await line(0)).toBe("Codex wouldn't run this bot's model.");
    // The bot moves to the model the chat has of its own: the second run was refused the chat's.
    await me.apply({
      type: "setBotModel",
      botId,
      model: "gpt-b",
      effort: null,
      stamp: stamp(me.client),
    });
    expect(await line(1)).toBe("Codex wouldn't run this chat's model.");
  });

  it("#1649: a missing folder says the chat's own next step, with the path only where the chat has it", () => {
    const answer = {
      agents: [{ agent: "codex" as const, state: "ready" as const, signInCommand: null }],
      bot: {
        id: "bot-1",
        folderMissing: true,
        subscription: { id: "codex", name: "Codex", homeChanged: false, out: null },
      },
    };
    const folder = (bot?: { name: string; missingFolder?: string }) =>
      engineHelpChecks(answer, OWNER, bot).find(({ id }) => id === "folder")!;
    const missing = { name: "Otto", missingFolder: "/Volumes/Work/otto" };
    expect(folder(missing)).toMatchObject({
      line: "This bot's folder is missing.",
      instead: folderWords(missing)!.reason,
    });
    expect(folder(missing).instead).toBe("Put it back at /Volumes/Work/otto, or remove Otto.");
    expect(folder({ name: "Otto" })).not.toHaveProperty("instead");
    expect(folder()).not.toHaveProperty("instead");
  });

  it("#5684: a program Clawtrate can't start says so in the card's words, with the same repair, and one that isn't there reads as before", () => {
    const row = (more: object) => {
      const program = {
        ...{ agent: "codex" as const, state: "not-found" as const, signInCommand: null },
        ...more,
      };
      const checks = engineHelpChecks({ agents: [program], lowOnSpace: false }, OWNER);
      return checks.find(({ id }) => id === "program")!;
    };
    expect(row({ launcherRefused: true })).toMatchObject({
      line: "Clawtrate can't start Codex on this Mac.",
      reason: "Bots on it can't answer until there's a copy Clawtrate can start.",
      fix: "install",
    });
    expect(row({})).toMatchObject({
      line: "Codex isn't installed on this Mac.",
      reason: "Bots on it can't answer until it is.",
      fix: "install",
    });
  });

  it("#3617: signing in and installing on the engine's computer is offered to who may change it, and the rest read where", () => {
    const line = (state: "not-signed-in" | "not-found", more: object) => {
      const { bot: _, ...answer } = {
        agents: [{ agent: "codex" as const, state, signInCommand: null }],
        bot: undefined,
        lowOnSpace: false,
      };
      const viewer = helpViewer({
        ...{ computer: "studio", canManage: true, scopes: ["read", "operate", "manage"] },
        ...more,
      });
      const { fix, instead } = engineHelpChecks(answer, viewer).find(({ id }) => id === "program")!;
      return { fix, instead };
    };
    for (const [state, fix] of [
      ["not-signed-in", "sign-in"],
      ["not-found", "install"],
    ] as const) {
      expect(line(state, {})).toEqual({ fix });
      expect(line(state, { cantRunComputer: true })).toEqual({ instead: "Fix this on studio." });
      expect(line(state, { cantRunComputer: true, canManage: false })).toEqual({
        instead: "Only someone who can change this bot's settings can fix this.",
      });
    }
  });

  it("#1649: an engine's computer with no name is your bots' computer to another device, never this one", () => {
    const named = (computer: string | undefined, scopes: ("read" | "manage" | "owner")[]) =>
      helpViewer({ ...(computer && { computer }), canManage: true, scopes }).computer;
    expect(named(undefined, ["read"])).toBe("your bots' computer");
    expect(named("this computer", ["read", "manage"])).toBe("your bots' computer");
    expect(named("this computer", ["read", "manage", "owner"])).toBe("this computer");
    expect(named("studio", ["read"])).toBe("studio");
    const viewer = { computer: "your bots' computer", manage: true, owner: false };
    expect(engineHelpChecks({ agents: [], lowOnSpace: true }, viewer)[1]!.line).toBe(
      "Your bots' computer is almost out of space.",
    );
  });
});

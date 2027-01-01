// Get help on the engine (#1649): `help.check` answers from the record and the last look at each
// agent program, and signs in or asks nothing; with `fresh` (Check again) it first has the program
// looked at again, as `agents.look` does.
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LOW_SPACE_BYTES, lowOnSpace } from "../src/help.ts";
import type { EngineRecord, Payload } from "../src/index.ts";
import type { ShellAgent } from "../src/wire/frames.ts";
import { testRecord } from "./helpers.ts";
import { owner, serve, type Frame, type Peer } from "./socket.ts";

const row = (agent: "codex" | "claude", state: ShellAgent["state"]): ShellAgent => ({
  agent,
  state,
  ...(agent === "codex" ? { version: "0.98.0" } : {}),
  models: [],
  modelsListed: false,
  modelsAt: null,
  lookedAt: 1000,
  canInstall: false,
  canSignIn: true,
  installCommand: null,
  signInCommand: `${agent} login`,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
});

let ids = 0;
const commit = (record: EngineRecord, kind: string, payload: Payload) =>
  record.commit({ id: `c-${++ids}`, kind, payload, at: 5000 }).receipt;

async function read(peer: Peer, payload: Frame): Promise<Frame> {
  const id = `r-${++ids}`;
  peer.send({ t: "read", id, kind: "help.check", payload });
  for (;;) {
    const frame = await peer.next();
    if (frame.t === "answer" && frame.id === id)
      return frame.ok === true ? (frame.value as Frame) : { refused: frame.reason };
  }
}

describe("help.check", () => {
  it("#1649: says a bot's program is signed out and why its run failed, from what the engine holds", async () => {
    const record = testRecord();
    const [taskId] = commit(record, "task.create", { botId: "bot-1" }).made as string[];
    const [, turnId] = commit(record, "message.send", { taskId: taskId!, text: "Hello" })
      .made as string[];
    commit(record, "turn.begin", { turnId: turnId!, subscriptionId: "codex" });
    commit(record, "turn.end", {
      turnId: turnId!,
      status: "failed",
      failureKind: "not-signed-in",
      failureMessage: "Codex is signed out.",
      resetsAt: null,
    });
    const signIns: string[] = [];
    const server = await serve(record, {
      programs: {
        list: () => [row("codex", "ready"), row("claude", "not-found")],
        signInOf: (subscription) => {
          signIns.push(subscription.id);
          return { state: "not-signed-in", signingIn: false, lastSignIn: null };
        },
        subscribe: () => () => {},
        followed: () => {},
        endSignInsBy: () => {},
        asksToInstall: false,
        isInstalling: () => false,
      },
    });
    const peer = await owner(server.port);

    expect(await read(peer, { botId: "bot-1", turnId: turnId! })).toEqual({
      agents: [
        { agent: "codex", state: "not-signed-in", version: "0.98.0", signInCommand: "codex login" },
      ],
      bot: {
        id: "bot-1",
        folderMissing: false,
        subscription: { id: "codex", name: expect.any(String), homeChanged: false, out: null },
      },
      turn: {
        id: turnId,
        status: "failed",
        failureKind: "not-signed-in",
        resetsAt: null,
        elsewhere: false,
      },
    });
    expect(signIns).toEqual(["codex"]);

    // Asked about no bot: every program as last looked at.
    expect(await read(peer, {})).toEqual({
      agents: [
        { agent: "codex", state: "ready", version: "0.98.0", signInCommand: "codex login" },
        { agent: "claude", state: "not-found", signInCommand: "claude login" },
      ],
    });
    // A run is asked about only with its own bot.
    expect(await read(peer, { botId: "bot-1", turnId: "another" })).toEqual({
      refused: "That run is not this bot's.",
    });
    expect(await read(peer, { botId: "nobody" })).toEqual({
      refused: "That bot is not on this engine.",
    });
  });

  it("#5684: a launcher Clawtrate can't start is said beside not-found, also while the next look runs, and never beside another state", async () => {
    let state: ShellAgent["state"] = "not-found";
    const server = await serve(testRecord(), {
      programs: {
        list: () => [{ ...row("codex", state), launcherRefused: true }],
        signInOf: () => ({
          state: state === "looking" ? "not-found" : state,
          signingIn: false,
          lastSignIn: null,
        }),
        subscribe: () => () => {},
        followed: () => {},
        endSignInsBy: () => {},
        asksToInstall: false,
        isInstalling: () => false,
      },
    });
    const peer = await owner(server.port);
    const refused = async () => {
      const answer = (await read(peer, { botId: "bot-1" })) as { agents: Frame[] };
      return answer.agents[0]!.launcherRefused;
    };
    expect(await refused()).toBe(true);
    state = "looking";
    expect(await refused()).toBe(true);
    state = "not-signed-in";
    expect(await refused()).toBeUndefined();
  });

  it.each([true, false])(
    "#2109: while an installer may still run, its program isn't said to be missing or broken, which an app answers with Install: on Windows only (%s)",
    async (windows) => {
      let now: Partial<ShellAgent> = {};
      let runs = true;
      const server = await serve(testRecord(), {
        programs: {
          list: () => [{ ...row("claude", "not-found"), installing: runs, ...now }],
          signInOf: () => ({ state: "not-found", signingIn: false, lastSignIn: null }),
          subscribe: () => () => {},
          followed: () => {},
          endSignInsBy: () => {},
          asksToInstall: windows,
          isInstalling: (agent) => agent === "claude" && runs,
        },
      });
      const peer = await owner(server.port);
      const said = async (row: Partial<ShellAgent> = {}) => {
        now = row;
        const { state, doesntStart } = ((await read(peer, {})) as { agents: Frame[] }).agents[0]!;
        return doesntStart === undefined ? state : [state, "doesn't start"];
      };
      const broken = { state: "unchecked", doesntStart: true } as const;
      expect(await said()).toBe(windows ? "looking" : "not-found");
      expect(await said(broken)).toEqual(windows ? "looking" : ["unchecked", "doesn't start"]);
      expect(await said({ state: "ready" })).toBe("ready");
      runs = false;
      expect(await said()).toBe("not-found");
      expect(await said(broken)).toEqual(["unchecked", "doesn't start"]);
    },
  );

  it("#1649: Check again looks at the bot's program again and answers once that look ends", async () => {
    const record = testRecord();
    let state: "not-signed-in" | "ready" = "not-signed-in";
    let finish: (answer: { value: unknown }) => void = () => {};
    const looks: Payload[] = [];
    const server = await serve(record, {
      programs: {
        list: () => [row("codex", "ready")],
        signInOf: () => ({ state, signingIn: false, lastSignIn: null }),
        subscribe: () => () => {},
        followed: () => {},
        endSignInsBy: () => {},
        asksToInstall: false,
        isInstalling: () => false,
      },
      callers: {
        "agents.look": (payload: Payload) => {
          looks.push(payload);
          return new Promise<{ value: unknown }>((resolve) => (finish = resolve));
        },
      },
    });
    const peer = await owner(server.port);
    const program = async (payload: Frame) =>
      ((await read(peer, payload)) as { agents: Frame[] }).agents[0];

    // Opened: the last look, and nothing looked at.
    expect(await program({ botId: "bot-1" })).toMatchObject({ state: "not-signed-in" });
    expect(looks).toEqual([]);

    // Check again: the answer waits for the look, then says what it found.
    const again = program({ botId: "bot-1", fresh: true });
    await expect.poll(() => looks).toEqual([{ subscription: "codex", fresh: true }]);
    state = "ready";
    finish({ value: { subscription: "codex", agent: "codex", state: "ready" } });
    expect(await again).toMatchObject({ state: "ready" });

    // A look that didn't finish keeps an earlier state: Check again says it isn't known.
    const cut = program({ botId: "bot-1", fresh: true });
    await expect.poll(() => looks).toHaveLength(2);
    finish({
      value: { subscription: "codex", agent: "codex", state: "ready", checkFailed: "timed-out" },
    });
    expect(await cut).toMatchObject({ state: "unknown" });

    // Asked about no bot, every program is looked at, each said by its own look.
    const all = read(peer, { fresh: true });
    await expect.poll(() => looks.at(-1)).toEqual({ fresh: true });
    finish({ value: { agents: [] } });
    expect(await all).toEqual({
      agents: [{ agent: "codex", state: "ready", version: "0.98.0", signInCommand: "codex login" }],
    });
  });

  it("#1649: Get help says whether the engine's computer is almost out of space", async () => {
    let low: boolean | undefined = true;
    const server = await serve(testRecord(), { lowOnSpace: () => low });
    const peer = await owner(server.port);
    expect(await read(peer, { botId: "bot-1" })).toMatchObject({ lowOnSpace: true });
    low = false;
    expect(await read(peer, {})).toMatchObject({ lowOnSpace: false });
    // Where it can't tell, it says nothing of it, as an engine before it.
    low = undefined;
    expect(await read(peer, {})).not.toHaveProperty("lowOnSpace");

    // Almost out: less than a gigabyte, or than a copy of the record needs.
    const home = tempDir("help-space-");
    expect(lowOnSpace(home, () => LOW_SPACE_BYTES * 2)).toBe(false);
    expect(lowOnSpace(home, () => LOW_SPACE_BYTES - 1)).toBe(true);
    expect(
      lowOnSpace(home, () => {
        throw new Error("unreadable");
      }),
    ).toBeUndefined();
  });
});

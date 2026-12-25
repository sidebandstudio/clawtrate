// Another tool server under the engine's tool server's name, against a whole engine with the
// scripted agent standing in for Claude Code and for Codex: the program says the server under that
// name is up, and the engine never heard from its session. The task then says, once a session,
// that the bot can't use Clawtrate's tools and what to change, and none of that session's calls is
// recorded as the engine's. What a chat says of a bot that asks before changes is checked here too:
// that the tools its folder brings stay off, and why its program didn't start.

import {
  CantAskEveryTimeError,
  FolderSettingsError,
  ScriptedAgent,
  type AgentAdapter,
  type FolderPart,
  type OpenSessionInput,
  type ScriptStep,
} from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { owner, SECRET, type Frame, type Peer } from "./socket.ts";

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function command(peer: Peer, kind: string, payload: Frame): Promise<Frame> {
  const id = `c-${++ids}`;
  peer.send({ t: "command", id, kind, payload });
  return until(peer, (frame) => frame.t === "result" && frame.id === id);
}

/** The task as the engine holds it once `turns` of its turns have finished. */
async function ended(peer: Peer, taskId: string, turns = 1): Promise<Frame> {
  for (;;) {
    peer.send({ t: "follow", stream: "task", taskId });
    const shown = await until(peer, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    peer.send({ t: "unfollow", stream: "task", taskId });
    const done = (shown.turns as Frame[]).filter((turn) => turn.status === "finished");
    if (done.length >= turns) return shown;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const made = (result: Frame) => (result.made as string[])[0] as string;

/** The program saying the server under the engine's tool server's name is up. */
const ready: ScriptStep = { type: "notice", notice: { kind: "engine_tools_ready" } };
const read: ScriptStep = { type: "tool", id: "read", tool: "read_task", input: {} };
const say: ScriptStep = { type: "say", pieces: ["Done."] };

/**
 * An engine with one bot, Ada, on the scripted agent as `agent`, playing `turns`. `connects`: the
 * program reaches the engine's tools as each session opens, as it does when the server under that
 * name is the engine's; not, when another server has the name. `opens` runs as each session opens.
 */
async function engineWith(
  agent: "claude" | "codex",
  connects: boolean,
  turns: ScriptStep[][],
  opens?: () => void,
) {
  const home = `${tempDir("tools-shadowed-")}/home`;
  const scripted = new ScriptedAgent({ turns });
  /** Whether each session's calls are the engine's to ask about, as its program opens. */
  const atOpen: (boolean | undefined)[] = [];
  const adapter = {
    kind: scripted.kind,
    capabilities: () => scripted.capabilities(),
    async openSession(input: OpenSessionInput) {
      opens?.();
      const server = input.toolServer;
      if (connects && server !== undefined) {
        await fetch(server.url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${server.bearerToken}`,
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
          },
          body: JSON.stringify({
            jsonrpc: "2.0",
            id: 0,
            method: "initialize",
            params: {
              protocolVersion: "2025-06-18",
              capabilities: {},
              clientInfo: { name: "stand-in", version: "1" },
            },
          }),
        }).then((response) => response.text());
      }
      atOpen.push(input.engineAsks?.own());
      return scripted.openSession(input);
    },
  } as AgentAdapter;
  const engine = await startEngine({
    home,
    ownerSecret: SECRET,
    agents: new Map([[agent, adapter]]),
    env: {},
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  peer.send({ t: "follow", stream: "shell" });
  const botId = made(await command(peer, "bot.create", { name: "Ada", job: "Draws.", agent }));
  await until(
    peer,
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  /** The same, as it is known now. */
  const now = () => scripted.opened.map((input) => input.engineAsks?.own());
  return { peer, botId, atOpen, now };
}

/** A new task of the bot, sent `messages` messages, each a turn, once they have all finished. */
async function run(peer: Peer, botId: string, messages = 1): Promise<Frame> {
  const taskId = made(await command(peer, "task.create", { botId, title: "Harbour notes" }));
  for (let n = 1; n <= messages; n += 1) {
    await command(peer, "message.send", { taskId, text: `Go ${n}` });
    await ended(peer, taskId, n);
  }
  return ended(peer, taskId, messages);
}

/** The task's lines about the engine's tools, with their sentence. */
const shadowed = (shown: Frame) =>
  (shown.messages as Frame[])
    .filter((message) => (message.line as Frame | null)?.kind === "tools-shadowed")
    .map(({ text, line }) => ({ text, line }));

const engineTools = (shown: Frame) =>
  (shown.items as Frame[]).map(({ id, engineTool }) => ({ id, engineTool }));

const PROGRAMS = [
  ["claude", "Claude Code"],
  ["codex", "Codex"],
] as const;

describe.each(PROGRAMS)("another tool server under the engine's name, on %s", (agent, program) => {
  it(`#3190: says once that ${program}'s server named “clawtrate” is another's, and records none of its calls`, async () => {
    const { peer, botId } = await engineWith(agent, false, [[ready, read, say]]);
    const shown = await run(peer, botId);
    expect(shadowed(shown)).toEqual([
      {
        text:
          `Ada can't use Clawtrate's tools: ${program} has another tool server named “clawtrate”. ` +
          `Rename or remove that server in ${program}'s settings.`,
        line: { kind: "tools-shadowed", agent },
      },
    ]);
    // Its call reached the engine with its ticket all the same: it is not the engine's.
    expect(engineTools(shown)).toEqual([{ id: "read", engineTool: undefined }]);
  });

  it(`#3190: says nothing when the engine heard from ${program}'s session, and records its calls`, async () => {
    const { peer, botId } = await engineWith(agent, true, [[ready, read, say]]);
    const shown = await run(peer, botId);
    expect(shadowed(shown)).toEqual([]);
    expect(engineTools(shown)).toEqual([{ id: "read", engineTool: "read_task" }]);
  });

  it(`#4168: a ${program} session's calls are asked about by its program, from the first one on, unless the server they go to is Clawtrate's own`, async () => {
    const other = await engineWith(agent, false, [[ready, read, say]]);
    await run(other.peer, other.botId);
    expect(other.atOpen).toEqual([false]);
    // Even once a request has come with the session's token.
    expect(other.now()).toEqual([false]);
    const own = await engineWith(agent, true, [[ready, read, say]]);
    await run(own.peer, own.botId);
    expect(own.atOpen).toEqual([true]);
    expect(own.now()).toEqual([true]);
  });

  it(`#3190: says it once a ${program} session, though the program says so each turn, and again for another session`, async () => {
    const { peer, botId } = await engineWith(agent, false, [
      [ready, say],
      [ready, say],
      [ready, say],
    ]);
    expect(shadowed(await run(peer, botId, 2))).toHaveLength(1);
    // Another task is another session of the program.
    expect(shadowed(await run(peer, botId))).toHaveLength(1);
  });
});

describe("a bot that asks before changes", () => {
  const off: ScriptStep = { type: "notice", notice: { kind: "folder_tools_off" } };

  it("#5080: says once in each chat that the tools its folder brings stay off", async () => {
    const { peer, botId } = await engineWith("claude", true, [
      [off, say, off],
      [off, say],
    ]);
    for (const messages of [2, 1]) {
      const { messages: shown } = await run(peer, botId, messages);
      const lines = (shown as Frame[]).filter(
        ({ line }) => (line as Frame | null)?.kind === "folder-tools-off",
      );
      expect(lines.map(({ text }) => text)).toEqual([
        "Ada's folder brings connected tools of its own. They stay off while Ada asks first.",
      ]);
    }
  });

  const lines = (shown: Frame, kind: string) =>
    (shown.messages as Frame[])
      .filter(({ line }) => (line as Frame | null)?.kind === kind)
      .map(({ text }) => text);

  it("#5080: says once in each chat that it asks about every command, and why", async () => {
    const each: ScriptStep = { type: "notice", notice: { kind: "folder_asks_each" } };
    const { peer, botId } = await engineWith("claude", true, [
      [each, say, each],
      [each, say],
    ]);
    for (const messages of [2, 1])
      expect(lines(await run(peer, botId, messages), "folder-asks-each")).toEqual([
        "Ada asks about every command, because its folder has Claude Code settings of its own.",
      ]);
  });

  it("#5080: says that it works without settings in its folder, and again only once something else is missing", async () => {
    const off = (
      helpers: boolean,
      mark: string,
      missing?: readonly FolderPart[],
      skills?: "some" | "all",
    ): ScriptStep => ({
      type: "notice",
      notice: {
        ...{ kind: "folder_settings_off", helpers, mark },
        ...(missing && { missing }),
        ...(skills && { skills }),
      },
    });
    const { peer, botId } = await engineWith("claude", true, [
      [off(false, "a"), say, off(false, "a")],
      [off(false, "a"), say],
      [off(true, "b"), say],
      [off(true, "b"), say],
      [off(false, "c", ["plugins", "tools", "helpers"]), say],
      [off(false, "d", ["tools"]), say],
      [off(false, "e", ["helpers", "commands"], "some"), say],
      [off(false, "f", [], "some"), say],
      [off(false, "g", [], "all"), say],
      [off(false, "h", ["tools"], "all"), say],
    ]);
    const words =
      "Ada's folder has Claude Code settings that don't go with Ask before changes. Ada works without them";
    expect(lines(await run(peer, botId, 10), "folder-settings-off")).toEqual([
      `${words}.`,
      `${words}, and without the folder's helpers and commands.`,
      `${words}, and without the folder's helpers, connected tools and plugins.`,
      `${words}, and without the folder's connected tools.`,
      `${words}, and without the folder's helpers, commands and some of its skills.`,
      `${words}, and without some of the folder's skills.`,
      `${words}, and without the folder's skills.`,
      `${words}, and without the folder's connected tools and skills.`,
    ]);
  });

  it.each([
    [
      "its program is too old for it",
      () => new CantAskEveryTimeError(),
      `Update Claude Code on ${process.platform === "darwin" ? "this Mac" : "this computer"} to use Ask before changes.`,
    ],
    [
      "a file in its folder can't be read",
      () => new FolderSettingsError(".claude/settings.json"),
      "A settings file in Ada's folder can't be read (.claude/settings.json). Fix or remove it, then try again.",
    ],
  ])(
    "#5080: doesn't start when it can't ask, and says what to do, %#",
    async (_why, error, words) => {
      const { peer, botId } = await engineWith("claude", true, [[say]], () => {
        throw error();
      });
      const taskId = made(await command(peer, "task.create", { botId, title: "Harbour notes" }));
      await command(peer, "message.send", { taskId, text: "Go" });
      const turn = await vi.waitFor(async () => {
        peer.send({ t: "follow", stream: "task", taskId });
        const shown = await until(peer, ({ t }) => t === "task.snapshot");
        peer.send({ t: "unfollow", stream: "task", taskId });
        const [found] = shown.turns as Frame[];
        expect(found).toMatchObject({ status: "failed" });
        return found;
      });
      expect(JSON.stringify(turn)).toContain(words);
    },
  );
});

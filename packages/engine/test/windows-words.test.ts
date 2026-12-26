// What a bot and a person read about the engine's own computer when it is a PC (#2880): the engine
// words its own sentences for Windows, and says so in its welcome. A whole engine, its socket and
// its tools; the agent program and the computer are stand-ins, and nothing here runs on Windows.
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ScriptedAgent, type AgentAdapter, type OpenSessionInput } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { MAC_LEVEL_WORDS, macLevelRefusal, macLevelWords } from "../src/bots/mac-level.ts";
import type { ComputerHost, ComputerResult } from "../src/computer.ts";
import {
  ENGINE_PROTOCOL,
  startEngine,
  TOOLS_RULES,
  TOOLS_RULES_ELSEWHERE,
  TOOLS_RULES_WINDOWS,
} from "../src/index.ts";
import {
  COMPUTER_RULES,
  computerRules,
  computerTool,
  WINDOWS_COMPUTER_RULES,
} from "../src/tools/computer.ts";
import { computerWords } from "../src/tools/computer-words.ts";
import { connect, owner, SECRET, type Frame, type Peer } from "./socket.ts";

const PICTURE: ComputerResult = { status: "picture", width: 160, height: 90, png: "iVBORw0KGgoB" };
const LOOK = { action: "screenshot" };
const CLICK = { action: "click", x: 120, y: 40 };
/** What a sentence on Windows never says: a Mac, its permissions, its folders or its scripts. */
const MAC_ONLY =
  /Mac|AppleScript|JXA|Accessibility|Screen Recording|System Settings|Applications|cmd\+/u;

async function until(peer: Peer, match: (frame: Frame) => boolean): Promise<Frame> {
  for (;;) {
    const frame = await peer.next();
    if (match(frame)) return frame;
  }
}

let ids = 0;
async function send(peer: Peer, t: "command" | "call", kind: string, payload: Frame = {}) {
  const id = `w-${++ids}`;
  peer.send({ t, id, kind, payload });
  return until(peer, (frame) => frame.id === id && (frame.t === "result" || frame.t === "answer"));
}

/** A stand-in computer host: a picture, and a click that would land in Clawtrate's own window. */
function standIn() {
  const perform = vi.fn<ComputerHost["perform"]>(async ({ action }) =>
    action === "screenshot"
      ? PICTURE
      : { status: action === "check" ? "ready" : action === "click" ? "own-window" : "sent" },
  );
  return { perform, close: vi.fn() } satisfies ComputerHost;
}

/** An engine on `platform` with Ada, whose turns run until they are stopped, its owner and a paired device. */
async function engineOn(platform: NodeJS.Platform, host: ComputerHost | null, embedded = false) {
  const opened: OpenSessionInput[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 4 }, () => [{ type: "pause", ms: 1 }] as const),
    clock: { sleep: () => new Promise(() => {}) },
  });
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: (given) => (opened.push(given), agent.openSession(given)),
  };
  const engine = await startEngine({
    home: tempDir("ww-"),
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    ...(host && { computerHost: host }),
    ...(!embedded && { control: { platform } }),
    computer: {
      host: "studio",
      os: platform === "win32" ? "Windows 11" : platform === "darwin" ? "macOS 15.6" : "Linux",
      arch: "x64",
    },
  });
  onTestFinished(() => engine.close());
  const me = await owner(engine.port);
  const made = await send(me, "command", "bot.create", {
    name: "Ada",
    job: "",
    agent: "codex",
    permissions: "full",
  });
  const botId = String((made.made as string[])[0]);
  const shell = async () => {
    me.send({ t: "follow", stream: "shell" });
    const frame = await until(me, (each) => each.t === "shell");
    me.send({ t: "unfollow", stream: "shell" });
    return frame;
  };
  await vi.waitFor(async () =>
    expect((await shell()).bots).toMatchObject([{ id: botId, status: "ready" }]),
  );
  const code = await send(me, "call", "device.code.create");
  const peer = await connect(engine.port);
  peer.send({
    t: "hello",
    protocol: ENGINE_PROTOCOL,
    pair: { code: (code.value as { code: string }).code, name: "Desk" },
  });
  const welcomes = [JSON.parse(me.texts[0]!) as Frame, await peer.next()];

  const cards = async (taskId: string) => {
    me.send({ t: "follow", stream: "task", taskId });
    const frame = await until(me, (each) => each.t === "task.snapshot" && each.taskId === taskId);
    me.send({ t: "unfollow", stream: "task", taskId });
    return frame.requests as Frame[];
  };
  const card = (taskId: string) =>
    vi.waitFor(async () => {
      const open = (await cards(taskId)).find((each) => each.status === "open");
      expect(open).toBeDefined();
      return open!;
    });
  const answer = (request: Frame, optionId: string) =>
    send(me, "command", "request.answer", {
      turnId: request.turnId,
      requestId: request.id,
      answer: { optionId },
    });
  /** A task of Ada's with a turn running on what the person wrote, and that turn's tools. */
  const working = async () => {
    const index = opened.length;
    const task = await send(me, "command", "task.create", { botId, title: "Plan" });
    const taskId = String((task.made as string[])[0]);
    await send(me, "command", "message.send", { taskId, text: "Hello" });
    await vi.waitFor(() => expect(opened.length).toBeGreaterThan(index));
    const { url, bearerToken } = opened[index]!.toolServer!;
    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${bearerToken}` };
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
    );
    onTestFinished(() => mcp.close());
    const call = async (name: string, args: Frame) => {
      const result = await mcp.callTool({ name, arguments: args });
      const [first] = result.content as { type: string; text?: string }[];
      return { said: first?.text ?? first?.type, error: result.isError === true };
    };
    return { taskId, call, mcp, instructions: opened[index]!.instructions };
  };
  const level = (to: string) => send(me, "call", "computer.level", { botId, level: to });
  /** The app's Undo of a level change, for a bot the engine has no such change of. */
  const undo = (of: string) =>
    send(me, "call", "computer.level.undo", { botId: of, changeId: "c" });
  return { welcomes, working, card, answer, level, undo };
}

describe("#2880: the engine on a PC words its own sentences for it", () => {
  it("#2880: a Windows engine with a computer host says so in every welcome, and no other engine says it", async () => {
    const windows = await engineOn("win32", standIn());
    for (const welcome of windows.welcomes) {
      expect(welcome.t).toBe("welcome");
      expect(welcome.ownComputer).toBe("windows");
    }
    for (const [platform, host] of [
      ["win32", null],
      ["darwin", standIn()],
      ["linux", standIn()],
    ] as const) {
      for (const welcome of (await engineOn(platform, host)).welcomes) {
        expect(welcome).toMatchObject({ t: "welcome" });
        expect(welcome).not.toHaveProperty("ownComputer");
      }
    }
  });

  it("#2880: an embedded Windows engine has no control socket and still needs a host to name a PC", async () => {
    const embedded = await engineOn("win32", standIn(), true);
    for (const welcome of embedded.welcomes) {
      expect(welcome.ownComputer).toBe("windows");
      expect(welcome).not.toHaveProperty("macComputer");
    }
    expect((await embedded.working()).instructions).toContain(WINDOWS_COMPUTER_RULES);
    const ordinary = await engineOn("win32", null, true);
    for (const welcome of ordinary.welcomes) expect(welcome).not.toHaveProperty("ownComputer");
  });

  it("#2880: a bot on a PC is given the Windows rules, with PowerShell as the fallback, in its session and its tool", async () => {
    const work = await (await engineOn("win32", standIn())).working();
    expect(work.instructions).toContain(WINDOWS_COMPUTER_RULES);
    expect(work.instructions).not.toContain(COMPUTER_RULES);
    const { tools } = await work.mcp.listTools();
    const description = tools.find(({ name }) => name === "computer")?.description ?? "";
    expect(description.startsWith(WINDOWS_COMPUTER_RULES)).toBe(true);
    expect(description).toContain("Give keys like alt+tab or enter");
    expect(description).not.toMatch(MAC_ONLY);
  });

  it("#2880: a Windows engine with no computer host and a Mac engine give a bot the rules as they were", async () => {
    for (const [platform, host] of [
      ["win32", null],
      ["darwin", standIn()],
    ] as const) {
      const work = await (await engineOn(platform, host)).working();
      expect(work.instructions).toContain(COMPUTER_RULES);
      expect(work.instructions).not.toContain(WINDOWS_COMPUTER_RULES);
      if (!host) {
        const { tools } = await work.mcp.listTools();
        const names = tools.map(({ name }) => name);
        expect(names).not.toContain("computer");
        expect(names).not.toContain("set_mac_level");
        expect(names).not.toContain("set_mac_access");
      }
    }
  });

  it("#2880: on a PC the card asks to use this PC, and Clawtrate's own window points the bot to another app the Windows way", async () => {
    const e = await engineOn("win32", standIn());
    const work = await e.working();
    const looking = work.call("computer", LOOK);
    const card = await e.card(work.taskId);
    expect(card).toMatchObject({ prompt: "Ada wants to use this PC" });
    await e.answer(card, "allow_once");
    expect(await looking).toMatchObject({ error: false });
    expect(await work.call("computer", CLICK)).toEqual({
      said:
        "Clawtrate's own window is only for the person. Open another app from the Start menu " +
        "or with alt+tab.",
      error: true,
    });
  });

  it("#2880: on a PC a View only bot asks to control this PC, and the person's yes names the PC", async () => {
    const e = await engineOn("win32", standIn());
    await e.level("view");
    const work = await e.working();
    const calling = work.call("set_mac_level", { level: "view_and_control" });
    const card = await e.card(work.taskId);
    expect(card).toMatchObject({
      prompt:
        "Let Ada control this PC? Ada could click and type on it, not only look. It asks before " +
        "it uses this PC again.",
    });
    await e.answer(card, "give_control");
    expect(await calling).toEqual({
      said:
        "The person chose View and control for you. Your next use of the PC asks them once more " +
        "before it starts.",
      error: false,
    });
  });
});

it("#2880: an Undo the record refuses for a bot that can't use the engine's computer names this PC on Windows, this Mac on a Mac", async () => {
  const windows = await engineOn("win32", standIn());
  expect(await windows.undo("nobody")).toMatchObject({
    ok: false,
    reason: "This bot can't use this PC.",
  });
  const mac = await engineOn("darwin", standIn());
  expect(await mac.undo("nobody")).toMatchObject({ ok: false, reason: MAC_LEVEL_WORDS.cantHere });
});

describe("#2880: the words for each computer", () => {
  const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);
  const levelText = (words: ReturnType<typeof macLevelWords>) =>
    JSON.stringify({ ...words, prompt: words.prompt("Ada") });

  it("#2880: a Mac's and Linux's words are the ones from before Windows had its own, to the character", () => {
    expect(computerRules()).toBe(COMPUTER_RULES);
    expect(macLevelWords()).toBe(MAC_LEVEL_WORDS);
    expect(computerWords("studio", undefined)).toEqual(computerWords("studio"));
    // The text on main at 89e3309b1a, before this change.
    expect({
      rules: sha(COMPUTER_RULES),
      tools: sha(TOOLS_RULES),
      elsewhere: sha(TOOLS_RULES_ELSEWHERE),
      level: sha(levelText(MAC_LEVEL_WORDS)),
      words: sha(JSON.stringify(computerWords("studio"))),
      unnamed: sha(JSON.stringify(computerWords())),
      tool: sha(computerTool(null).tool.description),
    }).toEqual(MAIN_PINS);
  });

  it("#2880: no computer or level instruction on a PC names a Mac, its permissions, folders or scripts", () => {
    expect(WINDOWS_COMPUTER_RULES).not.toMatch(MAC_ONLY);
    expect(WINDOWS_COMPUTER_RULES).toContain(
      "Use PowerShell from the shell only if computer is unavailable or cannot do the job.",
    );
    expect(WINDOWS_COMPUTER_RULES).toContain(
      "Only the person answers a Windows administrator prompt. Never answer one yourself.",
    );
    expect(WINDOWS_COMPUTER_RULES).toContain("ask in a routine's run too.");
    expect(WINDOWS_COMPUTER_RULES).toContain(
      "If the answer comes later as a new message, look again first, and ask again if anything has changed",
    );
    expect(computerRules("windows")).toBe(WINDOWS_COMPUTER_RULES);
    expect(TOOLS_RULES_WINDOWS).toContain(WINDOWS_COMPUTER_RULES);
    expect(TOOLS_RULES_WINDOWS).not.toContain(COMPUTER_RULES);
    // The rest of the session guide is the same.
    expect(TOOLS_RULES_WINDOWS.replace(WINDOWS_COMPUTER_RULES, COMPUTER_RULES)).toBe(TOOLS_RULES);
    expect(levelText(macLevelWords("windows"))).not.toMatch(MAC_ONLY);
    expect(macLevelWords("windows").cantHere).toBe("This bot can't use this PC.");
    for (const host of ["studio", undefined]) {
      const said = Object.values(computerWords(host, "windows")).join("\n");
      expect(said).not.toMatch(MAC_ONLY);
    }
    expect(computerWords(undefined, "windows").otherBot).toBe("This bot can't use that PC.");
    expect(computerTool(null, undefined, "windows").tool.description).not.toMatch(MAC_ONLY);
  });

  it("#2880: a refusal the record words for a Mac is said for the engine's own computer", () => {
    expect(macLevelRefusal(MAC_LEVEL_WORDS.cantHere, "windows")).toBe(
      "This bot can't use this PC.",
    );
    expect(macLevelRefusal(MAC_LEVEL_WORDS.cantHere)).toBe(MAC_LEVEL_WORDS.cantHere);
    // Any other refusal names no computer, and is passed on as it is.
    for (const why of [MAC_LEVEL_WORDS.saidNo, MAC_LEVEL_WORDS.onlyThePerson, "anything else"])
      expect(macLevelRefusal(why, "windows")).toBe(why);
  });
});

const MAIN_PINS = {
  rules: "a9aedcf132da7529",
  tools: "270610b57830fc95",
  elsewhere: "a4c4d9cf777fc82f",
  level: "f276c5b56f7fa052",
  words: "fa0078da97d1117e",
  unnamed: "4351ca5db53ef7cf",
  tool: "bf68188682596cce",
};

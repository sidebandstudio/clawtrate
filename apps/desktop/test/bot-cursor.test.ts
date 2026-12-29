// The pointer a bot has on this Mac is in the bot's own colour. A whole engine, its tools and the
// app's own way to the Mac. The agent program, the signed helper and the computer driver are
// stand-ins, and none of them can see or operate a screen.
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ScriptedAgent, type AgentAdapter, type OpenSessionInput } from "@clawtrate/agents";
import {
  AVATAR_ALL_COLOR_NAMES,
  defaultAvatar,
  firstChoice,
  pictureWithChoice,
  type AvatarColor,
} from "@clawtrate/core/avatar";
import { startEngine, type ComputerHost } from "@clawtrate/engine";
import {
  appComputer,
  installedComputer,
  startDriver,
  windowlessComputer,
} from "@clawtrate/engine/mac";
import { expect, it, onTestFinished, vi } from "vitest";
import { owner, SECRET, type Frame } from "../../../packages/engine/test/socket.ts";
import { tempDir } from "../../../test/temp-dir.ts";
import { computerOnPort, serveComputer } from "../src/engine/computer.ts";

const APP = "test.desktop";
const signal = new AbortController().signal;
const shot = { action: "screenshot" } as const;
const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const id = (colour: string) => `dev.clawtrate.cursor.${colour}`;

/** An app's folder with a stand-in helper and driver. The driver says how it was started and used. */
function app(colours: readonly string[] = ["mint", ...AVATAR_ALL_COLOR_NAMES]) {
  const contents = tempDir("bot-cursor-");
  const helpers = join(contents, "Helpers");
  const cursors = join(contents, "Resources", "cursors");
  const log = join(contents, "log");
  const homes = join(contents, "homes");
  mkdirSync(helpers);
  mkdirSync(cursors, { recursive: true });
  for (const colour of colours) writeFileSync(join(cursors, `${id(colour)}.cua-theme`), "");
  writeFileSync(log, "");
  writeFileSync(homes, "");
  // A closed driver's private folder goes once its process has ended.
  onTestFinished(() =>
    vi.waitFor(() => {
      const left = readFileSync(homes, "utf8")
        .split("\n")
        .filter((home) => home && existsSync(home));
      expect(left).toEqual([]);
    }, 10_000),
  );
  const stub = (name: string, source: string) =>
    writeFileSync(join(helpers, name), `#!${process.execPath}\n${source}`, { mode: 0o700 });
  stub(
    "ClawtrateConsole",
    `if (process.argv.length === 2) {
  const locked = require("node:fs").existsSync(${JSON.stringify(join(contents, "locked"))});
  console.log(locked ? "locked" : "ready");
  process.exit();
}
process.stdin.on("data", (data) => {
  const command = String(data);
  if (/^[kp]/.test(command)) console.log("clear");
  else if (command === "u") console.log("0 0 0 0 0 0 60.000");
  else if (command[0] === "w")
    console.log("501 1 1 0;1 0 0 9999 9999 1|" + ["", "1", "1 1"][command[1]] + "|0 0 0 0 0 0 60.000");
  else console.log(command === "f" ? "other" : "ready");
});`,
  );
  stub(
    "cua-driver",
    `const fs = require("node:fs");
const args = process.argv.slice(2);
const socket = args[args.indexOf("--socket") + 1];
if (args[0] === "serve") {
  fs.appendFileSync(${JSON.stringify(homes)}, process.env.HOME + "\\n");
  process.umask(0o177);
  const server = require("node:net").createServer((peer) => peer.end());
  server.listen(socket);
  process.stdin.resume().once("end", () => server.close());
} else require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  let result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
    serverInfo: { name: "test", version: "1" } };
  if (method === "tools/call") {
    const { session, ...given } = params.arguments;
    fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(
      { name: params.name, given, folder: process.env.CUA_DRIVER_CURSOR_THEME_DIR }) + "\\n");
    const refused = given.cursor_theme && fs.existsSync(${JSON.stringify(join(contents, "refuse"))});
    result = refused ? { isError: true, content: [] } : {
      content: [{ type: "image", mimeType: "image/png", data: "cG5n" }],
      structuredContent: { screenshot_width: 160, screenshot_height: 90, screen_width: 160,
        screen_height: 90, width: 160, height: 90, scale_factor: 1, effect: "confirmed" },
    };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
});`,
  );
  type Call = { name: string; given: Frame; folder?: string };
  const calls = () =>
    readFileSync(log, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Call);
  const starts = () => calls().filter(({ name }) => name === "start_session");
  return { contents, helpers, cursors, driver: join(helpers, "cua-driver"), calls, starts };
}

/** How a driver starts with the pointer in this colour. */
const wearing = (colour: string, folder: string, motion = "auto") => ({
  name: "start_session",
  given: { cursor_theme: { theme_id: id(colour), reduced_motion: motion } },
  folder,
});
const PLAIN = { name: "start_session", given: {} };

/** The app's own engine reaches its driver over the app's private port. */
function local(helpers: string, still?: () => boolean): ComputerHost {
  const [main, utility] = [new EventEmitter(), new EventEmitter()];
  const port = (self: EventEmitter, peer: EventEmitter) =>
    Object.assign(self, {
      postMessage: (data: unknown) => queueMicrotask(() => peer.emit("message", { data })),
    });
  const host = windowlessComputer(
    () =>
      appComputer(
        APP,
        helpers,
        () => true,
        async () => {},
        undefined,
        undefined,
        still,
      ),
    () => {},
  );
  onTestFinished(serveComputer(port(main, utility), host));
  return computerOnPort(port(utility, main), true);
}

/** An engine with Ada and Bo, who may use its Mac. Nobody opens either one's chat. */
async function engineOn(computerHost: ComputerHost) {
  const opened: OpenSessionInput[] = [];
  const agent = new ScriptedAgent({
    turns: Array.from({ length: 8 }, () => [{ type: "pause", ms: 1 }] as const),
    clock: { sleep: () => new Promise(() => {}) },
  });
  const adapter: AgentAdapter = {
    kind: agent.kind,
    capabilities: () => agent.capabilities(),
    openSession: (given) => (opened.push(given), agent.openSession(given)),
  };
  const engine = await startEngine({
    home: tempDir("bc-"),
    ownerSecret: SECRET,
    agents: new Map([["codex", adapter]]),
    env: {},
    computerHost,
    control: { platform: "darwin" },
    computer: { host: "studio", os: "macOS 15.6", arch: "arm64" },
  });
  onTestFinished(() => engine.close());
  const me = await owner(engine.port);
  let sent = 0;
  const until = async (match: (frame: Frame) => boolean) => {
    for (;;) {
      const frame = await me.next();
      if (match(frame)) return frame;
    }
  };
  const send = async (t: "command" | "call", kind: string, payload: Frame) => {
    const number = `s-${++sent}`;
    me.send({ t, id: number, kind, payload });
    const answer = await until((f) => f.id === number && (f.t === "result" || f.t === "answer"));
    expect(answer).toMatchObject({ ok: true });
    return answer;
  };
  const bots: Record<string, string> = {};
  for (const name of ["Ada", "Bo"]) {
    const bot = { name, job: "", agent: "codex", permissions: "full" };
    bots[name] = String(((await send("command", "bot.create", bot)).made as string[])[0]);
    await vi.waitFor(() => send("call", "computer.set", { botId: bots[name], on: true }), 10_000);
  }
  const picture = (name: string, url: string | null) =>
    send("command", "bot.picture", {
      botId: bots[name],
      picture: url && { bytes: url.slice(url.indexOf(",") + 1) },
    });
  const task = async (taskId: string) => {
    me.send({ t: "follow", stream: "task", taskId });
    const snapshot = await until((f) => f.t === "task.snapshot" && f.taskId === taskId);
    me.send({ t: "unfollow", stream: "task", taskId });
    return snapshot;
  };
  /** One run of the bot's: `use` makes its calls, and then it is stopped. */
  const run = async (
    name: string,
    use: (computer: (args: Frame) => Promise<void>, taskId: string) => unknown,
  ) => {
    const index = opened.length;
    const made = await send("command", "task.create", { botId: bots[name], title: "Plan" });
    const taskId = String((made.made as string[])[0]);
    await send("command", "message.send", { taskId, text: "Hello" });
    await vi.waitFor(() => expect(opened.length).toBeGreaterThan(index), 10_000);
    const { url, bearerToken } = opened[index]!.toolServer!;
    const mcp = new Client({ name: "test", version: "1" });
    const headers = { Authorization: `Bearer ${bearerToken}` };
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }),
    );
    await use(async (args) => {
      const result = await mcp.callTool({ name: "computer", arguments: args });
      expect(result, JSON.stringify(result.content)).not.toMatchObject({ isError: true });
    }, taskId);
    await mcp.close();
    const { turns } = await task(taskId);
    await send("command", "turn.stop", { turnId: (turns as Frame[]).at(-1)!.id });
  };
  /** Presses Check again on the card with which the task waits for the Mac. */
  const checkAgain = async (taskId: string) => {
    const { id: requestId, turnId } = ((await task(taskId)).requests as Frame[])[0]!;
    const answer = { optionId: "check_again" };
    await send("command", "request.answer", { turnId, requestId, answer });
  };
  return { bots, picture, run, task, checkAgain };
}

const LOOK = { action: "screenshot" };
const ACTIONS: [Frame, string][] = [
  [LOOK, "get_desktop_state"],
  [{ action: "click", x: 9, y: 9 }, "click"],
  [{ action: "double_click", x: 9, y: 9 }, "click"],
  [{ action: "right_click", x: 9, y: 9 }, "click"],
  [{ action: "move", x: 9, y: 9 }, "move_cursor"],
  [{ action: "drag", x: 9, y: 9, to_x: 20, to_y: 20 }, "drag"],
  [{ action: "scroll", x: 9, y: 9, direction: "down", amount: 3 }, "scroll"],
  [{ action: "key", keys: "enter" }, "press_key"],
  [{ action: "type", text: "Hello" }, "type_text"],
];

it.skipIf(process.platform === "win32")(
  "#6450: the pointer follows the active bot's colour through every action and bot switch",
  async () => {
    const mac = app();
    const e = await engineOn(local(mac.helpers));
    await e.picture("Ada", pictureWithChoice(PNG, firstChoice("lantern", "teal")));
    await e.run("Ada", async (use) => {
      for (const [args] of ACTIONS) await use(args);
    });
    // One session for all of it, so nothing done on the Mac changes the pointer.
    expect(mac.starts()).toEqual([wearing("teal", mac.cursors)]);
    const did = mac.calls().filter(({ name }) => !/^(start_session|get_screen_size)$/.test(name));
    expect(did.map(({ name }) => name)).toEqual(ACTIONS.map(([, name]) => name));

    // Bo has no picture, so it is drawn in the colour its id gives.
    await e.run("Bo", (use) => use(LOOK));
    expect(mac.starts()[1]).toEqual(wearing(defaultAvatar(e.bots.Bo!).color, mac.cursors));
    // A new picture counts from the next run. A photo has no colour, so its bot's is mint.
    await e.picture("Ada", PNG);
    await e.run("Ada", (use) => use(LOOK));
    expect(mac.starts()[2]).toEqual(wearing("mint", mac.cursors));
    await e.picture("Ada", pictureWithChoice(PNG, firstChoice("shellfolk", "pink")));
    await e.run("Ada", (use) => use(LOOK));
    expect(mac.starts()[3]).toEqual(wearing("pink", mac.cursors));
    expect(mac.starts()).toHaveLength(4);
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "#6450: missing or refused pointer artwork leaves the bot in control of the Mac",
  async () => {
    const start = async (mac: ReturnType<typeof app>, cursor?: AvatarColor) => {
      const driver = await startDriver(mac.driver, signal, {
        appId: APP,
        ...(cursor && { cursor }),
      });
      const { png } = await driver.call("get_desktop_state", {}, signal);
      driver.close();
      expect(png).toBe("cG5n");
      return mac.starts();
    };
    // A colour this app has no artwork for, an app from before the pointers, and a person's control.
    const some = app(["mint"]);
    expect(await start(some, "navy")).toEqual([wearing("mint", some.cursors)]);
    const none = app();
    rmSync(dirname(none.cursors), { recursive: true });
    expect(await start(none, "navy")).toEqual([PLAIN]);
    expect(await start(app())).toEqual([PLAIN]);
    const broken = app();
    writeFileSync(join(broken.contents, "refuse"), "");
    expect(await start(broken, "navy")).toEqual([
      wearing("navy", broken.cursors),
      { ...PLAIN, folder: broken.cursors },
    ]);
  },
);

it.skipIf(process.platform === "win32")(
  "#6450: a bot that waited for the Mac while another used it gets its own pointer back",
  async () => {
    const mac = app();
    const locked = join(mac.contents, "locked");
    const e = await engineOn(local(mac.helpers));
    await e.picture("Ada", pictureWithChoice(PNG, firstChoice("clawling", "navy")));
    await e.picture("Bo", pictureWithChoice(PNG, firstChoice("clawling", "lime")));
    await e.run("Ada", async (use, taskId) => {
      writeFileSync(locked, "");
      const looked = use(LOOK);
      await vi.waitFor(async () => expect((await e.task(taskId)).requests).toHaveLength(1), 10_000);
      rmSync(locked);
      await e.run("Bo", (other) => other(LOOK));
      await e.checkAgain(taskId);
      await looked;
    });
    expect(mac.starts()).toEqual([wearing("lime", mac.cursors), wearing("navy", mac.cursors)]);
  },
  60_000,
);

it.skipIf(process.platform === "win32")(
  "#6450: with the Mac's Reduce motion on the pointer is a still, from the next time a bot takes the Mac",
  async () => {
    const mac = app();
    let still = false;
    const host = local(mac.helpers, () => still);
    host.cursor!("blue");
    const look = async () => {
      const stop = () => {};
      host.activity!({ kind: "bot", name: "Ada", stop });
      expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
      host.activity!(null);
    };
    await look();
    still = true;
    await look();
    expect(mac.starts()).toEqual([
      wearing("blue", mac.cursors),
      wearing("blue", mac.cursors, "on"),
    ]);
  },
);

it.skipIf(process.platform === "win32")(
  "#6450: a bot on an added Mac and a person in control keep the driver's own pointer",
  async () => {
    const mac = app();
    const host = installedComputer(APP, mac.helpers, () => {});
    expect(await host.perform(shot, signal)).toMatchObject({ status: "picture" });
    const control = host.controller!();
    expect(await control.perform(shot, signal)).toMatchObject({ status: "picture" });
    control.close();
    host.close();
    expect(mac.starts()).toEqual([PLAIN, PLAIN]);
  },
);

it("#6450: the app tells the pointer whether the Mac's Reduce motion is on", () => {
  const main = readFileSync(new URL("../src/main/index.ts", import.meta.url), "utf8");
  expect(main).toContain(
    "const still = () => systemPreferences.getAnimationSettings().prefersReducedMotion;",
  );
  expect(main).toMatch(/return appComputer\([^;]*\n {4}still,\n {2}\);/);
});

// OpenCode as `npm install -g opencode-ai@1` leaves it on Windows: npm's `opencode.cmd` in the
// global folder, which only runs `node_modules\opencode-ai\bin\opencode.exe` beside it. Through
// the shim, the engine's child is `cmd.exe`: a stop ends `cmd.exe` alone, OpenCode is left to
// notice that its input has closed, and the end the session hears is `cmd.exe`'s. The program is
// started directly instead.
//
// Every system checks how the program is found and started, with a made-up Windows file system.
// Windows also starts a stand-in for the program for real, in npm's own layout: a copy of Node
// named `opencode.exe` that runs a made-up ACP agent from the session's folder, with no model
// behind it. No real OpenCode, npm or account is used.

import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { AgentSession, OpenSessionInput } from "../../src/index.ts";
import type { LaunchHost } from "../../src/codex/launch.ts";
import type { ProgramCall } from "../../src/name.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { COPILOT } from "../../src/acp/copilot.ts";
import { acpLaunch, findAcpProgram } from "../../src/acp/launch.ts";
import { OPENCODE, openCodeSignedIn } from "../../src/acp/opencode.ts";
import { CANCEL_WAIT_MS, RETIRED_EXIT_MS } from "../../src/acp/session.ts";
import { flush, Heard, ManualClock, ScriptedAcp } from "./scripted.ts";

/** npm 11's shim for a package bin that is a program, as its cmd-shim 8 writes it. */
const NPM_SHIM = [
  "@ECHO off",
  "GOTO start",
  ":find_dp0",
  "SET dp0=%~dp0",
  "EXIT /b",
  ":start",
  "SETLOCAL",
  "CALL :find_dp0",
  '"%dp0%\\node_modules\\opencode-ai\\bin\\opencode.exe"   %*',
  "",
].join("\r\n");

const PREFIX = "D:\\Tools\\npm";
const SHIM = `${PREFIX}\\opencode.cmd`;
const PROGRAM = `${PREFIX}\\node_modules\\opencode-ai\\bin\\opencode.exe`;

/** A Windows file system holding `files`, whose names match in any case. */
const windows = (...files: string[]): LaunchHost => ({
  platform: "win32",
  exists: (path) => files.some((file) => file.toLowerCase() === path.toLowerCase()),
});

const ENV = {
  Path: `C:\\Windows\\System32;${PREFIX}`,
  ComSpec: "C:\\Windows\\System32\\cmd.exe",
};

describe("F-753: OpenCode installed with npm on Windows, found", () => {
  let shim: string;
  beforeEach(() => {
    shim = join(tempDir("npm-shim-"), "opencode.cmd");
    writeFileSync(shim, NPM_SHIM);
    const open = fs.open;
    vi.spyOn(fs, "open").mockImplementation((path, ...args) =>
      open(String(path).toLowerCase() === SHIM.toLowerCase() ? shim : path, ...args),
    );
  });
  afterEach(() => vi.restoreAllMocks());

  it("F-753: keeps a changed or unreadable opencode.cmd even beside npm's program", async () => {
    const host = windows(SHIM, PROGRAM);
    for (const custom of [
      NPM_SHIM.replace("SETLOCAL", "SETLOCAL\r\nSET PROFILE=work"),
      NPM_SHIM.replace("opencode.exe", "portable.exe"),
      NPM_SHIM + "echo done\r\n",
      NPM_SHIM.replace("%*", "--profile work %*"),
    ]) {
      writeFileSync(shim, custom);
      expect(await findAcpProgram(OPENCODE, ENV, SHIM, host)).toBe(SHIM);
    }
    rmSync(shim);
    expect(await findAcpProgram(OPENCODE, ENV, SHIM, host)).toBe(SHIM);
  });

  it("F-753: reads Windows credentials and environment entries, and an empty list", () => {
    const heading = "T  Credentials \u001b[90mD:\\profile\\auth.json\n|\n";
    const empty = heading + "—  0 credentials\n\n";
    expect(openCodeSignedIn(empty)).toBe(false);
    expect(
      openCodeSignedIn(heading + "\u001b[34m•\u001b[39m  Bravo api\n|\n—  1 credentials\n"),
    ).toBe(true);
    expect(
      openCodeSignedIn(
        empty + "T  Environment\n|\n•  Bravo BRAVO_KEY\n|\n—  1 environment variable\n",
      ),
    ).toBe(true);
    expect(openCodeSignedIn("•  Bravo api\n")).toBeUndefined();
  });

  it("F-753: is found as the program npm's shim runs, and started with no cmd.exe between", async () => {
    // Found by PATHEXT's own spelling, `opencode.CMD`, as Windows finds it.
    const host = windows(SHIM, PROGRAM);
    const found = await findAcpProgram(OPENCODE, ENV, undefined, host);
    expect(found).toBe(PROGRAM);
    expect(acpLaunch(OPENCODE, found!, { cwd: "D:\\work", env: ENV }, host)).toEqual({
      command: PROGRAM,
      args: ["acp"],
      cwd: "D:\\work",
      env: ENV,
    });
  });

  it("F-753: follows PATH and PATHEXT order before replacing the selected npm launcher", async () => {
    const folder = "D:\\Standalone";
    const exe = `${folder}\\opencode.exe`;
    const host = windows(SHIM, PROGRAM, exe);
    const find = async (Path: string, PATHEXT = ".exe;.cmd") =>
      findAcpProgram(OPENCODE, { Path, PATHEXT }, undefined, host);
    expect(await find(folder)).toBe(exe);
    expect(await find(`${folder};${PREFIX}`)).toBe(exe);
    expect(await find(`${PREFIX};${folder}`)).toBe(PROGRAM);
    expect(await findAcpProgram(OPENCODE, ENV, exe, host)).toBe(exe);
    const both = windows(SHIM, PROGRAM, `${PREFIX}\\opencode.exe`);
    for (const [PATHEXT, expected] of [
      [".exe;.cmd", `${PREFIX}\\opencode.exe`],
      [".cmd;.exe", PROGRAM],
    ] as const) {
      expect(await findAcpProgram(OPENCODE, { ...ENV, PATHEXT }, undefined, both)).toBe(expected);
    }
  });

  it("F-753: keeps npm's shim, run through cmd.exe, when the program it runs is not beside it", async () => {
    const host = windows(SHIM);
    const found = await findAcpProgram(OPENCODE, ENV, undefined, host);
    expect(found?.toLowerCase()).toBe(SHIM.toLowerCase());
    expect(acpLaunch(OPENCODE, found!, { cwd: "D:\\work", env: ENV }, host)).toMatchObject({
      command: ENV.ComSpec,
      windowsVerbatimArguments: true,
    });
  });

  it("F-753: follows only OpenCode's own shim, and only to npm's place for it", async () => {
    // A path given by its own name, which is not OpenCode's shim.
    const other = "D:\\Tools\\npm\\oc.cmd";
    expect(await findAcpProgram(OPENCODE, ENV, other, windows(other, PROGRAM))).toBe(other);
    // The program anywhere else than under the shim's own folder is not followed to.
    const elsewhere = "D:\\Tools\\opencode-ai\\bin\\opencode.exe";
    expect(
      (await findAcpProgram(OPENCODE, ENV, undefined, windows(SHIM, elsewhere)))?.toLowerCase(),
    ).toBe(SHIM.toLowerCase());
    // An agent with no program behind npm's shim keeps its shim.
    const copilot = `${PREFIX}\\copilot.cmd`;
    const copilotProgram = `${PREFIX}\\node_modules\\@github\\copilot\\index.js`;
    expect(
      (
        await findAcpProgram(COPILOT, ENV, undefined, windows(copilot, copilotProgram))
      )?.toLowerCase(),
    ).toBe(copilot.toLowerCase());
  });

  it("F-753: Check again runs OpenCode's own program for its sign-in, not npm's shim", async () => {
    const calls: ProgramCall[] = [];
    const adapter = new AcpAdapter({
      agent: OPENCODE,
      version: "1",
      host: windows(SHIM, PROGRAM),
      startProgram: (call) => {
        calls.push(call);
        const stdout =
          "┌  Credentials D:\\somewhere\\auth.json\n│\n●  Anthropic api\n│\n└  1 credentials\n";
        return { ended: Promise.resolve({ code: 0, stdout, stderr: "" }), stop: () => {} };
      },
    });
    const signal = new AbortController().signal;
    const look = await adapter.look({ env: ENV, cwd: "D:\\work", signal, readModels: () => false });
    expect(look).toEqual({ found: true, signedIn: true });
    expect(calls.map(({ command, args }) => ({ command, args }))).toEqual([
      { command: PROGRAM, args: ["auth", "list"] },
    ]);
  });
});

/**
 * The made-up agent the stand-in runs, from the session's folder. It writes its own id and its
 * parent's when it starts; answers the handshake and a new or loaded conversation, its one model
 * the one it is bound to, and a prompt with "Hello there"; holds a prompt that says "hold" until
 * it is cancelled, which it answers unless `STAND_IN_DEAF` is set; and ends mid-turn on "die". Its
 * input closing does not end it: it stands for a program that has not ended when it is cut off.
 */
const AGENT = String.raw`
const { appendFileSync, readFileSync, writeFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
appendFileSync(process.env.STAND_IN_IDS, process.pid + " " + process.ppid + "\n");
setInterval(() => {}, 1 << 30);
const send = (frame) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
const say = (sessionId, text) =>
  send({ method: "session/update", params: { sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
const held = new Map();
// Its one model, as a setting: the one every call is bound to.
const settings = () => {
  const bound = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}").model ?? "unbound";
  return [{ id: "model", category: "model", type: "select", currentValue: bound, options: [{ value: bound, name: bound }] }];
};
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (method === "initialize")
    send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true }, agentInfo: { name: "stand-in", version: "1.0.0" }, authMethods: [] } });
  else if (method === "session/new") {
    writeFileSync("ses_standin", "");
    send({ id, result: { sessionId: "ses_standin", configOptions: settings() } });
  } else if (method === "session/load") {
    if (params.sessionId !== "ses_standin")
      return send({ id, error: { code: -32602, message: "Unknown conversation" } });
    const history = readFileSync("ses_standin", "utf8");
    say(params.sessionId, history);
    writeFileSync("loaded", history);
    send({ id, result: { configOptions: settings() } });
  }
  else if (method === "session/cancel") {
    if (process.env.STAND_IN_DEAF) return;
    for (const [promptId] of held) send({ id: promptId, result: { stopReason: "cancelled" } });
    held.clear();
    say(params.sessionId, "Too late");
  } else if (method === "session/prompt") {
    const words = params.prompt.map((block) => block.text).join(" ");
    say(params.sessionId, "Hello ");
    if (words.includes("die")) process.exit(3);
    if (words.includes("hold")) return void held.set(id, true);
    say(params.sessionId, "there");
    appendFileSync("ses_standin", words + "\nHello there\n");
    send({ id, result: { stopReason: "end_turn" } });
  }
});
`;

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Resolves once `pid` has ended, or rejects `ms` later. */
const gone = (pid: number, ms: number): Promise<number> => {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!alive(pid)) return resolve(Date.now() - start);
      if (Date.now() - start > ms)
        return reject(new Error(`process ${pid} still runs ${ms} ms on`));
      setTimeout(check, 10);
    };
    check();
  });
};

describe.runIf(process.platform === "win32")(
  "F-754: OpenCode installed with npm, run on Windows",
  () => {
    let root = "";
    let work = "";
    let ids = "";
    let env: Record<string, string> = {};

    /** Each stand-in started so far: its own id and its parent's. */
    const started = (): { pid: number; parent: number }[] =>
      readFileSync(ids, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => {
          const [pid, parent] = line.split(" ").map(Number);
          return { pid: pid!, parent: parent! };
        });

    beforeEach(() => {
      root = realpathSync(mkdtempSync(join(tmpdir(), "clawtrate-opencode-windows-")));
      const prefix = join(root, "npm");
      const bin = join(prefix, "node_modules", "opencode-ai", "bin");
      mkdirSync(bin, { recursive: true });
      writeFileSync(join(prefix, "opencode.cmd"), NPM_SHIM);
      // The stand-in: this Node under the program's name, linked where it can be, else copied.
      try {
        linkSync(process.execPath, join(bin, "opencode.exe"));
      } catch {
        copyFileSync(process.execPath, join(bin, "opencode.exe"));
      }
      work = join(root, "work");
      mkdirSync(work);
      writeFileSync(join(work, "acp"), AGENT);
      ids = join(root, "ids");
      appendFileSync(ids, "");
      const system = process.env.SystemRoot ?? "C:\\Windows";
      env = {
        PATH: `${join(system, "System32")};${prefix}`,
        SystemRoot: system,
        ComSpec: join(system, "System32", "cmd.exe"),
        STAND_IN_IDS: ids,
      };
    });

    afterEach(async () => {
      for (const session of sessions.splice(0)) await session.close();
      // Only the stand-ins this test started, by their own ids.
      for (const { pid } of started()) {
        if (!alive(pid)) continue;
        spawnSync("taskkill.exe", ["/F", "/PID", String(pid)], { windowsHide: true });
        await gone(pid, 5_000);
      }
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
    });

    const sessions: AgentSession[] = [];

    it("F-753: Check again, deletion and sessions all use a custom target and profile", async () => {
      const shim = join(root, "npm", "opencode.cmd");
      const custom = join(work, "custom.cjs");
      writeFileSync(
        shim,
        [
          "@echo off",
          "set STAND_IN_PROFILE=work",
          '"' + process.execPath + '" "' + custom + '" %*',
          "",
        ].join("\r\n"),
      );
      writeFileSync(
        custom,
        [
          'const args = process.argv.slice(2).join(" ");',
          'require("node:fs").appendFileSync("calls", process.env.STAND_IN_PROFILE + " " + args + "\\n");',
          'if (args === "auth list") console.log("T  Credentials\\n•  Bravo api\\n—  1 credentials");',
          'if (args === "models") console.log("local/small");',
          'if (args === "acp") { process.stdin.on("end", () => process.exit(0));',
          AGENT,
          "}",
        ].join("\n"),
      );
      const adapter = new AcpAdapter({ agent: OPENCODE, version: "1" });
      expect((await findAcpProgram(OPENCODE, env))?.toLowerCase()).toBe(shim.toLowerCase());
      const look = await adapter.look({ env, cwd: work, signal: new AbortController().signal });
      expect(look).toMatchObject({ found: true, signedIn: true });
      const session = await adapter.openSession({
        cwd: work,
        instructions: "",
        env,
        model: "local/small",
      });
      sessions.push(session);
      await session.close();
      expect(readFileSync(join(work, "calls"), "utf8").trim().split("\n")).toEqual([
        "work auth list",
        "work models",
        "work acp",
        "work session delete ses_standin",
        "work acp",
      ]);
    }, 30_000);

    /** A session of OpenCode found on the PATH, as the engine finds it, in the test's folder. */
    const open = async (input: Partial<OpenSessionInput> = {}, clock?: ManualClock) => {
      const adapter = new AcpAdapter({
        agent: OPENCODE,
        version: "1",
        ...(clock ? { clock } : {}),
      });
      const session = await adapter.openSession({
        cwd: work,
        instructions: "",
        env,
        model: "local/small",
        ...input,
      });
      sessions.push(session);
      return { session, heard: new Heard(session) };
    };

    it("F-754: concurrent closes wait for exit and ignore late replies", async () => {
      const acp = new ScriptedAcp();
      acp.exitsOnStop = false;
      const adapter = new AcpAdapter({ agent: OPENCODE, version: "1", start: () => acp.process });
      const session = await adapter.openSession({
        cwd: work,
        instructions: "",
        env,
        model: "local/small",
      });
      const heard = new Heard(session);
      await session.startTurn({ turnId: "waiting", text: "hold", files: [] });
      const prompt = await acp.next("session/prompt");
      let closed = 0;
      const close = () => session.close().then(() => closed++);
      const both = Promise.all([close(), close()]);
      acp.say("Too late");
      prompt.answer({ stopReason: "end_turn" });
      await flush();
      expect(acp.stops).toBe(1);
      expect(closed).toBe(0);
      expect(heard.of("turn_ended")).toEqual([]);
      acp.exit({ status: "cancelled" });
      await both;
      expect(closed).toBe(2);
      expect(heard.of("turn_ended")).toEqual([
        { type: "turn_ended", turnId: "waiting", outcome: "stopped" },
      ]);
      expect(heard.of("message")).toEqual([]);
    });

    it("F-754: close releases all callers at the deadline if exit never arrives", async () => {
      const acp = new ScriptedAcp();
      acp.exitsOnStop = false;
      const clock = new ManualClock();
      const adapter = new AcpAdapter({
        agent: OPENCODE,
        version: "1",
        start: () => acp.process,
        clock,
      });
      const session = await adapter.openSession({ cwd: work, instructions: "", env });
      const heard = new Heard(session);
      let closed = 0;
      const close = () => session.close().then(() => closed++);
      const both = Promise.all([close(), close()]);
      await flush();
      expect(closed).toBe(0);
      expect(acp.stops).toBe(1);
      clock.pass(RETIRED_EXIT_MS);
      await both;
      expect(closed).toBe(2);
      expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    });

    it("F-754: drops a late reply in the same read as the cancellation answer", async () => {
      const acp = new ScriptedAcp();
      const adapter = new AcpAdapter({ agent: OPENCODE, version: "1", start: () => acp.process });
      const session = await adapter.openSession({
        cwd: work,
        instructions: "",
        env,
        model: "local/small",
      });
      const heard = new Heard(session);
      await session.startTurn({ turnId: "waiting", text: "hold", files: [] });
      const prompt = await acp.next("session/prompt");
      const stopping = session.interruptTurn();
      acp.say("Last words");
      acp.send({ jsonrpc: "2.0", id: prompt.id, result: { stopReason: "cancelled" } });
      acp.say("Too late");
      await stopping;
      expect(heard.of("message").at(-1)).toMatchObject({ text: "Last words", streaming: false });
      await session.close();
    });

    it("F-754: answers a first turn as its own program, and opens the same conversation again", async () => {
      const { session, heard } = await open();
      expect(heard.events[0]).toMatchObject({ status: "ready", agentSessionId: "ses_standin" });
      await session.startTurn({ turnId: "t1", text: "hi", files: [] });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      expect(heard.of("message").at(-1)).toMatchObject({ text: "Hello there", streaming: false });
      // Started by this process itself: no cmd.exe between.
      expect(started()).toEqual([{ pid: expect.any(Number), parent: process.pid }]);
      await session.startTurn({ turnId: "stop", text: "hold", files: [] });
      await heard.next((event) => event.type === "message" && event.turnId === "stop");
      await session.interruptTurn();
      expect(await heard.ended("stop")).toMatchObject({ outcome: "stopped" });
      await session.close();
      expect(alive(started()[0]!.pid)).toBe(false);

      const { session: again, heard: reheard } = await open({ resumeSessionId: "ses_standin" });
      expect(reheard.events[0]).toMatchObject({ status: "ready", agentSessionId: "ses_standin" });
      expect(readFileSync(join(work, "loaded"), "utf8")).toBe("hi\nHello there\n");
      expect(reheard.of("message")).toEqual([]);
      expect(JSON.stringify(heard.events)).not.toContain("Too late");
      await again.startTurn({ turnId: "t2", text: "again", files: [] });
      expect(await reheard.ended("t2")).toMatchObject({ outcome: "finished" });
      expect(reheard.of("message").at(-1)).toMatchObject({ text: "Hello there" });
      await again.close();
    }, 30_000);

    it("F-754: stops a second turn, and the program goes on to answer the next", async () => {
      const { session, heard } = await open();
      await session.startTurn({ turnId: "t1", text: "hi", files: [] });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      await session.startTurn({ turnId: "t2", text: "hold", files: [] });
      await heard.next((event) => event.type === "message" && event.turnId === "t2");
      await session.interruptTurn();
      expect(await heard.ended("t2")).toMatchObject({ outcome: "stopped" });
      await session.startTurn({ turnId: "t3", text: "hi", files: [] });
      expect(await heard.ended("t3")).toMatchObject({ outcome: "finished" });
      expect(started()).toHaveLength(1);
      await session.close();
    }, 30_000);

    it("F-754: closing the task's session ends the program itself, at once", async () => {
      const { session } = await open();
      const [program] = started();
      expect(alive(program!.pid)).toBe(true);
      await session.close();
      // Ended by its own handle, not left to notice that its input has closed.
      expect(alive(program!.pid)).toBe(false);
    }, 30_000);

    it("F-754: a stop the program never answers ends the program itself when the wait is over", async () => {
      const clock = new ManualClock();
      const { session, heard } = await open({ env: { ...env, STAND_IN_DEAF: "1" } }, clock);
      await session.startTurn({ turnId: "t1", text: "hold", files: [] });
      await heard.next((event) => event.type === "message" && event.turnId === "t1");
      const stopping = session.interruptTurn();
      clock.pass(CANCEL_WAIT_MS);
      await stopping;
      expect(await heard.ended("t1")).toMatchObject({ outcome: "stopped" });
      expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
      expect(alive(started()[0]!.pid)).toBe(false);
    }, 30_000);

    it("F-754: a program that ends mid-turn ends the turn as the program's end", async () => {
      const { session, heard } = await open();
      await session.startTurn({ turnId: "t1", text: "die", files: [] });
      expect(await heard.ended("t1")).toMatchObject({
        outcome: "failed",
        failure: { kind: "process_ended" },
      });
      expect(alive(started()[0]!.pid)).toBe(false);
    }, 30_000);
  },
);

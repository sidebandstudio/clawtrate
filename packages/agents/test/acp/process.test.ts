// The ACP adapter over a real child process, a made-up agent with no model behind it; and the
// protocol's requests and answers matched by id.

import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { AgentTransport, ProgramExit } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { acpLaunch, findAcpProgram } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { AcpRpc, AcpRpcError } from "../../src/acp/rpc.ts";
import { programStarter } from "../../src/name.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import type { LaunchHost } from "../../src/find.ts";
import { Heard, ManualClock } from "./scripted.ts";

const FAKE = fileURLToPath(new URL("./fake-acp.mjs", import.meta.url));
// Windows cannot run the fixture's shebang. Give Node the same script and ACP arguments.
const fakeProgram =
  process.platform === "win32"
    ? { agent: { ...OPENCODE, args: [FAKE, ...OPENCODE.args] }, programPath: process.execPath }
    : { agent: OPENCODE, programPath: FAKE };
const HERE = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const env = { PATH: process.env.PATH ?? "" };

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The made-up agent, started for real, with its child's id kept to check that it ended. */
async function openFake() {
  chmodSync(FAKE, 0o755);
  let pid = 0;
  const adapter = new AcpAdapter({
    ...fakeProgram,
    version: "1",
    clock: new ManualClock(),
    start: (launch) =>
      spawnCodex(launch, ((...args: Parameters<typeof spawn>) => {
        const child = spawn(...args);
        pid = child.pid ?? 0;
        return child;
      }) as typeof spawn),
  });
  const session = await adapter.openSession({
    cwd: HERE,
    instructions: "",
    env,
    model: "fake/one",
  });
  return { session, heard: new Heard(session), pid: () => pid };
}

describe("an ACP agent's program over a real child process", () => {
  it("is found on the path given, started in the session's folder, and answers a turn", async () => {
    chmodSync(FAKE, 0o755);
    const adapter = new AcpAdapter({ ...fakeProgram, version: "1" });
    const session = await adapter.openSession({
      cwd: HERE,
      instructions: "",
      env,
      model: "fake/one",
    });
    const heard = new Heard(session);
    expect(heard.events[0]).toMatchObject({ status: "ready", agentSessionId: `fake in ${HERE}` });
    await session.startTurn({ turnId: "t1", text: "hi", files: [] });
    expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
    expect(heard.of("message").at(-1)).toMatchObject({ text: "Hello there", streaming: false });
    await session.close();
  });

  it("is ended when the session closes", async () => {
    const { session, heard, pid } = await openFake();
    expect(running(pid())).toBe(true);
    await session.close();
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
    await new Promise<void>((resolve) => {
      const check = () => (running(pid()) ? setImmediate(check) : resolve());
      check();
    });
    expect(running(pid())).toBe(false);
  });

  it("dying mid-turn ends the turn as the program's end, and closes the session", async () => {
    const { session, heard } = await openFake();
    await session.startTurn({ turnId: "t1", text: "die", files: [] });
    expect(await heard.ended("t1")).toMatchObject({
      outcome: "failed",
      failure: { kind: "process_ended", message: "OpenCode stopped unexpectedly" },
    });
    expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
  });

  it("is not found when there is no program on the PATH", async () => {
    const adapter = new AcpAdapter({ agent: OPENCODE, version: "1" });
    await expect(
      adapter.openSession({ cwd: HERE, instructions: "", env: { PATH: HERE } }),
    ).rejects.toThrow("OpenCode is not installed");
  });
});

/**
 * A made-up Windows computer: only these files exist, and nothing on this one is looked at. Its
 * names match whatever their case, as Windows' do.
 */
const windows = (...files: string[]): LaunchHost => ({
  platform: "win32",
  exists: (path) => files.some((file) => file.toLowerCase() === path.toLowerCase()),
});
const onWindows = {
  Path: "C:\\Tools;C:\\npm",
  PATHEXT: ".COM;.EXE;.BAT;.CMD",
  ComSpec: "C:\\Windows\\System32\\cmd.exe",
};

describe("starting an ACP agent on Windows", () => {
  it("finds its program or launcher by the PATH and PATHEXT, in their order, and none when there is none", async () => {
    const find = (host: LaunchHost, programPath?: string) =>
      findAcpProgram(OPENCODE, onWindows, programPath, host);
    expect(await find(windows("C:\\npm\\opencode.cmd"))).toBe("C:\\npm\\opencode.CMD");
    const both = windows("C:\\npm\\opencode.exe", "C:\\Tools\\opencode.bat");
    expect(await find(both)).toBe("C:\\Tools\\opencode.BAT");
    const one = windows("C:\\Tools\\opencode.cmd", "C:\\Tools\\opencode.exe");
    expect(await find(one)).toBe("C:\\Tools\\opencode.EXE");
    expect(await find(windows())).toBeUndefined();
    // A path given is looked at alone, with PATHEXT's extensions when it names none.
    const given = windows("D:\\agents\\opencode.cmd", "C:\\npm\\opencode.cmd");
    expect(await find(given, "D:\\agents\\opencode")).toBe("D:\\agents\\opencode.CMD");
    expect(await find(windows("C:\\npm\\opencode.cmd"), "D:\\agents\\opencode")).toBeUndefined();
  });

  it("runs npm's .cmd shim through cmd.exe, its arguments quoted for the shim's second reading", () => {
    const host = { platform: "win32" as const, exists: () => true };
    const launch = acpLaunch(
      OPENCODE,
      "C:\\npm\\opencode.cmd",
      { cwd: "C:\\work", env: { ComSpec: "C:\\Windows\\cmd.exe" } },
      host,
    );
    expect(launch).toMatchObject({
      command: "C:\\Windows\\cmd.exe",
      args: ["/d", "/s", "/c", '"C:\\npm\\opencode.cmd ^^^"acp^^^""'],
      windowsVerbatimArguments: true,
    });
  });

  it("runs another .cmd or .bat through cmd.exe, escaping once what cmd.exe would read", () => {
    const agent = { ...OPENCODE, args: ["acp", "a=1&b=2", 'say "hi"', "C:\\dir\\"] };
    const input = { cwd: "C:\\work", env: onWindows };
    expect(acpLaunch(agent, "C:\\Tools\\opencode.BAT", input, windows())).toEqual({
      command: "C:\\Windows\\System32\\cmd.exe",
      args: [
        "/d",
        "/s",
        "/c",
        '"C:\\Tools\\opencode.BAT ^"acp^" ^"a=1^&b=2^" ^"say^ \\^"hi\\^"^" ^"C:\\dir\\\\^""',
      ],
      windowsVerbatimArguments: true,
      cwd: "C:\\work",
      env: onWindows,
    });
  });

  it("starts a program found as itself directly, with its arguments as they are", () => {
    const input = { cwd: "C:\\work", env: onWindows };
    expect(acpLaunch(OPENCODE, "C:\\Tools\\opencode.EXE", input, windows())).toEqual({
      command: "C:\\Tools\\opencode.EXE",
      args: ["acp"],
      cwd: "C:\\work",
      env: onWindows,
    });
  });

  it("gives cmd.exe its line as quoted, for Node to pass on unchanged", () => {
    const input = { cwd: "C:\\work", env: onWindows };
    const launch = acpLaunch(OPENCODE, "C:\\npm\\opencode.cmd", input, windows());
    let given: unknown;
    const start = ((_command: string, _args: readonly string[], options: unknown) => {
      given = options;
      throw new Error("not started");
    }) as unknown as typeof spawn;
    expect(() => spawnCodex(launch, start)).toThrow("not started");
    expect(given).toMatchObject({ windowsVerbatimArguments: true });
    // A short sign-in or model look uses the same shim through the one-call starter.
    given = undefined;
    expect(() => programStarter(start)({ ...launch, stdin: "" })).toThrow("not started");
    expect(given).toMatchObject({ windowsVerbatimArguments: true });
  });

  it.runIf(process.platform === "win32")(
    "starts through a .cmd shim on this computer, and the agent gets its arguments as given",
    async () => {
      const root = realpathSync.native(tempDir("acp-shim-"));
      const npm = join(root, "npm");
      mkdirSync(npm);
      const report = join(root, "report.json");
      const agent = join(root, "agent.mjs");
      const fake = JSON.stringify(pathToFileURL(FAKE).href);
      writeFileSync(
        agent,
        `import { writeFileSync } from "node:fs";\n` +
          `const said = { pid: process.pid, args: process.argv.slice(2) };\n` +
          `writeFileSync(${JSON.stringify(report)}, JSON.stringify(said));\n` +
          `await import(${fake});\n`,
      );
      // As npm's shim does, `%*` hands the arguments to cmd.exe a second time.
      const shim = `@ECHO off\r\n"${process.execPath}" "${agent}" %*\r\n`;
      writeFileSync(join(npm, "opencode.cmd"), shim);
      const args = ["acp", "a&b|c", "<in> (out)", 'say "hi"', "x^y", "C:\\dir\\"];
      const adapter = new AcpAdapter({ agent: { ...OPENCODE, args }, version: "1" });
      const onThis = { PATH: npm, PATHEXT: ".CMD", ComSpec: process.env.ComSpec ?? "" };
      const session = await adapter.openSession({
        cwd: HERE,
        instructions: "",
        env: onThis,
        model: "fake/one",
      });
      const heard = new Heard(session);
      expect(heard.events[0]).toMatchObject({ status: "ready", agentSessionId: `fake in ${HERE}` });
      await session.startTurn({ turnId: "t1", text: "hi", files: [] });
      expect(await heard.ended("t1")).toMatchObject({ outcome: "finished" });
      const said = JSON.parse(readFileSync(report, "utf8")) as { pid: number; args: string[] };
      expect(said.args).toEqual(args);
      await session.close();
      expect(heard.events.at(-1)).toMatchObject({ type: "session", status: "closed" });
      // Its standard input closes once cmd.exe has ended, and this agent ends with it. Ending
      // cmd.exe does not end the agent itself: one that runs on after that is left running.
      await new Promise<void>((resolve) => {
        const check = () => (running(said.pid) ? setImmediate(check) : resolve());
        check();
      });
    },
  );
});

/** A transport the test plays the other end of. */
function pipe() {
  const frames = new Set<(frame: unknown) => void>();
  const sent: Record<string, unknown>[] = [];
  const transport: AgentTransport = {
    send: (frame) => void sent.push(frame as Record<string, unknown>),
    onFrame: (listener) => (frames.add(listener), () => frames.delete(listener)),
    onExit: (_listener: (exit: ProgramExit) => void) => () => {},
  };
  return {
    transport,
    sent,
    deliver: (frame: unknown) => frames.forEach((listener) => listener(frame)),
  };
}

describe("requests and answers", () => {
  it("are matched by id whatever the order, and an answer to no request is passed over", async () => {
    const { transport, sent, deliver } = pipe();
    const rpc = new AcpRpc(
      "Agent",
      transport,
      { notification() {}, request() {}, exit() {} },
      new ManualClock(),
    );
    const first = rpc.request("first", {});
    const second = rpc.request("second", {});
    const [one, two] = sent.map((frame) => frame.id);
    deliver({ jsonrpc: "2.0", id: 999, result: "nobody's" });
    deliver({ jsonrpc: "2.0", id: two, result: "for the second" });
    deliver({ jsonrpc: "2.0", id: one, error: { code: -32602, message: "bad first" } });
    expect(await second).toBe("for the second");
    const refused = await first.catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(AcpRpcError);
    expect(refused).toMatchObject({ code: -32602, message: "bad first" });
  });

  it("answer the agent's request by its own id, once, and one that cannot be handled with an error", () => {
    const { transport, sent, deliver } = pipe();
    const rpc: AcpRpc = new AcpRpc(
      "Agent",
      transport,
      {
        notification() {},
        request(id, method) {
          if (method === "breaks") throw new Error("nope");
          rpc.respond(id, "yes");
          rpc.respond(id, "again");
        },
        exit() {},
      },
      new ManualClock(),
    );
    deliver({ jsonrpc: "2.0", id: "abc", method: "ask", params: {} });
    deliver({ jsonrpc: "2.0", id: 5, method: "breaks", params: {} });
    deliver("not a frame");
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: "abc", result: "yes" },
      { jsonrpc: "2.0", id: 5, error: { code: -32603, message: "could not handle breaks" } },
    ]);
  });

  it("refuse at once a request under the id of one still open, and leave that one as it was", () => {
    const { transport, sent, deliver } = pipe();
    const asked: unknown[] = [];
    const rpc = new AcpRpc(
      "Agent",
      transport,
      { notification() {}, request: (id, method) => void asked.push([id, method]), exit() {} },
      new ManualClock(),
    );
    deliver({ jsonrpc: "2.0", id: 7, method: "session/request_permission", params: {} });
    deliver({ jsonrpc: "2.0", id: 7, method: "elicitation/create", params: {} });
    expect(asked).toEqual([[7, "session/request_permission"]]);
    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: 7,
        error: {
          code: -32600,
          message: "request 7 is still open: an id is used once until it is answered",
        },
      },
    ]);
    rpc.respond(7, "allowed");
    expect(sent.at(-1)).toEqual({ jsonrpc: "2.0", id: 7, result: "allowed" });
    // Answered, the id may be used again.
    deliver({ jsonrpc: "2.0", id: 7, method: "elicitation/create", params: {} });
    expect(asked).toEqual([
      [7, "session/request_permission"],
      [7, "elicitation/create"],
    ]);
    rpc.respond(7, "said");
    expect(sent.at(-1)).toEqual({ jsonrpc: "2.0", id: 7, result: "said" });
    expect(sent).toHaveLength(3);
  });

  it("fail a request the agent leaves unanswered past its deadline", async () => {
    const { transport } = pipe();
    const clock = new ManualClock();
    const rpc = new AcpRpc(
      "Agent",
      transport,
      { notification() {}, request() {}, exit() {} },
      clock,
    );
    const asked = rpc.request("initialize", {});
    clock.pass(30_000);
    await expect(asked).rejects.toThrow("Agent did not answer initialize in time");
  });
});

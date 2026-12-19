// The ACP adapter over a real child process, a made-up agent with no model behind it; and the
// protocol's requests and answers matched by id.

import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { AgentTransport, ProgramExit } from "../../src/index.ts";
import { AcpAdapter } from "../../src/acp/adapter.ts";
import { acpLaunch } from "../../src/acp/launch.ts";
import { OPENCODE } from "../../src/acp/opencode.ts";
import { AcpRpc, AcpRpcError } from "../../src/acp/rpc.ts";
import { spawnCodex } from "../../src/codex/transport.ts";
import { Heard, ManualClock } from "./scripted.ts";

const FAKE = fileURLToPath(new URL("./fake-acp.mjs", import.meta.url));
const HERE = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const env = { PATH: "" };
const FAKE_AGENT = { ...OPENCODE, args: [FAKE, ...OPENCODE.args] };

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
  let pid = 0;
  const adapter = new AcpAdapter({
    agent: FAKE_AGENT,
    version: "1",
    programPath: process.execPath,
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
    const adapter = new AcpAdapter({
      agent: FAKE_AGENT,
      version: "1",
      programPath: process.execPath,
    });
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

describe("starting an ACP agent on Windows", () => {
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

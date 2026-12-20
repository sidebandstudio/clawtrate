import { spawn } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  CodexAdapter,
  parseRecording,
  playRecording,
  readCodexAccount,
  type AgentEvent,
  type ProgramExit,
} from "../../src/index.ts";
import { codexLaunch, type CodexLaunch } from "../../src/codex/launch.ts";
import { MAX_LINE_CHARS, OUTPUT_CLOSE_WAIT_MS, spawnCodex } from "../../src/codex/transport.ts";

const FAKE = fileURLToPath(new URL("./fake-codex.mjs", import.meta.url));
const OUTLIVED = fileURLToPath(new URL("./outlived.mjs", import.meta.url));
const HERE = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const env = { PATH: process.env.PATH ?? "" };

// Windows cannot run the fixture's shebang. Give Node the script and the app-server arguments.
function spawnFake(launch: CodexLaunch, start?: typeof spawn) {
  if (process.platform !== "win32") return spawnCodex(launch, start);
  return spawnCodex(
    { ...launch, command: process.execPath, args: [launch.command, ...launch.args] },
    start,
  );
}

describe("Codex's program over a real child process", () => {
  it("does the handshake and starts a conversation in the session's folder", async () => {
    const adapter = new CodexAdapter({
      version: "1.2.3",
      codexPath: FAKE,
      ...(process.platform === "win32" ? { start: spawnFake } : {}),
    });
    const session = await adapter.openSession({
      cwd: HERE,
      instructions: "",
      env,
      toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "not-a-real-token" },
    });
    const events: AgentEvent[] = [];
    session.subscribe((event) => events.push(event));
    expect(events).toEqual([
      { type: "session", status: "ready", agentSessionId: `${HERE} with token` },
    ]);
    await session.close();
    expect(events.at(-1)).toMatchObject({ type: "session", status: "closed" });
  });

  it("reports the program's end when it is stopped", async () => {
    const program = spawnFake(codexLaunch({ cwd: HERE, instructions: "", env }, FAKE));
    const exited = new Promise<ProgramExit>((resolve) => program.transport.onExit(resolve));
    program.stop();
    expect(await exited).toEqual({ status: "cancelled" });
  });
});

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("the child process transport", () => {
  it("ends a turn in plain words, and the program, when the program sends too long a line", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    let pid = 0;
    const adapter = new CodexAdapter({
      version: "1.2.3",
      codexPath: FAKE,
      start: (launch) =>
        spawnFake(launch, ((...args: Parameters<typeof spawn>) => {
          const child = spawn(...args);
          pid = child.pid ?? 0;
          return child;
        }) as typeof spawn),
    });
    try {
      const session = await adapter.openSession({
        cwd: HERE,
        instructions: "",
        env: { ...env, FAKE_CODEX_LINE_CHARS: String(MAX_LINE_CHARS + 1) },
        toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: "not-a-real-token" },
      });
      const ended = new Promise<AgentEvent>((resolve) =>
        session.subscribe((event) => event.type === "turn_ended" && resolve(event)),
      );
      await session.startTurn({ turnId: "t1", text: "hi", files: [] }).catch(() => {});
      expect(await ended).toMatchObject({
        outcome: "failed",
        failure: {
          kind: "process_ended",
          message: "Codex sent more than the engine will read in one line, and was stopped",
        },
      });
      expect(pid).toBeGreaterThan(0);
      expect(running(pid)).toBe(false);
    } finally {
      vi.restoreAllMocks();
    }
  }, 60_000);

  it("reads a frame written while its output is held open, and ends within the wait", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let held = 0;
    try {
      const program = spawnCodex({ command: process.execPath, args: [OUTLIVED], cwd: HERE, env });
      const heard: unknown[] = [];
      program.transport.onFrame((frame) => {
        heard.push(frame);
        const { held: pid } = frame as { held?: number };
        if (typeof pid === "number") held = pid;
      });
      const started = Date.now();
      const exit = await new Promise<ProgramExit>((resolve) => program.transport.onExit(resolve));
      expect(Date.now() - started).toBeLessThan(OUTPUT_CLOSE_WAIT_MS + 2_000);
      expect(exit).toEqual({ status: "success" });
      expect(heard).toEqual([{ held }, { late: true }]);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("its output was still open"));
    } finally {
      vi.restoreAllMocks();
      if (held > 0 && running(held)) process.kill(held);
    }
  });

  it("lets nothing a listener throws escape into the host", async () => {
    const uncaught: unknown[] = [];
    const collect = (error: unknown) => uncaught.push(error);
    process.on("uncaughtException", collect);
    try {
      const program = spawnFake(codexLaunch({ cwd: HERE, instructions: "", env }, FAKE));
      const delivered = new Promise<unknown>((resolve) =>
        program.transport.onFrame((frame) => {
          resolve(frame);
          throw new Error("a listener that breaks");
        }),
      );
      program.transport.send({ id: 1, method: "initialize", params: {} });
      expect(await delivered).toMatchObject({ id: 1 });
      const exited = new Promise((resolve) => program.transport.onExit(resolve));
      program.stop();
      await exited;
      expect(uncaught).toEqual([]);
    } finally {
      process.off("uncaughtException", collect);
    }
  });
});

describe("reading Codex's account", () => {
  it("reads the sign-in and the limits, and starts no sign-in", async () => {
    const limits = {
      limitId: "codex",
      primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: 1 },
    };
    const account = { type: "chatgpt", email: null, planType: "plus", workspaceName: null };
    const lines = [
      {
        type: "transcript_start",
        provider: "codex",
        protocol: "codex.app-server",
        version: "0.171.0",
        scenario: "account",
      },
      {
        type: "expect_outbound",
        frame: {
          id: 1,
          method: "initialize",
          params: {
            clientInfo: { name: "Clawtrate", title: "Clawtrate", version: "0.0.0" },
            capabilities: {
              experimentalApi: true,
              requestAttestation: false,
              optOutNotificationMethods: ["turn/diff/updated"],
            },
          },
        },
      },
      { type: "emit_inbound", frame: { id: 1, result: {} } },
      { type: "expect_outbound", frame: { method: "initialized" } },
      { type: "expect_outbound", frame: { id: 2, method: "account/read", params: {} } },
      {
        type: "emit_inbound",
        frame: { id: 2, result: { account, userId: null, requiresOpenaiAuth: true } },
      },
      { type: "expect_outbound", frame: { id: 3, method: "account/rateLimits/read" } },
      { type: "emit_inbound", frame: { id: 3, result: { rateLimits: limits } } },
      { type: "expect_outbound", frame: { id: 4, method: "model/list", params: {} } },
      { type: "emit_inbound", frame: { id: 4, error: { code: -32601, message: "unknown" } } },
    ];
    const player = playRecording(
      parseRecording(lines.map((line) => JSON.stringify(line)).join("\n")),
    );
    expect(await readCodexAccount(player.transport)).toEqual({
      signedIn: true,
      account,
      limits,
      models: null,
    });
    player.finish();
  });
});

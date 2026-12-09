import { realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  CodexAdapter,
  parseRecording,
  playRecording,
  readCodexAccount,
  type AgentEvent,
  type ProgramExit,
} from "../../src/index.ts";
import { codexLaunch } from "../../src/codex/launch.ts";
import { spawnCodex } from "../../src/codex/transport.ts";

const SCRIPT = fileURLToPath(new URL("./fake-codex.mjs", import.meta.url));
/**
 * The program started: the script itself, or on Windows, which starts no script by its first
 * line, a `codex.cmd` beside it that runs it with this Node, as npm's launcher does.
 */
const FAKE =
  process.platform === "win32"
    ? (() => {
        const launcher = join(tempDir("fake-codex-"), "codex.cmd");
        writeFileSync(launcher, `@"${process.execPath}" "${SCRIPT}" %*\r\n`);
        return launcher;
      })()
    : SCRIPT;
const HERE = realpathSync(fileURLToPath(new URL(".", import.meta.url)));
const env = { PATH: process.env.PATH ?? "" };

describe("Codex's program over a real child process", () => {
  it("does the handshake and starts a conversation in the session's folder", async () => {
    const adapter = new CodexAdapter({ version: "1.2.3", codexPath: FAKE });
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
    const program = spawnCodex(codexLaunch({ cwd: HERE, instructions: "", env }, FAKE));
    const exited = new Promise<ProgramExit>((resolve) => program.transport.onExit(resolve));
    program.stop();
    expect(await exited).toEqual({ status: "cancelled" });
  });
});

describe("the child process transport", () => {
  it("lets nothing a listener throws escape into the host", async () => {
    const uncaught: unknown[] = [];
    const collect = (error: unknown) => uncaught.push(error);
    process.on("uncaughtException", collect);
    try {
      const program = spawnCodex(codexLaunch({ cwd: HERE, instructions: "", env }, FAKE));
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

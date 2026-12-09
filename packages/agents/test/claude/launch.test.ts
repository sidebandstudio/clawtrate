import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { findClaude, queryOptions } from "../../src/claude/launch.ts";
import { ClaudeAdapter, readClaudeStatus, type OpenSessionInput } from "../../src/index.ts";
import { loadRecording } from "../recordings.ts";
import { claude, fakeClaudeFolder, open, play, programName, prompts } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

const empty = mkdtempSync(join(tmpdir(), "claude-adapter-empty-"));
const second = fakeClaudeFolder();
afterAll(() => {
  claude.remove();
  second.remove();
  rmSync(empty, { recursive: true, force: true });
});

const INPUT: OpenSessionInput = {
  cwd: "/tmp/claude-adapter-test",
  instructions: "Keep answers short.",
  env: { PATH: claude.dir, HOME: "/nonexistent" },
};
const callbacks = { canUseTool: async () => ({ behavior: "allow" as const }), stderr: () => {} };

describe("how Claude Code is started", () => {
  it("always names the executable and the three setting sources, and no config folder unless given a home", async () => {
    const played = play("simple/claude_transcript.ndjson");
    const watched = await open(played);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    const [options] = played.replay.opened;
    expect(options).toMatchObject({
      pathToClaudeCodeExecutable: claude.path,
      cwd: "/tmp/claude-adapter-test",
      env: { PATH: claude.dir, HOME: "/nonexistent", CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1" },
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code", append: "Keep answers short." },
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      includePartialMessages: true,
    });
    expect(typeof options!.canUseTool).toBe("function");
    expect(typeof options!.stderr).toBe("function");
    expect(JSON.stringify(options)).not.toMatch(/CLAUDE_CONFIG_DIR|\.claude/);
  });

  it("sets the config folder to the session's home, on top of the environment as given", async () => {
    // Hand-made: its query.open is compared whole, the folder included.
    const played = play("rate_limits/claude_transcript.ndjson");
    const home = "/tmp/claude-adapter-test-home";
    const watched = await open(played, { home });
    await watched.session.startTurn({ turnId: "t1", text: "Say hi.", files: [] });
    await watched.closed();
    played.player.finish();
    expect(played.replay.opened[0]!.env).toEqual({
      PATH: claude.dir,
      HOME: "/nonexistent",
      CLAUDE_CONFIG_DIR: home,
      CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
    });
  });

  it("maps asking to Claude Code's own asking mode and refuses modes it does not enforce", () => {
    const asking = queryOptions({ ...INPUT, permissionMode: "ask" }, "/bin/claude", callbacks);
    expect(asking.permissionMode).toBe("default");
    expect(asking).not.toHaveProperty("allowDangerouslySkipPermissions");
    for (const mode of ["read-only", "auto-edit"] as const) {
      expect(() =>
        queryOptions({ ...INPUT, permissionMode: mode }, "/bin/claude", callbacks),
      ).toThrow(`does not offer the "${mode}" permission mode`);
    }
    expect(new ClaudeAdapter().capabilities().permissionModes).toEqual(["full-access", "ask"]);
  });

  it("fails to open with no claude found, and never starts a query", async () => {
    const run = vi.fn();
    const adapter = new ClaudeAdapter({ run });
    await expect(adapter.openSession({ ...INPUT, env: { PATH: empty } })).rejects.toThrow(
      "Claude Code is not installed: there is no `claude` on the PATH",
    );
    await expect(adapter.openSession({ ...INPUT, env: {} })).rejects.toThrow("not installed");
    const missing = new ClaudeAdapter({ run, claudePath: join(empty, "claude") });
    await expect(missing.openSession(INPUT)).rejects.toThrow("Claude Code was not found at");
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses an explicit path that is not absolute, which would resolve in the bot's folder", async () => {
    const run = vi.fn();
    for (const relative of ["./claude", "claude", "bin/claude"]) {
      const adapter = new ClaudeAdapter({ run, claudePath: relative });
      await expect(adapter.openSession(INPUT)).rejects.toThrow(
        `Claude Code's path must be absolute, not ${relative}`,
      );
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("skips a folder named claude on the PATH and keeps searching for the program", async () => {
    const decoy = mkdtempSync(join(tmpdir(), "claude-adapter-decoy-"));
    mkdirSync(join(decoy, programName("claude")));
    try {
      const path = [decoy, second.dir].join(delimiter);
      expect(await findClaude({ PATH: path })).toBe(second.path);
    } finally {
      rmSync(decoy, { recursive: true, force: true });
    }
  });

  it("sends the tool server in the start request, before the first prompt, its token shown nowhere", async () => {
    // Hand-made in this adapter's frames: the start request's header shows only as "<hidden>".
    const token = "tool-server-token-5f2a9c";
    const played = play("tool_server/claude_transcript.ndjson");
    const watched = await open(played, {
      toolServer: { url: "http://127.0.0.1:43111/mcp", bearerToken: token },
    });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    const [options] = played.replay.opened;
    expect(options!.mcpServersDelivery).toBe("initialize");
    expect(options!.mcpServers).toEqual({
      clawtrate: {
        type: "http",
        url: "http://127.0.0.1:43111/mcp",
        headers: { Authorization: `Bearer ${token}` },
      },
    });
    expect(JSON.stringify(options!.env)).not.toContain(token);
    expect(JSON.stringify(watched.events)).not.toContain(token);
    expect(played.logged).toEqual([]);
  });

  it("carries on when Claude Code cannot reach the tool server, logging only its name", async () => {
    const recording = loadRecording("tool_server/claude_transcript.ndjson");
    const entries = recording.entries.map((entry) => {
      const frame = entry.type === "emit_inbound" ? (entry.frame as Record<string, unknown>) : null;
      if (frame?.subtype !== "init") return entry;
      return {
        ...entry,
        frame: { ...frame, mcp_servers: [{ name: "clawtrate", status: "failed" }] },
      };
    });
    const played = play({ ...recording, entries });
    const watched = await open(played, {
      toolServer: { url: "http://127.0.0.1:43111/mcp", bearerToken: "tool-server-token-81d3e0" },
    });
    await watched.session.startTurn({ turnId: "t1", text: prompts(recording)[0]!, files: [] });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    expect(played.logged).toEqual(['Claude Code could not reach tool server "clawtrate"']);
  });
});

describe("readClaudeStatus", () => {
  const runner = (answers: Record<string, { exitCode: number; stdout: string }>) => {
    const calls: string[] = [];
    const run = async (path: string, args: readonly string[]) => {
      const key = args.join(" ");
      calls.push(`${path} ${key}`);
      const answer = answers[key];
      if (answer === undefined) throw new Error("not found");
      return answer;
    };
    return { run, calls };
  };

  it("asks the program sessions start: the path findClaude found", async () => {
    const found = await findClaude({ PATH: claude.dir });
    const { run, calls } = runner({
      "--version": { exitCode: 0, stdout: "2.1.326 (Claude Code)\n" },
      "auth status --json": { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' },
    });
    expect(await readClaudeStatus(found, run)).toEqual({
      installed: true,
      version: "2.1.326",
      signedIn: true,
    });
    expect(calls).toEqual([`${claude.path} --version`, `${claude.path} auth status --json`]);
  });

  it("reads a signed-out one, and one whose status cannot be read, as not signed in", async () => {
    const out = runner({
      "--version": { exitCode: 0, stdout: "2.1.326 (Claude Code)" },
      "auth status --json": { exitCode: 1, stdout: '{"loggedIn":false}' },
    });
    expect(await readClaudeStatus(claude.path, out.run)).toMatchObject({
      installed: true,
      signedIn: false,
    });
    const garbled = runner({
      "--version": { exitCode: 0, stdout: "2.1.326" },
      "auth status --json": { exitCode: 0, stdout: "not json" },
    });
    expect(await readClaudeStatus(claude.path, garbled.run)).toMatchObject({ signedIn: false });
  });

  it("reads a missing Claude Code without asking about its sign-in", async () => {
    const { run, calls } = runner({});
    expect(await readClaudeStatus(claude.path, run)).toEqual({ installed: false, signedIn: false });
    expect(calls).toEqual([`${claude.path} --version`]);
  });
});

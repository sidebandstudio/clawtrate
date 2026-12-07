import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { queryOptions } from "../../src/claude/launch.ts";
import { ClaudeAdapter, readClaudeStatus, type OpenSessionInput } from "../../src/index.ts";
import { fakeClaudeFolder, open, play, prompts } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

const claude = fakeClaudeFolder();
const empty = fakeClaudeFolder();
empty.remove();
afterAll(() => claude.remove());

const INPUT: OpenSessionInput = {
  cwd: "/tmp/claude-adapter-test",
  instructions: "Keep answers short.",
  env: { PATH: claude.dir, HOME: "/nonexistent" },
};
const allow = async () => ({ behavior: "allow" as const });

describe("how Claude Code is started", () => {
  it("always names the executable and the three setting sources, and never a config folder", async () => {
    const played = play("simple/claude_transcript.ndjson");
    const watched = await open(played, claude);
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    const [options] = played.replay.opened;
    expect(options).toMatchObject({
      pathToClaudeCodeExecutable: join(claude.dir, "claude"),
      cwd: "/tmp/claude-adapter-test",
      env: { PATH: claude.dir, HOME: "/nonexistent" },
      settingSources: ["user", "project", "local"],
      systemPrompt: { type: "preset", preset: "claude_code", append: "Keep answers short." },
      permissionMode: "bypassPermissions",
      allowDangerouslySkipPermissions: true,
      includePartialMessages: true,
    });
    expect(typeof options!.canUseTool).toBe("function");
    expect(Object.keys(options!.env!)).not.toContain("CLAUDE_CONFIG_DIR");
    expect(JSON.stringify(options)).not.toMatch(/CLAUDE_CONFIG_DIR|\.claude/);
  });

  it("maps asking to Claude Code's own asking mode and refuses modes it does not enforce", () => {
    const asking = queryOptions({ ...INPUT, permissionMode: "ask" }, "/bin/claude", allow);
    expect(asking.permissionMode).toBe("default");
    expect(asking).not.toHaveProperty("allowDangerouslySkipPermissions");
    expect(asking.settingSources).toEqual(["user", "project", "local"]);
    expect(asking.pathToClaudeCodeExecutable).toBe("/bin/claude");
    for (const mode of ["read-only", "auto-edit"] as const) {
      expect(() => queryOptions({ ...INPUT, permissionMode: mode }, "/bin/claude", allow)).toThrow(
        `does not offer the "${mode}" permission mode`,
      );
    }
    expect(new ClaudeAdapter().capabilities().permissionModes).toEqual(["full-access", "ask"]);
  });

  it("fails to open with no claude found, and never starts a query", async () => {
    const run = vi.fn();
    const adapter = new ClaudeAdapter({ run });
    await expect(adapter.openSession({ ...INPUT, env: { PATH: empty.dir } })).rejects.toThrow(
      "Claude Code is not installed: there is no `claude` on the PATH",
    );
    await expect(adapter.openSession({ ...INPUT, env: {} })).rejects.toThrow("not installed");
    const missing = new ClaudeAdapter({ run, claudePath: join(empty.dir, "claude") });
    await expect(missing.openSession(INPUT)).rejects.toThrow("Claude Code was not found at");
    expect(run).not.toHaveBeenCalled();
  });

  it("hands the tool server over after the start, and its token is in no option or event", async () => {
    const token = "tool-server-token-5f2a9c";
    const played = play("simple/claude_transcript.ndjson");
    const watched = await open(played, claude, {
      toolServer: { url: "http://127.0.0.1:43111/mcp", bearerToken: token },
    });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    await watched.closed();
    played.player.finish();
    expect(played.replay.toolServers).toEqual([
      {
        clawtrate: {
          type: "http",
          url: "http://127.0.0.1:43111/mcp",
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    ]);
    expect(JSON.stringify(played.replay.opened)).not.toContain(token);
    expect(JSON.stringify(watched.events)).not.toContain(token);
    expect(played.logged).toEqual([]);
  });

  it("carries on when Claude Code cannot reach the tool server, logging only its name", async () => {
    const token = "tool-server-token-81d3e0";
    const played = play("simple/claude_transcript.ndjson", { unreachable: ["clawtrate"] });
    const watched = await open(played, claude, {
      toolServer: { url: "http://127.0.0.1:1/mcp", bearerToken: token },
    });
    await watched.session.startTurn({
      turnId: "t1",
      text: prompts(played.recording)[0]!,
      files: [],
    });
    expect(await watched.ended("t1")).toMatchObject({ outcome: "finished" });
    played.player.finish();
    expect(played.logged).toEqual(['Claude Code could not reach tool server "clawtrate"']);
  });
});

describe("readClaudeStatus", () => {
  const runner = (answers: Record<string, { exitCode: number; stdout: string } | Error>) => {
    const calls: string[] = [];
    const run = async (args: readonly string[]) => {
      const key = args.join(" ");
      calls.push(key);
      const answer = answers[key];
      if (answer === undefined || answer instanceof Error) throw answer ?? new Error("not found");
      return answer;
    };
    return { run, calls };
  };

  it("reads an installed, signed-in Claude Code", async () => {
    const { run, calls } = runner({
      "--version": { exitCode: 0, stdout: "2.1.326 (Claude Code)\n" },
      "auth status --json": { exitCode: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' },
    });
    expect(await readClaudeStatus(run)).toEqual({
      installed: true,
      version: "2.1.326",
      signedIn: true,
    });
    expect(calls).toEqual(["--version", "auth status --json"]);
  });

  it("reads a signed-out one, and one whose status cannot be read, as not signed in", async () => {
    const out = runner({
      "--version": { exitCode: 0, stdout: "2.1.326 (Claude Code)" },
      "auth status --json": { exitCode: 1, stdout: '{"loggedIn":false}' },
    });
    expect(await readClaudeStatus(out.run)).toMatchObject({ installed: true, signedIn: false });
    const garbled = runner({
      "--version": { exitCode: 0, stdout: "2.1.326" },
      "auth status --json": { exitCode: 0, stdout: "not json" },
    });
    expect(await readClaudeStatus(garbled.run)).toMatchObject({ signedIn: false });
  });

  it("reads a missing Claude Code without asking about its sign-in", async () => {
    const { run, calls } = runner({});
    expect(await readClaudeStatus(run)).toEqual({ installed: false, signedIn: false });
    expect(calls).toEqual(["--version"]);
  });
});

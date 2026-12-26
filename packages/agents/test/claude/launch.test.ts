import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";
import { findClaude, instructionsAbove, queryOptions } from "../../src/claude/launch.ts";
import { OwnSettings } from "../../src/settings-files.ts";
import { tempDir } from "../../../../test/temp-dir.ts";
import {
  ClaudeAdapter,
  KEYCHAIN_LIST_MAX_CHARS,
  loginKeychainUnreachable,
  readClaudeStatus,
  type OpenSessionInput,
} from "../../src/index.ts";
import { loadRecording } from "../recordings.ts";
import { claude, fakeClaudeFolder, open, play, prompts } from "./harness.ts";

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
    expect(options).not.toHaveProperty("hooks");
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

  it("#4484: keeps the working computer's hook at No limit", () => {
    const beforeTool = async () => ({});
    const workSettings = new OwnSettings(INPUT.cwd, undefined, [
      join(INPUT.cwd, "..", "work.json"),
    ]);
    const options = queryOptions(
      { ...INPUT, permissionMode: "full-access", workSettings },
      "/bin/claude",
      { ...callbacks, beforeTool },
    );
    expect(options.hooks?.PreToolUse?.[0]?.hooks).toContain(beforeTool);
    expect(options.hooks?.PreSkillShellCommand?.[0]?.hooks).toContain(beforeTool);
  });

  it.each([
    {
      what: "with Ask first on",
      more: { permissionMode: "full-access", askFirst: ["web"] },
    },
    {
      what: "kept to the bot's folder",
      more: { permissionMode: "ask", asksEveryTime: true, ownFolderOnly: true },
    },
  ] as const)(
    "#4187 #5080: $what, a hook that throws stops the call: WebFetch doesn't run",
    async (each) => {
      const beforeTool = async (): Promise<never> => {
        throw new Error("The hook failed.");
      };
      const options = queryOptions({ ...INPUT, ...each.more }, "/bin/claude", {
        ...callbacks,
        beforeTool,
      });
      const input = {
        hook_event_name: "PreToolUse",
        session_id: "s",
        transcript_path: "/nowhere",
        cwd: INPUT.cwd,
        tool_name: "WebFetch",
        tool_input: { url: "https://example.com/menu", prompt: "What is on it?" },
        tool_use_id: "tool-1",
      } as const;
      // Claude Code before a call, as the SDK has `onFailure`: a hook that fails lets the call run
      // unless its matcher says "block".
      const runs = async (event: "PreToolUse" | "PreSkillShellCommand") => {
        for (const { matcher, hooks, onFailure } of options.hooks?.[event] ?? []) {
          if (matcher !== undefined && !new RegExp(matcher, "u").test(input.tool_name)) continue;
          for (const hook of hooks) {
            const signal = new AbortController().signal;
            const failed = await hook(input, "tool-1", { signal }).then(
              () => false,
              () => true,
            );
            if (failed && onFailure === "block") return false;
          }
        }
        return true;
      };
      expect(await runs("PreToolUse")).toBe(false);
      expect(await runs("PreSkillShellCommand")).toBe(false);
      expect(options.settings).toMatchObject({ disableAllHooks: true });
    },
  );

  it.each([
    { who: "a bot that asks before changes", more: { permissionMode: "ask" }, asks: true },
    {
      who: "a turn with a Member's words",
      more: { permissionMode: "ask", asksEveryTime: true },
      asks: true,
    },
    { who: "a bot that doesn't ask", more: { permissionMode: "full-access" }, asks: false },
    { who: "a bot with no mode of its own", more: {}, asks: false },
  ] as const)(
    "#5080: $who opens a file named in a message with its own tools: $asks",
    ({ more, asks }) => {
      const { env } = queryOptions({ ...INPUT, ...more }, "/bin/claude", callbacks);
      expect(env).toEqual({
        ...INPUT.env,
        CLAUDE_CODE_STARTUP_FAILURE_RESULTS: "1",
        ...(asks && {
          CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
          CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "0",
        }),
        ...("asksEveryTime" in more && { CLAUDE_CODE_DISABLE_CRON: "1" }),
      });
    },
  );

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

  it("#4187: a session held to both asks every time and starts with nothing of the person's but the bot's folder; one that only asks every time keeps their settings", () => {
    const toolServer = { url: "http://127.0.0.1:1/mcp", bearerToken: "made-up" };
    const input = {
      ...INPUT,
      permissionMode: "ask",
      asksEveryTime: true,
      filesFolder: "/tmp/claude-files",
      toolServer,
    } as const;
    const cwd = tempDir("claude-kept-");
    mkdirSync(join(cwd, ".claude", "skills", "menus"), { recursive: true });
    writeFileSync(join(cwd, ".claude", "skills", "menus", "SKILL.md"), "Plan a menu.");
    const kept = queryOptions({ ...input, cwd, ownFolderOnly: true }, "/bin/claude", callbacks);
    expect(kept).toMatchObject({
      permissionMode: "default",
      settingSources: ["project", "local"],
      verbatimPrompts: true,
      strictMcpConfig: true,
      // All it has of the program's own, a helper's name before included.
      tools: [
        ...["Read", "Write", "Edit", "Glob", "Grep", "Bash", "PowerShell", "WebFetch"],
        ...["WebSearch", "ToolSearch", "AskUserQuestion", "Skill", "Agent", "Task"],
      ],
      skills: ["menus"],
      env: {
        CLAUDE_CODE_DISABLE_CRON: "1",
        CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
        CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
        CLAUDE_CODE_AUTO_CONNECT_IDE: "0",
        ENABLE_CLAUDEAI_MCP_SERVERS: "false",
      },
    });
    expect(Object.keys(kept.mcpServers!)).toEqual(["clawtrate"]);
    // Given in its settings too, which go before what it is started with.
    const given = new Set(["CLAUDE_CODE_STARTUP_FAILURE_RESULTS", "HOME", "PATH"]);
    const env = Object.fromEntries(Object.entries(kept.env!).filter(([name]) => !given.has(name)));
    expect(kept.settings).toEqual({
      fastMode: false,
      disableAllHooks: true,
      disableSkillShellExecution: true,
      env,
      autoMemoryEnabled: false,
      disableClaudeAiConnectors: true,
      claudeMdExcludes: instructionsAbove(cwd),
      permissions: {
        blockReadsOutsideWorkingDirectories: true,
        blockReadsExemptPaths: ["/tmp/claude-files"],
      },
    });
    const asking = queryOptions(input, "/bin/claude", callbacks);
    expect(asking.settingSources).toEqual(["user", "project", "local"]);
    expect(asking.settings).toEqual({
      fastMode: false,
      disableAllHooks: true,
      disableSkillShellExecution: true,
      env: {
        CLAUDE_CODE_DISABLE_CRON: "1",
        CLAUDE_CODE_DISABLE_FILE_MENTIONS: "1",
        CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "0",
      },
    });
    expect(asking).not.toHaveProperty("verbatimPrompts");
    expect(asking).not.toHaveProperty("strictMcpConfig");
    expect(asking).not.toHaveProperty("skills");
    expect(asking).not.toHaveProperty("tools");
    expect(Object.keys(asking.env!).toSorted()).toEqual([
      "CLAUDE_CODE_DISABLE_CRON",
      "CLAUDE_CODE_DISABLE_FILE_MENTIONS",
      "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS",
      "CLAUDE_CODE_STARTUP_FAILURE_RESULTS",
      "HOME",
      "PATH",
    ]);
  });

  it("#4187: names the instructions of every folder above the bot's, by its path and by where it leads, and none in it", () => {
    const root = realpathSync(tempDir("claude-above-"));
    const bot = join(root, "bots (2)", "ada");
    mkdirSync(bot, { recursive: true });
    symlinkSync(join(root, "bots (2)"), join(root, "linked"));
    const above = instructionsAbove(join(root, "linked", "ada"));
    for (const at of ["", root, `${root}/linked`, `${root}/bots \\(2\\)`]) {
      expect(above).toEqual(
        expect.arrayContaining([
          `${at}/CLAUDE.md`,
          `${at}/CLAUDE.local.md`,
          `${at}/.claude/CLAUDE.md`,
          `${at}/AGENTS.md`,
          `${at}/.claude/AGENTS.md`,
          `${at}/.claude/rules/**`,
        ]),
      );
    }
    expect(above.filter((pattern) => pattern.includes("/ada"))).toEqual([]);
    expect(new Set(above).size).toBe(above.length);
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
    mkdirSync(join(decoy, "claude"));
    try {
      const path = [decoy, second.dir].join(":");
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
        // #4255: a call that waits for a person outlasts Claude Code's own limit of a minute.
        timeout: 86_400_000,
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

  it("reads a signed-out one as not signed in, whatever its exit, and one whose status cannot be read as unknown", async () => {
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
    expect(await readClaudeStatus(claude.path, garbled.run)).toMatchObject({ signedIn: null });
  });

  it("reads a missing Claude Code without asking about its sign-in", async () => {
    const { run, calls } = runner({});
    expect(await readClaudeStatus(claude.path, run)).toEqual({ installed: false, signedIn: null });
    expect(calls).toEqual([`${claude.path} --version`]);
  });

  /** Claude Code answering `loggedIn`, and the keychain list answering `keychains`. */
  const keychainRunner = (loggedIn: boolean, keychains: string) =>
    runner({
      "--version": { exitCode: 0, stdout: "2.1.326 (Claude Code)" },
      "auth status --json": { exitCode: loggedIn ? 0 : 1, stdout: JSON.stringify({ loggedIn }) },
      "list-keychains": { exitCode: 0, stdout: keychains },
    });

  it("on macOS, says a signed-out one's sign-in can't be reached when the keychain list has no login keychain", async () => {
    const background = keychainRunner(false, BACKGROUND);
    expect(await readClaudeStatus(claude.path, background.run, "darwin")).toEqual({
      installed: true,
      version: "2.1.326",
      signedIn: false,
      signedOutBecause: "unreachable",
    });
    expect(background.calls.at(-1)).toBe("/usr/bin/security list-keychains");

    const screen = keychainRunner(false, SCREEN);
    const atScreen = await readClaudeStatus(claude.path, screen.run, "darwin");
    expect(atScreen).toMatchObject({ signedIn: false });
    expect(atScreen).not.toHaveProperty("signedOutBecause");
    expect(screen.calls).toHaveLength(3);

    // A keychain list that cannot be run says nothing either.
    const failing = runner({
      "--version": { exitCode: 0, stdout: "2.1.326" },
      "auth status --json": { exitCode: 1, stdout: '{"loggedIn":false}' },
    });
    expect(await readClaudeStatus(claude.path, failing.run, "darwin")).not.toHaveProperty(
      "signedOutBecause",
    );
  });

  it("asks the keychain list only when signed out on macOS", async () => {
    const signedIn = keychainRunner(true, BACKGROUND);
    expect(await readClaudeStatus(claude.path, signedIn.run, "darwin")).toMatchObject({
      signedIn: true,
    });
    for (const platform of ["linux", "win32"] as const) {
      const elsewhere = keychainRunner(false, BACKGROUND);
      expect(await readClaudeStatus(claude.path, elsewhere.run, platform)).toEqual({
        installed: true,
        version: "2.1.326",
        signedIn: false,
      });
      expect(elsewhere.calls).not.toContain("/usr/bin/security list-keychains");
    }
    expect(signedIn.calls).not.toContain("/usr/bin/security list-keychains");
  });
});

/** `security list-keychains` as a session at the screen prints it, and as a background one does. */
const SCREEN =
  '    "/Volumes/Homes/someone/Library/Keychains/login.keychain-db"\n    "/Library/Keychains/System.keychain"\n';
const BACKGROUND =
  '    "/Library/Keychains/System.keychain"\n    "/Library/Keychains/System.keychain"\n';

describe("loginKeychainUnreachable", () => {
  const ended = (stdout: string, exitCode = 0) => ({ exitCode, stdout });

  it("is true only for a whole list of quoted paths with no login keychain", () => {
    expect(loginKeychainUnreachable(ended(BACKGROUND))).toBe(true);
    expect(loginKeychainUnreachable(ended(SCREEN))).toBe(false);
    const otherHome =
      '    "/Volumes/Homes/other/Library/Keychains/login.keychain"\n    "/Library/Keychains/System.keychain"\n';
    expect(loginKeychainUnreachable(ended(otherHome))).toBe(false);
    const spaces =
      '    "/Volumes/Mac HD/Shared Keys/team keys.keychain-db"\r\n    "/Library/Keychains/System.keychain"\r\n';
    expect(loginKeychainUnreachable(ended(spaces))).toBe(true);
    const loginWithSpaces = '    "/Volumes/Homes/Some One/Library/Keychains/login.keychain-db"\n';
    expect(loginKeychainUnreachable(ended(loginWithSpaces))).toBe(false);
    // The file system there does not tell letters' case apart, so neither does the rule.
    const capital = '    "/Volumes/Homes/someone/Library/Keychains/Login.keychain-db"\n';
    expect(loginKeychainUnreachable(ended(capital))).toBe(false);
  });

  it("says nothing for an empty answer, a failed one, an over-long one or one it can't read", () => {
    expect(loginKeychainUnreachable(ended(""))).toBe(false);
    expect(loginKeychainUnreachable(ended("  \n\n"))).toBe(false);
    expect(loginKeychainUnreachable(ended(BACKGROUND, 1))).toBe(false);
    const line = '    "/Library/Keychains/System.keychain"\n';
    const long = line.repeat(Math.ceil(KEYCHAIN_LIST_MAX_CHARS / line.length) + 1);
    expect(long.length).toBeGreaterThan(KEYCHAIN_LIST_MAX_CHARS);
    expect(loginKeychainUnreachable(ended(long))).toBe(false);
    expect(loginKeychainUnreachable(ended('{"loggedIn":false}'))).toBe(false);
    expect(
      loginKeychainUnreachable(ended(`${BACKGROUND}security: SecKeychainCopySearchList\n`)),
    ).toBe(false);
  });
});

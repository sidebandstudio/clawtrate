// A task's name from each adapter's own program. Nothing is started: each test gives a stand-in
// for the function that starts a program and looks at what it was asked to start.
import { afterAll, describe, expect, it } from "vitest";
import { CLAUDE_NAME_MODEL } from "../src/claude/launch.ts";
import { ClaudeAdapter, CodexAdapter, type ProgramCall, type StartProgram } from "../src/index.ts";
import { claude } from "./claude/harness.ts";

afterAll(() => claude.remove());

const SECRET = "sk-secret-value-123";

/** What one stand-in program does: print and exit, fail to start, or never end. */
type Outcome = { code: number | null; stdout: string } | "cannot start" | "never ends";

/** A starter that records each call and each stop, and plays `outcome`. */
function standIn(outcome: Outcome) {
  const calls: ProgramCall[] = [];
  const stops: number[] = [];
  const start: StartProgram = (call) => {
    const index = calls.push(call) - 1;
    const ended =
      outcome === "cannot start"
        ? Promise.reject(new Error(`spawn failed with ${SECRET}`))
        : outcome === "never ends"
          ? new Promise<never>(() => {})
          : Promise.resolve(outcome);
    return { ended, stop: () => void stops.push(index) };
  };
  return { start, calls, stops };
}

const claudeJson = (result: string) =>
  JSON.stringify({ type: "result", subtype: "success", is_error: false, result });

const ADAPTERS = {
  claude: {
    adapter: (start: StartProgram) =>
      new ClaudeAdapter({ startProgram: start, claudePath: claude.path }),
    answer: claudeJson,
  },
  codex: {
    adapter: (start: StartProgram) => new CodexAdapter({ version: "1.0.0", startProgram: start }),
    answer: (text: string) => `${text}\n`,
  },
};

const env = { PATH: claude.dir, HOME: "/nonexistent", TOKEN: SECRET };
const input = { text: "Person: why does login fail?", env, cwd: "/bots/ada" };

describe("a task's name from the Claude Code program", () => {
  it("is one print-mode call with no tools, nothing saved and no tool server", async () => {
    const { start, calls, stops } = standIn({ code: 0, stdout: claudeJson("Login failure") });
    await expect(ADAPTERS.claude.adapter(start).nameTask(input)).resolves.toBe("Login failure");
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call).toMatchObject({ command: claude.path, cwd: "/bots/ada", env });
    expect(call?.env).toEqual(env);
    expect(call?.args).toEqual([
      "-p",
      "--output-format",
      "json",
      "--model",
      CLAUDE_NAME_MODEL,
      "--tools",
      "",
      "--settings",
      '{"disableAllHooks":true}',
      "--disable-slash-commands",
      "--no-session-persistence",
      "--strict-mcp-config",
      "--permission-mode",
      "dontAsk",
    ]);
    expect(call?.stdin).toContain("Person: why does login fail?");
    expect(stops).toEqual([0]);
  });

  it("fails when the call reports an error instead of a result", async () => {
    const stdout = JSON.stringify({ type: "result", is_error: true, result: "Not logged in" });
    const { start } = standIn({ code: 0, stdout });
    await expect(ADAPTERS.claude.adapter(start).nameTask(input)).rejects.toThrow("gave no name");
  });
});

describe("a task's name from the Codex program", () => {
  it("is one ephemeral exec in a read-only sandbox with no hooks, plugins or apps", async () => {
    const { start, calls, stops } = standIn({ code: 0, stdout: "Login failure\n" });
    await expect(ADAPTERS.codex.adapter(start).nameTask(input)).resolves.toBe("Login failure");
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call).toMatchObject({ command: "codex", cwd: "/bots/ada" });
    expect(call?.env).toEqual(env);
    expect(call?.args).toEqual([
      "exec",
      "--ephemeral",
      "--skip-git-repo-check",
      "-s",
      "read-only",
      "-c",
      'model_reasoning_effort="low"',
      "-c",
      "features.codex_hooks=false",
      "-c",
      "features.hooks=false",
      "-c",
      "features.connectors=false",
      "-c",
      "features.plugins=false",
      "-c",
      "features.apps=false",
      "-",
    ]);
    expect(call?.args.join(" ")).not.toContain("mcp_servers");
    // The person's default model: a fixed one may not run on their sign-in.
    expect(call?.args).not.toContain("--model");
    expect(call?.stdin).toContain("Person: why does login fail?");
    expect(stops).toEqual([0]);
  });
});

describe.each(Object.entries(ADAPTERS))("a task's name from %s", (_kind, { adapter, answer }) => {
  it.each([
    ['"Fix the login page."', "Fix the login page"],
    ["“Login failure”!\nBecause the token expired.", "Login failure"],
    ["\n  'Deploy checklist'  \n", "Deploy checklist"],
    ["Fix\u0000 the \u001b[31mlogin\u001b[0m page\u202e", "Fix the login page"],
    ["Login failure\rBecause the token expired", "Login failure"],
    ["Login failure\u2028Because the token expired", "Login failure"],
    ['\u200b"Login failure"\u200b', "Login failure"],
    [
      "A name far longer than any task title should ever be allowed to become here",
      "A name far longer than any task title should ever be",
    ],
  ])("cleans %j to its first line without quotes or a full stop", async (said, name) => {
    const { start } = standIn({ code: 0, stdout: answer(said) });
    await expect(adapter(start).nameTask(input)).resolves.toBe(name);
  });

  it.each<[string, (said: (text: string) => string) => Outcome]>([
    ["an empty answer", () => ({ code: 0, stdout: "" })],
    ["only punctuation", (said) => ({ code: 0, stdout: said('"..."') })],
    ["a non-zero exit", () => ({ code: 1, stdout: `${SECRET} failed` })],
    ["a program that cannot start", () => "cannot start"],
  ])("fails on %s and ends only the program it started", async (_case, outcome) => {
    const { start, calls, stops } = standIn(outcome(answer));
    const error = await adapter(start)
      .nameTask(input)
      .then(
        () => undefined,
        (failed: unknown) => failed,
      );
    expect(error).toBeInstanceOf(Error);
    expect(String((error as Error).message)).not.toContain(SECRET);
    expect(JSON.stringify(error)).not.toContain(SECRET);
    expect((error as Error).cause).toBeUndefined();
    expect(calls).toHaveLength(1);
    // A program that never started has nothing to end; the stand-in is still told to.
    expect(stops).toEqual([0]);
  });

  it("fails once the deadline passes and ends the program", async () => {
    const { start, stops } = standIn("never ends");
    await expect(adapter(start).nameTask({ ...input, deadlineMs: 5 })).rejects.toThrow(
      "gave no name in time",
    );
    expect(stops).toEqual([0]);
  });
});

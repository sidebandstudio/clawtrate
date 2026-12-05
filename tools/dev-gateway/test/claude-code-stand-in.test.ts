// The scripted Claude Code stand-in (src/claude-code-stand-in.mjs, #1657): copied as `claude` into
// a temporary folder, as a gateway's `DEV_GATEWAY_STAND_INS` takes it, and run there by this Node,
// by its own path, as this test's own child. Nothing else is started, and no process is signalled:
// each run ends by itself or when its input ends.
import { execFile, spawn } from "node:child_process";
import { chmodSync, copyFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { tempDir } from "./fixtures.ts";

const SOURCE = join(import.meta.dirname, "../src/claude-code-stand-in.mjs");

/** The stand-in, as `claude` in a folder of its own, and its log. */
function standIn() {
  const dir = tempDir("claude-stand-in-");
  const claude = join(dir, "claude");
  copyFileSync(SOURCE, claude);
  chmodSync(claude, 0o755);
  return { claude, log: () => readFileSync(join(dir, "claude-stand-in.log"), "utf8") };
}

const run = (claude: string, args: string[]) =>
  new Promise<{ code: number | null; stdout: string }>((resolve) => {
    execFile(process.execPath, [claude, ...args], (error, stdout) =>
      resolve({ code: error ? (typeof error.code === "number" ? error.code : 1) : 0, stdout }),
    );
  });

/** A stream-json session: the lines written to it, with its input ended, and every line it said. */
function session(claude: string, lines: object[]) {
  const child = spawn(
    process.execPath,
    [
      claude,
      "--print",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      "--model",
      "claude-sonnet-5-5",
      "--session-id",
      "11111111-2222-4333-8444-555555555555",
    ],
    { stdio: ["pipe", "pipe", "ignore"] },
  );
  let out = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => (out += chunk));
  for (const line of lines) child.stdin.write(`${JSON.stringify(line)}\n`);
  child.stdin.end();
  return new Promise<Array<Record<string, unknown>>>((resolve) =>
    child.on("close", () =>
      resolve(
        out
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      ),
    ),
  );
}

describe("the scripted Claude Code stand-in", () => {
  it("F-644: answers its version, and its status as signed in to a Claude plan", async () => {
    const { claude } = standIn();
    expect(await run(claude, ["--version"])).toEqual({
      code: 0,
      stdout: "2.1.120 (Claude Code)\n",
    });
    const status = await run(claude, ["auth", "status", "--json"]);
    expect(JSON.parse(status.stdout)).toEqual({
      loggedIn: true,
      authMethod: "claude.ai",
      subscriptionType: "max",
    });
  });

  it("F-644: as a stream-json session, answers initialize, says init, and answers each message once", async () => {
    const { claude, log } = standIn();
    const said = await session(claude, [
      { type: "control_request", request_id: "init-1", request: { subtype: "initialize" } },
      { type: "user", message: { role: "user", content: "Say hello" }, uuid: "u-1" },
      {
        type: "user",
        message: { role: "user", content: [{ type: "text", text: "And again" }] },
        uuid: "u-2",
      },
    ]);
    expect(said.map((each) => [each.type, each.subtype ?? null])).toEqual([
      ["control_response", null],
      ["system", "init"],
      ["assistant", null],
      ["result", "success"],
      ["assistant", null],
      ["result", "success"],
    ]);
    expect(said[0]).toEqual({
      type: "control_response",
      response: { subtype: "success", request_id: "init-1", response: {} },
    });
    expect(said[1]!.session_id).toBe("11111111-2222-4333-8444-555555555555");
    expect(said[3]!.result).toBe("Stand-in reply 1: Say hello");
    expect(said[5]!.result).toBe("Stand-in reply 2: And again");
    expect(log()).toContain('user "Say hello"');
  });

  it("F-644: a [slow] message is left unanswered when its input ends first", async () => {
    const { claude, log } = standIn();
    const said = await session(claude, [
      { type: "control_request", request_id: "init-1", request: { subtype: "initialize" } },
      { type: "user", message: { role: "user", content: "[slow] take your time" }, uuid: "u-1" },
    ]);
    expect(said.map((each) => each.type)).toEqual(["control_response", "system"]);
    expect(log()).toContain("input ended after 0 turns, 1 unanswered");
  });

  it("F-644: answers a one-shot side question once, as its output format says", async () => {
    const { claude, log } = standIn();
    const ask = (format: string) =>
      new Promise<string>((resolve) => {
        const child = spawn(
          process.execPath,
          [claude, "-p", "--output-format", format, "--model", "claude-sonnet-5-5"],
          { stdio: ["pipe", "pipe", "ignore"] },
        );
        let out = "";
        child.stdout.setEncoding("utf8");
        child.stdout.on("data", (chunk: string) => (out += chunk));
        child.stdin.end("Name this task");
        child.on("close", () => resolve(out));
      });
    expect(JSON.parse(await ask("json"))).toMatchObject({
      type: "result",
      subtype: "success",
      result: "Stand-in reply 1: Name this task",
    });
    const lines = (await ask("stream-json"))
      .trim()
      .split("\n")
      .map((line) => (JSON.parse(line) as { type: string }).type);
    expect(lines).toEqual(["system", "assistant", "result"]);
    expect(await ask("text")).toBe("Stand-in reply 1: Name this task\n");
    expect(log()).toContain('one-shot json "Name this task"');
  });

  it("F-644: refuses anything else: a sign-in, an update, a session it wasn't asked to print", async () => {
    const { claude, log } = standIn();
    for (const args of [["auth", "login"], ["update"], ["--resume", "x"]])
      expect((await run(claude, args)).code).toBe(2);
    expect(log()).toContain("refused: not a print session");
  });
});

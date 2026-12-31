// When Claude Code takes a message sent into a running turn (#6228): the real program, opened through
// the adapter. It says so just before it asks its model with it, and all it said is read when it
// ends by itself. No account and no real key: a stand-in for the API on 127.0.0.1 answers each
// request with a command that waits or with a few words, and notes which messages it holds.
//
// Off by default. It needs CLAWTRATE_REAL_CLAUDE, the absolute path of the program to run, and
// refuses to run anywhere but a GitHub-hosted runner, which is discarded afterwards:
// `CLAWTRATE_REAL_CLAUDE=<path> pnpm exec vitest run packages/agents/test/claude/steer-real.test.ts`

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import { ClaudeAdapter, UnansweredError } from "../../src/index.ts";
import { Heard } from "../acp/scripted.ts";

const PROGRAM = process.env.CLAWTRATE_REAL_CLAUDE ?? "";
if (
  PROGRAM !== "" &&
  !(process.env.GITHUB_ACTIONS === "true" && process.env.RUNNER_ENVIRONMENT === "github-hosted")
) {
  throw new Error("This check runs the real program only on a GitHub-hosted runner.");
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A command that takes `wait` seconds, or words that take `say` milliseconds. */
type Reply = { readonly wait: number } | { readonly say: number };

/** The API, as far as one short conversation needs it: each main request gets the next reply. */
async function standIn(replies: readonly Reply[]) {
  /** Of each main request, the messages it held, each as often as it did. */
  const held: string[][] = [];
  const server = createServer(async (req, res) => {
    let raw = "";
    for await (const piece of req) raw += String(piece);
    if (req.method !== "POST" || !/^\/v1\/messages(?:\?|$)/u.test(req.url ?? "")) {
      return void res.writeHead(404, { "content-type": "application/json" }).end("{}");
    }
    const asked = JSON.parse(raw) as {
      model?: string;
      stream?: boolean;
      tools?: { name?: string }[];
      messages?: unknown;
    };
    let reply: Reply = { say: 0 };
    if (asked.tools?.some(({ name }) => name === "Bash")) {
      reply = replies[held.length] ?? reply;
      const said = JSON.stringify(asked.messages);
      const times = (word: string) => said.split(`${word}: please`).length - 1;
      held.push(["FIRST", "SECOND"].flatMap((word) => Array<string>(times(word)).fill(word)));
    }
    /** The command to run, when it replies with one. */
    const command = "wait" in reply ? `sleep ${reply.wait}` : undefined;
    const runs = command !== undefined;
    const block = runs
      ? {
          type: "tool_use",
          id: `toolu_${held.length}`,
          name: "Bash",
          input: { command },
        }
      : { type: "text", text: "Done." };
    const message = {
      ...{ id: "msg_standin", type: "message", role: "assistant", model: asked.model },
      ...{ stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } },
    };
    const stop = runs ? "tool_use" : "end_turn";
    if (asked.stream !== true) {
      return void res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ ...message, content: [block], stop_reason: stop }));
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    const send = (event: { type: string } & Record<string, unknown>) =>
      void res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
    const delta = (words: object) => send({ type: "content_block_delta", index: 0, delta: words });
    send({ type: "message_start", message: { ...message, content: [], stop_reason: null } });
    send({
      ...{ type: "content_block_start", index: 0 },
      content_block: runs ? { ...block, input: {} } : { ...block, text: "" },
    });
    if ("wait" in reply) {
      delta({
        type: "input_json_delta",
        partial_json: JSON.stringify({ command }),
      });
    } else {
      delta({ type: "text_delta", text: "Well. " });
      await sleep(reply.say);
      delta({ type: "text_delta", text: "Done." });
    }
    send({ type: "content_block_stop", index: 0 });
    send({
      ...{ type: "message_delta", usage: { output_tokens: 1 } },
      delta: { stop_reason: stop, stop_sequence: null },
    });
    send({ type: "message_stop" });
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return { held, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** A turn on "FIRST" whose requests get `replies`, with the program's own end in the test's hands. */
async function running(replies: readonly Reply[]) {
  const api = await standIn(replies);
  const root = realpathSync(tempDir("claude-steer-"));
  const [home, settings, folder, temporary] = ["home", "settings", "folder", "tmp"].map((name) =>
    join(root, name),
  );
  for (const path of [home!, settings!, folder!, temporary!]) mkdirSync(path);
  // Started through this, the program's process is known.
  const [program, pid] = [join(root, "claude"), join(root, "pid")];
  writeFileSync(program, `#!/bin/sh\necho $$ > '${pid}'\nexec '${PROGRAM}' "$@"\n`, {
    mode: 0o755,
  });
  const process_ = () => Number(readFileSync(pid, "utf8"));
  const session = await new ClaudeAdapter({ claudePath: program }).openSession({
    cwd: folder!,
    instructions: "",
    home: settings!,
    env: {
      ...{ HOME: home!, TMPDIR: temporary!, PATH: process.env.PATH ?? "" },
      ...{ ANTHROPIC_BASE_URL: api.address, ANTHROPIC_API_KEY: "stand-in" },
      ...{ CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", DISABLE_AUTOUPDATER: "1" },
      ENABLE_TOOL_SEARCH: "false",
    },
    permissionMode: "full-access",
  });
  onTestFinished(async () => {
    await session.close();
    await vi.waitFor(() => expect(() => process.kill(process_(), 0)).toThrow(), 20_000);
  });
  const heard = new Heard(session);
  await session.startTurn({ turnId: "t-1", text: "FIRST: please go on.", files: [] });
  await vi.waitFor(() => expect(api.held).toHaveLength(1), 60_000);
  await sleep(1_000);
  const at = { fate: "open" as unknown };
  session.steerTurn({ text: "SECOND: please go on." }).then(
    () => (at.fate = "taken"),
    (error: unknown) => (at.fate = error),
  );
  return { api, session, heard, at, kill: () => process.kill(process_(), "SIGKILL") };
}

describe.skipIf(PROGRAM === "")("when Claude Code takes a message sent into a turn", () => {
  const timeout = 120_000;

  it("#6228: between two steps, before the model is asked with it", { timeout }, async () => {
    const e = await running([{ wait: 4 }, { say: 4_000 }]);
    await sleep(1_500);
    expect([e.at.fate, e.api.held]).toEqual(["open", [["FIRST"]]]);
    await vi.waitFor(() => expect(e.api.held).toHaveLength(2), 30_000);
    // The run still goes on with it.
    await vi.waitFor(() => expect(e.at.fate).toBe("taken"), 1_000);
    expect(e.api.held[1]).toEqual(["FIRST", "SECOND"]);
    expect(await e.heard.ended("t-1")).toMatchObject({ outcome: "finished" });
  });

  it("#6228: in one more round, when it comes as the run ends", { timeout }, async () => {
    const e = await running([{ say: 3_000 }, { say: 500 }]);
    expect(await e.heard.ended("t-1")).toMatchObject({ outcome: "finished" });
    expect([e.at.fate, e.api.held]).toEqual(["taken", [["FIRST"], ["FIRST", "SECOND"]]]);
  });

  it("#6228: not at all, when it ends first", { timeout }, async () => {
    const e = await running([{ wait: 6 }]);
    await sleep(1_000);
    e.kill();
    expect(await e.heard.ended("t-1")).toMatchObject({ outcome: "failed" });
    await vi.waitFor(() => expect(e.at.fate).toBeInstanceOf(Error), 5_000);
    expect(e.at.fate).not.toBeInstanceOf(UnansweredError);
    expect(e.api.held).toEqual([["FIRST"]]);
  });

  it("#6228: and says so before it ends", { timeout }, async () => {
    const e = await running([{ wait: 2 }, { say: 20_000 }]);
    await vi.waitFor(() => expect(e.api.held).toHaveLength(2), 30_000);
    e.kill();
    expect(await e.heard.ended("t-1")).toMatchObject({ outcome: "failed" });
    await vi.waitFor(() => expect(e.at.fate).toBe("taken"), 5_000);
  });

  it(
    "#6228: not when a Stop comes first: sent again it runs once, and a second Stop ends that",
    { timeout },
    async () => {
      const e = await running([{ wait: 8 }, { wait: 8 }, { say: 300 }]);
      await sleep(500);
      await e.session.interruptTurn();
      expect(await e.heard.ended("t-1")).toMatchObject({ outcome: "stopped" });
      await vi.waitFor(() => expect(e.at.fate).toBeInstanceOf(Error), 5_000);
      expect(e.at.fate).not.toBeInstanceOf(UnansweredError);
      // Nothing of it runs by itself in the program.
      await sleep(2_000);
      expect(e.api.held).toEqual([["FIRST"]]);
      await e.session.startTurn({ turnId: "t-2", text: "SECOND: please go on.", files: [] });
      await vi.waitFor(() => expect(e.api.held).toHaveLength(2), 30_000);
      expect(e.api.held[1]).toEqual(["FIRST", "SECOND"]);
      await sleep(500);
      await e.session.interruptTurn();
      expect(await e.heard.ended("t-2")).toMatchObject({ outcome: "stopped" });
      await e.session.startTurn({ turnId: "t-3", text: "And now?", files: [] });
      expect(await e.heard.ended("t-3")).toMatchObject({ outcome: "finished" });
      expect(e.api.held.slice(2)).toEqual([["FIRST", "SECOND"]]);
    },
  );

  it(
    "#6228: in the very moment of a Stop, and it is in the conversation then",
    { timeout },
    async () => {
      const e = await running([{ wait: 2 }, { say: 8_000 }, { say: 300 }]);
      await vi.waitFor(() => expect(e.at.fate).toBe("taken"), { timeout: 30_000, interval: 5 });
      await e.session.interruptTurn();
      expect(await e.heard.ended("t-1")).toMatchObject({ outcome: "stopped" });
      await e.session.startTurn({ turnId: "t-2", text: "And now?", files: [] });
      await e.heard.ended("t-2");
      expect(e.api.held.at(-1)).toEqual(["FIRST", "SECOND"]);
    },
  );
});

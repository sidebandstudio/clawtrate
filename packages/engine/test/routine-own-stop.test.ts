// A routine's bot that works without asking, and a delete Claude Code itself stops at (#6589): a
// whole engine and the adapter for Claude Code, over a stand-in of the program. The stand-in asks
// the callback as the SDK's types say the program does. No program, model or account.
import { randomUUID } from "node:crypto";
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ClaudeAdapter, type ClaudeAdapterOptions } from "@clawtrate/agents";
import { expect, it, onTestFinished, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { startEngine } from "../src/index.ts";
import { manualClock, owner, SECRET, type Frame } from "./socket.ts";

type Run = NonNullable<ClaudeAdapterOptions["run"]>;

const HOUR = 3_600_000;
const STOPPED = "Dangerous rm operation on critical path: the home folder";
const NOT_DELETED = "I didn't delete the home folder.";

/** Each message has it delete `build/old`, then what it stops at, then say what it didn't. */
function claudeCode() {
  const folder = tempDir("claude-");
  const claudePath = join(folder, "claude");
  writeFileSync(claudePath, "#!/bin/sh\nexit 1\n");
  chmodSync(claudePath, 0o755);
  const answers: unknown[] = [];
  const run: Run = ({ options, prompt }) => {
    const frames: object[] = [];
    let over = false;
    let wake = () => {};
    const say = (frame: object) => {
      frames.push({ uuid: randomUUID(), session_id: "s1", ...frame });
      wake();
    };
    const use = async (command: string, decisionReason?: string) => {
      const answer = await options.canUseTool!(
        "Bash",
        { command },
        {
          signal: new AbortController().signal,
          toolUseID: `toolu_${randomUUID()}`,
          requestId: randomUUID(),
          ...(decisionReason && { decisionReason }),
        },
      );
      answers.push(answer);
      return answer?.behavior === "deny" ? answer.message : undefined;
    };
    void (async () => {
      for await (const { uuid } of prompt) {
        say({ type: "command_lifecycle", state: "started", command_uuid: uuid });
        await use("rm -r build/old");
        const refused = await use("a delete", STOPPED);
        const text = refused?.includes("tell the person") ? NOT_DELETED : "Done.";
        const message = { id: "m1", model: "m", content: [{ type: "text", text }] };
        say({ type: "assistant", message, parent_tool_use_id: null });
        say({
          ...{ type: "result", subtype: "success", is_error: false, result: text },
          ...{ duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0 },
          ...{ usage: {}, modelUsage: {}, permission_denials: [], user_message_uuids: [uuid] },
        });
      }
    })();
    async function* out() {
      for (;;) {
        while (frames.length > 0) yield frames.shift()!;
        if (over) return;
        await new Promise<void>((resolve) => (wake = resolve));
      }
    }
    return {
      [Symbol.asyncIterator]: out,
      interrupt: async () => undefined,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      close: () => {
        over = true;
        wake();
      },
    } as unknown as ReturnType<Run>;
  };
  const adapter = new ClaudeAdapter({
    run,
    claudePath,
    managedToolServersPath: join(folder, "none.json"),
    startProgram: () => ({
      ended: Promise.resolve({ code: 0, stdout: "2.1.337 (Claude Code)\n" }),
      stop() {},
    }),
  });
  return { adapter, answers };
}

it("#6589: a routine's run ends with what its bot didn't delete, and waits for nobody", async () => {
  const { adapter, answers } = claudeCode();
  const clock = manualClock();
  clock.jump(Date.UTC(2026, 11, 21, 9, 0));
  const engine = await startEngine({
    home: join(tempDir("own-stop-"), "home"),
    ownerSecret: SECRET,
    agents: new Map([["claude", adapter]]),
    env: {},
    clock,
  });
  onTestFinished(() => engine.close());
  const peer = await owner(engine.port);
  const until = async (match: (frame: Frame) => boolean): Promise<Frame> => {
    for (;;) {
      const frame = await peer.next();
      if (match(frame)) return frame;
    }
  };
  const send = async (t: "command" | "read", kind: string, payload: Frame) => {
    const id = randomUUID();
    peer.send({ t, id, kind, payload });
    const result = await until((frame) => frame.id === id);
    expect(result).toMatchObject({ ok: true });
    return result;
  };
  const bot = { name: "Ada", job: "Plans.", agent: "claude", permissions: "full" };
  const [botId] = (await send("command", "bot.create", bot)).made as string[];
  peer.send({ t: "follow", stream: "shell" });
  await until(
    (frame) =>
      frame.t === "shell" &&
      (frame.bots as Frame[]).some((each) => each.id === botId && each.status === "ready"),
  );
  peer.send({ t: "unfollow", stream: "shell" });
  const [checkInId] = (
    await send("command", "checkin.create", {
      ...{ botId, name: "Tidy", text: "Tidy the folder.", target: "new-task" },
      schedule: { kind: "every", ms: HOUR, anchor: clock.now() + HOUR },
    })
  ).made as string[];
  clock.advance(HOUR);
  await vi.waitFor(
    async () => {
      const { value } = await send("read", "checkin.runs", { checkInId });
      const [run] = (value as { runs: Frame[] }).runs;
      expect(run).toMatchObject({ status: "sent", turn: { state: "done" } });
      const { taskId } = run!;
      peer.send({ t: "follow", stream: "task", taskId });
      const chat = await until((frame) => frame.t === "task.snapshot");
      peer.send({ t: "unfollow", stream: "task", taskId });
      const said = (chat.messages as Frame[]).filter((each) => each.role === "bot");
      expect(said.map((each) => each.text)).toEqual([NOT_DELETED]);
      expect(chat.requests).toEqual([]);
    },
    { timeout: 5000 },
  );
  expect(answers).toMatchObject([
    { behavior: "allow", updatedInput: { command: "rm -r build/old" } },
    { behavior: "deny", message: expect.stringContaining(STOPPED) },
  ]);
});

// When a message sent into a running turn counts as taken (#6228). Claude Code says at once that it
// has one queued and, just before it asks its model with it, that it started it. One it never
// started is surely not in its conversation. The program is a stand-in that says what a test names,
// in the order the real one was seen to say it.
import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import {
  ClaudeAdapter,
  UnansweredError,
  type AgentEvent,
  type ClaudeAdapterOptions,
} from "../../src/index.ts";

type RunQuery = NonNullable<ClaudeAdapterOptions["run"]>;

const settled = async () => {
  for (let i = 0; i < 10; i += 1) await new Promise((done) => setImmediate(done));
};

/**
 * A turn that goes on; `quiet`: a program that never says which message it took; `mute`: that says
 * nothing at all.
 */
async function running(quiet = false, mute = false, left = (): string[] => []) {
  const frames: Record<string, unknown>[] = [];
  const got: string[] = [];
  let over = false;
  let wake = () => {};
  const says = (frame: Record<string, unknown>) => {
    frames.push({ session_id: "conversation-1", uuid: randomUUID(), ...frame });
    wake();
  };
  const ends = () => {
    over = true;
    wake();
  };
  const run: RunQuery = ({ prompt }) => {
    void (async () => {
      for await (const { uuid } of prompt) {
        got.push(uuid!);
        if (!quiet) lifecycle("queued", uuid!);
      }
    })();
    async function* out() {
      for (;;) {
        if (frames.length > 0) yield frames.shift()!;
        else if (over) return;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    }
    return {
      [Symbol.asyncIterator]: out,
      interrupt: async () => ({ still_queued: left() }),
      cancelAsyncMessage: async () => false,
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedModels: async () => [],
      close: ends,
    } as unknown as ReturnType<RunQuery>;
  };
  const lifecycle = (state: string, uuid: string) =>
    says({ type: "command_lifecycle", state, command_uuid: uuid });
  const result = (uuids: string[], more: Record<string, unknown> = {}) =>
    says({
      type: "result",
      subtype: "success",
      is_error: false,
      num_turns: 1,
      result: "Done.",
      usage: {},
      ...(uuids.length > 0 && { user_message_uuid: uuids.at(-1), user_message_uuids: uuids }),
      ...more,
    });
  const session = await new ClaudeAdapter({
    run,
    claudePath: process.execPath,
    startProgram: () => ({
      ended: Promise.resolve({ code: 0, stdout: "2.1.358 (Claude Code)", stderr: "" }),
      stop() {},
    }),
  }).openSession({ cwd: "/tmp/claude-steer-test", instructions: "", env: { PATH: "" } });
  onTestFinished(() => session.close());
  const events: AgentEvent[] = [];
  session.subscribe((event) => events.push(event));
  await session.startTurn({ turnId: "turn-1", text: "First", files: [] });
  await expect.poll(() => got.length).toBe(1);
  if (!quiet) lifecycle("started", got[0]!);
  if (!mute) says({ type: "system", subtype: "init", tools: [], mcp_servers: [] });
  await settled();
  /** Sends `text` into the turn; how it went, once that is known, and whether it was written. */
  const steer = async (text: string) => {
    const at = { fate: "open" as unknown, written: false };
    const before = got.length;
    session.steerTurn({ text, written: () => (at.written = true) }).then(
      () => (at.fate = "taken"),
      (error: unknown) => (at.fate = error),
    );
    await settled();
    expect(got.length).toBe(before + 1);
    return { at, uuid: got.at(-1)! };
  };
  const ended = () =>
    events.flatMap((event) => (event.type === "turn_ended" ? [event.outcome] : []));
  return { session, got, says, ends, lifecycle, result, steer, ended };
}

/** It was surely not taken: a plain error. */
const surelyNot = (fate: unknown) => {
  expect(fate).toBeInstanceOf(Error);
  expect(fate).not.toBeInstanceOf(UnansweredError);
};

it("#6228: a message sent into a turn is open until Claude Code starts it", async () => {
  const e = await running();
  const { at, uuid } = await e.steer("Second");
  expect(at).toEqual({ fate: "open", written: true });
  e.lifecycle("started", uuid);
  await settled();
  expect(at.fate).toBe("taken");
  e.result(e.got);
  await settled();
  expect(e.ended()).toEqual(["finished"]);
});

it("#7816: says a message was taken as Claude Code starts it, before what it says next", async () => {
  const e = await running();
  const order: string[] = [];
  e.session.subscribe((event) => {
    if (event.type === "message" && !event.streaming) order.push(event.text);
  });
  const says = (text: string) =>
    e.says({
      type: "assistant",
      parent_tool_use_id: null,
      message: { id: `msg_${text}`, role: "assistant", content: [{ type: "text", text }] },
    });
  void e.session.steerTurn({ text: "Second", taken: () => order.push("taken") });
  await settled();
  says("Before");
  e.lifecycle("started", e.got.at(-1)!);
  says("After");
  await settled();
  expect(order).toEqual(["Before", "taken", "After"]);
  e.result(e.got);
  await settled();
});

it("#6228: a message that comes as the turn ends is taken in one more round of it", async () => {
  const e = await running();
  const { at, uuid } = await e.steer("Second");
  e.result([e.got[0]!]);
  await settled();
  // Its own round comes next: the turn goes on for it.
  expect([at.fate, e.ended()]).toEqual(["open", []]);
  e.lifecycle("started", uuid);
  e.result([uuid]);
  await settled();
  expect([at.fate, e.ended()]).toEqual(["taken", ["finished"]]);
});

it("#6228: one that Claude Code never started before it ended was surely not taken", async () => {
  const e = await running();
  const second = await e.steer("Second");
  const third = await e.steer("Third");
  e.lifecycle("started", second.uuid);
  e.ends();
  await settled();
  expect(e.ended()).toEqual(["failed"]);
  expect(second.at.fate).toBe("taken");
  surelyNot(third.at.fate);
});

it("#6228: one it said it started in the last thing it said was taken", async () => {
  const e = await running();
  const { at, uuid } = await e.steer("Second");
  e.lifecycle("started", uuid);
  e.ends();
  await settled();
  expect(at.fate).toBe("taken");
});

it("#6228: one still queued at a Stop was surely not taken, and none goes in after the Stop", async () => {
  const e = await running();
  const { at } = await e.steer("Second");
  const stopped = e.session.interruptTurn();
  await expect(e.session.steerTurn({ text: "Third" })).rejects.toThrow("being stopped");
  e.result([e.got[0]!], { subtype: "error_during_execution", is_error: true, errors: [] });
  await stopped;
  await settled();
  expect(e.ended()).toEqual(["stopped"]);
  surelyNot(at.fate);
  expect(e.got).toHaveLength(2);
});

it("#6228: one started in the moment of the Stop was taken", async () => {
  const e = await running();
  const { at, uuid } = await e.steer("Second");
  const stopped = e.session.interruptTurn();
  e.lifecycle("started", uuid);
  e.result(e.got, { subtype: "error_during_execution", is_error: true, errors: [] });
  await stopped;
  await settled();
  expect([at.fate, e.ended()]).toEqual(["taken", ["stopped"]]);
});

it("#6228: nobody can tell of one that a Stop left queued and that can't be taken back", async () => {
  const e = await running(false, false, () => e.got.slice(1));
  const { at } = await e.steer("Second");
  const stopped = e.session.interruptTurn();
  await settled();
  e.result([e.got[0]!], { subtype: "error_during_execution", is_error: true, errors: [] });
  await stopped;
  await settled();
  expect(at.fate).toBeInstanceOf(UnansweredError);
});

it("#6228: nobody can tell of one that was queued as the session was closed", async () => {
  const e = await running();
  const { at } = await e.steer("Second");
  await e.session.close();
  await settled();
  expect(at.fate).toBeInstanceOf(UnansweredError);
});

it("#6228: of a program that never says what it takes, nobody can tell once it ended", async () => {
  const e = await running(true);
  const { at } = await e.steer("Second");
  e.ends();
  await settled();
  expect(at.fate).toBeInstanceOf(UnansweredError);
});

it("#6228: a program that ended without a word took nothing", async () => {
  const e = await running(true, true);
  const { at } = await e.steer("Second");
  e.ends();
  await expect.poll(() => at.fate).not.toBe("open");
  surelyNot(at.fate);
});

it("#6228: a program that never says what it takes took it when its turn finishes", async () => {
  const e = await running(true);
  const { at } = await e.steer("Second");
  e.result([]);
  await settled();
  expect([at.fate, e.ended()]).toEqual(["taken", ["finished"]]);
});

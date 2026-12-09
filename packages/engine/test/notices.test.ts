// What the agent's program says of itself, as lines in the task: a warning, at most one a turn and
// the rest counted, and a tool server that did not start, once a session.
import { randomUUID } from "node:crypto";
import { ScriptedAgent, type ScriptStep } from "@clawtrate/agents";
import { describe, expect, it, onTestFinished } from "vitest";
import { createTurnRunner, Live, type BotSetup, type StoredEvent } from "../src/index.ts";
import { LINE_TOOL_SERVER_CHARS, LINE_WARNING_CHARS } from "../src/wire/frames.ts";
import { createTask, recordPath, taskIdOf, testRecord } from "./helpers.ts";
import { manualClock } from "./socket.ts";

const BOT: BotSetup = { folder: "/bots/ada", agent: "codex", instructions: "Be brief." };

function engine(agent: ScriptedAgent) {
  const record = testRecord(recordPath(), { newId: randomUUID });
  const clock = manualClock();
  clock.advance(10_000);
  const runner = createTurnRunner({
    record,
    agents: new Map([["codex", agent]]),
    resolveBot: async () => BOT,
    live: new Live(),
    clock,
  });
  record.startWorker({ handlers: runner.handlers, now: clock.now });
  onTestFinished(() => runner.close());
  let commands = 0;
  const taskId = taskIdOf(createTask(record));
  const turn = async () => {
    const ended = new Promise<StoredEvent>((resolve) => {
      const stop = record.subscribe((event) => {
        if (event.kind !== "turn.ended") return;
        stop();
        resolve(event);
      });
    });
    record.commit({
      id: `person-${++commands}`,
      kind: "message.send",
      payload: { taskId, text: "Hello" },
      at: 5000,
    });
    return ended;
  };
  /** The system lines of the task, with their sentence. */
  const lines = () =>
    record
      .snapshot(taskId)
      .messages.filter((message) => message.role === "system" && message.line !== null)
      .map((message) => ({ text: message.text, line: message.line }));
  return { turn, lines };
}

const warning = (text: string): ScriptStep => ({
  type: "notice",
  notice: { kind: "warning", text },
});
const failed = (name: string): ScriptStep => ({
  type: "notice",
  notice: { kind: "tool_server_failed", name },
});
const say: ScriptStep = { type: "say", pieces: ["Hi."] };

describe("what the agent's program says of itself", () => {
  it("is one warning line a turn, its words with no path, and a count of the rest", async () => {
    const said =
      "Under-development features enabled. To suppress this warning, set it in " +
      "/srv/person/settings/config.toml.";
    const e = engine(
      new ScriptedAgent({
        turns: [
          [warning(said), warning("Second."), say, warning("Third.")],
          [warning("Next turn's."), say],
          [warning("   "), say],
        ],
      }),
    );
    await e.turn();
    const text = "Under-development features enabled. To suppress this warning, set it in [a path]";
    expect(e.lines()).toEqual([
      { text: `The agent's program warned: ${text}`, line: { kind: "agent-warning", text } },
      {
        text: "2 more warnings came from the agent's program.",
        line: { kind: "agent-warnings", count: 2 },
      },
    ]);
    expect(JSON.stringify(e.lines())).not.toContain("/srv/person");
    await e.turn();
    expect(e.lines().slice(2)).toEqual([
      {
        text: "The agent's program warned: Next turn's.",
        line: { kind: "agent-warning", text: "Next turn's." },
      },
    ]);
    // Words with nothing in them make no line.
    await e.turn();
    expect(e.lines()).toHaveLength(3);
  });

  it("counts a warning past the turn's line without making a line of it, however large", async () => {
    const huge = `${"/srv/person/a b\n".repeat(200_000)}end`;
    const e = engine(new ScriptedAgent({ turns: [[warning("First."), warning(huge), say]] }));
    await e.turn();
    expect(e.lines()).toEqual([
      {
        text: "The agent's program warned: First.",
        line: { kind: "agent-warning", text: "First." },
      },
      {
        text: "1 more warning came from the agent's program.",
        line: { kind: "agent-warnings", count: 1 },
      },
    ]);
  });

  it("is a warning bounded to one line of its own length", async () => {
    const e = engine(new ScriptedAgent({ turns: [[warning(`a\nb ${"x".repeat(2_000)}`), say]] }));
    await e.turn();
    const [line] = e.lines();
    expect(line?.line).toMatchObject({ kind: "agent-warning" });
    const text = (line?.line as { text: string }).text;
    expect(text.startsWith("a b xxx")).toBe(true);
    expect([...text].length).toBeLessThanOrEqual(LINE_WARNING_CHARS);
  });

  it("says a tool server that did not start once a session, its name cleaned", async () => {
    const long = `docs ${"y".repeat(500)}`;
    const e = engine(
      new ScriptedAgent({
        turns: [
          [failed("clawtrate"), failed("clawtrate"), failed("/srv/person/servers/docs"), say],
          [failed("clawtrate"), failed(long), say],
        ],
      }),
    );
    await e.turn();
    expect(e.lines()).toEqual([
      {
        text: "The tool server clawtrate did not start.",
        line: { kind: "tool-server-failed", name: "clawtrate" },
      },
      {
        text: "The tool server [a path] did not start.",
        line: { kind: "tool-server-failed", name: "[a path]" },
      },
    ]);
    // The same session: the one said is not said again.
    await e.turn();
    const rest = e.lines().slice(2);
    expect(rest).toHaveLength(1);
    const name = (rest[0]?.line as { name: string }).name;
    expect(name.startsWith("docs yyy")).toBe(true);
    expect([...name].length).toBeLessThanOrEqual(LINE_TOOL_SERVER_CHARS);
  });
});

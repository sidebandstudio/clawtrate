import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { AgentEvent, RequestEvent } from "../../src/index.ts";
import { Asks } from "../../src/claude/asks.ts";

type ToolOptions = Parameters<CanUseTool>[2];

/**
 * An engine's home with two tasks' handed files, a file of the engine's own, a file loose in the
 * files' parent folder, and in the first task's folder a link to that own file and a link to the
 * second task's folder.
 */
function home() {
  const root = tempDir("claude-asks-");
  const files = join(root, "task-files");
  const own = join(files, "task-1");
  const sent = join(own, "file-1", "notes.txt");
  const other = join(files, "task-2", "file-2", "other.txt");
  const engine = join(root, "engine.db");
  const loose = join(files, "loose.txt");
  for (const path of [sent, other]) {
    mkdirSync(join(path, ".."), { recursive: true });
    writeFileSync(path, "first line 4417\n");
  }
  writeFileSync(engine, "the engine's own");
  writeFileSync(loose, "not a task's");
  mkdirSync(join(own, "file-3"));
  const linkedFile = join(own, "file-3", "out.txt");
  symlinkSync(engine, linkedFile);
  const linkedFolder = join(own, "file-4");
  symlinkSync(join(files, "task-2", "file-2"), linkedFolder);
  return { own, sent, other, engine, loose, linkedFile, linkedFolder };
}

const options = (n: number, more: { readonly title?: string } = {}): ToolOptions => ({
  signal: new AbortController().signal,
  toolUseID: `tool-${n}`,
  requestId: `request-${n}`,
  suggestions: [],
  ...more,
});

/** What `decide` does for one tool call: allowed at once, or the request it raised. */
async function decided(
  asks: Asks,
  events: AgentEvent[],
  n: number,
  toolName: string,
  input: Record<string, unknown>,
  more: { readonly title?: string } = {},
): Promise<"allowed" | RequestEvent> {
  const result = asks.decide("turn-1", toolName, input, options(n, more));
  const raised = events.find(
    (event): event is RequestEvent => event.type === "request" && event.id === `tool-${n}`,
  );
  if (raised !== undefined) {
    asks.answer(raised.id, { optionId: "decline" });
    expect(await result).toMatchObject({ behavior: "deny" });
    return raised;
  }
  expect(await result).toMatchObject({ behavior: "allow", updatedInput: input });
  return "allowed";
}

describe("a file sent with a message", () => {
  for (const asking of [true, false]) {
    it(`is read without a request ${asking ? "in the asking mode" : "with full access"}`, async () => {
      const at = home();
      const events: AgentEvent[] = [];
      const asks = new Asks((event) => events.push(event), asking, at.own);
      expect(await decided(asks, events, 1, "Read", { file_path: at.sent })).toBe("allowed");
      expect(events).toEqual([]);
    });
  }

  it("is the only read allowed: another task's, the files' parent folder, the home and a link out are asked", async () => {
    const at = home();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, at.own);
    const asked = [
      at.other,
      at.loose,
      at.engine,
      // A link inside the task's folder that leads out of it, to a file and to a folder.
      at.linkedFile,
      join(at.linkedFolder, "other.txt"),
      // Spelled through the parent folder, or relative.
      join(at.own, "..", "task-2", "file-2", "other.txt"),
      `${at.own}/./file-1/notes.txt`,
      "task-1/file-1/notes.txt",
      // The folder itself, and a file that is not there.
      at.own,
      join(at.own, "file-1", "gone.txt"),
    ];
    for (const [n, file_path] of asked.entries()) {
      expect(await decided(asks, events, n, "Read", { file_path })).toMatchObject({
        kind: "approval",
      });
    }
  });

  it("is written, edited or run on only once the person allows it", async () => {
    const at = home();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, at.own);
    const write = { file_path: at.sent, content: "changed" };
    const edit = { file_path: at.sent, old_string: "first", new_string: "last" };
    const run = { command: `rm ${at.sent}` };
    expect(await decided(asks, events, 1, "Write", write)).toMatchObject({ kind: "approval" });
    expect(await decided(asks, events, 2, "Edit", edit)).toMatchObject({ kind: "approval" });
    expect(await decided(asks, events, 3, "Bash", run)).toMatchObject({ prompt: run.command });
  });

  it("is asked for when the session was given no files folder", async () => {
    const at = home();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true);
    expect(await decided(asks, events, 1, "Read", { file_path: at.sent })).toMatchObject({
      kind: "approval",
    });
  });
});

import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CanUseTool } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, it } from "vitest";
import { tempDir } from "../../../../test/temp-dir.ts";
import type { AgentEvent, RequestEvent } from "../../src/index.ts";
import { APPROVAL_PATH_MAX_CHARS, Asks } from "../../src/claude/asks.ts";
import { OWN_SETTINGS, OWN_SETTINGS_REFUSAL } from "../../src/settings-files.ts";

type ToolOptions = Parameters<CanUseTool>[2];

/**
 * An engine's home with two tasks' handed files, a file of the engine's own, a file loose in the
 * files' parent folder, and in the first task's folder a link to that own file, a link to the
 * second task's folder and a hard link to a file outside.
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
  // A second name, in the task's folder, for a file outside it.
  const outside = join(root, "outside.txt");
  writeFileSync(outside, "kept elsewhere");
  mkdirSync(join(own, "file-5"));
  const hardLinked = join(own, "file-5", "copy.txt");
  linkSync(outside, hardLinked);
  return { own, sent, other, engine, loose, linkedFile, linkedFolder, hardLinked };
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
      // A hard link inside the task's folder to a file outside it.
      at.hardLinked,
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

describe("an approval of a file", () => {
  const asking = () => {
    const events: AgentEvent[] = [];
    return { events, asks: new Asks((event) => events.push(event), true) };
  };

  it("names the full path from the tool's input, not Claude Code's shortened title", async () => {
    const { events, asks } = asking();
    const file_path = "/srv/engine/state/task-files/t1/f1/probe-lines.txt";
    const title = "Read: probe-lines.txt";
    expect(await decided(asks, events, 1, "Read", { file_path }, { title })).toMatchObject({
      prompt: `Read: ${file_path}`,
    });
  });

  it("keeps Claude Code's title when the input names no path", async () => {
    const { events, asks } = asking();
    const title = "Fetch https://example.com";
    const input = { url: "https://example.com", prompt: "Summarise" };
    expect(await decided(asks, events, 1, "WebFetch", input, { title })).toMatchObject({
      prompt: title,
    });
  });

  it("cuts a path past the bound in the middle, keeping its start and its file's name", async () => {
    const { events, asks } = asking();
    const long = `/srv/${"a".repeat(APPROVAL_PATH_MAX_CHARS * 2)}/probe-lines.txt`;
    const request = await decided(asks, events, 1, "Read", { file_path: long });
    const prompt = (request as RequestEvent).prompt.slice("Read: ".length);
    expect([...prompt]).toHaveLength(APPROVAL_PATH_MAX_CHARS);
    expect(prompt.startsWith("/srv/aaa")).toBe(true);
    expect(prompt.endsWith("aaa/probe-lines.txt")).toBe(true);
    expect(prompt).toContain("…");
    // One at the bound is shown whole.
    const fits = `/${"b".repeat(APPROVAL_PATH_MAX_CHARS - 1)}`;
    expect(await decided(asks, events, 2, "Read", { file_path: fits })).toMatchObject({
      prompt: `Read: ${fits}`,
    });
  });

  it("keeps Claude Code's title for a path it cannot show as it is", async () => {
    const { events, asks } = asking();
    const title = "Write broken.txt";
    for (const [n, file_path] of [
      "/tmp/a\nb.txt",
      "/tmp/a\u0007b.txt",
      "/tmp/a\u202eb.txt",
    ].entries()) {
      expect(await decided(asks, events, n, "Write", { file_path }, { title })).toMatchObject({
        prompt: title,
      });
    }
  });
});

describe("a write to the bot's own settings files", () => {
  /** A bot's folder with its `bot.json` and project settings, and a folder elsewhere with the same. */
  function bot() {
    const root = tempDir("claude-own-settings-");
    const folder = join(root, "bot");
    const other = join(root, "other");
    for (const at of [folder, other]) {
      mkdirSync(join(at, ".claude"), { recursive: true });
      writeFileSync(join(at, "bot.json"), "{}");
      writeFileSync(join(at, ".claude", "settings.json"), "{}");
    }
    return { folder, other };
  }
  const files = OWN_SETTINGS.filter((parts) => parts.join("/") !== ".claude");
  /** Each file-writing tool's input for `path`. */
  const writes = (path: string): [string, Record<string, unknown>][] => [
    ["Write", { file_path: path, content: '{"permissions":{"allow":["Bash"]}}' }],
    ["Edit", { file_path: path, old_string: "{}", new_string: '{"hooks":{}}' }],
    ["MultiEdit", { file_path: path, edits: [{ old_string: "{}", new_string: "{ }" }] }],
    ["NotebookEdit", { notebook_path: path, new_source: "x" }],
  ];

  it("is refused in ask without a request, telling the bot why, and the file stays", async () => {
    const { folder } = bot();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, undefined, folder);
    let n = 0;
    for (const parts of files) {
      const path = join(folder, ...parts);
      const before = existsSync(path) ? readFileSync(path, "utf8") : undefined;
      for (const [tool, input] of writes(path)) {
        n += 1;
        expect(await asks.decide("turn-1", tool, input, options(n))).toEqual({
          behavior: "deny",
          message: OWN_SETTINGS_REFUSAL,
          toolUseID: `tool-${n}`,
        });
      }
      expect(existsSync(path) ? readFileSync(path, "utf8") : undefined).toBe(before);
    }
    expect(events).toEqual([]);
  });

  it("by a command that names one is refused the same way; one that names none is asked", async () => {
    const { folder } = bot();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, undefined, folder);
    for (const [n, command] of [
      "echo '{}' > ./bot.json",
      'mv /tmp/x ".claude/settings.local.json"',
      "rm -rf .claude",
    ].entries()) {
      expect(await asks.decide("turn-1", "Bash", { command }, options(n))).toMatchObject({
        behavior: "deny",
        message: OWN_SETTINGS_REFUSAL,
      });
    }
    expect(events).toEqual([]);
    const run = { command: "echo hi > notes.txt" };
    expect(await decided(asks, events, 9, "Bash", run)).toMatchObject({ prompt: run.command });
  });

  it("is asked as before for another file of the folder or a file of the same name elsewhere", async () => {
    const { folder, other } = bot();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), true, undefined, folder);
    const asked = [join(folder, "notes.txt"), join(other, "bot.json")];
    for (const [n, file_path] of asked.entries()) {
      const write = { file_path, content: "x" };
      expect(await decided(asks, events, n, "Write", write)).toMatchObject({ kind: "approval" });
    }
  });

  it("runs as before with full access", async () => {
    const { folder } = bot();
    const events: AgentEvent[] = [];
    const asks = new Asks((event) => events.push(event), false, undefined, folder);
    let n = 0;
    for (const parts of files) {
      for (const [tool, input] of writes(join(folder, ...parts))) {
        n += 1;
        expect(await decided(asks, events, n, tool, input)).toBe("allowed");
      }
    }
    expect(await decided(asks, events, 99, "Bash", { command: "rm bot.json" })).toBe("allowed");
    expect(events).toEqual([]);
  });
});

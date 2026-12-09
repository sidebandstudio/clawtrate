import { afterAll, describe, expect, it, vi } from "vitest";
import {
  COMMAND_NAME_MAX_CHARS,
  COMMAND_TEXT_MAX_CHARS,
  COMMANDS_MAX,
  type AgentEvent,
  type Recording,
  type RecordingEntry,
} from "../../src/index.ts";
import { loadRecording } from "../recordings.ts";
import { claude, open, play, prompts } from "./harness.ts";

// No test may start Claude Code: the SDK's own `query` throws if anything reaches it.
vi.mock("@anthropic-ai/claude-agent-sdk", () => ({
  query: () => {
    throw new Error("a test reached the Agent SDK's real query");
  },
}));

afterAll(() => claude.remove());

type Frame = Record<string, unknown>;
type Row = { name: unknown; description?: unknown; argumentHint?: unknown };

/**
 * The recorded command turn, its frames filled in by hand (the recorded ones list nothing): the
 * start request's answer gives `start`, its change frame (which comes before its first frame) and
 * any `later` change after the first frame give theirs, and its first frame lists `names`, of
 * which `skills` are skills and `terminal` only work in Claude Code's own terminal. The turn's
 * prompt is `text`.
 */
function offering(given: {
  start?: Row[];
  changed?: Row[];
  later?: Row[];
  names: unknown[];
  skills?: unknown[];
  terminal?: unknown[];
  text?: string;
}): Recording {
  const recording = loadRecording("command_output_streaming/claude_transcript.ndjson");
  const entries = recording.entries.flatMap((entry): RecordingEntry[] => {
    const frame = (entry as { frame?: Frame }).frame ?? {};
    if (entry.type === "expect_outbound" && frame.type === "query.open" && given.start) {
      const answer = { type: "initialize.result", commands: given.start };
      return [entry, { type: "emit_inbound", label: "initialize.result", frame: answer }];
    }
    if (entry.type === "expect_outbound" && frame.type === "prompt.offer" && given.text) {
      const message = { ...(frame.message as Frame) };
      message.message = { role: "user", content: given.text };
      return [{ ...entry, frame: { ...frame, message } }];
    }
    if (frame.subtype === "commands_changed") {
      if (!given.changed) return [];
      return [{ ...entry, frame: { ...frame, commands: given.changed } } as RecordingEntry];
    }
    if (frame.subtype === "init") {
      const init = {
        ...frame,
        slash_commands: given.names,
        skills: given.skills ?? [],
        ...(given.terminal ? { terminal_slash_commands: given.terminal } : {}),
      };
      const shown = { ...entry, frame: init } as RecordingEntry;
      if (!given.later) return [shown];
      const change = { ...frame, subtype: "commands_changed", commands: given.later };
      return [shown, { type: "emit_inbound", label: "system", frame: change }];
    }
    return [entry];
  });
  return { ...recording, entries } as Recording;
}

const commandsOf = (events: AgentEvent[]) =>
  events.flatMap((event) => (event.type === "commands" ? [event.commands] : []));

async function played(recording: Recording, text = prompts(recording)[0]!) {
  const run = play(recording);
  const watched = await open(run);
  await watched.session.startTurn({ turnId: "t1", text, files: [] });
  await watched.closed();
  // Throws when the adapter sent a frame the recording does not have.
  run.player.finish();
  return watched.events;
}

const review = { name: "review", description: "Review the changes", argumentHint: "<branch>" };
const pdf = { name: "pdf", description: "Fill in a PDF form", argumentHint: "" };
const exit = { name: "exit", description: "Leave Claude Code", argumentHint: "" };

describe("what Claude Code offers by name", () => {
  it("reports the start's rows once its first frame says which are skills, then each change", async () => {
    const recording = offering({
      start: [review, pdf, exit],
      names: ["review", "pdf", "exit"],
      skills: ["pdf"],
      terminal: ["exit"],
      later: [review, { name: "deploy", description: "Ship it", argumentHint: "[env]" }],
    });
    expect(commandsOf(await played(recording))).toEqual([
      [
        { name: "review", kind: "command", description: "Review the changes", hint: "<branch>" },
        { name: "pdf", kind: "skill", description: "Fill in a PDF form" },
      ],
      [
        { name: "review", kind: "command", description: "Review the changes", hint: "<branch>" },
        { name: "deploy", kind: "command", description: "Ship it", hint: "[env]" },
      ],
    ]);
  });

  it("takes a change over the start's answer, and the first frame's names when it has no rows", async () => {
    const changed = offering({ start: [review], changed: [pdf], names: ["review"] });
    expect(commandsOf(await played(changed))).toEqual([
      [{ name: "pdf", kind: "command", description: "Fill in a PDF form" }],
    ]);
    const bare = offering({ names: ["review", "pdf"], skills: ["pdf"] });
    expect(commandsOf(await played(bare))).toEqual([
      [
        { name: "review", kind: "command" },
        { name: "pdf", kind: "skill" },
      ],
    ]);
  });

  it("cleans each text, leaves out a name that is not one short word, and cuts a long list", async () => {
    const many = Array.from({ length: 10_000 }, (_, n) => ({
      name: `c${n}`,
      description: "",
      argumentHint: "",
    }));
    const hostile: Row[] = [
      { name: "ok", description: "line one\nline two\u0007‮ end", argumentHint: "<a>\r\n<b>" },
      { name: "x".repeat(COMMAND_NAME_MAX_CHARS + 1), description: "too long a name" },
      { name: "two words", description: "a space" },
      { name: "bell\u0007", description: "a control character" },
      { name: "/slash", description: "a slash" },
      { name: 7, description: "not text" },
      { name: "ok", description: "the same name again" },
      { name: "long", description: "d".repeat(COMMAND_TEXT_MAX_CHARS * 4), argumentHint: 5 },
      ...many,
    ];
    const recording = offering({ start: hostile, names: [], skills: "not a list" as never });
    const [list] = commandsOf(await played(recording));
    expect(list).toHaveLength(COMMANDS_MAX);
    expect(list!.slice(0, 3)).toEqual([
      { name: "ok", kind: "command", description: "line one line two end", hint: "<a> <b>" },
      { name: "long", kind: "command", description: "d".repeat(COMMAND_TEXT_MAX_CHARS) },
      { name: "c0", kind: "command" },
    ]);
  });
});

describe("choosing what Claude Code offers", () => {
  // Claude Code runs a command or a skill when a message starts with "/" and its name.
  for (const [what, text] of [
    ["a command", "/review main"],
    ["a skill", "/pdf form.pdf"],
  ] as const) {
    it(`sends ${what} as the message's text, as the person wrote it`, async () => {
      // The recording's prompt is that text alone; the player refuses any other.
      const recording = offering({ start: [review, pdf], names: ["review", "pdf"], text });
      await expect(played(recording, text)).resolves.toBeDefined();
    });
  }
});

import { describe, expect, it } from "vitest";
import { parseRecording, RecordingError } from "../src/index.ts";
import { loadRecording, readRecording, RECORDINGS } from "./recordings.ts";

const HEADER =
  '{"type":"transcript_start","provider":"codex","protocol":"p","version":"1","scenario":"s"}';

describe("a recording", () => {
  it.each(RECORDINGS)("parses %s", (name) => {
    const recording = loadRecording(name);
    const lines = readRecording(name).trimEnd().split("\n");
    expect(recording.entries).toHaveLength(lines.length - 1);
    expect(recording.entries.some((entry) => entry.type === "expect_outbound")).toBe(true);
    expect(recording.entries.some((entry) => entry.type === "emit_inbound")).toBe(true);
  });

  it.each(RECORDINGS)("%s carries no other project's git details", (name) => {
    expect(readRecording(name)).not.toMatch(/"gitInfo":\{/);
  });

  it("keeps the header and each kind of entry", () => {
    const recording = parseRecording(
      [
        HEADER,
        '{"type":"expect_outbound","label":"hello","frame":{"id":1}}',
        '{"type":"emit_inbound","frame":{"id":1,"result":{}},"afterMs":5}',
        '{"type":"runtime_exit","status":"error","error":"gone"}',
        "",
      ].join("\n"),
    );
    expect(recording).toEqual({
      provider: "codex",
      protocol: "p",
      version: "1",
      scenario: "s",
      entries: [
        { type: "expect_outbound", label: "hello", frame: { id: 1 } },
        { type: "emit_inbound", frame: { id: 1, result: {} }, afterMs: 5 },
        { type: "runtime_exit", status: "error", error: "gone" },
      ],
    });
  });

  it.each([
    ['{"type":"emit_inbound","frame":{}', 3, "not JSON"],
    ['{"type":"say","frame":{}}', 3, "unknown type"],
    ['{"type":"emit_inbound"}', 3, 'needs a "frame"'],
    ['{"type":"emit_inbound","frame":{},"afterMs":-1}', 3, '"afterMs"'],
    ['{"type":"runtime_exit","status":"crashed"}', 3, '"status"'],
    ['{"type":"expect_outbound","frame":{},"extra":1}', 3, 'unexpected field "extra"'],
    ["", 3, "not JSON"],
  ])("refuses %s with its line number", (bad, line, problem) => {
    const text = [HEADER, '{"type":"expect_outbound","frame":{}}', bad, "{}"].join("\n");
    const error = (() => {
      try {
        parseRecording(text);
      } catch (thrown) {
        return thrown;
      }
    })();
    expect(error).toBeInstanceOf(RecordingError);
    expect((error as RecordingError).line).toBe(line);
    expect((error as RecordingError).message).toContain(`line ${line}:`);
    expect((error as RecordingError).message).toContain(problem);
  });

  it("refuses a first line that is not a header", () => {
    expect(() => parseRecording('{"type":"expect_outbound","frame":{}}')).toThrow(
      'recording line 1: the first line must have "type":"transcript_start"',
    );
  });
});

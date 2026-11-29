// What an action's card on iPhone says once it opens, apart from how it is drawn: its line and a
// fold's, the readable view, Raw, the bounds of a long block, what touch and hold copies, and
// whether a fold opens as it is drawn. action-cards.test.ts draws them in the real chat. Every
// name and text is invented.

import { foldLineOf, lineOf, readableOf, type ActionCall } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { REDACTED } from "../src/host/secrets.ts";
import { viewKeys } from "../../../packages/ui/src/actions/view-state.ts";
import { truncatedWords } from "../../../packages/ui/src/cards/raw-format.ts";
import {
  blockShown,
  callLine,
  cardLine,
  foldStartsOpen,
  listToCopy,
  rawShown,
  readableShown,
  resultToCopy,
  stateText,
} from "../src/presentation/action-details.ts";

const SECRET = "device-token-7f3a9c2e";
const redact = (text: string) => text.replaceAll(SECRET, REDACTED);
const ctx = {};

/** A call as the engine reads it: a read of `notes.md` that returned, unless told otherwise. */
const call = (more: Partial<ActionCall> = {}): ActionCall => ({
  id: "c1",
  name: "read",
  args: { path: "notes/notes.md" },
  status: "returned",
  isError: false,
  text: "first line\nsecond line",
  details: null,
  commandBearing: false,
  startedAt: 1_000,
  endedAt: 1_600,
  fromHistory: false,
  ...more,
});
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

describe("an action's line on iPhone", () => {
  it("F-091 F-430: is the engine's verb, object, detail and duration, scrubbed, with one sentence as its name", () => {
    const read = call({ args: { path: `notes/${SECRET}.md` }, text: lines(3) });
    const line = callLine(read, ctx, redact);
    const engine = lineOf(read, ctx);
    expect(line).toMatchObject({
      verb: "Read",
      object: `${REDACTED}.md`,
      icon: "read",
      working: false,
      detail: engine.detail,
      state: { type: "time", text: "0.6s" },
    });
    expect(line.spoken).toBe(redact(engine.spoken));
    expect(line.spoken).not.toContain(SECRET);
    // One sentence: its parts are joined by commas, never by a full stop.
    expect(line.spoken).not.toMatch(/\.\s/);
    // History that kept no times shows no duration, never a zero.
    expect(callLine(call({ startedAt: null, endedAt: null }), ctx, redact).state).toEqual({
      type: "none",
    });
  });

  it("F-294: says each error's outcome in the engine's words: Failed, Not run, Stopped, Unknown", () => {
    const outcomes: Array<[ActionCall, string]> = [
      [call({ isError: true, text: "ENOENT: no such file or directory" }), "Failed"],
      [
        call({
          name: "sessions_history",
          args: { sessionKey: "agent:marlow:x" },
          text: "{}",
          details: { status: "forbidden", error: "Not visible to this session." },
        }),
        "Not run",
      ],
      [call({ status: "stopped", text: null, endedAt: null, runStopped: true }), "Stopped"],
      [
        call({
          name: "message",
          args: { action: "send", channel: "telegram", message: "Backups ran." },
          status: "stopped",
          text: null,
          endedAt: null,
          runStopped: true,
        }),
        "Unknown",
      ],
    ];
    for (const [given, word] of outcomes) {
      const shown = callLine(given, ctx, redact);
      expect(shown.state, word).toMatchObject({ type: "word", word });
      const engine = lineOf(given, ctx).state;
      expect(engine.type === "word" && engine.word).toBe(word);
    }
    expect(callLine(outcomes[0]![0], ctx, redact)).toMatchObject({
      verb: "Couldn't read",
      state: { tone: "danger" },
    });
  });

  it("while it runs, shows the working mark and its time once past 2 seconds; last seen while the connection is down; a wait in the read tier's words", () => {
    const running = call({ status: "running", text: null, endedAt: null, partial: "line 1" });
    const line = callLine(running, ctx, redact);
    expect(line.working).toBe(true);
    expect(line.state).toEqual({ type: "elapsed", since: 1_000 });
    expect(stateText(line.state, 2_500)).toBeNull();
    expect(stateText(line.state, 6_000)).toBe("0:05");
    expect(callLine({ ...running, lastSeen: true }, ctx, redact).state).toMatchObject({
      word: "Last seen running",
    });
    const waiting = call({
      name: "exec",
      args: { command: "mv a b" },
      status: "waiting",
      text: null,
      endedAt: null,
      readOnly: true,
    });
    expect(callLine(waiting, ctx, redact).state).toEqual({
      type: "word",
      word: "Waiting for approval",
      tone: "warn",
    });
  });

  it("F-092: a fold names its count, its first problem and its counts in the engine's order", () => {
    const calls = [
      call({ id: "c2", args: { path: "logs/a.log" } }),
      call({ id: "c3", args: { path: "logs/b.log" }, isError: true, text: "File not found." }),
    ];
    const line = cardLine(calls, ctx, redact);
    const fold = foldLineOf(calls, ctx);
    expect(line).toMatchObject({
      verb: fold.verb,
      object: fold.object,
      detail: fold.detail,
      detailTone: "danger",
      state: { type: "word", word: "1 failed", tone: "danger" },
      spoken: fold.spoken,
    });
    expect(`${line.verb} ${line.object}`).toBe("Read 1 file");
    const done = cardLine([calls[0]!, { ...calls[0]!, id: "c4" }], ctx, redact);
    expect(done.state).toEqual({ type: "time", text: "1.2s" });
  });
});

describe("an opened action on iPhone", () => {
  it("F-293: opens to the desktop's readable view, scrubbed", () => {
    const read = call({ text: `${lines(3)}\nMy token is ${SECRET}` });
    const view = readableShown(read, ctx, false, redact);
    const desktop = readableOf(read, ctx);
    expect(view.rows).toEqual([{ label: "File", value: "notes/notes.md", mono: true }]);
    expect(view.block).toEqual({
      label: desktop.block!.label,
      text: redact(desktop.block!.text),
      error: false,
      live: false,
      truncated: false,
    });
    expect(JSON.stringify(view)).not.toContain(SECRET);
    // An action with nothing to add says so, never an empty box.
    expect(readableShown(call({ text: "" }), ctx, false, redact).empty).toBe(
      readableOf(call({ text: "" }), ctx).empty,
    );
  });

  it("F-432: a running step shows its output as it streams, under Output so far, never as cut", () => {
    const running = call({ status: "running", text: null, endedAt: null, partial: "12G /srv" });
    const view = readableShown(running, ctx, true, redact);
    expect(view.block).toMatchObject({ label: "Output so far", text: "12G /srv", live: true });
    expect(view.block!.truncated).toBe(false);
  });

  it("says a result the gateway cut was cut, in the desktop's words", () => {
    const view = readableShown(call({ text: lines(3) }), ctx, true, redact);
    expect(view.block!.truncated).toBe(true);
    expect(truncatedWords("text", view.block!.text)).toBe(
      `Truncated by the gateway. ${lines(3).length} characters were received; the rest was not sent.`,
    );
  });

  it("bounds a long block as the desktop does: eight whole lines, then Show all, then Show fewer", () => {
    const text = lines(12);
    expect(blockShown(text, false)).toEqual({
      text: lines(8),
      clipped: true,
      more: "Show all 12 lines",
    });
    expect(blockShown(text, true)).toEqual({ text, clipped: false, more: "Show fewer" });
    expect(blockShown(lines(8), false)).toEqual({ text: lines(8), clipped: false, more: null });
    // A final line break starts no line.
    expect(blockShown(`${lines(8)}\n`, false).more).toBeNull();
  });
});

describe("Raw on iPhone", () => {
  const loaded = {
    state: "loaded" as const,
    tool: "read",
    args: { path: `notes/${SECRET}.md` },
    result: { content: [{ type: "text", text: `token ${SECRET}` }] },
    running: false,
    truncated: true,
    timing: [
      { label: "Started", value: "5:25:41 PM" },
      { label: "Took", value: "0.6 s" },
    ],
    ids: [
      { label: "Tool call", value: "c1" },
      { label: "Session", value: "agent:otto:disk" },
    ],
    notes: ["From the history the gateway returned."],
    missing: [{ label: "Arguments", text: "Arguments weren't kept." }],
  };

  it("F-093: holds what the gateway sent in the desktop's order: notes, tool, arguments, result, timing, ids, scrubbed", () => {
    const shown = rawShown(loaded, redact);
    expect(shown.state).toBe("loaded");
    if (shown.state !== "loaded") return;
    expect(shown.parts.map((part) => part.type)).toEqual([
      "note",
      "tool",
      "missing",
      "block",
      "block",
      "values",
      "values",
    ]);
    expect(shown.parts[1]).toEqual({ type: "tool", label: "Tool", name: "read" });
    expect(shown.parts[3]).toMatchObject({
      label: "Arguments",
      text: JSON.stringify({ path: `notes/${REDACTED}.md` }, null, 2),
    });
    // A structured result the gateway cut says so, without a size.
    expect(shown.parts[4]).toMatchObject({ label: "Result", danger: false, truncated: true });
    expect(shown.parts.at(-1)).toEqual({
      type: "values",
      label: "Identifiers",
      rows: loaded.ids,
    });
    expect(JSON.stringify(shown)).not.toContain(SECRET);
  });

  it("shows an error on its own, a running call's missing result, and why nothing is here", () => {
    const error = rawShown({ ...loaded, result: undefined, error: `No ${SECRET}` }, redact);
    expect(
      error.state === "loaded" && error.parts.find((part) => part.type === "block" && part.danger),
    ).toMatchObject({ label: "Error", text: `No ${REDACTED}` });
    const running = rawShown({ ...loaded, result: undefined, running: true }, redact);
    expect(
      running.state === "loaded" && running.parts.some((part) => part.type === "running"),
    ).toBe(true);
    expect(rawShown({ state: "loading" }, redact)).toEqual({
      state: "loading",
      text: "Loading what the gateway sent…",
    });
    expect(rawShown({ state: "unavailable", reason: `Not kept ${SECRET}` }, redact)).toEqual({
      state: "unavailable",
      text: `Not kept ${REDACTED}`,
    });
    const retry = () => {};
    expect(rawShown({ state: "failed", retry }, redact)).toEqual({
      state: "failed",
      text: "Couldn't load what the gateway sent.",
      retry,
    });
  });
});

describe("touch and hold on an action on iPhone", () => {
  it("F-431: Copy result is exactly the result text the readable view shows, all of it; none while it runs or with no text", () => {
    const text = `${lines(12)}\nMy token is ${SECRET}`;
    const view = readableShown(call({ text }), ctx, false, redact);
    expect(resultToCopy(view)).toEqual({ text: redact(text), cut: false });
    expect(resultToCopy(view)!.text).toBe(view.block!.text);
    expect(resultToCopy(readableShown(call({ text }), ctx, true, redact))!.cut).toBe(true);
    const running = call({ status: "running", text: null, endedAt: null, partial: "line 1" });
    expect(resultToCopy(readableShown(running, ctx, false, redact))).toBeNull();
    expect(resultToCopy(readableShown(call({ text: "" }), ctx, false, redact))).toBeNull();
  });

  it("F-431: Copy list is a fold's actions, each its singular line, one per line, scrubbed", () => {
    const calls = [
      call({ id: "c2", args: { path: "logs/a.log" } }),
      call({ id: "c3", args: { path: `logs/${SECRET}.log` } }),
    ];
    expect(listToCopy(calls, ctx, redact)).toBe(
      [lineOf(calls[0]!, ctx).title, redact(lineOf(calls[1]!, ctx).title)].join("\n"),
    );
    expect(listToCopy(calls, ctx, redact)).not.toContain(SECRET);
  });
});

describe("a fold drawn on iPhone", () => {
  it("F-429: opens when the card it grew from was open, or the fold it split from was; otherwise it starts closed", () => {
    const view = new Map<string, boolean | string>();
    const read = (key: string) => view.get(key);
    expect(foldStartsOpen(read, "c1")).toBe(false);
    view.set(viewKeys.call("c1"), true);
    expect(foldStartsOpen(read, "c1")).toBe(true);
    view.clear();
    view.set(viewKeys.member("c3"), "c1");
    expect(foldStartsOpen(read, "c3")).toBe(false);
    view.set(viewKeys.fold("c1"), true);
    expect(foldStartsOpen(read, "c3")).toBe(true);
  });
});

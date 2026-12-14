// What an action's card on iPhone says once it opens, apart from how it is drawn: the call
// scrubbed once, its line and a fold's, the readable view, Raw, the bounds of a long block, what
// touch and hold copies, and whether a fold opens as it is drawn. action-cards.test.ts draws them
// in the real chat. Every name and text is invented.

import {
  foldLineOf,
  lineOf,
  readableOf,
  type ActionCall,
  type Step,
  type StepRaw,
} from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import { createSecrets, REDACTED } from "../src/host/secrets.ts";
import { rawContentOf } from "../../../packages/ui/src/actions/raw-content.ts";
import { viewKeys } from "../../../packages/ui/src/actions/view-state.ts";
import {
  formatJson,
  MAX_INDENTED_CHARS,
  truncatedWords,
} from "../../../packages/ui/src/cards/raw-format.ts";
import { stepRawState } from "../../../packages/ui/src/cards/raw-reads.ts";
import {
  blockShown,
  callLine,
  cardLine,
  cutByGateway,
  foldStartsOpen,
  listToCopy,
  PIECE_CHARS,
  piecesOf,
  rawShown,
  readableShown,
  redactCall,
  redactRaw,
  redactStep,
  resultToCopy,
  scrubAction,
  scrubText,
  scrubValue,
  stateText,
} from "../src/presentation/action-details.ts";

/** Two credentials this device holds: one plain, one with a quote JSON escapes. */
const SECRET = "device-token-7f3a9c2e";
const QUOTED = 'pass"word-91b2';
const redact = (text: string) => text.replaceAll(SECRET, REDACTED).replaceAll(QUOTED, REDACTED);
/** Every character percent-encoded, as an address can carry it. */
const encoded = (text: string) =>
  [...text].map((ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, "0")}`).join("");
/** Whether a text shows either credential in any form: as written, JSON-escaped or encoded. */
const leaks = (text: string) =>
  [SECRET, QUOTED, JSON.stringify(QUOTED).slice(1, -1), encoded(SECRET)].some((form) =>
    text.includes(form),
  ) || decodeURIComponent(text.replace(/%(?![0-9a-f]{2})/gi, "%25")).includes(SECRET);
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
/** The same call, scrubbed as the chat scrubs it before anything reads it. */
const scrubbed = (more: Partial<ActionCall> = {}) => redactCall(call(more), redact);
const lines = (n: number) => Array.from({ length: n }, (_, i) => `line ${i + 1}`).join("\n");

/** Raw of a call as the card builds it: from the scrubbed call, step and payload. */
function rawOf(given: ActionCall, raw: StepRaw | null) {
  const step = {
    id: `tool:${given.id}`,
    truncated: false,
    correction: 0,
    raw,
    argsText: null,
  } as unknown as Step;
  return rawShown(
    rawContentOf(redactCall(given, redact), {
      sessionKey: "agent:otto:disk",
      stepOf: () => ({ step: redactStep(step, redact), runId: "run-1" }),
      rawState: () => ({
        state: "available",
        raw: raw && redactRaw(raw, redact),
        load: () => {},
      }),
    }).content,
    redact,
  );
}

describe("a call scrubbed once, before anything reads it, on iPhone", () => {
  it("scrubs every key and every string of its arguments, result, output and details, at any depth", () => {
    const deep = (depth: number): unknown =>
      depth === 0 ? { [SECRET]: QUOTED } : [deep(depth - 1)];
    const given = call({
      name: `tool_${SECRET}`,
      args: { query: SECRET, [`key ${QUOTED}`]: [{ nested: [SECRET] }], deep: deep(100) },
      text: `result ${SECRET}`,
      partial: `output ${SECRET}`,
      details: { [SECRET]: { status: `ok ${QUOTED}` } },
      gatewayTitle: `Title ${SECRET}`,
      rowArgs: { kept: true, value: { path: SECRET } },
      textTail: `tail ${SECRET}`,
    });
    const clean = redactCall(given, redact);
    expect(leaks(JSON.stringify(clean))).toBe(false);
    expect(clean.id).toBe(given.id);
    expect(clean.args.query).toBe(REDACTED);
    expect(scrubValue({ [SECRET]: 1 }, redact)).toEqual({ [REDACTED]: 1 });
  });

  it("scrubs a credential escaped once in a string past the depth where Raw writes JSON text, before writing it (#1269)", () => {
    const secrets = createSecrets();
    const token = 'zqx"vjk';
    secrets.learn("connection", JSON.stringify({ token }));
    // A string holding JSON text: the credential in it is escaped once, then again when written.
    const inner = JSON.stringify({ password: token });
    const deep = (depth: number): unknown => (depth === 0 ? { note: inner } : [deep(depth - 1)]);
    const shown = JSON.stringify(scrubValue(deep(70), secrets.redact));
    expect(shown).toContain(REDACTED);
    expect(shown).not.toContain("zqx");
    expect(shown).not.toContain("vjk");
  });

  it("scrubs a credential the line would cut short before the line cuts it", () => {
    const query = `heat pump rebate 2026 experiences ${SECRET}`;
    const given = call({ name: "web_search", args: { query }, text: null, status: "running" });
    // The line shortens a query to 40 characters, cutting the credential where redacting after
    // it would find nothing to match.
    expect(redact(lineOf(given, ctx).object)).toMatch(/devi/);
    const line = callLine(redactCall(given, redact), ctx);
    expect(line.object).toContain(REDACTED);
    expect(line.object).not.toMatch(/devi/);
    expect(line.spoken).not.toMatch(/devi/);
    const row = scrubAction({ calls: [given], text: "", spoken: "" }, ctx, redact);
    expect(`${row.text}\n${row.spoken}`).not.toMatch(/devi/);
    expect(row.text).toContain(REDACTED);
  });

  it("scrubs a key JSON escapes, in Raw's inline payload and its arguments", () => {
    const given = call({ args: { [QUOTED]: SECRET }, text: "ok" });
    const raw: StepRaw = {
      source: "history",
      runId: "run-1",
      call: { type: "toolCall", id: "c1", name: "read", arguments: { [QUOTED]: SECRET } },
      result: { role: "toolResult", details: { [`${QUOTED}\n`]: { [SECRET]: QUOTED } } },
    };
    const shown = rawOf(given, raw);
    expect(shown.state).toBe("loaded");
    // Formatted, the key would be `pass\"word`, which matching the credential misses.
    expect(formatJson(raw.call)).toContain(JSON.stringify(QUOTED).slice(1, -1));
    expect(leaks(JSON.stringify(shown))).toBe(false);
    // Kept only as the engine's text of the arguments, too.
    const kept = rawShown(
      rawContentOf(redactCall(given, redact), {
        sessionKey: "agent:otto:disk",
        stepOf: () => ({
          step: redactStep(
            {
              id: "tool:c1",
              truncated: false,
              correction: 0,
              raw: null,
              argsText: { text: `{"${QUOTED}": "${SECRET}"}` },
            } as unknown as Step,
            redact,
          ),
          runId: "run-1",
        }),
        rawState: () => ({ state: "available", raw: null, load: () => {} }),
      }).content,
      redact,
    );
    expect(leaks(JSON.stringify(kept))).toBe(false);
  });

  it("cuts an address that carries a credential percent-encoded, as a link that carries one goes", () => {
    const address = `https://example.com/report?t=${encoded(SECRET)}`;
    const view = readableShown(scrubbed({ text: `See ${address} for the rest.` }), ctx, false);
    const copied = resultToCopy(view)!.text;
    expect(copied).toBe(`See ${REDACTED} for the rest.`);
    expect(leaks(copied)).toBe(false);
    // An address that carries none stays as it is.
    const plain = "https://example.com/a%20b";
    expect(readableShown(scrubbed({ text: plain }), ctx, false).block!.text).toBe(plain);
  });

  it("scans a long run with no space in it once, so it can't hold up the chat", () => {
    const run = `${"a".repeat(100_000)}%`;
    const before = performance.now();
    expect(scrubText(run, redact)).toBe(run);
    // Seconds when each character starts a scan of the rest; a millisecond when none does.
    expect(performance.now() - before).toBeLessThan(1_000);
  });
});

describe("an action's line on iPhone", () => {
  it("F-091 F-430: is the engine's verb, object, detail and duration, with one sentence as its name", () => {
    const read = scrubbed({ args: { path: `notes/${SECRET}.md` }, text: lines(3) });
    const line = callLine(read, ctx);
    const engine = lineOf(read, ctx);
    expect(line).toMatchObject({
      verb: "Read",
      object: `${REDACTED}.md`,
      icon: "read",
      working: false,
      detail: engine.detail,
      state: { type: "time", text: "0.6s" },
      spoken: engine.spoken,
    });
    // One sentence: its parts are joined by commas, never by a full stop.
    expect(line.spoken).not.toMatch(/\.\s/);
    // History that kept no times shows no duration, never a zero.
    expect(callLine(scrubbed({ startedAt: null, endedAt: null }), ctx).state).toEqual({
      type: "none",
    });
  });

  it("F-294: says each error's outcome in the engine's words: Failed, Not run, Stopped, Unknown", () => {
    const outcomes: Array<[ActionCall, string]> = [
      [scrubbed({ isError: true, text: "ENOENT: no such file or directory" }), "Failed"],
      [
        scrubbed({
          name: "sessions_history",
          args: { sessionKey: "agent:marlow:x" },
          text: "{}",
          details: { status: "forbidden", error: "Not visible to this session." },
        }),
        "Not run",
      ],
      [scrubbed({ status: "stopped", text: null, endedAt: null, runStopped: true }), "Stopped"],
      [
        scrubbed({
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
      expect(callLine(given, ctx).state, word).toMatchObject({ type: "word", word });
      const engine = lineOf(given, ctx).state;
      expect(engine.type === "word" && engine.word).toBe(word);
    }
    expect(callLine(outcomes[0]![0], ctx)).toMatchObject({
      verb: "Couldn't read",
      state: { tone: "danger" },
    });
  });

  it("while it runs, shows the working mark and its time once past 2 seconds; last seen while the connection is down; a wait in the read tier's words", () => {
    const running = scrubbed({ status: "running", text: null, endedAt: null, partial: "line 1" });
    const line = callLine(running, ctx);
    expect(line.working).toBe(true);
    expect(line.state).toEqual({ type: "elapsed", since: 1_000 });
    expect(stateText(line.state, 2_500)).toBeNull();
    expect(stateText(line.state, 6_000)).toBe("0:05");
    expect(callLine({ ...running, lastSeen: true }, ctx).state).toMatchObject({
      word: "Last seen running",
    });
    const waiting = scrubbed({
      name: "exec",
      args: { command: "mv a b" },
      status: "waiting",
      text: null,
      endedAt: null,
      readOnly: true,
    });
    expect(callLine(waiting, ctx).state).toEqual({
      type: "word",
      word: "Waiting for approval",
      tone: "warn",
    });
  });

  it("F-092: a fold names its count, its first problem and its counts in the engine's order", () => {
    const calls = [
      scrubbed({ id: "c2", args: { path: "logs/a.log" } }),
      scrubbed({ id: "c3", args: { path: "logs/b.log" }, isError: true, text: "File not found." }),
    ];
    const line = cardLine(calls, ctx);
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
    const done = cardLine([calls[0]!, { ...calls[0]!, id: "c4" }], ctx);
    expect(done.state).toEqual({ type: "time", text: "1.2s" });
  });
});

describe("an opened action on iPhone", () => {
  it("F-293: opens to the desktop's readable view, from the scrubbed call", () => {
    const given = call({ text: `${lines(3)}\nMy token is ${SECRET}` });
    const view = readableShown(redactCall(given, redact), ctx, false);
    const desktop = readableOf(given, ctx);
    expect(view.rows).toEqual([{ label: "File", value: "notes/notes.md", mono: true }]);
    expect(view.block).toEqual({
      label: desktop.block!.label,
      text: redact(desktop.block!.text),
      error: false,
      live: false,
      truncated: false,
    });
    expect(leaks(JSON.stringify(view))).toBe(false);
    // An action with nothing to add says so, never an empty box.
    expect(readableShown(scrubbed({ text: "" }), ctx, false).empty).toBe(
      readableOf(call({ text: "" }), ctx).empty,
    );
  });

  it("F-432: a running step shows its output as it streams, under Output so far, never as cut", () => {
    const running = scrubbed({ status: "running", text: null, endedAt: null, partial: "12G /srv" });
    const view = readableShown(running, ctx, true);
    expect(view.block).toMatchObject({ label: "Output so far", text: "12G /srv", live: true });
    expect(view.block!.truncated).toBe(false);
  });

  it("says a result the gateway cut was cut, in the desktop's words", () => {
    const view = readableShown(scrubbed({ text: lines(3) }), ctx, true);
    expect(view.block!.truncated).toBe(true);
    expect(truncatedWords("text", view.block!.text)).toBe(
      `Truncated by the gateway. ${lines(3).length} characters were received; the rest was not sent.`,
    );
  });

  it("bounds a long block as the desktop does: eight whole lines, then Show all, then Show fewer", () => {
    const text = lines(12);
    expect(blockShown(text, false)).toEqual({
      pieces: [lines(8)],
      clipped: true,
      scrolls: false,
      more: "Show all 12 lines",
    });
    expect(blockShown(text, true)).toEqual({
      pieces: [text],
      clipped: false,
      scrolls: true,
      more: "Show fewer",
    });
    expect(blockShown(lines(8), false)).toEqual({
      pieces: [lines(8)],
      clipped: false,
      scrolls: false,
      more: null,
    });
    // A final line break starts no line.
    expect(blockShown(`${lines(8)}\n`, false).more).toBeNull();
  });
});

describe("a payload that can't freeze the chat on iPhone", () => {
  it("is shown unindented when it nests deeper than 64 levels, and is never built indented to do so", () => {
    // 3,000 levels: 6,006 characters as received, about 18 MB indented.
    const nested = JSON.parse(`${"[".repeat(3000)}1${"]".repeat(3000)}`) as unknown;
    const shown = formatJson(nested);
    expect(shown).toBe(JSON.stringify(nested));
    expect(shown.length).toBe(6001);
    const shallow = JSON.parse(`${"[".repeat(64)}1${"]".repeat(64)}`) as unknown;
    expect(formatJson(shallow)).toBe(JSON.stringify(shallow, null, 2));
    const deeper = JSON.parse(`${"[".repeat(65)}1${"]".repeat(65)}`) as unknown;
    expect(formatJson(deeper)).toBe(JSON.stringify(deeper));
  });

  it("is shown unindented when indenting it would pass 256 KB, and indented up to that", () => {
    const sized = (n: number) => ({
      rows: Array.from({ length: n }, (_, i) => ({ id: i, ok: true })),
    });
    const indented = (n: number) => JSON.stringify(sized(n), null, 2).length;
    let n = 1;
    while (indented(n * 2) <= MAX_INDENTED_CHARS) n *= 2;
    let high = n * 2;
    while (high - n > 1) {
      const mid = Math.floor((n + high) / 2);
      if (indented(mid) <= MAX_INDENTED_CHARS) n = mid;
      else high = mid;
    }
    expect(formatJson(sized(n))).toBe(JSON.stringify(sized(n), null, 2));
    expect(formatJson(sized(high))).toBe(JSON.stringify(sized(high)));
    // Strings, quotes and brackets inside strings count as text, not as structure.
    const tricky = { 'a"[{,:': ["}]", { b: "\\\\" }, [], {}], c: null };
    expect(formatJson(tricky)).toBe(JSON.stringify(tricky, null, 2));
  });

  it("looks for a line's break only within the piece it is drawing: a long line is read about once", () => {
    let read = 0;
    // A text that counts the characters looked at, by a search or one at a time.
    class Counted extends String {
      override indexOf(search: string, from = 0): number {
        const at = super.indexOf(search, from);
        read += (at === -1 ? this.length : at + search.length) - from;
        return at;
      }
      override charCodeAt(at: number): number {
        read += 1;
        return super.charCodeAt(at);
      }
    }
    const text = `${"x".repeat(200_000)}\nend`;
    expect(piecesOf(new Counted(text) as unknown as string).join("")).toBe(text);
    expect(read).toBeLessThan(2 * text.length);
  });

  it("draws Show all in pieces of 200 lines or 8,000 characters, a long line split across them", () => {
    const many = lines(450);
    const pieces = piecesOf(many);
    expect(pieces.map((piece) => piece.split("\n").length)).toEqual([200, 200, 50]);
    expect(pieces.join("\n")).toBe(many);
    const wide = "x".repeat(20_000);
    expect(piecesOf(wide).map((piece) => piece.length)).toEqual([8_000, 8_000, 4_000]);
    expect(piecesOf(wide).join("")).toBe(wide);
    // A piece full of characters ends after its last whole line.
    const lineOf200 = "y".repeat(199);
    const long = Array.from({ length: 100 }, () => lineOf200).join("\n");
    for (const piece of piecesOf(long)) expect(piece.length).toBeLessThanOrEqual(PIECE_CHARS);
    // A character at the boundary goes whole to the next piece, in the preview too.
    const emoji = `${"a".repeat(PIECE_CHARS - 1)}😀b`;
    expect(piecesOf(emoji)).toEqual(["a".repeat(PIECE_CHARS - 1), "😀b"]);
    const lead = `${emoji}\n${"line\n".repeat(12)}`;
    expect(blockShown(lead, false).pieces).toEqual(["a".repeat(PIECE_CHARS - 1)]);
    expect(piecesOf(long).join("\n")).toBe(long);
    expect(piecesOf("")).toEqual([""]);
    // One piece is the text exactly, its final line break with it.
    expect(piecesOf("a\nb\n")).toEqual(["a\nb\n"]);
    // A single line wider than a piece shows in full, in pieces, scrolling inside itself.
    expect(blockShown(wide, false)).toMatchObject({ clipped: false, scrolls: true, more: null });
    expect(blockShown(wide, false).pieces).toHaveLength(3);
    // The first eight lines of a long block are never more than a piece either.
    const wideLines = Array.from({ length: 12 }, () => wide).join("\n");
    expect(blockShown(wideLines, false).pieces[0]!.length).toBe(PIECE_CHARS);
  });
});

describe("Raw on iPhone", () => {
  it("F-093: holds what the gateway sent in the desktop's order: tool, arguments, result, timing, ids", () => {
    const raw: StepRaw = {
      source: "live",
      runId: "run-1",
      call: { args: { path: "notes/a.md" } },
      result: { result: { content: [{ type: "text", text: `token ${SECRET}` }] } },
    };
    const shown = rawOf(call({ startedAt: 1_000, endedAt: 1_600 }), raw);
    expect(shown.state).toBe("loaded");
    if (shown.state !== "loaded") return;
    expect(shown.parts.map((part) => part.type)).toEqual([
      "tool",
      "block",
      "block",
      "values",
      "values",
    ]);
    expect(shown.parts[0]).toEqual({ type: "tool", label: "Tool", name: "read" });
    expect(shown.parts[1]).toMatchObject({
      label: "Arguments",
      text: JSON.stringify({ path: "notes/a.md" }, null, 2),
    });
    expect(shown.parts[2]).toMatchObject({ label: "Result", danger: false, truncated: false });
    expect(shown.parts.at(-1)).toEqual({
      type: "values",
      label: "Identifiers",
      rows: [
        { label: "Tool call", value: "c1" },
        { label: "Run", value: "run-1" },
        { label: "Session", value: "agent:otto:disk" },
      ],
    });
    expect(leaks(JSON.stringify(shown))).toBe(false);
  });

  it("shows an error on its own, a running call's missing result, and why nothing is here", () => {
    const error = rawShown(
      { state: "loaded", tool: "read", error: "No such file", ids: [] },
      redact,
    );
    expect(
      error.state === "loaded" && error.parts.find((part) => part.type === "block" && part.danger),
    ).toMatchObject({ label: "Error", text: "No such file" });
    const running = rawShown({ state: "loaded", running: true, ids: [] }, redact);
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

  it("names the engine's machine where Raw loads or fails to", () => {
    expect(rawShown({ state: "loading" }, redact, "Garden Mac")).toEqual({
      state: "loading",
      text: "Loading what Garden Mac sent…",
    });
    const retry = () => {};
    expect(rawShown({ state: "failed", retry }, redact, "Garden Mac")).toEqual({
      state: "failed",
      text: "Couldn't load what Garden Mac sent.",
      retry,
    });
  });

  it("says an error the gateway cut was cut, and a result from history with no engine step, as the desktop's Raw does", () => {
    const cutError = rawShown(
      { state: "loaded", tool: "read", error: "No such file", truncated: true, ids: [] },
      redact,
    );
    expect(
      cutError.state === "loaded" &&
        cutError.parts.find((part) => part.type === "block" && part.danger),
    ).toMatchObject({ label: "Error", truncated: true });
    // No engine step: only the history row, its text as the gateway returned it.
    const fromHistory = (more: Partial<ActionCall>) => {
      const shown = rawShown(
        rawContentOf(scrubbed({ fromHistory: true, ...more }), {
          sessionKey: "agent:otto:disk",
          stepOf: () => undefined,
          rawState: () => {
            throw new Error("A call with no step has no read.");
          },
        }).content,
        redact,
      );
      return shown.state === "loaded"
        ? shown.parts.find(
            (part) => part.type === "block" && /^(Result|Error) text/.test(part.label),
          )
        : undefined;
    };
    expect(fromHistory({ cut: true })).toMatchObject({
      text: "first line\nsecond line",
      truncated: true,
    });
    expect(fromHistory({ cut: true, isError: true })).toMatchObject({
      danger: true,
      truncated: true,
    });
    expect(fromHistory({})).toMatchObject({ truncated: false });
  });

  it("shows a cut read only for the result it was read for, as a whole read, on the desktop too", () => {
    const raw: StepRaw = { source: "history", runId: "run-1", call: {}, result: { text: "old" } };
    const step = (correction: number) =>
      ({ id: "tool:c1", raw: null, correction }) as unknown as Step;
    const cut = new Map([
      ["tool:c1", { status: "cut" as const, raw, reason: "Cut by the gateway.", correction: 1 }],
    ]);
    expect(stepRawState(step(1), cut, () => {})).toMatchObject({
      state: "available",
      raw,
      cut: "Cut by the gateway.",
    });
    expect(stepRawState(step(2), cut, () => {})).toMatchObject({ state: "available", raw: null });
  });
});

describe("touch and hold on an action on iPhone", () => {
  it("F-431: Copy result is exactly the result text the readable view shows, all of it; none while it runs or with no text", () => {
    const text = `${lines(12)}\nMy token is ${SECRET}`;
    const view = readableShown(scrubbed({ text }), ctx, false);
    expect(resultToCopy(view)).toEqual({ text: redact(text), cut: false });
    expect(resultToCopy(view)!.text).toBe(view.block!.text);
    expect(resultToCopy(readableShown(scrubbed({ text }), ctx, true))!.cut).toBe(true);
    const running = scrubbed({ status: "running", text: null, endedAt: null, partial: "line 1" });
    expect(resultToCopy(readableShown(running, ctx, false))).toBeNull();
    expect(resultToCopy(readableShown(scrubbed({ text: "" }), ctx, false))).toBeNull();
  });

  it("F-431: a result only history holds, cut by the gateway, says so in the readable view and on Copy, as Raw does", () => {
    const call = scrubbed({ text: "first line\nsecond line", fromHistory: true, cut: true });
    const view = readableShown(call, ctx, cutByGateway(call, undefined));
    expect(view.block!.truncated).toBe(true);
    expect(resultToCopy(view)!.cut).toBe(true);
    // With an engine step, its flag says, as the desktop's view reads it.
    expect(cutByGateway(call, { truncated: false })).toBe(false);
    expect(cutByGateway(scrubbed({ fromHistory: true }), undefined)).toBe(false);
  });

  it("F-431: Copy list is a fold's scrubbed actions, each its singular line, one per line", () => {
    const calls = [
      scrubbed({ id: "c2", args: { path: "logs/a.log" } }),
      scrubbed({ id: "c3", args: { path: `logs/${SECRET}.log` } }),
    ];
    expect(listToCopy(calls, ctx)).toBe(
      [lineOf(calls[0]!, ctx).title, lineOf(calls[1]!, ctx).title].join("\n"),
    );
    expect(leaks(listToCopy(calls, ctx))).toBe(false);
  });
});

describe("a fold drawn on iPhone", () => {
  it("F-429: opens as the fold it split from was left, closed included, or else as the card it grew from; otherwise it starts closed", () => {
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
    // Split from a fold left closed: closed, though its first row was open in it.
    view.set(viewKeys.fold("c1"), false);
    view.set(viewKeys.call("c3"), true);
    expect(foldStartsOpen(read, "c3")).toBe(false);
    // A card on its own since: as the card was left.
    view.set(viewKeys.member("c3"), false);
    expect(foldStartsOpen(read, "c3")).toBe(true);
  });
});

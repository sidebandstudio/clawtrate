// The line that tells a bot's owner who changed it, as this client draws it from a chat's record.
import { enforce } from "../../core/src/bounds.ts";
import { TRANSCRIPT } from "../../core/src/state-bounds.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, onTestFinished, vi } from "vitest";
import type { Message, TaskLine } from "../../engine/src/wire/frames.ts";
import { EngineLine } from "../../ui/src/EngineLine.tsx";
import type { TaskRecord } from "../src/fold/record.ts";
import { transcriptOf } from "../src/fold/transcript.ts";

const AT = new Date(2026, 11, 14, 9).getTime();

/** The one item a chat with `line` alone draws. */
function drawn(line: TaskLine) {
  const message = {
    id: "m1",
    taskId: "t1",
    role: "system",
    status: "whole",
    text: "Changed.",
    line,
  };
  const blank = { files: [], links: [], reactions: [], checkInId: null, fromBot: null };
  const messages = [{ ...message, ...blank, turnId: null, createdAt: AT, ordinal: 1 }];
  const record = {
    sequence: 1,
    task: { botId: "otto" },
    messages: messages as unknown as Message[],
    turns: [],
    items: [],
    requests: [],
    earlier: false,
    live: {},
  } as unknown as TaskRecord;
  return transcriptOf("t1", record, AT).items;
}

const LINE = {
  kind: "bot-changed",
  botId: "otto",
  people: ["Kit"],
  changes: [{ what: "instructions" }, { what: "skill", name: "Invoices", removed: true }],
  since: AT,
  at: AT + 1,
} as const satisfies TaskLine;

it("#3617: the line of who changed a bot is drawn from its fields, as a button, within what a chat may hold", () => {
  const [item] = drawn({ ...LINE, changes: [...LINE.changes], people: ["Kit"] });
  expect(item!.engineLine).toEqual({ ...LINE, others: 0, unknown: false, more: 0 });
  expect(item!.blocks).toEqual([]);
  const kept = enforce(TRANSCRIPT, { items: [item] });
  expect(kept.items[0]).toEqual(item);
  // Its day is said by today's.
  vi.useFakeTimers({ now: AT + 1, toFake: ["Date"] });
  onTestFinished(() => void vi.useRealTimers());
  const markup = renderToStaticMarkup(
    createElement(EngineLine, { line: item!.engineLine!, bot: "Otto" }),
  );
  expect(markup).toMatch(/<button[^>]*>Kit changed Otto&#x27;s instructions and skill Invoices /);
});

it("#3617: what changed during a run is drawn as that, never as who started it changed it", () => {
  const runs = { people: ["Ana"], changes: [{ what: "instructions" as const }], since: AT, at: AT };
  const none = { ...LINE, people: [], changes: [] };
  const [item] = drawn({ ...none, runs });
  expect(item!.engineLine).toEqual({
    ...none,
    others: 0,
    unknown: false,
    more: 0,
    runs: { ...runs, others: 0, unknown: false, more: 0 },
  });
  const kept = enforce(TRANSCRIPT, { items: [item] });
  expect(kept.items[0]).toEqual(item);
  const line = createElement(EngineLine, { line: item!.engineLine!, bot: "Otto" });
  expect(renderToStaticMarkup(line)).toMatch(
    /<button[^>]*>Otto&#x27;s instructions changed during a run that Ana /,
  );
});

it("#3617: what changed outside a bot's runs is drawn as that, with nobody's name", () => {
  const changes = [{ what: "instructions" as const }];
  const how = { unknown: true as const, outside: true as const };
  const [item] = drawn({ ...LINE, people: [], changes, ...how });
  expect(item!.engineLine).toEqual({ ...LINE, people: [], others: 0, changes, more: 0, ...how });
  const kept = enforce(TRANSCRIPT, { items: [item] });
  expect(kept.items[0]).toEqual(item);
  const line = createElement(EngineLine, { line: item!.engineLine!, bot: "Otto" });
  expect(renderToStaticMarkup(line)).toMatch(
    /<button[^>]*>Otto&#x27;s instructions changed outside its <span>runs\./,
  );
});

it("#3617: a change by nobody known is drawn with the device it came from, and without one with none", () => {
  const changes = [{ what: "instructions" as const }];
  const nobody = { ...LINE, people: [], unknown: true as const, changes };
  const markup = (line: TaskLine) => {
    const [item] = drawn(line);
    expect(enforce(TRANSCRIPT, { items: [item] }).items[0]).toEqual(item);
    return renderToStaticMarkup(
      createElement(EngineLine, { line: item!.engineLine!, bot: "Otto" }),
    );
  };
  expect(markup({ ...nobody, device: "Ana's iPhone" })).toContain(
    "Otto&#x27;s instructions were changed from Ana&#x27;s iPhone ",
  );
  expect(markup(nobody)).toMatch(/Otto&#x27;s instructions were changed (on|today|yesterday)/);
});

it("#3617: a changed part this app has no name for is counted, never dropped", () => {
  const newer = { what: "voice", count: 3 } as unknown as { what: "job" };
  const [item] = drawn({ ...LINE, people: ["Kit"], changes: [newer, { what: "job" }] });
  expect(item!.engineLine).toMatchObject({ changes: [{ what: "job" }], more: 3 });
});

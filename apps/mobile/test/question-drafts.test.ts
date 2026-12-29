// A question card's answer so far (`question-drafts.ts`, #57), followed as drafts follow the
// gateway: what was put together before the gateway named itself moves to it once the same
// connection names it, without a press that waited; another connection's goes.

import { describe, expect, it } from "vitest";
import { memoryStorage } from "./fixtures/waits.ts";
import { createDrafts, draftKey } from "../src/drafts.ts";
import { createQuestionDrafts, MAX_QUESTION_DRAFTS, questionKey } from "../src/question-drafts.ts";

const TASK = "agent:otto:saturday";

function connectionState(gatewayId: string | null, target: number) {
  let connection = { gatewayId, target };
  const listeners = new Set<() => void>();
  return {
    get: () => ({ connection }),
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    set(next: { gatewayId: string | null; target: number }) {
      connection = next;
      for (const listener of listeners) listener();
    },
  };
}

const typed = { route: { picked: [], own: "Coast weekend" } };

describe("an answer put together before the gateway named itself", () => {
  it("moves to that gateway once the same connection names it, and a press that waited there doesn't go", () => {
    const state = connectionState(null, 3);
    const questions = createQuestionDrafts(state);
    const unnamed = questionKey(draftKey(state.get().connection, TASK), "ask_1");
    questions.update(unnamed, (entry) => ({
      ...entry,
      choices: typed,
      attempt: { kind: "dismiss" },
      waiting: true,
    }));
    state.set({ gatewayId: "gw-1", target: 3 });
    const named = questionKey(draftKey(state.get().connection, TASK), "ask_1");
    expect(questions.get(named)).toEqual({
      choices: typed,
      attempt: null,
      waiting: false,
      sending: false,
      sent: false,
      refused: null,
    });
    expect(questions.get(unnamed).choices).toEqual({});
  });

  it("goes with its connection once the host is pointed anew, and a named gateway's stays", () => {
    const state = connectionState(null, 3);
    const questions = createQuestionDrafts(state);
    const unnamed = questionKey(draftKey(state.get().connection, TASK), "ask_1");
    const kept = questionKey(draftKey({ gatewayId: "gw-1", target: 3 }, TASK), "ask_2");
    questions.update(unnamed, (entry) => ({ ...entry, choices: typed }));
    questions.update(kept, (entry) => ({ ...entry, choices: typed }));
    state.set({ gatewayId: null, target: 4 });
    expect(questions.get(unnamed).choices).toEqual({});
    state.set({ gatewayId: "gw-2", target: 4 });
    expect(
      questions.get(questionKey(draftKey(state.get().connection, TASK), "ask_1")).choices,
    ).toEqual({});
    expect(questions.get(kept).choices).toEqual(typed);
  });

  it("keeps at most its bound, the oldest giving way", () => {
    const questions = createQuestionDrafts();
    const key = (n: number) => questionKey(`gw-1|${TASK}`, `ask_${n}`);
    for (let n = 0; n <= MAX_QUESTION_DRAFTS; n += 1)
      questions.update(key(n), (entry) => ({ ...entry, choices: typed }));
    expect(questions.get(key(0)).choices).toEqual({});
    expect(questions.get(key(MAX_QUESTION_DRAFTS)).choices).toEqual(typed);
  });
});

it("F-704 F-073: the answer and its question survive relaunch together, until changed to a message or dropped", async () => {
  const storage = memoryStorage();
  const key = draftKey({ gatewayId: "machine", target: 1 }, TASK);
  const first = createDrafts(storage);
  await first.ready;
  first.set(key, "Coast", undefined, undefined, "trip");
  const next = createDrafts(storage);
  await next.ready;
  expect(next.get(key)).toBe("Coast");
  expect(next.questionId(key)).toBe("trip");
  next.set(key, "Coast");
  expect(next.questionId(key)).toBeNull();
  next.set(key, "Weekend", undefined, undefined, "name");
  await next.drop(key);
  expect(next.questionId(key)).toBeNull();
});

it("#7457: widget words wait with the message set aside for an answer", async () => {
  const key = draftKey({ gatewayId: "machine", target: 1 }, TASK);
  const drafts = createDrafts(memoryStorage());
  await drafts.ready;
  drafts.set(key, "Coast", undefined, undefined, "route");
  await drafts.appendMessage(key, "Show the map");
  expect(drafts.questionId(key)).toBe("route");
  expect(drafts.get(key)).toBe("Coast");
  expect(drafts.aside(key)).toBe("Show the map");
  drafts.set(key, "Private", undefined, undefined, {
    answer: "code",
    secret: true,
    aside: "Later",
  });
  await drafts.appendMessage(key, "Show the map");
  expect(drafts.secret(key)).toBe(true);
  expect(drafts.get(key)).toBe("Private");
  expect(drafts.aside(key)).toBe("Later\nShow the map");
});

it("#7457: only a whole line in the draft counts as a repeated widget tap", async () => {
  const key = draftKey({ gatewayId: "machine", target: 1 }, TASK);
  const drafts = createDrafts(memoryStorage());
  await drafts.ready;
  drafts.set(key, "Show the map tomorrow");
  await drafts.appendMessage(key, "Show the map");
  await drafts.appendMessage(key, "Show the map");
  expect(drafts.get(key)).toBe("Show the map tomorrow\nShow the map");
});

it("F-704: closing the preview survives a relaunch even with no words, only for that question", async () => {
  const storage = memoryStorage();
  const key = draftKey({ gatewayId: "machine", target: 1 }, TASK);
  const first = createDrafts(storage);
  await first.ready;
  first.set(key, "", undefined, undefined, { separateFor: "route" });
  const next = createDrafts(storage);
  await next.ready;
  expect(next.separateFor(key)).toBe("route");
  expect(next.questionId(key)).toBeNull();
  next.set(key, "One more thing");
  expect(next.separateFor(key)).toBe("route");
  next.set(key, "One more thing", undefined, undefined, "route");
  expect(next.questionId(key)).toBe("route");
  expect(next.separateFor(key)).toBeNull();
  next.set(key, "", undefined, undefined, { separateFor: "route" });
  await next.drop(key);
  expect(next.separateFor(key)).toBeNull();
});

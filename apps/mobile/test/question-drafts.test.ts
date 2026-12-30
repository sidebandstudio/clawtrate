// A question card's answer so far (`question-drafts.ts`, #57), followed as drafts follow the
// gateway: what was put together before the gateway named itself moves to it once the same
// connection names it, without a press that waited; another connection's goes.

import { initialState } from "@clawtrate/core";
import { transcript } from "./fixtures/run-model.ts";
import { describe, expect, it } from "vitest";
import { memoryStorage } from "./fixtures/waits.ts";
import { createDrafts, draftKey } from "../src/drafts.ts";
import { createQuestionDrafts, MAX_QUESTION_DRAFTS, questionKey } from "../src/question-drafts.ts";

const TASK = "agent:otto:saturday";

function connectionState(gatewayId: string | null, target: number) {
  let connection = { gatewayId, target };
  const listeners = new Set<() => void>();
  return {
    get: () => ({
      connection: { ...initialState.connection, ...connection },
      transcripts: {},
      creations: [],
    }),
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

it("#8182: only the same engine and question recover a field, until a current transcript drops it", async () => {
  const storage = memoryStorage();
  const key = questionKey(`gw-1|${TASK}`, "ask_1");
  const first = createDrafts(storage);
  await first.ready;
  first.questions.update(key, (entry) => ({ ...entry, keepOwn: true, choices: typed }));
  await first.saveBeforePairing();
  const state = connectionState("gw-2", 3);
  const chat = transcript(TASK, [], { status: "loading" });
  const again = createDrafts(storage, {
    ...state,
    get: () => ({ ...state.get(), transcripts: { [TASK]: chat } }),
  });
  again.questions.update(key, (entry) => ({
    ...entry,
    keepOwn: true,
    choices: { route: { picked: [], own: "Sunday" } },
  }));
  await again.ready;
  expect(again.questions.get(questionKey(`gw-2|${TASK}`, "ask_1")).choices).toEqual({});
  expect(again.questions.get(questionKey(`gw-1|${TASK}`, "ask_2")).choices).toEqual({});
  state.set({ gatewayId: "gw-1", target: 4 });
  expect(again.questions.get(key).choices.route?.own).toBe("Coast weekend\nSunday");
  chat.status = "ready";
  state.set({ gatewayId: "gw-1", target: 4 });
  expect(again.questions.get(key).choices).toEqual({});
  await again.saveBeforePairing();
  expect(storage.data.size).toBe(0);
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

it("#6526: an Edit's words over an emptied answer go in front of what it set aside, not in the answer", async () => {
  const drafts = createDrafts(memoryStorage());
  await drafts.ready;
  const key = `gw-1|${TASK}`;
  drafts.set(key, "", null, [], { answer: "ask_1", aside: "Earlier" });
  const edit = {
    ...{ id: "e1", message: "m1", text: "Later", chip: null, taskKeys: [] },
    ...{ files: [], quotes: [] },
  };
  expect(await drafts.keepEdit(key, edit)).toBe(true);
  expect(drafts.editEnded("e1", true)).toEqual(edit);
  expect(drafts.get(key)).toBe("");
  expect(drafts.aside(key)).toBe("Later\nEarlier");
});

it("#6319: a message taken out with a file lands with it in the write that ends its copy, also over words typed for a secret", async () => {
  for (const question of [null, { answer: "ask_1", secret: true } as const]) {
    const storage = memoryStorage();
    const drafts = createDrafts(storage);
    await drafts.ready;
    const key = `gw-1|${TASK}`;
    drafts.set(key, "hunter2", null, [], question);
    const file = { copy: "f-1", name: "notes.txt", mimeType: "text/plain", bytes: 5, at: 1 };
    const edit = {
      ...{ id: "e1", message: "m1", text: "Later", chip: null, taskKeys: [] },
      files: [{ ...file, engine: true as const }],
      quotes: [{ messageId: "m0", at: 0, text: "About 40 GB", comment: "Enough?" }],
    };
    await drafts.keepEdit(key, edit);
    // The app ends before it is over, or right after its next write.
    const during = createDrafts(memoryStorage(Object.fromEntries(storage.data)));
    await during.ready;
    expect(during.lostEdits(key)).toEqual([edit]);
    const written: string[] = [];
    const { set } = storage;
    storage.set = (at, value) => {
      written.push(value);
      return set(at, value);
    };
    drafts.editEnded("e1", true);
    const after = createDrafts(memoryStorage({ [[...storage.data.keys()][0]!]: written[0]! }));
    await after.ready;
    expect(after.lostEdits(key)).toEqual([]);
    expect(question ? after.aside(key) : after.get(key)).toBe(
      question ? "Later" : "Later\nhunter2",
    );
    expect(after.files()?.get(key)).toEqual(edit.files);
  }
});

it("#6526: an Edit the store refused is in no write after it, also one already waiting", async () => {
  const storage = memoryStorage();
  const drafts = createDrafts(storage);
  await drafts.ready;
  const key = `gw-1|${TASK}`;
  const { set } = storage;
  const written: string[] = [];
  let refuse = (_why: Error) => {};
  storage.set = (at, value) => {
    written.push(value);
    return written.length === 1 ? new Promise((_, reject) => (refuse = reject)) : set(at, value);
  };
  const edit = {
    ...{ id: "e1", message: "m1", text: "Later", chip: null, taskKeys: [] },
    ...{ files: [], quotes: [] },
  };
  const kept = drafts.keepEdit(key, edit);
  drafts.set(key, "Typed meanwhile");
  refuse(new Error("full"));
  expect(await kept).toBe(false);
  await drafts.drop(`gw-1|other`);
  expect(written.map((each) => each.includes('"edits"'))).toEqual([true, false, false]);
});

it("#6526: an Edit whose answer was lost brings back the app its message was about after a launch", async () => {
  const storage = memoryStorage();
  const first = createDrafts(storage);
  await first.ready;
  const key = `gw-1|${TASK}`;
  const edit = {
    id: "e1",
    message: "m1",
    text: "Later",
    chip: null,
    taskKeys: [],
    app: "lifts",
    files: [],
    quotes: [],
  };
  expect(await first.keepEdit(key, edit)).toBe(true);
  const next = createDrafts(storage);
  await next.ready;
  expect(next.lostEdits(key)).toEqual([edit]);
  next.editEnded("e1", true);
  expect(next.get(key)).toBe("Later");
  expect(next.app(key)).toBe("lifts");
});

it("#6319: messages whose answers were lost are asked for newest first, also after a launch", async () => {
  const storage = memoryStorage();
  const first = createDrafts(storage);
  await first.ready;
  const key = `gw-1|${TASK}`;
  const none = { chip: null, taskKeys: [], files: [], quotes: [] };
  await first.keepEdit(key, { ...none, id: "e1", message: "m1", text: "One", at: 1 });
  await first.keepEdit(key, { ...none, id: "e2", message: "m2", text: "Two", at: 2 });
  const next = createDrafts(storage);
  await next.ready;
  expect(next.lostEdits(key).map(({ text }) => text)).toEqual(["Two", "One"]);
});

it("#6319: a second try the store refuses keeps the copy from before, and none that is over meanwhile", async () => {
  const storage = memoryStorage();
  const drafts = createDrafts(storage);
  await drafts.ready;
  const key = `gw-1|${TASK}`;
  const edit = {
    ...{ id: "e1", message: "m1", text: "Later", chip: null, taskKeys: [] },
    ...{ files: [], quotes: [] },
  };
  await drafts.keepEdit(key, edit);
  drafts.editLost("e1");
  const { set } = storage;
  storage.set = () => Promise.reject(new Error("full"));
  expect(await drafts.keepEdit(key, { ...edit })).toBe(false);
  expect(drafts.lostEdits(key)).toEqual([edit]);
  const again = drafts.keepEdit(key, { ...edit });
  drafts.editEnded("e1", true);
  expect(await again).toBe(false);
  storage.set = set;
  expect(drafts.lostEdits(key)).toEqual([]);
  expect(drafts.get(key)).toBe("Later");
});

describe("words an answer set aside", () => {
  const key = `gw-1|${TASK}`;
  const held = async (storage: ReturnType<typeof memoryStorage>) => {
    const drafts = createDrafts(memoryStorage(Object.fromEntries(storage.data)));
    await drafts.ready;
    return drafts;
  };

  it("#6526: a relaunch puts a message still held in front of them, not over them or in the answer", async () => {
    const storage = memoryStorage();
    const first = createDrafts(storage);
    await first.ready;
    first.hold(key, "Sent first");
    first.set(key, "hunter2", undefined, undefined, {
      ...{ answer: "ask_1", secret: true, aside: "Taken back" },
    });
    await expect.poll(() => [...storage.data.values()].join()).toContain("Taken back");
    const drafts = await held(storage);
    expect(drafts.get(key)).toBe("");
    expect(drafts.aside(key)).toBe("Sent first\nTaken back");
    expect(drafts.returned(key)).toBe(true);
    // Nor in a secret typed before the kept drafts were read.
    const early = createDrafts(memoryStorage(Object.fromEntries(storage.data)));
    early.set(key, "hunter3", undefined, undefined, { answer: "ask_1", secret: true });
    await early.ready;
    expect(early.get(key)).toBe("hunter3");
    expect(early.secret(key)).toBe(true);
    expect(early.aside(key)).toBe("Sent first\nTaken back");
  });

  it("#6319: with two waiting and a secret typed, the app ending after Stop and settle took the second out loses neither", async () => {
    const storage = memoryStorage();
    const first = createDrafts(storage);
    await first.ready;
    first.hold(key, "First of all").sent(TASK, "m1");
    first.hold(key, "And this").sent(TASK, "m2");
    first.set(key, "hunter2", undefined, undefined, { answer: "ask_1", secret: true });
    const file = { copy: "f-1", name: "notes.txt", mimeType: "text/plain", bytes: 5, at: 1 };
    const files = [{ ...file, engine: true as const }];
    const taken = { id: "e2", message: "m2", text: "And this", chip: null, taskKeys: [] };
    expect(await first.keepEdit(key, { ...taken, files, quotes: [] })).toBe(true);
    first.editEnded("e2", true);
    await expect.poll(() => [...storage.data.values()].join()).not.toContain('"edits"');
    const drafts = await held(storage);
    expect(drafts.aside(key)).toBe("First of all\nAnd this");
    expect(drafts.files()?.get(key)).toEqual(files);
  });

  it("#8155: a refused direct message set aside during an answer still needs a recipient on relaunch", async () => {
    const storage = memoryStorage();
    const drafts = createDrafts(storage);
    await drafts.ready;
    const sent = drafts.hold(key, "First", undefined, 0, {
      kind: "bot",
      name: "June",
      botId: "june",
      insert: "@June",
      description: null,
    });
    drafts.set(key, "Tomorrow", undefined, undefined, { answer: "ask_1", aside: "For Otto" });
    sent.back();
    expect(drafts.get(key)).toBe("Tomorrow");
    expect(drafts.chip(key)).toBeNull();
    drafts.set(key, "");
    await drafts.saveBeforePairing();
    const again = await held(storage);
    again.set(key, again.aside(key), undefined, undefined, null);
    expect(again.get(key)).toBe("@June First\nFor Otto");
    expect(again.chip(key)).toMatchObject({ kind: "bot", insert: "@" });
  });

  it("#6526: a message that comes back over a typed answer joins them", async () => {
    const drafts = createDrafts(memoryStorage());
    await drafts.ready;
    const sent = drafts.hold(key, "Sent first");
    drafts.set(key, "Tomorrow", undefined, undefined, { answer: "ask_1", aside: "Typed before" });
    sent.back();
    expect(drafts.get(key)).toBe("Tomorrow");
    expect(drafts.questionId(key)).toBe("ask_1");
    expect(drafts.aside(key)).toBe("Sent first\nTyped before");
  });

  it("#6526: they outlast what is typed before the kept drafts are read, as a message or an answer", async () => {
    const storage = memoryStorage();
    const first = createDrafts(storage);
    await first.ready;
    first.set(key, "", undefined, undefined, { answer: "ask_1", aside: "Set aside" });
    await expect.poll(() => [...storage.data.values()].join()).toContain("Set aside");
    const message = createDrafts(memoryStorage(Object.fromEntries(storage.data)));
    message.set(key, "Typed early");
    await message.ready;
    expect(message.get(key)).toBe("Set aside\nTyped early");
    expect(message.questionId(key)).toBeNull();
    const answer = createDrafts(memoryStorage(Object.fromEntries(storage.data)));
    answer.set(key, "Typed early", undefined, undefined, "ask_1");
    await answer.ready;
    expect(answer.get(key)).toBe("Typed early");
    expect(answer.aside(key)).toBe("Set aside");
  });

  it("#6526: they outlast words typed before the connection named its gateway", async () => {
    const state = connectionState(null, 3);
    const drafts = createDrafts(memoryStorage(), state as never);
    await drafts.ready;
    drafts.set(key, "", undefined, undefined, { answer: "ask_1", aside: "Set aside" });
    drafts.set(draftKey(state.get().connection, TASK), "Typed unnamed");
    state.set({ gatewayId: "gw-1", target: 3 });
    expect(drafts.get(key)).toBe("");
    expect(drafts.aside(key)).toBe("Set aside\nTyped unnamed");
  });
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

it("#8155: loading a draft, refusing a send and relaunching keep answers separate from messages", async () => {
  const key = `gw-1|${TASK}`;
  const june = {
    kind: "bot",
    name: "June",
    botId: "june",
    insert: "@June",
    description: null,
  } as const;
  const kinds = ["plain", "direct", "answer", "secret"] as const;
  type Kind = (typeof kinds)[number];
  const question = (kind: Kind) =>
    kind === "secret"
      ? { answer: "private", secret: true as const }
      : kind === "answer"
        ? "ask_1"
        : null;
  const chip = (kind: Kind) => (kind === "direct" ? june : null);
  const type = (drafts: ReturnType<typeof createDrafts>, kind: Kind, words: string) =>
    drafts.set(key, words, chip(kind), undefined, question(kind));

  for (const first of kinds)
    for (const second of kinds) {
      // Only messages leave the box on Send. An answer stays there until accepted.
      const paths = ["load", "reload", ...(question(first) ? [] : ["refused", "relaunch"])];
      for (const via of paths) {
        const storage = memoryStorage();
        const writes: string[] = [];
        const { set } = storage;
        storage.set = (at, value) => {
          writes.push(value);
          return set(at, value);
        };
        const before = createDrafts(storage);
        await before.ready;
        const one = first + " one";
        const two = second + " two";
        let drafts = before;
        if (via === "load" || via === "reload") {
          type(before, first, one);
          await before.saveBeforePairing();
          drafts = createDrafts(storage);
          type(drafts, second, two);
          await drafts.ready;
          if (via === "reload") {
            await drafts.saveBeforePairing();
            drafts = createDrafts(storage);
            await drafts.ready;
          }
        } else {
          const held = before.hold(key, one, undefined, 0, chip(first));
          type(before, second, two);
          if (via === "refused") held.back();
          else {
            await before.saveBeforePairing();
            drafts = createDrafts(storage);
            await drafts.ready;
          }
        }
        const label = [first, second, via].join(" / ");
        const parts = [
          // A newer answer to another question leaves the older words in the message.
          {
            kind: first === "answer" && second === "secret" ? ("plain" as const) : first,
            text: one,
          },
          { kind: second, text: two },
        ].filter(
          ({ kind, text }) =>
            kind !== "secret" || (text === two && (via === "load" || via === "refused")),
        );
        const messages = parts.filter(({ kind }) => !question(kind));
        const answers = parts.filter(({ kind }) => question(kind));
        const current = answers.at(-1);
        if (current) {
          expect.soft(drafts.chip(key), label).toBeNull();
          expect
            .soft(drafts.questionId(key), label)
            .toBe(current.kind === "secret" ? "private" : "ask_1");
          expect.soft(drafts.get(key), label).toBe(
            answers
              .filter((a) => a.kind === current.kind)
              .map((a) => a.text)
              .join("\n"),
          );
          expect
            .soft(drafts.aside(key), label)
            .toBe(
              messages.map((m) => (m.kind === "direct" ? "@June " + m.text : m.text)).join("\n"),
            );
          await drafts.saveBeforePairing();
          drafts.set(key, "");
        }
        const parked = drafts.aside(key);
        if (parked) drafts.set(key, parked, undefined, undefined, null);
        if (messages.length) {
          expect.soft(drafts.questionId(key), label).toBeNull();
          for (const m of messages) expect.soft(drafts.get(key), label).toContain(m.text);
          if (messages.some((m) => m.kind === "direct")) {
            expect.soft(drafts.chip(key)?.kind, label).toBe("bot");
            if (parked || messages.some((m) => m.kind === "plain"))
              expect.soft(drafts.chip(key)?.botId, label).toBeUndefined();
            else expect.soft(drafts.chip(key)?.botId, label).toBe("june");
          } else expect.soft(drafts.chip(key), label).toBeNull();
        }
        await drafts.saveBeforePairing();
        expect.soft(writes.join(""), label).not.toMatch(/secret (one|two)/);
      }
    }
});

// What is typed and not yet done is kept as a message's draft is (#4124): in the browser's storage,
// so a restart loses none. Each is read again from a fresh copy of its modules, as a start does.
// Every name is made up.
import { afterAll, beforeEach, expect, it, vi } from "vitest";

const storage = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (key: string) => storage.get(key) ?? null,
  setItem: (key: string, value: string) => void storage.set(key, value),
  removeItem: (key: string) => void storage.delete(key),
  key: (at: number) => [...storage.keys()][at] ?? null,
  get length() {
    return storage.size;
  },
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  storage.clear();
  vi.resetModules();
});
const DAY = 24 * 60 * 60_000;
const start = async <T>(load: () => Promise<T>) => {
  vi.resetModules();
  return load();
};

it("#4124: what was typed for a new bot is there after a restart, once, until the bot is made", async () => {
  const load = () => import("../src/bots/first-request.ts");
  const at = await start(load);
  // The name first setup suggests is nobody's words.
  at.keepTyped({ name: "Juniper", job: "" }, "e1");
  expect(storage.size).toBe(0);
  at.keepTyped({ name: "Moss", job: "Waters the beds", request: "Start with bed 3" }, "e1");
  // This start has it in its own form already.
  expect(at.takeTyped("e1")).toBeNull();
  const typed = { name: "Moss", job: "Waters the beds", request: "Start with bed 3" };
  const next = await start(load);
  // Read once, by the first form that opens.
  expect(next.openedDraft([], "e1", "home-1")).toEqual({
    ...{ draft: { ...typed, homeId: "home-1" }, step: "look" },
  });
  expect(next.takeTyped("e1")).toBeNull();
  // Another bot was made: these words weren't its.
  next.typedMade({ ...typed, name: "Fern" }, "e1");
  expect(storage.size).toBe(1);
  next.typedMade(typed, "e1");
  expect(storage.size).toBe(0);
  expect((await start(load)).openedDraft([], "e1")).toBeNull();
  storage.set("clawtrate.draft.kept/engine:e1|new-bot", `${Date.now()} {"name":7}`);
  expect((await start(load)).takeTyped("e1")).toBeNull();
});

it("#6461: first setup keeps a model on its own engine without saving consent or losing a later choice", async () => {
  const load = () => import("../src/bots/first-request.ts");
  const draft = { name: "Juniper", firstOpenCodeModel: "opencode/demo-free" };
  const at = await start(load);
  at.keepTyped({ ...draft, freeModelChoice: "chosen" }, "e1");
  at.typedMade({ ...draft, firstOpenCodeModel: "opencode/other-free" }, "e1");
  const next = await start(load);
  expect(next.takeTyped("e2")).toBeNull();
  expect(next.takeTyped("e1")).toEqual({
    name: "",
    job: "",
    request: "",
    firstOpenCodeModel: draft.firstOpenCodeModel,
  });
  next.typedMade(draft, "e1");
  expect(storage.size).toBe(0);
});

it("#6564: a choice to be asked first comes back after a restart with the words typed for that bot", async () => {
  const load = () => import("../src/bots/first-request.ts");
  const at = await start(load);
  const typed = { name: "Moss", job: "Waters the beds", request: "", permissions: "ask" };
  at.keepTyped(typed, "e1");
  const next = await start(load);
  expect(next.openedDraft([], "e1", "home-1")).toMatchObject({ draft: typed });
  storage.set(
    "clawtrate.draft.kept/engine:e1|new-bot",
    `${Date.now()} ${JSON.stringify({ ...typed, permissions: "other" })}`,
  );
  expect((await start(load)).takeTyped("e1")).not.toHaveProperty("permissions");
});

it("#6564: a choice to be asked first comes back after a restart with nothing typed, and goes once it is taken back", async () => {
  const load = () => import("../src/bots/first-request.ts");
  // First setup's suggested name is nobody's words; New bot's name is empty.
  for (const name of ["Juniper", ""]) {
    const asks = { name, job: "", request: "", permissions: "ask" };
    (await start(load)).keepTyped(asks, "e1");
    expect((await start(load)).openedDraft([], "e1", "home-1")).toEqual({
      ...{ draft: { ...asks, name: "", homeId: "home-1" }, step: "look" },
    });
    const next = await start(load);
    expect(next.takeTyped("e1")).toMatchObject({ permissions: "ask" });
    next.keepTyped({ ...asks, permissions: "full" }, "e1");
    expect(storage.size).toBe(0);
  }
});

it("#6564: a bot made as it opened never takes a choice to be asked first made since", async () => {
  const load = () => import("../src/bots/first-request.ts");
  const at = await start(load);
  const sent = { name: "Moss", job: "Waters the beds", request: "" };
  at.keepTyped({ ...sent, permissions: "ask" }, "e1");
  at.typedMade(sent, "e1");
  at.typedMade({ ...sent, permissions: "full" }, "e1");
  expect((await start(load)).takeTyped("e1")).toEqual({ ...sent, permissions: "ask" });
  // Never chosen and chosen as it opens are the same bot.
  const next = await start(load);
  next.keepTyped({ ...sent, permissions: "full" }, "e1");
  next.typedMade(sent, "e1");
  expect(storage.size).toBe(0);
});

it("#4124: a new bot's words go with it to another computer, and stay for the first while it isn't known which engine that one has", async () => {
  const load = () => import("../src/bots/first-request.ts");
  const at = await start(load);
  const typed = { name: "Moss", job: "Waters the beds", request: "" };
  expect(at.moveTyped(typed, "e1", null)).toBe("e1");
  expect(at.moveTyped({ ...typed, request: "Start with bed 3" }, "e1", null)).toBe("e1");
  const offline = await start(load);
  expect(offline.takeTyped("e1")).toEqual({ ...typed, request: "Start with bed 3" });
  expect(offline.moveTyped(typed, "e1", "e2")).toBe("e2");
  const next = await start(load);
  expect(next.takeTyped("e1")).toBeNull();
  expect(next.takeTyped("e2")).toEqual(typed);
});

it("#4124: a message that answers a secret question stays in memory until its field is empty", async () => {
  const load = () => import("../src/kept-drafts.ts");
  const at = await start(load);
  at.writeDraft("engine:e1|beds", "The key is");
  expect(storage.size).toBe(1);
  at.writeDraft("engine:e1|beds", "made-up-gate-k", true);
  expect(storage.size).toBe(0);
  // Its question was answered elsewhere: part of the key is still in the field.
  at.writeDraft("engine:e1|beds", "made-up-gate");
  expect(storage.size).toBe(0);
  expect(at.readDraft("engine:e1|beds")).toBe("made-up-gate");
  at.writeDraft("engine:e1|beds", "");
  at.writeDraft("engine:e1|beds", "Which bed?");
  expect([...storage.values()]).toEqual(["Which bed?"]);
});

it("#4124: notes on a page, sent or being written, are there after a restart", async () => {
  const load = () => import("../src/work/page-edits.ts");
  const part = (id: number) => ({ id, kind: "heading", label: `Bed ${id}` }) as const;
  const at = await start(load);
  at.addEdit("v1", part(1), "Shorter");
  at.pickPart("v1", part(2));
  at.writeDraft("v1", "Move it up");
  const next = await start(load);
  expect(next.editsOf("v1")).toMatchObject([{ text: "Shorter", part: part(1) }]);
  expect(next.draftOf("v1")).toMatchObject({ text: "Move it up", part: part(2) });
  // One added now is apart from those.
  next.addEdit("v1", part(3), "Bolder");
  expect(new Set(next.editsOf("v1").map(({ id }) => id)).size).toBe(2);
  next.clearEdits("v1");
  next.dropDraft("v1");
  expect(storage.size).toBe(0);
});

it("#4124: a theme's description being written is there after a restart, and goes once it is cleared", async () => {
  const load = () => import("../src/appearance/designer/session.ts");
  const bridge = () => ({ invoke: async () => null }) as never;
  const at = (await start(load)).designerSession(bridge());
  at.type("Moss on wet stone");
  const next = (await start(load)).designerSession(bridge());
  expect(next.get().question).toBe("Moss on wet stone");
  // Put by for a new theme, it still counts.
  next.startNew();
  expect(next.get().question).toBe("");
  const third = (await start(load)).designerSession(bridge());
  expect(third.get().question).toBe("Moss on wet stone");
  third.type("");
  expect(storage.size).toBe(0);
});

it("#4124: a question's answers not sent are there after a restart, and nothing else is read as one", async () => {
  const load = () => import("../src/cards/kept-answers.ts");
  const open = ({ keptAnswers, recordOf }: Awaited<ReturnType<typeof load>>) =>
    keptAnswers<Record<string, string>>(
      "question",
      (answers) => Object.values(answers).some(Boolean),
      (value) => recordOf(value, (each): each is string => typeof each === "string"),
    );
  const at = open(await start(load));
  at.set("engine:e1|beds|q1", { water: "At dawn" });
  const next = open(await start(load));
  expect(next.get("engine:e1|beds|q1")).toEqual({ water: "At dawn" });
  expect(next.get("engine:e1|beds|q2")).toBeUndefined();
  next.set("engine:e1|beds|q1", { water: "" });
  expect(storage.size).toBe(0);
  storage.set("clawtrate.draft.kept/q3|question", `${Date.now()} {"water":7}`);
  storage.set("clawtrate.draft.kept/q4|question", `${Date.now()} [`);
  const last = open(await start(load));
  expect([last.get("q3"), last.get("q4")]).toEqual([undefined, undefined]);
});

it("#4124: a new bot whose Create went out as the app quit isn't offered again once it is there", async () => {
  const load = () => import("../src/bots/first-request.ts");
  const typed = { name: "", job: "Waters the beds", request: "" };
  (await start(load)).keepTyped(typed, "e1", "Gardener");
  expect((await start(load)).takeTyped("e1", [{ name: "Moss" }])).toEqual(typed);
  expect((await start(load)).takeTyped("e1", [{ name: "Gardener" }])).toBeNull();
  expect(storage.size).toBe(0);
});

it("#4124: what was typed for a new bot on one computer never stands in another's form, and waits for its own", async () => {
  const load = () => import("../src/bots/first-request.ts");
  const typed = { name: "Gardener", job: "Waters the beds", request: "" };
  (await start(load)).keepTyped(typed, "e1", "Gardener");
  const at = await start(load);
  expect(at.takeTyped("e2")).toBeNull();
  expect(at.openedDraft([], "e2", "home-2")).toBeNull();
  expect(at.takeTyped(null)).toBeNull();
  // What is typed there is that one's own, and a bot of the name there says nothing of this one.
  at.keepTyped({ ...typed, name: "Fern" }, "e2");
  expect(at.takeTyped("e2", [{ name: "Gardener" }])).toBeNull();
  at.keepTyped(null, "e2");
  expect(storage.size).toBe(1);
  // In the same start too, once its own engine is in use.
  expect(at.takeTyped("e1")).toEqual(typed);
  expect((await start(load)).takeTyped("e1")).toEqual(typed);
});

it("#4124: notes applied are followed after a restart: gone once their page is there, never sent again", async () => {
  const load = () => import("../src/work/page-edits.ts");
  const part = { id: 1, kind: "heading", label: "Beds" } as const;
  const at = await start(load);
  at.addEdit("v1", part, "Shorter", undefined, "engine:e1|beds");
  const run = at.startEditRun("v1", { items: [] })!;
  at.settleEditRun(run, { messageId: "m1" });
  const page = (artifactId: string, updates?: string) => ({
    ...{ artifactId, name: "Beds.html", mimeType: "application/vnd.clawtrate.page", sizeBytes: 1 },
    ...(updates === undefined ? {} : { updates }),
  });
  const next = await start(load);
  expect(next.editRunOf("v1")).toMatchObject({ messageId: "m1", held: true });
  const files = [page("v1"), page("v2", "v1")];
  next.meetVersions(files);
  next.startVersion("v2");
  const row = { timestamp: null, blocks: [], model: null };
  next.followEditRuns(
    "v2",
    {
      status: "ready",
      outbox: [],
      items: [
        { ...row, id: "a", role: "assistant", files: [files[0]] },
        { ...row, id: "m1", role: "user" },
        { ...row, id: "b", role: "assistant", files: [files[1]], runId: "t1" },
      ],
      runs: [{ id: "t1", anchorItemId: "m1", state: "completed" }],
    } as never,
    true,
  );
  expect(next.editsOf("v2")).toEqual([]);
  expect(storage.size).toBe(0);
  // One whose send never answered holds nothing: the person has their notes back.
  const third = await start(load);
  third.addEdit("v1", part, "Shorter", undefined, "engine:e1|beds");
  third.startEditRun("v1", { items: [] });
  const last = await start(load);
  expect(last.editRunOf("v1")).toBeNull();
  expect(last.editsOf("v1")).toHaveLength(1);
});

it("#4124: words left alone go 30 days after their last change, as the app opens", async () => {
  const load = () => import("../src/kept-drafts.ts");
  vi.useFakeTimers({ now: 1_000 * DAY });
  try {
    const at = await start(load);
    at.keepWords("engine:e1|beds|q1|question", "At dawn");
    at.keepWords("theme-question", "Moss");
    vi.setSystemTime(1_020 * DAY);
    // Read or kept as they are, they are no newer; changed, they are.
    at.keepWords("engine:e1|beds|q1|question", "At dawn");
    at.keepWords("theme-question", "Moss on wet stone");
    vi.setSystemTime(1_031 * DAY);
    const next = await start(load);
    expect(next.wordKeys()).toEqual(["theme-question"]);
    expect(storage.size).toBe(1);
    // A message's draft has its chat, and stays with it.
    next.writeDraft("engine:e1|beds", "Water");
    vi.setSystemTime(1_100 * DAY);
    const last = await start(load);
    expect(last.wordKeys()).toEqual([]);
    expect(last.readDraft("engine:e1|beds")).toBe("Water");
    expect(storage.size).toBe(1);
  } finally {
    vi.useRealTimers();
  }
});

/** Something typed in each place, for `task` of a bot of `engineId`. */
async function typeAll(engineId: string, botId: string, task: string) {
  const { writeDraft, keepWords } = await import("../src/kept-drafts.ts");
  const home = `engine:${engineId}|${task}`;
  writeDraft(home, "Water");
  storage.set(`clawtrate.draft-tasks.${home}`, "[]");
  writeDraft(JSON.stringify([`engine:${engineId}`, botId, task, "m1"]), "And the roses");
  keepWords(`${home}|q1|question`, "At dawn");
  const notes = await import("../src/work/page-edits.ts");
  notes.addEdit(`${task}-page`, { id: 1, kind: "heading", label: "Beds" }, "Up", undefined, home);
  writeDraft(`engine:${engineId}|knowledge:${botId}`, '{"text":"Bed 3"}');
  writeDraft(`engine:${engineId}|skill-edit:${botId}/tides`, '{"text":"Low"}');
  storage.set(`clawtrate.instructions-draft.${engineId}\n${botId}`, "{}");
}
const left = (word: string) => [...storage.keys()].filter((key) => key.includes(word));

it("#4124: removing a computer takes along all that was typed for it, and nothing of another's", async () => {
  await start(async () => {});
  await typeAll("e1", "moss", "beds");
  await typeAll("e10", "fern", "pond");
  const { keepTyped } = await import("../src/bots/first-request.ts");
  const { engineToForget, forgetComputer } = await import("../src/bots/forget-typed.ts");
  keepTyped({ name: "Ivy" }, "e1");
  const others = left("e10").length;
  const homes = [
    { id: "a", gatewayId: "e1" },
    { id: "b", gatewayId: "e10" },
  ];
  forgetComputer(engineToForget("a", homes, null));
  expect(left("e10")).toHaveLength(others);
  expect(storage.size).toBe(others);
  const notes = await import("../src/work/page-edits.ts");
  expect(notes.editsOf("beds-page")).toEqual([]);
  expect(notes.editsOf("pond-page")).toHaveLength(1);
  // The same engine added twice is still here once one of the two goes.
  expect(engineToForget("a", [...homes, { id: "c", gatewayId: "e1" }], null)).toBeNull();
  // The one in use, where no list names it; one never reached is of no engine known here.
  expect(engineToForget(undefined, undefined, "e1")).toBe("e1");
  expect(engineToForget("d", [{ id: "d" }], "e1")).toBeNull();
  // One that ended this session, or is offline: the engine the host keeps for it.
  const ended = { id: "f", gatewayId: null, engineId: "e3" };
  expect(engineToForget("f", [...homes, ended], "e1")).toBe("e3");
  expect(engineToForget("f", [...homes, ended, { id: "g", gatewayId: "e3" }], null)).toBeNull();
});

it("#4124: a deleted bot takes along what was typed for it and its tasks, at the next start while Undo can bring it back", async () => {
  const load = () => import("../src/bots/forget-typed.ts");
  let at = await start(load);
  await typeAll("e1", "moss", "beds");
  await typeAll("e1", "fern", "pond");
  const each = storage.size / 2;
  at.forgetBot("e1", "moss", ["beds"]);
  expect(storage.size).toBe(each);
  expect([...left("beds"), ...left("moss")]).toEqual([]);
  // With Undo it is all there until the app starts again.
  at.endGone("e1", [{ id: "fern" }]);
  at.forgetBotLater("e1", "fern", ["pond"]);
  at.endGone("e1", []);
  expect(storage.size).toBe(each + 1);
  // Put back, it keeps them.
  at = await start(load);
  at.endGone("e1", [{ id: "fern" }]);
  expect(storage.size).toBe(each);
  at.forgetBotLater("e1", "fern", ["pond"]);
  at = await start(load);
  at.endGone("e1", []);
  expect(storage.size).toBe(0);
  // One deleted from another device: what was typed in its Settings goes too.
  await typeAll("e1", "ivy", "wall");
  at = await start(load);
  at.endGone("e2", []);
  expect(left("ivy")).not.toEqual([]);
  at.endGone("e1", []);
  expect(left("knowledge:ivy")).toEqual([]);
  expect(left("skill-edit:ivy")).toEqual([]);
  // The replies typed in its threads name it, and so its tasks.
  expect([...left("ivy"), ...left("wall")]).toEqual([]);
});

it("#4124: a note of a deleted bot that isn't one this app wrote takes nothing along and stops nothing", async () => {
  const load = () => import("../src/bots/forget-typed.ts");
  for (const note of ['{"tasks":["beds"]}', "[", "7", "null"]) {
    const at = await start(load);
    storage.set("clawtrate.draft.engine:e1|beds", "Water at dawn");
    storage.set("clawtrate.draft.engine:e1|gone:moss", note);
    expect(() => at.endGone("e1", [])).not.toThrow();
    expect([...storage.keys()]).toEqual(["clawtrate.draft.engine:e1|beds"]);
  }
});

it("#4124: a deleted task takes along its own draft, answers and notes only, and a removed skill the change typed over it", async () => {
  await start(async () => {});
  await typeAll("e1", "moss", "beds");
  await typeAll("e1", "moss", "beds2");
  const { forgetWords } = await import("../src/kept-drafts.ts");
  const { forgetSkillEdit } = await import("../src/bots/page-drafts.ts");
  const before = storage.size;
  forgetWords("e1", "beds");
  // The message's draft and its linked tasks, the reply in a thread, the answer and the note.
  expect(before - storage.size).toBe(5);
  expect(left("beds2")).toHaveLength(5);
  forgetSkillEdit("e1", "moss", "tide");
  expect(left("skill-edit")).toHaveLength(1);
  forgetSkillEdit("e1", "moss", "tides");
  expect(left("skill-edit")).toEqual([]);
});

it("#4124: the change typed over a removed skill is never shown over another of its name, and goes with a skill no longer there", async () => {
  await start(async () => {});
  const { anotherSkill, forgetSkillEdits } = await import("../src/bots/page-drafts.ts");
  const began = { made: "100", revision: "a" };
  // The same skill, changed since or put back by Undo.
  expect(anotherSkill(began, { made: "100", revision: "b" })).toBe(false);
  expect(anotherSkill(began, { made: "200", revision: "b" })).toBe(true);
  // An engine from before says no `made`.
  expect(anotherSkill(began, { revision: "b" })).toBe(false);
  expect(anotherSkill({ revision: "a" }, { made: "200", revision: "b" })).toBe(false);
  const { writeDraft } = await import("../src/kept-drafts.ts");
  for (const of of ["moss/tides", "moss/tide", "/shared-1"])
    for (const engine of ["e1", "e2"]) writeDraft(`engine:${engine}|skill-edit:${of}`, "{}");
  forgetSkillEdits("e1", (of) => of !== "moss/tides");
  expect(left("moss/tides")).toEqual(["clawtrate.draft.engine:e2|skill-edit:moss/tides"]);
  expect(storage.size).toBe(5);
});

it("#4124: the answer to a question its program marks secret stays in memory, and goes as any answer does", async () => {
  await start(async () => {});
  const { keptAnswers } = await import("../src/cards/kept-answers.ts");
  const { dropDrafts, unkeptDrafts } = await import("../src/kept-drafts.ts");
  const answers = keptAnswers<{ own: string }>(
    "question",
    ({ own }) => own !== "",
    (value): value is { own: string } => typeof (value as { own?: unknown })?.own === "string",
  );
  const at = "engine:e1|beds|q1";
  answers.set(at, { own: "made-up-key-0123456789" }, true);
  expect(storage.size).toBe(0);
  // Its card away and back: still there, and a restart would end it.
  expect(answers.get(at)).toEqual({ own: "made-up-key-0123456789" });
  expect([...unkeptDrafts().keys()]).toEqual([`kept/${at}|question`]);
  answers.delete(at);
  expect([answers.get(at), unkeptDrafts().size]).toEqual([undefined, 0]);
  answers.set(at, { own: "made-up-key-0123456789" }, true);
  dropDrafts((key) => key.includes("e1"));
  expect([answers.get(at), unkeptDrafts().size, storage.size]).toEqual([undefined, 0, 0]);
});

it("#4124: a note on a page takes no id that a request still on its way carries", async () => {
  const load = () => import("../src/work/page-edits.ts");
  const part = { id: 1, kind: "heading", label: "Beds" } as const;
  const at = await start(load);
  at.addEdit("v1", part, "Shorter");
  at.addEdit("v1", part, "Bolder");
  const run = at.startEditRun("v1", { items: [] })!;
  at.settleEditRun(run, { messageId: null });
  const [, newest] = at.editsOf("v1");
  at.removeEdit(newest!.id);
  const next = await start(load);
  next.addEdit("v1", part, "Move it up");
  const ids = next.editsOf("v1").map(({ id }) => id);
  expect(run.notes.has(newest!.id)).toBe(true);
  expect(ids).toHaveLength(2);
  expect(ids).not.toContain(newest!.id);
});

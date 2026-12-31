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

/** New bot's store of forms, as a start reads it. */
const forms = () => import("../src/bots/bot-forms.ts");
const OLD = "clawtrate.draft.kept/engine:e1|new-bot";

it("#4124: what was typed for a new bot is there after a restart, once, until the bot is made", async () => {
  const at = await start(forms);
  // The name first setup suggests is nobody's words.
  at.saveForm("e1", { id: "a", name: "Juniper", job: "" });
  expect(storage.size).toBe(0);
  const typed = { id: "a", name: "Moss", job: "Waters the beds", request: "Start with bed 3" };
  at.saveForm("e1", typed);
  // This start has it in its own form already.
  expect(at.takeForm("e1")).toBeNull();
  vi.resetModules();
  const next = await forms();
  const { openedDraft } = await import("../src/bots/first-request-window.ts");
  // Read once, by the first form that opens.
  expect(openedDraft("e1", "home-1")).toEqual({
    ...{ draft: { ...typed, at: expect.any(Number), homeId: "home-1" }, step: "look" },
  });
  expect(next.takeForm("e1")).toBeNull();
  // Another bot was made: these words weren't its.
  next.endForm("e1", "b");
  next.endForm("e2", "a");
  expect(storage.size).toBe(1);
  next.endForm("e1", "a");
  expect(storage.size).toBe(0);
  expect((await start(forms)).takeForm("e1")).toBeNull();
});

it("#7892: creating a bot in either window keeps the other window’s edits after a restart", async () => {
  for (const firstCreates of [true, false]) {
    storage.clear();
    const first = await start(forms);
    const initial = { id: "a", name: "Moss", job: "Waters the beds", request: "Water the roses" };
    first.saveForm("e1", initial);
    const second = await start(forms);
    expect(second.takeForm("e1")).toMatchObject(initial);
    const other = { ...initial, name: "Fern", request: "Water the ferns" };
    second.saveForm("e1", other);
    const changed = { ...initial, job: "Keeps the roses healthy" };
    if (!firstCreates) first.saveForm("e1", changed);
    const creating = firstCreates ? first : second;
    const sent = firstCreates ? initial : other;
    const left = firstCreates ? other : changed;
    const create = { id: "c1", provider: "codex", request: sent.request };
    creating.pressForm("e1", sent, create);
    const restarted = await start(forms);
    const [pressed] = restarted.pressedForms("e1");
    expect(pressed).toMatchObject({ name: sent.name, create });
    const kept = restarted.takeForm("e1");
    expect(kept).toMatchObject({ name: left.name, job: left.job, request: left.request });
    expect(kept?.id).not.toBe(pressed!.id);
    creating.endForm("e1", sent.id);
    const again = await start(forms);
    expect(again.pressedForms("e1")).toEqual([]);
    expect(again.takeForm("e1")).toEqual(kept);
    expect(again.takeForm("e1")).toBeNull();
  }
});

it("#7892: returning to a computer in the same window opens the edits another window kept there", async () => {
  for (const editBeforeMoving of [false, true]) {
    storage.clear();
    const first = await start(forms);
    const original = { id: "a", name: "Moss", request: "Water the roses" };
    first.saveForm("e1", original);
    const second = await start(forms);
    expect(second.takeForm("e1")).toMatchObject(original);
    const edited = { ...original, name: "Fern", request: "Water the ferns" };
    second.saveForm("e1", edited);

    // Move the open draft, then finish it on the second computer.
    const moved = editBeforeMoving ? { ...original, job: "Tends the roses" } : original;
    if (editBeforeMoving) first.saveForm("e1", moved);
    first.saveForm("e2", moved);
    first.endForm("e1", original.id);
    first.pressForm("e2", moved, { id: "c1", provider: "codex", request: original.request });
    first.endForm("e2", original.id);

    const back = first.takeForm("e1");
    expect(back).toMatchObject(edited);
    first.saveForm("e1", { ...back!, job: "Tends the beds" });
    expect((await start(forms)).takeForm("e1")).toMatchObject({ ...edited, job: "Tends the beds" });
  }
});

it("#7892: a later edit in another window leaves an unanswered Create and its request under their original ids", async () => {
  const first = await start(forms);
  const draft = { id: "a", name: "Moss", request: "Water the roses" };
  first.saveForm("e1", draft);
  const second = await start(forms);
  expect(second.takeForm("e1")).toMatchObject(draft);
  const create = { id: "c1", provider: "codex", request: draft.request };
  first.pressForm("e1", draft, create);
  second.saveForm("e1", { ...draft, name: "Fern", request: "Water the ferns" });
  const again = await start(forms);
  expect(again.pressedForms("e1")).toEqual([expect.objectContaining({ ...draft, create })]);
  expect(again.takeForm("e1")).toMatchObject({ name: "Fern", request: "Water the ferns" });
});

it("#6461: first setup keeps a model on its own engine without saving consent or losing a later choice", async () => {
  const draft = { id: "a", name: "Juniper", firstOpenCodeModel: "opencode/demo-free" };
  (await start(forms)).saveForm("e1", { ...draft, freeModelChoice: "chosen" });
  expect([...storage.values()].join()).not.toContain("freeModelChoice");
  const next = await start(forms);
  expect(next.takeForm("e2")).toBeNull();
  expect(next.takeForm("e1")).toEqual({
    ...{ ...draft, name: "", job: "", request: "", at: expect.any(Number) },
  });
  next.saveForm("e1", { ...draft, firstOpenCodeModel: "opencode/other-free" });
  expect((await start(forms)).takeForm("e1")).toMatchObject({
    firstOpenCodeModel: "opencode/other-free",
  });
});

it("#6564: a choice to be asked first comes back after a restart, with words or none, and goes once it is taken back", async () => {
  // First setup's suggested name is nobody's words; New bot's name is empty.
  for (const [name, job] of [
    ["Moss", "Waters the beds"],
    ["Juniper", ""],
    ["", ""],
  ] as const) {
    const asks = { id: "a", name, job, permissions: "ask" };
    (await start(forms)).saveForm("e1", asks);
    const next = await start(forms);
    expect(next.takeForm("e1")).toMatchObject({ id: "a", permissions: "ask" });
    next.saveForm("e1", { ...asks, permissions: "full" });
    expect(storage.size).toBe(job === "" ? 0 : 1);
    storage.clear();
  }
  (await start(forms)).saveForm("e1", { id: "a", name: "Moss", permissions: "other" });
  expect((await start(forms)).takeForm("e1")).not.toHaveProperty("permissions");
});

it("#7101: a job the person wrote, a subscription they chose and starters they ticked come back with every field empty", async () => {
  const { chooseJob } = await import("../src/bots/job-ideas.ts");
  const research = chooseJob({ job: "" }, "Research");
  const wrote = chooseJob({ ...research, job: "Look up seed prices." }, "");
  expect(wrote.job).toBe("");
  for (const has of [
    wrote,
    { account: "codex:work", model: "default", effort: null },
    {
      account: "codex:codex",
      preset: true,
      picked: { provider: "codex", model: "m", effort: null },
    },
    { starters: ["sol"] },
  ]) {
    storage.clear();
    const at = await start(forms);
    const form = { id: "a", name: "", job: "", ...has };
    expect(at.isBlank(form)).toBe(false);
    at.saveForm("e1", form);
    const next = await start(forms);
    const back = next.takeForm("e1");
    expect(back).toMatchObject(has);
    // As it came back, so it stays, and with that taken away nothing is left.
    next.saveForm("e1", back!);
    expect(storage.size).toBe(1);
    next.saveForm("e1", { id: "a", name: "", job: "", starters: [] });
    expect(storage.size).toBe(0);
  }
});

it("#7101: a form nobody touched, or that was only filled in with suggestions, keeps nothing", async () => {
  const { chooseJob } = await import("../src/bots/job-ideas.ts");
  const looked = chooseJob(chooseJob(chooseJob({ job: "" }, "Research"), "Daily brief"), "");
  for (const has of [
    {},
    looked,
    // What the field shows counts, not what stood there before.
    { jobs: { selected: "Research", saved: { Research: "Look up seed prices." } } },
    { account: "codex:codex", preset: true, model: "default", effort: null },
    { start: "codex:codex", named: "Your ChatGPT plan", account: null },
    { starters: [] },
  ]) {
    const at = await start(forms);
    const form = { id: "a", name: "", job: "", ...has };
    at.saveForm("e1", form);
    expect([at.isBlank(form), storage.size]).toEqual([true, 0]);
  }
  // Beside words of the person's it is kept as the suggestion it was.
  (await start(forms)).saveForm("e1", {
    id: "a",
    name: "Moss",
    account: "codex:codex",
    preset: true,
  });
  expect((await start(forms)).takeForm("e1")).toMatchObject({ preset: true });
});

it("#4124: a new bot's form goes with it to another computer under its own id", async () => {
  const at = await start(forms);
  const typed = { id: "a", name: "Moss", job: "Waters the beds", request: "" };
  at.saveForm("e1", typed);
  at.saveForm("e2", typed);
  at.endForm("e1", "a");
  const next = await start(forms);
  expect(next.takeForm("e1")).toBeNull();
  expect(next.takeForm("e2")).toMatchObject(typed);
});

it("#6638: a form is whole after every start: its words, picture, permission, subscription, model and effort", async () => {
  const { firstChoice } = await import("@clawtrate/core");
  const whole = {
    ...{ id: "a", name: "Moss", job: "Waters the beds", request: "Start with bed 3" },
    ...{ permissions: "ask", account: "opencode:opencode", model: "opencode/fern-free" },
    ...{ start: "codex:work", named: "OpenCode" },
    ...{ firstOpenCodeModel: "opencode/fern-free", firstOpenCodeEffort: "low" },
    ...{ effort: "low", starters: ["sol"], jobs: { selected: "Gardener", saved: { "": "Beds" } } },
    picked: { provider: "opencode", model: "opencode/fern-free", effort: "low", typed: true },
    picture: { choice: firstChoice("clawling", "blue"), upload: null },
    create: { id: "c1", provider: "opencode", request: "Start with bed 3" },
  };
  const { create, ...form } = whole;
  const at = await start(forms);
  at.pressForm("e1", form, create);
  // What a screen holds beside it isn't kept, nor a yes to free models.
  at.saveForm("e1", { ...form, chosenOn: { target: 1 }, freeModelChoice: "chosen" });
  const asked = await start(forms);
  expect(asked.takeForm("e1")).toBeNull();
  expect(asked.pressedForms("e1")).toEqual([{ ...whole, at: expect.any(Number) }]);
  asked.freeForm("e1", "a");
  for (let each = 0; each < 3; each += 1) {
    const next = await start(forms);
    expect(next.pressedForms("e1")).toEqual([]);
    expect(next.takeForm("e1")).toEqual({ ...form, at: expect.any(Number) });
    if (each === 1) next.saveForm("e1", form);
  }
  expect([...storage.values()].join()).not.toMatch(/freeModelChoice|chosenOn/);
});

it("#6638: two forms that say the same are two: what becomes of one leaves the other whole", async () => {
  const same = { job: "Waters the beds", request: "Start with bed 3" };
  const at = await start(forms);
  at.pressForm(
    "e1",
    { ...same, id: "a", name: "Moss", permissions: "ask" },
    {
      ...{ id: "c1", provider: "claude", request: same.request },
    },
  );
  const next = await start(forms);
  next.saveForm("e1", { ...same, id: "b", name: "Fern", permissions: "full" });
  // The first one's bot was made.
  next.endForm("e1", "a");
  const third = await start(forms);
  expect(third.pressedForms("e1")).toEqual([]);
  expect(third.takeForm("e1")).toMatchObject({
    ...same,
    id: "b",
    name: "Fern",
    permissions: "full",
  });
  expect(third.takeForm("e1")).toBeNull();
});

it("#6638: the one form of an earlier build comes back under one id, however often it is read, and nothing else is read as one", async () => {
  const typed = { name: "Gardener", job: "Waters the beds", request: "Start with bed 3" };
  const old = `${Date.now()} ${JSON.stringify({ ...typed, permissions: "ask", sent: "Gardener" })}`;
  storage.set(OLD, old);
  const at = await start(forms);
  // Its Create may have made that bot: nothing says so, and the words are kept.
  const form = at.takeForm("e1");
  expect(form).toMatchObject({ ...typed, permissions: "ask" });
  expect(storage.has(OLD)).toBe(false);
  // The app ended before the old one went: it is the same form.
  storage.set(OLD, old);
  const next = await start(forms);
  expect(next.takeForm("e1")?.id).toBe(form?.id);
  expect(next.takeForm("e1")).toBeNull();
  storage.clear();
  for (const odd of ['{"name":7}', "[", '{"id":"a"'])
    for (const key of [OLD, `${OLD}|a`]) {
      storage.set(key, `${Date.now()} ${odd}`);
      expect((await start(forms)).takeForm("e1")).toBeNull();
      expect(storage.get(key)).toContain(odd);
      storage.clear();
    }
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

it.each(["Changed", ""])(
  "#8008: opening and marking another chat's page leaves the latest note '%s' after restart",
  async (latest) => {
    const load = () => import("../src/work/page-edits.ts");
    const part = { id: 1, kind: "heading", label: "Beds" } as const;
    const first = await start(load);
    first.pickPart("v1", part, "engine:e1|beds");
    first.writeDraft("v1", "Shorter");
    const second = await start(load);
    expect(second.draftOf("v1")?.text).toBe("Shorter");
    if (latest) first.writeDraft("v1", latest);
    else first.dropDraft("v1");
    second.startVersion("v2");
    second.pickPart("v2", part, "engine:e2|beds");
    second.writeDraft("v2", "Move up");
    const back = await start(load);
    expect(back.draftOf("v1")?.text ?? "").toBe(latest);
    expect(back.draftOf("v2")?.text).toBe("Move up");
  },
);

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

it("#4124: a new bot whose Create went out as the app quit isn't offered again until its engine said that it wasn't made", async () => {
  const typed = { id: "a", name: "", job: "Waters the beds" };
  (await start(forms)).pressForm("e1", typed, { id: "c1", provider: "claude", request: "" });
  const next = await start(forms);
  expect(next.takeForm("e1")).toBeNull();
  next.freeForm("e1", "a");
  expect(next.takeForm("e1")).toMatchObject(typed);
});

it("#4124: what was typed for a new bot on one computer never stands in another's form, and waits for its own", async () => {
  const typed = { id: "a", name: "Gardener", job: "Waters the beds", request: "" };
  (await start(forms)).saveForm("e1", typed);
  const at = await start(forms);
  expect(at.takeForm("e2")).toBeNull();
  expect(at.takeForm(null)).toBeNull();
  // What is typed there is that one's own.
  at.saveForm("e2", { ...typed, id: "b" });
  expect(at.takeForm("e2")).toBeNull();
  at.saveForm("e2", { id: "b" });
  expect(storage.size).toBe(1);
  // In the same start too, once its own engine is in use.
  expect(at.takeForm("e1")).toMatchObject(typed);
  expect((await start(forms)).takeForm("e1")).toMatchObject(typed);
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
  const { saveForm } = await import("../src/bots/bot-forms.ts");
  const { engineToForget, forgetComputer } = await import("../src/bots/forget-typed.ts");
  saveForm("e1", { id: "a", name: "Ivy" });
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

it("#7086: a message counts as unsent for its own engine alone, with words, with only a file, a quoted passage, a chip or a linked chat, or on its way, and no other typed words do", async () => {
  const load = async () => ({
    ...(await import("../src/kept-drafts.ts")),
    ...(await import("../src/bots/forget-typed.ts")),
  });
  const kept: [string, string][] = [
    ["clawtrate.draft.engine:e1|beds", "Water"],
    ["clawtrate.draft-entry.engine:e1|beds", "null\nWater"],
    [`clawtrate.draft.${JSON.stringify(["engine:e1", "moss", "beds", "m1"])}`, "And the roses"],
    ["clawtrate.draft-files.engine:e1|beds", '["plan.pdf"]'],
    ["clawtrate.draft-quotes.engine:e1|beds", '{"quotes":[{}]}'],
    ["clawtrate.draft-chips.engine:e1|beds", "[{}]"],
    ["clawtrate.draft-tasks.engine:e1|beds", '["t2"]'],
    ["clawtrate.draft-sending.engine:e1|beds|s1", "{}"],
  ];
  for (const [name, value] of kept) {
    storage.clear();
    storage.set(name, value);
    const at = await start(load);
    expect([name, at.unsentAt("e1"), at.unsentAt("e10"), at.unsentAt("e")]).toEqual([
      ...[name, true, false, false],
    ]);
    // It is among what goes with the computer.
    at.forgetComputer("e1");
    expect([storage.size, at.unsentAt("e1")]).toEqual([0, false]);
  }
  const at = await start(load);
  at.writeDraft("engine:e1|knowledge:moss", '{"text":"Bed 3"}');
  at.writeDraft("engine:e1|gone:moss", "[]");
  at.keepWords("engine:e1|beds|q1|question", "At dawn");
  expect([at.unsentAt("e1"), at.unsentAt(null)]).toEqual([false, false]);
  // Typed and not in the browser's storage, it is this window's own.
  at.writeDraft("engine:e1|beds", "Water", true);
  expect(at.unsentAt("e1")).toBe(true);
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

it("#4124: a skill made since under the same name is told from the one a change was typed over", async () => {
  await start(async () => {});
  const { anotherSkill } = await import("../src/bots/page-drafts.ts");
  const began = { made: "100", revision: "a" };
  // The same skill, changed since or put back by Undo.
  expect(anotherSkill(began, { made: "100", revision: "b" })).toBe(false);
  expect(anotherSkill(began, { made: "200", revision: "b" })).toBe(true);
  // An engine from before says no `made`.
  expect(anotherSkill(began, { revision: "b" })).toBe(false);
  expect(anotherSkill({ revision: "a" }, { made: "200", revision: "b" })).toBe(false);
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

it("#8000: Add to draft leaves another window's newer comment on the same passage", async () => {
  const quotes = () => import("../src/quotes.ts");
  const place = { gatewayId: "e1", taskKey: "t1", sessionId: "s1" };
  const part = { messageId: "m1", at: 4, text: "the seeds", cut: false };
  const first = await start(quotes);
  first.keepQuoteComment(place, part, "How many?");
  const second = await start(quotes);
  expect(second.quoteComment(place, part)).toBe("How many?");
  second.keepQuoteComment(place, part, "When should I plant them?");
  const quote = {
    title: "Garden",
    where: null,
    text: part.text,
    cut: part.cut,
    reply: { messageId: part.messageId, at: part.at, comment: "How many?" },
  };
  expect(first.addQuote(place, quote)).toBe("added");
  expect(first.quotesAt(place)[0]?.reply?.comment).toBe("How many?");
  const back = await start(quotes);
  expect(back.quoteComment(place, part)).toBe("When should I plant them?");
});

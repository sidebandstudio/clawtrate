// What a restart would lose and isn't in the outbox: files added to a composer and passages from
// Ask about this live only in this window, so Restart asks first while any wait.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initialState, quoteOf, type ClawtrateState } from "@clawtrate/core";
import { followGoneChats } from "../src/gone-chats.ts";
import { forgetBotLater } from "../src/bots/forget-typed.ts";
import { dropDrafts, keepWords, writeDraft } from "../src/kept-drafts.ts";
import { addQuote, heldQuoteCount, quotesAt, removeQuote } from "../src/quotes.ts";
import {
  botRestored,
  followUnsent,
  holdFiles,
  holdRecording,
  holdWords,
  listEngines,
  pageEditsHere,
  taskDeleted,
} from "../src/unsent-here.ts";
import type { QuitDialog } from "../../../apps/desktop/src/main/menu-bar.ts";
import type { PageEdits } from "../../../apps/desktop/src/page-edits.ts";
import { restartWaitingMessages } from "../src/update-restart.ts";

const none = { transcripts: {}, tasksByBot: {}, bots: [] };

describe("F-231: what a restart would discard", () => {
  it("#7096: a recording names only its own computer's bot, beside other unsent work", () => {
    const home = (gatewayId: string, name: string) => ({
      gatewayId,
      bots: [{ id: "a", name }],
      tasksByBot: { a: [{ key: "t" }] },
    });
    const state = {
      ...none,
      botHomes: [home("one", "Ivy"), home("two", "Ada")],
    } as unknown as ClawtrateState;
    const asks = (id: string) =>
      restartWaitingMessages(state, { files: 1, passages: 0, recording: `engine:${id}|t` });
    const file = "1 file added to a message hasn't been sent yet. Restarting discards it.";
    expect(asks("two")).toBe(`${file} A recording is waiting in Ada's chat. Restart and lose it?`);
    expect(asks("unknown")).toBe(`${file} A recording is waiting. Restart and lose it?`);
  });

  it("names files and passages that live only in this window", () => {
    expect(restartWaitingMessages(none)).toBe("");
    expect(restartWaitingMessages(none, { files: 1, passages: 0 })).toBe(
      "1 file added to a message hasn't been sent yet. Restarting discards it.",
    );
    expect(restartWaitingMessages(none, { files: 3, passages: 2 })).toBe(
      "3 files added to messages haven't been sent yet. Restarting discards them. 2 passages chosen with Ask about this haven't been sent yet. Restarting discards them.",
    );
  });

  it("#5864: names as lost only the messages this device doesn't keep", () => {
    const asked = (kept: string[], ...outbox: object[]) =>
      restartWaitingMessages(
        {
          connection: { ...initialState.connection, engine: true },
          bots: [{ id: "otto", name: "Otto" }],
          tasksByBot: { otto: [{ key: "t1" }] },
          transcripts: { t1: { outbox } },
        } as never,
        undefined,
        (id) => kept.includes(id),
      );
    const going = (id: string, more: object = {}) => ({
      ...{ id, status: "sending", leftAt: null, onItsWay: true, ...more },
    });
    const queued = { status: "queued" };
    const again = { carried: "waiting" };
    expect(asked(["a"], going("a", queued))).toBe(
      "1 message to Otto hasn't been sent yet. If it doesn't go out before the restart, it's back in its message box afterwards.",
    );
    expect(asked(["a"], going("a", again))).toBe(
      "1 message to Otto isn't confirmed yet. After the restart, Clawtrate checks whether it arrived.",
    );
    expect(asked(["a", "b"], going("a", queued), going("b", queued))).toBe(
      "2 messages to Otto haven't been sent yet. The ones that don't go out before the restart are back in their message boxes afterwards.",
    );
    expect(asked(["a", "b"], going("a", again), going("b", again))).toBe(
      "2 messages to Otto aren't confirmed yet. After the restart, Clawtrate checks whether they arrived.",
    );
    const both = asked(["a"], going("a", queued), going("b", queued));
    expect(both).toContain("it's back in its message box afterwards. 1 message to Otto hasn't");
    expect(both).toContain("Restarting discards it: it isn't kept as a draft.");
    const lost = asked([], going("b", again));
    expect(lost).toContain("isn't confirmed yet. This device hasn't kept a copy.");
    expect(lost).not.toContain("gateway");
    // The engine has these: a restart takes nothing from them.
    expect(asked([], going("c", { unanswered: true }), { id: "d", status: "queued" })).toBe("");
  });

  it("#8021: Restart distinguishes an unconfirmed send from a queued one and never promises the app's own runs will continue", () => {
    const waiting = (kept: boolean, ...statuses: string[]) =>
      restartWaitingMessages(
        {
          connection: {
            ...initialState.connection,
            engine: true,
            computer: "this Mac",
            bundledEngine: true,
          },
          bots: [{ id: "otto", name: "Otto" }],
          tasksByBot: { otto: [{ key: "task", status: "running" }] },
          transcripts: {
            task: { outbox: statuses.map((status) => ({ status, onItsWay: true, leftAt: null })) },
          },
        } as never,
        undefined,
        () => kept,
      );
    expect(waiting(true, "sending")).toBe(
      "1 message to Otto isn't confirmed yet. After the restart, Clawtrate checks whether it arrived.",
    );
    expect(waiting(false, "sending", "held")).toBe(
      "2 messages to Otto aren't confirmed yet. This device hasn't kept copies. Check your chats before sending them again.",
    );
    const mixed = waiting(false, "sending", "queued");
    expect(mixed).toContain("1 message to Otto hasn't been sent yet.");
    expect(mixed).toContain("1 message to Otto isn't confirmed yet.");
    expect(mixed).not.toContain("keep going");
  });

  it("#5864: on a gateway, says that the gateway may still have a message", () => {
    const sent = { id: "a", status: "unknown", leftAt: 1 };
    const on = (...outbox: object[]) =>
      restartWaitingMessages({
        connection: initialState.connection,
        bots: [{ id: "otto", name: "Otto" }],
        tasksByBot: { otto: [{ key: "t1" }] },
        transcripts: { t1: { outbox } },
      } as never);
    expect(on(sent)).toBe(
      "1 message to Otto was sent to the gateway and isn't confirmed yet. Restarting stops following it. The gateway may still have it.",
    );
    expect(on(sent, sent)).toMatch(/following them\. The gateway may still have them\.$/);
  });

  it("counts every passage held in the window", () => {
    const place = { gatewayId: "gateway-unsent", taskKey: "agent:otto:disk" };
    const before = heldQuoteCount();
    expect(addQuote(place, quoteOf("Photos: 212 GB", "disk-report.md", "line 3")!)).toBe("added");
    expect(heldQuoteCount()).toBe(before + 1);
    removeQuote(place, quotesAt(place)[0]!.id);
    expect(heldQuoteCount()).toBe(before);
  });
});

describe("#4317: unsent work in the window", () => {
  it("#7988: Quit hears every edited page and only attachments a restart loses, even while an idle update already waits", () => {
    const told: unknown[] = [];
    const stop = followUnsent((_hold, _lost, _entries, edits) => told.push(edits));
    const first = pageEditsHere();
    const second = pageEditsHere();
    const key = "engine:forms|chat";
    try {
      holdFiles(key, 2, ["one"]);
      first(true);
      first(true);
      expect(told.at(-1)).toMatchObject({ pages: 1, files: 1 });
      second(true);
      expect(told.at(-1)).toMatchObject({ pages: 2, files: 1 });
      listEngines([]);
      expect(told.at(-1)).toMatchObject({ pages: 2, files: 0 });
      listEngines(["forms"]);
      expect(told.at(-1)).toMatchObject({ pages: 2, files: 1 });
      holdFiles(key, 2);
      first(false);
      expect(told.at(-1)).toMatchObject({ pages: 1, files: 0 });
      second(false);
      expect(told.at(-1)).toMatchObject({ pages: 0, files: 0 });
    } finally {
      stop();
      first(false);
      second(false);
      holdFiles(key, 0);
      listEngines([null]);
    }
    expect(restartWaitingMessages(none, { pages: 2, files: 1, passages: 0 })).toBe(
      "Restarting discards 1 unsent attachment and changes on 2 pages.",
    );
  });

  it("#4317: tells main once for each change in the number of files at risk", () => {
    const told: [boolean | number, number][] = [];
    const stop = followUnsent((holds, _lost, _entries, { files }) => told.push([holds, files]));
    holdFiles("a", 1, ["one"]);
    holdFiles("a", 1, ["one"]);
    holdFiles("b", 2, ["two", "three"]);
    holdFiles("a", 0);
    holdFiles("b", 0);
    stop();
    holdFiles("a", 1, ["one"]);
    holdFiles("a", 0);
    expect(told).toEqual([
      [false, 0],
      [true, 1],
      [true, 3],
      [true, 2],
      [false, 0],
    ]);
  });

  it("#6134: a file that a restart brings back holds an update back all the same", () => {
    const told: [boolean | number, number][] = [];
    const stop = followUnsent((holds, _lost, _entries, { files }) => told.push([holds, files]));
    holdFiles("a", 1, ["one"]);
    holdFiles("a", 1, []);
    holdFiles("a", 0);
    stop();
    expect(told).toEqual([
      [false, 0],
      [true, 1],
      [true, 0],
      [false, 0],
    ]);
  });

  it("#4658: live dictation holds an update back without a waiting recording", () => {
    const told: (boolean | number)[] = [];
    const stop = followUnsent((holds) => told.push(holds));
    holdRecording(null, true);
    holdFiles("a", 1, []);
    holdFiles("a", 0);
    holdRecording(null);
    stop();
    expect(told).toEqual([false, true, false]);
    expect(restartWaitingMessages(none, { files: 0, passages: 0 })).toBe("");
  });
});

describe("#4124: words typed on the page", () => {
  /** A page's field, as far as it is asked: `within` is what holds it, `value` what it shows. */
  class Field extends EventTarget {
    isConnected = true;
    value: string;
    private readonly within: string | null;
    constructor(value = "", within: string | null = null) {
      super();
      this.value = value;
      this.within = within;
    }
    matches = () => true;
    closest = (selector: string) =>
      this.within !== null && selector.includes(this.within) ? this : null;
  }
  const page = () => {
    const doc = new EventTarget();
    const on = (type: string, target: Field) => {
      const event = new Event(type);
      Object.defineProperty(event, "target", { value: target });
      doc.dispatchEvent(event);
    };
    const told: (boolean | number)[] = [];
    const stop = followUnsent((holds) => told.push(holds), doc as unknown as Document);
    return {
      told,
      stop,
      focus: (field: Field) => on("focusin", field),
      type(field: Field, value: string) {
        field.value = value;
        on("input", field);
      },
    };
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("HTMLElement", Field);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const HOUR = 60 * 60_000;
  const NOON = 1_000 * 24 * HOUR;

  it("#4124: words in a field that keeps them nowhere count, until they are saved, taken back or their form closes", () => {
    vi.setSystemTime(NOON);
    const at = page();
    const name = new Field("Juniper");
    at.focus(name);
    expect(at.told).toEqual([false]);
    at.type(name, "Moss");
    expect(at.told).toEqual([false, NOON]);
    // Taken back by hand: what the field held when it was opened.
    at.type(name, "Juniper");
    expect(at.told).toEqual([false, NOON, false]);
    // Two forms, one of which closes: nothing tells of either.
    const rule = new Field();
    at.focus(rule);
    at.type(name, "Moss");
    at.type(rule, "Water at dawn");
    name.isConnected = false;
    vi.advanceTimersByTime(3_000);
    expect(at.told).toEqual([false, NOON, false, NOON]);
    rule.value = "";
    vi.advanceTimersByTime(1_000);
    expect(at.told).toEqual([false, NOON, false, NOON, false]);
    expect(vi.getTimerCount()).toBe(0);
    at.type(rule, "Water at dusk");
    at.stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("#4124: main hears the hour the last words were typed, at most once an hour, and a file waits whatever the hour", () => {
    vi.setSystemTime(NOON + 5);
    const at = page();
    const rule = new Field();
    at.type(rule, "Water");
    at.type(rule, "Water at");
    vi.setSystemTime(NOON + 2 * HOUR + 5);
    vi.advanceTimersByTime(1_000);
    expect(at.told).toEqual([false, NOON]);
    at.type(rule, "Water at dawn");
    expect(at.told).toEqual([false, NOON, NOON + 2 * HOUR]);
    holdFiles("a", 1, ["one"]);
    holdFiles("a", 0);
    expect(at.told.slice(3)).toEqual([true, NOON + 2 * HOUR]);
    at.stop();
  });

  it("#4124: a form's words on a step that isn't drawn count as typed", () => {
    vi.setSystemTime(NOON);
    const at = page();
    holdWords("bot-team", true);
    expect(at.told).toEqual([false, NOON]);
    holdWords("bot-team", false);
    expect(at.told).toEqual([false, NOON, false]);
    at.stop();
  });

  it("#4124: words that are kept for the next start hold nothing back, nor do those typed to find something", () => {
    const at = page();
    for (const within of ["[data-keeps-words]", '[role="search"]', '[role="combobox"]']) {
      const field = new Field("", within);
      at.focus(field);
      at.type(field, "roses");
    }
    expect(at.told).toEqual([false]);
    at.stop();
  });

  it("#4124: a key or a password being typed counts as typed, and its text goes nowhere", () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      setItem: (key: string, value: string) => void storage.set(key, value),
    });
    vi.setSystemTime(NOON);
    const at = page();
    at.type(new Field(), "made-up-key-0123456789");
    vi.advanceTimersByTime(5_000);
    expect(at.told).toEqual([false, NOON]);
    expect(storage.size).toBe(0);
    at.stop();
  });

  it("#4124: nothing that keeps words for the next start has a field for a password", () => {
    const src = join(import.meta.dirname, "..", "src");
    const files = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((name) =>
      /\.tsx?$/.test(name),
    );
    const read = (name: string) => readFileSync(join(src, name), "utf8");
    const secret = files.filter((name) => /type="password"/.test(read(name)) && name.endsWith("x"));
    expect(secret).toContain(join("bots", "Connect.tsx"));
    const keeps = /\b(?:writeDraft|keepWords|saveForm|usePageDraft|keptAnswers)\b|data-keeps-words/;
    expect(secret.filter((name) => keeps.test(read(name)))).toEqual([]);
    // Nor is one drawn within what says it keeps its words: a component inside such an element.
    const names = secret.flatMap((name) =>
      [...read(name).matchAll(/^(?:export )?(?:default )?function ([A-Z]\w*)/gm)].map(
        ([, component]) => component!,
      ),
    );
    expect(names).toContain("Connect");
    const draws = new RegExp(`<(?:${names.join("|")})\\b`);
    const within = files.filter(
      (name) => name.endsWith("x") && draws.test(read(name)) && keeps.test(read(name)),
    );
    expect(within).toEqual([]);
  });

  it("#4124: words the browser's storage didn't take hold an update back until they are gone", () => {
    let full = true;
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      length: 0,
      key: () => null,
      getItem: (key: string) => storage.get(key) ?? null,
      setItem(key: string, value: string) {
        if (full) throw new Error("QuotaExceededError");
        storage.set(key, value);
      },
      removeItem: (key: string) => void storage.delete(key),
    });
    vi.setSystemTime(NOON);
    const at = page();
    const chat = "engine:e1|beds";
    writeDraft(chat, "Water at dawn");
    expect(at.told).toEqual([false, true]);
    // Taken after all, or emptied.
    full = false;
    writeDraft(chat, "Water at dusk");
    expect(at.told).toEqual([false, true, false]);
    full = true;
    writeDraft(chat, "Water at noon");
    writeDraft(chat, "");
    expect(at.told).toEqual([false, true, false, true, false]);
    // Its task deleted, nobody can get to it; nor is the note of a deleted bot anybody's words.
    writeDraft(`kept/${chat}|q1|question`, "At dawn");
    taskDeleted("e1", "beds");
    expect(at.told.at(-1)).toBe(false);
    dropDrafts((key) => key.includes("beds"));
    forgetBotLater("e1", "moss", ["pond"]);
    expect(at.told.at(-1)).toBe(false);
    // A secret one is never written there: a restart ends it, as any words nothing keeps.
    keepWords("engine:e1|pond|q2|question", "made-up-key-0123456789", true);
    expect(at.told.at(-1)).toBe(NOON);
    keepWords("engine:e1|pond|q2|question", "", true);
    expect(at.told.at(-1)).toBe(false);
    at.stop();
  });
});

describe("#4124: what waits where nobody can get to it", () => {
  afterEach(() => listEngines([null]));

  it("#4124: files, passages and a recording for a chat that is gone hold nothing back", () => {
    const told: (boolean | number)[] = [];
    const stop = followUnsent((holds) => told.push(holds));
    const last = () => told.at(-1);
    listEngines(["e1", "e2"]);
    const place = { gatewayId: "e2", taskKey: "beds" };
    const holds = [
      () => holdFiles("engine:e2|beds", 1),
      () => holdRecording("engine:e2|beds"),
      () => void addQuote(place, quoteOf("Bed 3", "beds.md", "line 1")!),
    ];
    const ends = [
      () => holdFiles("engine:e2|beds", 0),
      () => holdRecording(null),
      () => removeQuote(place, quotesAt(place)[0]!.id),
    ];
    for (const [index, hold] of holds.entries()) {
      hold();
      expect(last()).toBe(true);
      // Its computer was removed here.
      listEngines(["e1"]);
      expect(last()).toBe(false);
      // An engine that hasn't said which it is may be that one.
      listEngines(["e1", null]);
      expect(last()).toBe(true);
      listEngines(["e1", "e2"]);
      expect(last()).toBe(true);
      ends[index]!();
      expect(last()).toBe(false);
    }
    holds[0]!();
    taskDeleted("e2", "roses");
    expect(last()).toBe(true);
    taskDeleted("e2", "beds");
    expect(last()).toBe(false);
    ends[0]!();
    stop();
  });

  it("#4124: what waits for a chat deleted on another device holds nothing back, once a whole list says so, and never while its computer is away or the chat is only archived", async () => {
    const told: (boolean | number)[] = [];
    const stop = followUnsent((holds) => told.push(holds));
    const home = (tasks: string[], more: Record<string, unknown> = {}) => ({
      ...{ id: "h3", name: "Studio", current: true, connected: true, tasksRead: true },
      ...{ gatewayId: "e3", bots: [{ id: "ivy" }] },
      tasksByBot: { ivy: tasks.map((key) => ({ key })) },
      ...more,
    });
    const asked: string[] = [];
    let archived: string[] | null = [];
    let older = false;
    const look = async (...homes: ReturnType<typeof home>[]) => {
      const state = { ...initialState, botHomes: homes } as unknown as ClawtrateState;
      const end = followGoneChats(state, async (botId) => {
        asked.push(botId);
        if (archived === null) throw new Error("Not connected.");
        return { tasks: archived.map((key) => ({ key })) as never, more: older };
      });
      await Promise.resolve();
      await new Promise((done) => setTimeout(done));
      end();
      return told.at(-1);
    };
    const place = { gatewayId: "e3", taskKey: "beds" };
    addQuote(place, quoteOf("Bed 3", "beds.md", "line 1")!);
    holdRecording("engine:e3|pond");
    expect(await look(home(["beds", "pond", "wall"]))).toBe(true);
    // Offline, or its tasks not read yet since it connected.
    expect(await look(home([], { connected: false }))).toBe(true);
    expect(await look(home([], { tasksRead: undefined }))).toBe(true);
    // One archived can still be opened; a question nobody answered says nothing.
    const withArchive = { bots: [{ id: "ivy", archivedTasks: 2 }] };
    archived = ["beds", "pond"];
    expect(await look(home(["wall"], withArchive))).toBe(true);
    archived = null;
    expect(await look(home(["wall"], withArchive))).toBe(true);
    // Another computer than the one in use is asked once it is.
    archived = [];
    asked.length = 0;
    expect(await look(home(["wall"], { ...withArchive, current: false }))).toBe(true);
    expect(asked).toEqual([]);
    // Only the newest archived ones are read: with older ones it may be among those.
    older = true;
    expect(await look(home(["wall"], withArchive))).toBe(true);
    older = false;
    asked.length = 0;
    expect(await look(home(["wall"], withArchive))).toBe(false);
    // Known as gone, it is asked about no more.
    expect(await look(home(["wall"], withArchive))).toBe(false);
    expect(asked).toEqual(["ivy"]);
    // Back in the list, as after an Undo there, it counts again; with its bot gone, it doesn't.
    expect(await look(home(["beds", "wall"]))).toBe(true);
    expect(await look(home([], { bots: [] }))).toBe(false);
    // A chat no list ever had, such as one just begun, still counts.
    holdFiles("engine:e3|new", 1);
    expect(await look(home([], { bots: [] }))).toBe(true);
    holdFiles("engine:e3|new", 0);
    holdRecording(null);
    removeQuote(place, quotesAt(place)[0]!.id);
    stop();
  });

  it("#4124: what is added to a chat of a bot Undo brought back holds an update again", () => {
    const told: (boolean | number)[] = [];
    const stop = followUnsent((holds) => told.push(holds));
    for (const task of ["wall", "gate"]) taskDeleted("e1", task, "ivy");
    taskDeleted("e1", "pond", "fern");
    taskDeleted("e2", "wall", "ivy");
    botRestored("e1", "ivy");
    const place = { gatewayId: "e1", taskKey: "gate" };
    const adds = [
      [() => holdFiles("engine:e1|wall", 1), () => holdFiles("engine:e1|wall", 0)],
      [() => holdRecording("engine:e1|gate"), () => holdRecording(null)],
      [
        () => void addQuote(place, quoteOf("Bed 3", "beds.md", "line 1")!),
        () => removeQuote(place, quotesAt(place)[0]!.id),
      ],
    ] as const;
    for (const [add, end] of adds) {
      add();
      expect(told.at(-1)).toBe(true);
      end();
      expect(told.at(-1)).toBe(false);
    }
    // Another bot's, and one of the same id on another engine, are still gone.
    for (const key of ["engine:e1|pond", "engine:e2|wall"]) {
      holdFiles(key, 1);
      expect(told.at(-1)).toBe(false);
      holdFiles(key, 0);
    }
    stop();
  });
});

it("#7988: Restart checks a replacement file, a different page and a later edit even at the same counts", async () => {
  const { quitAsker, restartQuestion } = await import("../../../apps/desktop/src/main/menu-bar.ts");
  const { attachedAs, holdFilesOf } = await import("../src/kept-files.ts");
  const key = "engine:one|chat";
  const file = (id: string) =>
    attachedAs({ id, fileName: "photo.png", mimeType: "image/png", sizeBytes: 1 });
  const first = pageEditsHere();
  const second = pageEditsHere();
  let current: PageEdits = { pages: 0, files: 0 };
  const stop = followUnsent((_held, _lost, _entries, edits) => {
    current = edits;
  });
  try {
    first(true);
    holdFilesOf(key, [file("private-first"), file("private-other")]);
    const shown: QuitDialog[] = [];
    const answers = ["Quit anyway", "Quit anyway", "Cancel"];
    const ask = quitAsker({
      now: () => ({ own: null, background: null }),
      show(dialog) {
        shown.push(dialog);
        return dialog.buttons.indexOf(answers.shift() ?? "Cancel");
      },
      caughtUp: async () => {},
      quit: vi.fn(),
      stayed: vi.fn(),
    });
    const restart = restartQuestion(
      () => null,
      (edits) => ask(true, edits),
      ask.losses,
      () => current,
    );
    expect(restart()).toBeUndefined();
    holdFilesOf(key, [file("private-first")]);
    expect(restart()).toBeUndefined();
    expect(shown).toHaveLength(0);
    holdFilesOf(key, [file("private-new")]);
    expect(JSON.stringify(current)).not.toContain("private");
    expect(restart()).toBe("again");
    holdFilesOf(key, [file("private-new")]);
    expect(restart()).toBeUndefined();
    first(false);
    second(true);
    expect(restart()).toBe("again");
    second(true);
    expect(restart()).toBe("cancel");
    expect(shown.map(({ message }) => message)).toEqual(
      Array(3).fill("Quit and lose 1 unsent attachment and changes on 1 page?"),
    );
  } finally {
    stop();
    first(false);
    second(false);
    holdFilesOf(key, []);
  }
});

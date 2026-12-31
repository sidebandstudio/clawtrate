// The theme designer: the question it asks, how it reads the answer (untrusted, like an imported
// file), its conversation's states, and the card as each state draws it. The appearance store is a
// stand-in here (`host`): the designer works out no colours and keeps no themes of its own.
import { scriptedAnswer } from "./studio-design.ts";
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type AgentAskEnd,
  type AskEndKind,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import { createElement, StrictMode, useSyncExternalStore } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { hapticsFrom, type HapticKind } from "../src/haptics.ts";
import {
  createAppearanceStore,
  type AppearanceHost,
  type AppearanceStore,
} from "../src/appearance/store.ts";
import { savedThemesText, themeFileText } from "../src/appearance/theme-file.ts";
import { storeHost } from "../src/appearance/designer/store-host.ts";
import { setAgentsPageHandler } from "../src/setup/agents-page.ts";
import { CloseSettings } from "../src/settings-close.ts";
import {
  hexOf,
  readTheme,
  readArtwork,
  THEME_NAME_MAX_CHARS,
  THEME_SCHEMA,
  themeQuestion,
  UNNAMED_THEME,
} from "../src/appearance/designer/answer.ts";
import { themeCommandOf } from "../src/appearance/designer/theme-command.ts";
import { askableOf, choiceOf, remembered, scaleOf } from "../src/appearance/designer/choices.ts";
import {
  FASTER,
  HIGHER_COSTS,
  levelLine,
  levelName,
  MORE_DETAIL,
  QUALITY_LABEL,
} from "../src/appearance/designer/EffortScale.tsx";
import type {
  DesignedTheme,
  ThemeColours,
  ThemeDesignerHost,
} from "../src/appearance/designer/host.ts";
import {
  ASK_TIME_LIMIT_MS,
  SELECTION_CHANGED,
  createDesignerSession,
  designerSession,
  NO_THEME,
  INSPIRATION,
  TOO_LONG,
  turnsFor,
  type DesignerClock,
  type DesignerSession,
} from "../src/appearance/designer/session.ts";
import {
  askFromCard,
  COST_LINE,
  costLine,
  DesignerCard,
  stopFromCard,
  toggleExtended,
  ThemeDesigner,
  NO_AGENT_LINE,
  unavailableLine,
} from "../src/appearance/designer/ThemeDesigner.tsx";
import {
  designerProgress,
  elapsedText,
  statusOf,
  STOPPED_LINE,
} from "../src/appearance/designer/progress.ts";
import { swatchesOf } from "../src/appearance/designer/light.ts";
import { act, shownFor, subscriptionReplies, mountTheme } from "./theme-bridge.ts";

const SIX: ThemeColours = {
  background: "#101828",
  sidebar: "#0b1220",
  accent: "#d4a84b",
  messages: "#26334d",
  text: "#f2ede1",
  secondary: "#7d93c7",
};
const PALE: ThemeColours = { ...SIX, background: "#f7f3ea", text: "#1d2433" };
const MIDNIGHT = { name: "Midnight Gold", light: PALE, dark: SIX };

describe("F-775: the question", () => {
  it("is the person's words alone, and never goes into the shape asked for", () => {
    const words = 'midnight blue"}, "evil": {"type": "string';
    expect(themeQuestion(`  ${words}  `)).toBe(words);
    expect(JSON.stringify(THEME_SCHEMA)).not.toContain("midnight");
  });

  it("carries the theme in use after the words when it refines one", () => {
    const asked = themeQuestion("darken the sidebar", MIDNIGHT);
    expect(asked.startsWith("darken the sidebar\n\nThe theme in use now:\n")).toBe(true);
    expect(JSON.parse(asked.split("\n").at(-1)!)).toEqual(MIDNIGHT);
  });

  it("asks for a name and six hex colours for each appearance", () => {
    const shape = THEME_SCHEMA as {
      required: string[];
      properties: Record<string, { required?: string[] }>;
    };
    expect(shape.required).toEqual(["name", "light", "dark"]);
    for (const side of ["light", "dark"]) {
      expect(shape.properties[side]!.required).toEqual([
        "background",
        "sidebar",
        "accent",
        "messages",
        "text",
        "secondary",
      ]);
    }
  });
});

describe("F-775: the answer, which is untrusted", () => {
  const withDark = (dark: Record<string, unknown>) => ({ name: "Bad", light: PALE, dark });

  it("is read into a theme, every colour written again by this code", () => {
    const answer = {
      name: "Midnight Gold",
      light: { ...PALE, accent: "D4A84B" },
      dark: { ...SIX, accent: "#Fa3" },
    };
    expect(readTheme(answer)).toEqual({
      name: "Midnight Gold",
      light: { ...PALE, accent: "#d4a84b" },
      dark: { ...SIX, accent: "#ffaa33" },
    });
    expect(hexOf("  #ABCDEF ")).toBe("#abcdef");
  });

  it("refuses a url(...) value, which would fetch from outside", () => {
    expect(
      readTheme(withDark({ ...SIX, background: "url(https://example.com/x.png)" })),
    ).toBeUndefined();
  });

  it("refuses a var(...) value", () => {
    expect(readTheme(withDark({ ...SIX, accent: "var(--accent)" }))).toBeUndefined();
  });

  it("refuses a value with ; or }", () => {
    expect(readTheme(withDark({ ...SIX, text: "#ffffff; background: red" }))).toBeUndefined();
    expect(readTheme(withDark({ ...SIX, text: "#fff}" }))).toBeUndefined();
  });

  it("refuses an answer with a colour missing", () => {
    const { secondary: _, ...five } = SIX;
    expect(readTheme(withDark(five))).toBeUndefined();
    expect(readTheme({ name: "One side", dark: SIX })).toBeUndefined();
  });

  it("drops an extra key", () => {
    const read = readTheme({
      ...MIDNIGHT,
      css: "body{}",
      dark: { ...SIX, glow: "#ffffff" },
    }) as DesignedTheme;
    expect(Object.keys(read)).toEqual(["name", "light", "dark"]);
    expect(Object.keys(read.dark)).toEqual(Object.keys(SIX));
  });

  it("cuts a name of 500 characters", () => {
    const read = readTheme({ ...MIDNIGHT, name: "a".repeat(500) }) as DesignedTheme;
    expect(read.name).toBe("a".repeat(THEME_NAME_MAX_CHARS));
  });

  it("takes control characters out of a name, and gives one with nothing left a plain name", () => {
    const read = readTheme({ ...MIDNIGHT, name: "Mid\u0000night\n‮Gold​" });
    expect((read as DesignedTheme).name).toBe("Mid night Gold");
    expect((readTheme({ ...MIDNIGHT, name: "\u0007\n" }) as DesignedTheme).name).toBe(
      UNNAMED_THEME,
    );
  });

  it("refuses an answer that is not JSON", () => {
    expect(readTheme("Midnight blue would look lovely here.")).toBeUndefined();
    expect(readTheme(["not", "a", "theme"])).toBeUndefined();
  });

  it("accepts an answer inside one code fence, as the engine does", () => {
    expect(readTheme("```json\n" + JSON.stringify(MIDNIGHT) + "\n```")).toEqual(MIDNIGHT);
  });
});

/** A stand-in for the appearance store: what it was asked to keep, refine and undo, in order. */
function fakeHost(refused?: string, inUse: DesignedTheme = MIDNIGHT) {
  const did: string[] = [];
  let kept = 0;
  let current = inUse;
  /** Whether the theme in use is one of the person's, which a refinement saves over. */
  let own = false;
  const host: ThemeDesignerHost = {
    current: () => current,
    mark: () => JSON.stringify(current),
    keep(theme) {
      if (refused !== undefined) return { refused };
      // The store names a theme apart from those it has, as a taken name gets a number.
      const name = ++kept === 1 ? theme.name : `${theme.name} ${kept}`;
      did.push(`keep ${name}`);
      const before = current;
      current = { ...theme, name };
      own = true;
      return {
        name,
        undo: () => {
          did.push(`undo ${name}`);
          current = before;
        },
      };
    },
    refine(theme) {
      if (refused !== undefined) return { refused };
      const copied = !own;
      const name = copied ? `${current.name} copy` : current.name;
      did.push(`refine ${name}`);
      const before = current;
      current = { ...theme, name };
      own = true;
      return {
        name,
        copied,
        undo: () => {
          did.push(`undo ${name}`);
          current = before;
        },
      };
    },
  };
  return { host, did };
}

/** A bridge whose questions wait until the test answers them, and the commands it was sent. */
function heldBridge() {
  const sent: BridgeCommand[] = [];
  const waiting: ((end: AgentAskEnd) => void)[] = [];
  const invoke = vi.fn((command: BridgeCommand) => {
    sent.push(command);
    if (command.type === "askAgent")
      return new Promise((resolve) =>
        waiting.push((end) => resolve(scriptedAnswer(command.schema, end))),
      );
    return Promise.resolve(undefined);
  });
  const answer = (end: AgentAskEnd) => waiting.shift()!(end);
  return { bridge: { invoke } as unknown as ClawtrateBridge, sent, answer };
}

function manualClock() {
  const timers: { at: number; run: () => void }[] = [];
  let now = 0;
  const clock: DesignerClock = {
    after(ms, run) {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => void timers.splice(timers.indexOf(timer), 1);
    },
  };
  const advance = (ms: number) => {
    now += ms;
    for (const timer of timers.filter((each) => each.at <= now)) {
      timers.splice(timers.indexOf(timer), 1);
      timer.run();
    }
  };
  return { clock, advance };
}

const CHOICE = { subscription: "claude", model: "sonnet" };
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("F-775: the conversation", () => {
  it("asks the chosen agent once, with the shape, and puts the theme in use", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue with soft gold accents");
    const asking = session.ask(host, CHOICE);
    expect(session.get()).toMatchObject({ asking: true });
    expect(sent).toEqual([
      {
        type: "askAgent",
        subscription: "claude",
        model: "sonnet",
        prompt: "midnight blue with soft gold accents",
        schema: THEME_SCHEMA,
      },
    ]);
    // Nothing else is sent while one is out.
    session.type("something else");
    await session.ask(host, CHOICE);
    expect(sent).toHaveLength(1);
    answer({ answer: MIDNIGHT });
    await asking;
    expect(did).toEqual(["keep Midnight Gold"]);
    expect(session.get()).toMatchObject({
      asking: false,
      question: "",
      failure: "",
      turns: [
        { text: "midnight blue with soft gold accents", reply: "Created and saved Midnight Gold." },
      ],
    });
  });

  it("refines the theme in use: it goes with the question, and the answer is saved over it", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const first = session.ask(host, CHOICE);
    answer({ answer: MIDNIGHT });
    await first;
    expect(session.refining()).toBe(true);
    session.type("keep the gold, darken the sidebar");
    const second = session.ask(host, CHOICE);
    answer({ answer: { ...MIDNIGHT, name: "Other", dark: { ...SIX, sidebar: "#05080f" } } });
    await second;
    expect((sent[1] as { prompt: string }).prompt).toBe(
      themeQuestion("keep the gold, darken the sidebar", MIDNIGHT),
    );
    // Same theme, same name.
    expect(did).toEqual(["keep Midnight Gold", "refine Midnight Gold"]);
    expect(session.get().turns.at(-1)?.reply).toBe("Updated and saved Midnight Gold.");
    // Undo puts the earlier colours back, then takes the theme away.
    session.undo();
    session.undo();
    expect(did.slice(2)).toEqual(["undo Midnight Gold", "undo Midnight Gold"]);
  });

  it("says a copy was made when the theme it refines is a built-in one", async () => {
    const { bridge, answer } = heldBridge();
    // The session has made a theme, then the person chose a built-in one in the gallery.
    const { host } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const first = session.ask(host, CHOICE);
    answer({ answer: MIDNIGHT });
    await first;
    const builtIn = fakeHost(undefined, { ...MIDNIGHT, name: "Ocean" }).host;
    session.type("warmer");
    const second = session.ask(builtIn, CHOICE);
    answer({ answer: MIDNIGHT });
    await second;
    expect(session.get().turns.at(-1)?.reply).toBe("Created and saved Ocean copy.");
  });

  it("asks for a different named theme with each press of Surprise me", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    const asking = session.surprise(host, CHOICE);
    expect(sent[0]).toMatchObject({
      type: "askAgent",
      prompt: expect.stringContaining("called "),
      schema: THEME_SCHEMA,
    });
    const first = INSPIRATION.find(
      (words) => sent[0]?.type === "askAgent" && sent[0].prompt.includes(words),
    );
    expect(first).toBeDefined();
    answer({ answer: { ...MIDNIGHT, name: "Tidepool" } });
    await asking;
    expect(did).toEqual(["keep Tidepool"]);
    expect(session.get()).toMatchObject({
      question: "",
      turns: [{ text: first, reply: "Created and saved Tidepool." }],
    });
    const next = session.surprise(host, CHOICE);
    expect(sent[1]).toMatchObject({ type: "askAgent", prompt: expect.stringContaining("called ") });
    expect(sent[1]).not.toEqual(sent[0]);
    session.stop();
    await next;
  });

  it("starts over with New, and Undo puts back what was in use, one theme at a time", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const first = session.ask(host, CHOICE);
    answer({ answer: MIDNIGHT });
    await first;
    session.startNew();
    expect(session.get().fresh).toBe(true);
    expect(turnsFor(session.get(), MIDNIGHT.name)).toEqual([]);
    expect(session.refining()).toBe(false);
    session.type("a foggy morning");
    const second = session.ask(host, CHOICE);
    expect((sent[1] as { prompt: string }).prompt).toBe("a foggy morning");
    answer({ answer: { ...MIDNIGHT, name: "Fog" } });
    await second;
    expect(did).toEqual(["keep Midnight Gold", "keep Fog 2"]);
    session.undo();
    session.undo();
    expect(did).toEqual(["keep Midnight Gold", "keep Fog 2", "undo Fog 2", "undo Midnight Gold"]);
    expect(session.get().kept).toEqual([]);
  });

  it("confirms a theme new to the saved ones sent from the card, not one changed in place or one asked from a chat", async () => {
    const felt: HapticKind[] = [];
    const stop = hapticsFrom((kind) => felt.push(kind));
    try {
      const { bridge, answer } = heldBridge();
      const { host } = fakeHost();
      const session = createDesignerSession(bridge);
      const progress = designerProgress(session);
      session.type("midnight blue");
      const made = askFromCard(session, progress, host, CHOICE);
      answer({ answer: MIDNIGHT });
      await made;
      expect(felt).toEqual(["confirm"]);
      // Refined in place: no new theme.
      session.type("darker");
      const refined = askFromCard(session, progress, host, CHOICE);
      answer({ answer: MIDNIGHT });
      await refined;
      expect(felt).toEqual(["confirm"]);
      // A built-in one refined is a copy, new to the saved ones.
      const builtIn = fakeHost(undefined, { ...MIDNIGHT, name: "Ocean" }).host;
      session.type("warmer");
      const copied = askFromCard(session, progress, builtIn, CHOICE);
      answer({ answer: MIDNIGHT });
      await copied;
      expect(felt).toEqual(["confirm", "confirm"]);
      // `/theme` in a chat asks through the same session, and confirms nothing.
      const chat = session.ask(host, CHOICE, { words: "a foggy morning", fresh: true });
      answer({ answer: { ...MIDNIGHT, name: "Fog" } });
      await chat;
      expect(felt).toEqual(["confirm", "confirm"]);
    } finally {
      stop();
    }
  });

  it("returns on the trackpad for each Undo on the card that puts a theme back, and not for a chat's", async () => {
    const felt: HapticKind[] = [];
    const stop = hapticsFrom((kind) => felt.push(kind));
    try {
      const { bridge, answer } = heldBridge();
      const { host, did } = fakeHost();
      const session = createDesignerSession(bridge);
      for (const words of ["midnight blue", "a foggy morning", "deep sea"]) {
        const asked = session.ask(host, CHOICE, { words, fresh: true });
        answer({ answer: { ...MIDNIGHT, name: words } });
        await asked;
      }
      // A chat's own Undo, for its turn.
      session.undoTurn(session.get().kept.at(-1)!.turn);
      expect(felt).toEqual([]);
      session.undo();
      session.undo();
      expect(felt).toEqual(["return", "return"]);
      // Nothing left to put back: nothing is felt.
      session.undo();
      expect(felt).toEqual(["return", "return"]);
      expect(did.filter((each) => each.startsWith("undo"))).toHaveLength(3);
    } finally {
      stop();
    }
  });

  it("shows the store's own line when it won't keep the theme, and applies nothing", async () => {
    const { bridge, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const asking = session.ask(fakeHost("Name your theme using 1–48 characters.").host, CHOICE);
    answer({ answer: MIDNIGHT });
    await asking;
    expect(session.get()).toMatchObject({
      failure: "Name your theme using 1–48 characters.",
      kept: [],
      question: "midnight blue",
    });
  });

  it("F-787: is stopped: the engine is told, nothing is applied, and what was typed stays", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const asking = session.ask(host, CHOICE);
    session.stop();
    expect(sent.at(-1)).toEqual({ type: "stopAskingAgent" });
    answer({ refused: "The question was stopped." });
    await asking;
    expect(did).toEqual([]);
    expect(session.get()).toMatchObject({ asking: false, failure: "", question: "midnight blue" });
  });

  const long = { firstReplyMs: 600_000, totalMs: 3_600_000 };
  const chosen = { ...CHOICE, long };

  it("F-787: takes the chosen provider's current offer, never the remembered limits or a different provider's", () => {
    const listed = {
      subscriptions: ["codex", "claude", "work"],
      asks: { claude: { effort: true as const, long } },
    };
    const rows = askableOf(askableAccounts(), listed);
    expect(
      choiceOf(rows, {
        subscription: "work",
        model: rows.find((row) => row.subscription === "work")!.models[0]!.id,
      })?.long,
    ).toEqual(long);
    const codex = rows.find((row) => row.subscription === "codex")!;
    expect(
      choiceOf(rows, { subscription: "codex", model: codex.models[0]!.id, long }),
    ).not.toHaveProperty("long");
    expect(
      choiceOf(
        askableOf(askableAccounts(), {
          ...listed,
          asks: { claude: { effort: true, long: { ...long, totalMs: 59_999 } } },
        }),
        null,
      ),
    ).not.toHaveProperty("long");
  });

  it("F-787: uses the stated total plus a minute even if the bridge never settles, and drops a late answer", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { clock, advance } = manualClock();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge, clock);
    session.type("midnight blue");
    const asking = session.ask(host, {
      ...CHOICE,
      long: { firstReplyMs: 60_000, totalMs: 120_000 },
    });
    expect(sent[0]).toMatchObject({ type: "askAgent", wait: "long" });
    expect(sent[0]).not.toHaveProperty("effort");
    advance(179_999);
    expect(session.get().asking).toBe(true);
    expect(sent).toHaveLength(1);
    advance(1);
    expect(sent.at(-1)).toEqual({ type: "stopAskingAgent" });
    expect(await asking).toEqual({
      failure: "Studio stopped after 2 minutes. Your prompt and theme are unchanged.",
    });
    answer({ answer: MIDNIGHT });
    await flush();
    expect(did).toEqual([]);
    expect(session.get()).toMatchObject({
      asking: false,
      question: "midnight blue",
      kept: [],
      turns: [],
    });
  });

  it("F-787: keeps the previous theme and its Undo when a stopped refinement answers late", async () => {
    const { bridge, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const first = session.ask(host, chosen);
    answer({ answer: MIDNIGHT });
    await first;
    session.type("warmer");
    const before = session.get();
    const mark = host.mark();
    const refinement = session.ask(host, chosen);
    session.stop();
    expect(await refinement).toEqual({ stopped: true });
    answer({ answer: { ...MIDNIGHT, name: "Late" } });
    await flush();
    expect(host.mark()).toBe(mark);
    expect(did).toEqual(["keep Midnight Gold"]);
    expect(session.get()).toEqual(before);
  });

  it("F-787: uses the ending code and the chosen limits, preserving the prompt and theme", async () => {
    const { bridge, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const generic = "No theme came back. Try again.";
    const lines: Record<Exclude<AskEndKind, `image-${string}`> | "connection-lost", string> = {
      stopped: "",
      "timed-out-first-reply":
        "The model didn't start a reply within 10 minutes. Your prompt and theme are unchanged.",
      "timed-out": "Studio stopped after one hour. Your prompt and theme are unchanged.",
      "connection-lost": "The connection timed out. Your theme is unchanged.",
      declined:
        "The model declined this request. Your theme is unchanged. Try describing the scene or colors directly.",
      incomplete: "Studio didn't receive a complete reply. Your theme is unchanged.",
      "answer-too-long":
        "The reply was too large to open. Your theme is unchanged. Try a simpler scene.",
      "program-limit": "The model stopped before completing the request. Your theme is unchanged.",
      "wrong-shape": "The theme data was missing or malformed. Your theme is unchanged.",
      "no-answer": generic,
      failed: "The model couldn’t create the theme. Try again or pick a different model.",
      "engine-busy": "The engine is busy with 3 other requests. Try again when one finishes.",
      "effort-not-offered":
        "Studio couldn’t confirm the requested effort. Your theme is unchanged.",
      unsupported: "Update the engine to use this.",
      busy: "The model is busy. Wait a moment and try again.",
      closing: "The engine is closing.",
      "signed-out": "Codex is signed out. Sign in to it in Settings.",
      "usage-limit": "Codex has reached its usage limit. Try again once it resets.",
      "model-not-offered": "That model isn’t available. Choose another model.",
      "no-models": "Codex has no models listed yet. Look again in Settings.",
      "no-subscription": "That subscription does not exist.",
      "cannot-answer": "Claude Code can't answer a question here yet.",
      "home-changed": "Work's folder has moved or changed. Confirm it in Settings.",
      "question-too-long": "Describe the theme in up to 1,000 characters.",
      "bad-request": "The provider couldn’t process this theme. Try a shorter description.",
    };
    for (const kind of Object.keys(lines) as (keyof typeof lines)[]) {
      const asking = session.ask(host, chosen);
      const own = [
        "stopped",
        "timed-out-first-reply",
        "timed-out",
        "connection-lost",
        "declined",
        "incomplete",
        "answer-too-long",
        "program-limit",
        "wrong-shape",
        "no-answer",
        "failed",
        "effort-not-offered",
        "busy",
        "model-not-offered",
        "question-too-long",
        "bad-request",
      ].includes(kind);
      answer({ kind, refused: own ? "The question was stopped." : lines[kind] });
      expect(await asking).toEqual(
        kind === "stopped" ? { stopped: true } : { failure: lines[kind] },
      );
      expect(session.get()).toMatchObject({
        asking: false,
        question: "midnight blue",
        failure: lines[kind],
        turns: [],
        kept: [],
      });
    }
    const injected = session.ask(host, {
      ...CHOICE,
      long: { firstReplyMs: 120_000, totalMs: 180_000 },
    });
    answer({ kind: "timed-out-first-reply", refused: "failed" });
    expect(await injected).toEqual({
      failure:
        "The model didn't start a reply within 2 minutes. Your prompt and theme are unchanged.",
    });
    const unknown = session.ask(host, chosen);
    answer({ refused: "The question was stopped." });
    expect(await unknown).toEqual({ failure: generic });
    expect(did).toEqual([]);
  });

  it("F-787: says it took too long at the time limit, keeps the words, and stops the question", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { clock, advance } = manualClock();
    const session = createDesignerSession(bridge, clock);
    session.type("midnight blue");
    const asking = session.ask(fakeHost().host, CHOICE);
    expect(ASK_TIME_LIMIT_MS).toBe(90_000);
    expect(sent[0]).not.toHaveProperty("wait");
    advance(ASK_TIME_LIMIT_MS);
    expect(sent.at(-1)).toEqual({ type: "stopAskingAgent" });
    answer({ refused: "The question was stopped." });
    await asking;
    expect(session.get()).toMatchObject({
      asking: false,
      failure: TOO_LONG,
      question: "midnight blue",
    });
  });

  it("#8503: Studio keeps Sign in with the question's subscription until the next request", async () => {
    const { bridge, answer } = heldBridge();
    const { host } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const first = session.ask(host, CHOICE);
    answer({ kind: "signed-out", refused: "Codex is signed out." });
    await first;
    expect(session.get().signIn).toBe(CHOICE.subscription);
    const next = session.ask(host, CHOICE);
    expect(session.get().signIn).toBeUndefined();
    answer({ kind: "busy", refused: "Busy." });
    await next;
    expect(session.get().signIn).toBeUndefined();
  });

  it("F-787: shows the engine's plain refusal, and one line for an answer refused or missing", async () => {
    const { bridge, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    let asking = session.ask(host, CHOICE);
    answer({ refused: "Codex is signed out. Sign in to it in Settings." });
    await asking;
    expect(session.get().failure).toBe("Codex is signed out. Sign in to it in Settings.");
    asking = session.ask(host, CHOICE);
    answer({ answer: { name: "Bad", light: PALE, dark: { ...SIX, accent: "url(https://x)" } } });
    await asking;
    expect(session.get()).toMatchObject({ failure: NO_THEME, question: "midnight blue" });
    for (const line of [
      "The answer wasn't in the shape asked for.",
      "The answer was too long.",
      "Codex gave no answer.",
    ]) {
      asking = session.ask(host, CHOICE);
      answer({ refused: line });
      await asking;
      expect(session.get().failure).toBe(NO_THEME);
    }
    expect(did).toEqual([]);
  });

  const missing: AskEndKind[] = [
    "answer-too-long",
    "wrong-shape",
    "no-answer",
    "failed",
    "declined",
    "incomplete",
    "program-limit",
  ];

  it("F-787: keeps the same line for each ending with a code or just the older engine's sentence", async () => {
    const lines: Record<
      Exclude<
        AskEndKind,
        `image-${string}` | "effort-not-offered" | "unsupported" | "timed-out-first-reply"
      >,
      string
    > = {
      stopped: "The question was stopped.",
      busy: "A question is already being answered here. Wait for it, or stop it.",
      "engine-busy": "The engine is busy with 3 other requests. Try again when one finishes.",
      closing: "The engine is closing.",
      "timed-out": "Codex didn't answer in time.",
      "answer-too-long": "The answer was too long.",
      "wrong-shape": "The answer wasn't in the shape asked for.",
      declined: "The answer wasn't in the shape asked for.",
      incomplete: "Claude Code gave no answer.",
      "program-limit": "Claude Code gave no answer.",
      "no-answer": "Codex gave no answer.",
      failed: "Codex gave no answer.",
      "signed-out": "Codex is signed out. Sign in to it in Settings.",
      "usage-limit": "Codex has reached its usage limit. Try again once it resets.",
      "model-not-offered": "Codex doesn't offer that model.",
      "no-models": "Codex has no models listed yet. Look again in Settings.",
      "no-subscription": "That subscription does not exist.",
      "cannot-answer": "Claude Code can't answer a question here yet.",
      "home-changed": "Work's folder has moved or changed. Confirm it in Settings.",
      "question-too-long": "That question is too long.",
      "bad-request": "Write a question to ask.",
    };
    const { bridge, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    for (const kind of Object.keys(lines) as (keyof typeof lines)[]) {
      const refused = lines[kind];
      const failure = kind === "stopped" ? "" : missing.includes(kind) ? NO_THEME : refused;
      for (const end of [{ refused, kind }, { refused }]) {
        const asking = session.ask(host, CHOICE);
        answer(end);
        expect(await asking).toEqual(kind === "stopped" ? { stopped: true } : { failure });
        expect(session.get()).toMatchObject({ asking: false, failure, question: "midnight blue" });
      }
    }
    expect(did).toEqual([]);
  });

  it("F-787: uses the code when the sentence would suggest another ending", async () => {
    const { bridge, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const ask = (kind: AskEndKind, refused: string) => {
      const asking = session.ask(fakeHost().host, CHOICE);
      answer({ kind, refused });
      return asking;
    };
    expect(await ask("stopped", "Codex gave no answer.")).toEqual({ stopped: true });
    for (const kind of missing) {
      expect(await ask(kind, "The question was stopped.")).toEqual({ failure: NO_THEME });
    }
    for (const kind of ["effort-not-offered", "unsupported", "timed-out-first-reply"] as const) {
      expect(await ask(kind, "A new refusal.")).toEqual({ failure: NO_THEME });
    }
    expect(await ask("signed-out", "Codex gave no answer.")).toEqual({
      failure: "Codex gave no answer.",
    });
    expect(await ask("signed-out", "not allowed")).toEqual({ failure: NO_THEME });
  });

  it("F-787: never shows a reason of the wire itself, only the engine's plain lines", async () => {
    const { bridge, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    for (const reason of ["failed", "unknown call", "not allowed", "too large"]) {
      const asking = session.ask(fakeHost().host, CHOICE);
      answer({ refused: reason });
      await asking;
      expect(session.get().failure).toBe(NO_THEME);
    }
  });

  it("F-787: says no theme came back when the call itself fails, with nothing of its error", async () => {
    const invoke = vi.fn(() => Promise.reject(new Error("socket closed at /secret/path")));
    const session = createDesignerSession({ invoke } as unknown as ClawtrateBridge);
    session.type("midnight blue");
    await session.ask(fakeHost().host, CHOICE);
    expect(session.get().failure).toBe(NO_THEME);
  });
});

const askableAccounts = (): AccountsState => ({
  ...initialAccountsState,
  status: "ready",
  accounts: [
    {
      id: "codex:codex",
      provider: "codex",
      label: "Default",
      title: "Your ChatGPT plan",
      subscription: "codex",
    },
    { id: "kiro:kiro", provider: "kiro", label: "Default", title: "Kiro", subscription: "kiro" },
    {
      id: "claude:claude",
      provider: "claude",
      label: "Default",
      title: "Your Claude plan",
      subscription: "claude",
    },
    {
      id: "claude:work",
      provider: "claude",
      label: "Work",
      title: "Work",
      nameMax: 64,
      subscription: "work",
    },
  ].map((account) => ({
    type: null,
    status: "ok",
    expiresAt: null,
    kind: "subscription",
    made: null,
    keptBy: null,
    logoutSupported: false,
    ...account,
  })) as AccountsState["accounts"],
  models: [
    {
      provider: "claude",
      id: "default",
      name: "Claude Code picks",
      available: true,
      levels: [],
      defaultLevel: null,
    },
    {
      provider: "claude",
      id: "sonnet",
      name: "Sonnet",
      available: true,
      levels: [],
      defaultLevel: null,
    },
    {
      provider: "codex",
      id: "gpt-6-luna",
      name: "Luna",
      available: true,
      levels: [],
      defaultLevel: null,
    },
  ],
});

describe("Studio image opt-in", () => {
  const listed = {
    subscriptions: ["claude", "codex"],
    asks: {
      codex: {
        effort: true,
        images: true,
        illustration: true,
        long: { firstReplyMs: 60000, totalMs: 600000 },
      },
    },
  } as const;

  it("only offers an illustration on a connected ChatGPT plan, regardless of the account title", () => {
    const accounts = askableAccounts();
    const codex = accounts.accounts[0]!;
    const eligible = (change: Partial<typeof codex>) =>
      askableOf(
        { ...accounts, accounts: [{ ...codex, plan: "plus", ...change }] },
        { ...listed, subscriptions: [...listed.subscriptions] },
      )[0]?.illustration;
    expect(eligible({})).toBe(true);
    expect(eligible({ plan: "free" })).toBeUndefined();
    expect(eligible({ plan: "unknown" })).toBeUndefined();
    expect(eligible({ type: "api_key" })).toBeUndefined();
    expect(eligible({ status: "missing" })).toBeUndefined();
    expect(eligible({ ownSignIn: "not-signed-in" })).toBeUndefined();
    expect(eligible({ ownSignIn: "ready", status: "missing" })).toBe(true);
    expect(eligible({ homeChanged: true })).toBeUndefined();
  });

  it("#4174: without an engine the image notice keeps No and offers no sign-in", async () => {
    const write = vi.fn();
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: write });
    const host = {
      ...fakeHost().host,
      extended: () => true,
      chooseExtended: () => undefined,
      prepareArtwork: vi.fn(),
    };
    const view = await mountTheme(createElement(ThemeDesigner, { host }), askableAccounts(), [], {
      reply: { ...listed, ownModels: { codex: [] } },
    });
    try {
      const button = (text: string) =>
        view.tree.root.findAll((node) => node.type === "button" && node.children[0] === text)[0]!
          .props;
      expect(view.picker()).toBe("Choose theme model: Claude Code, Sonnet");
      expect(JSON.stringify(view.tree.toJSON())).toContain(
        "Only Claude Code Sonnet will design the theme.",
      );
      await act(() => (button("Yes").onClick as () => void)());
      expect(button("No")["aria-pressed"]).toBe(true);
      expect(JSON.stringify(view.tree.toJSON())).toContain("GPT Image needs a paid ChatGPT plan.");
      expect(write).not.toHaveBeenCalledWith("clawtrate.studio.imageGeneration", "yes");
      expect(
        view.tree.root.findAll((node) => node.type === "button" && node.children[0] === "Sign in"),
      ).toHaveLength(0);
    } finally {
      await view.close();
      vi.unstubAllGlobals();
    }
  });

  it("#8548: Studio opens Codex for images and offers setup only where the person may set up agents", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {} });
    const open = vi.fn();
    const close = vi.fn();
    const forget = setAgentsPageHandler(open);
    const host = {
      ...fakeHost().host,
      extended: () => true,
      chooseExtended: () => undefined,
      prepareArtwork: vi.fn(),
    };
    try {
      for (const empty of [true, false])
        for (const owner of [true, false]) {
          const view = await mountTheme(
            createElement(
              CloseSettings.Provider,
              { value: close },
              createElement(ThemeDesigner, { host }),
            ),
            askableAccounts(),
            [],
            {
              reply: empty ? { subscriptions: [] } : { ...listed, ownModels: { codex: [] } },
              engine: true,
              owner,
            },
          );
          try {
            const buttons = (word: string) =>
              view.tree.root.findAll((node) => node.type === "button" && node.children[0] === word);
            if (!empty) await act(() => (buttons("Yes")[0]!.props.onClick as () => void)());
            const setup = buttons(empty ? "Set up" : "Sign in");
            expect(setup).toHaveLength(owner ? 1 : 0);
            if (owner) {
              await act(() => (setup[0]!.props.onClick as () => void)());
              expect(open).toHaveBeenLastCalledWith(empty ? null : "codex", null);
            }
          } finally {
            await view.close();
          }
        }
      expect(close).toHaveBeenCalledTimes(2);
    } finally {
      forget();
      vi.unstubAllGlobals();
    }
  });
});

describe("F-775: the picker", () => {
  it("uses a subscription's own models even when none are listed, else its agent's", () => {
    const accounts = askableAccounts();
    const own = { ...accounts.models[1]!, id: "small", name: "Small", levels: ["low", "high"] };
    const subscriptions = ["claude", "work"];
    const ownModels = { work: [accounts.models[0]!, own] };
    const shared = {
      subscription: "claude",
      name: "Claude Code",
      models: [{ id: "sonnet", name: "Sonnet" }],
    };
    expect(askableOf(accounts, { subscriptions, ownModels })).toEqual([
      shared,
      {
        subscription: "work",
        name: "Claude Code · Work",
        models: [{ id: "small", name: "Small", levels: ["low", "high"] }],
      },
    ]);
    expect(askableOf(accounts, { subscriptions, ownModels: { work: [] } })).toEqual([shared]);
  });

  it("lists only what the engine says can be asked, Claude Code first, without the default stand-in", () => {
    expect(askableOf(askableAccounts(), { subscriptions: ["codex", "claude", "work"] })).toEqual([
      { subscription: "claude", name: "Claude Code", models: [{ id: "sonnet", name: "Sonnet" }] },
      {
        subscription: "work",
        name: "Claude Code · Work",
        models: [{ id: "sonnet", name: "Sonnet" }],
      },
      { subscription: "codex", name: "Codex", models: [{ id: "gpt-6-luna", name: "Luna" }] },
    ]);
    // Kiro's subscription is listed in Providers, but the engine can't ask it.
    expect(
      askableOf(askableAccounts(), { subscriptions: ["codex"] }).map((each) => each.subscription),
    ).toEqual(["codex"]);
  });
});

it.each(subscriptionReplies)(
  "F-775: shows the designer only for a usable subscription reply ($name)",
  async ({ reply, enabled }) => {
    const card = createElement(ThemeDesigner, { host: fakeHost().host });
    expect(await shownFor(card, reply, askableAccounts())).toBe(enabled);
  },
);

it("F-775: refreshes the open picker when a named subscription loses and gains models", async () => {
  const card = createElement(ThemeDesigner, { host: fakeHost().host });
  const view = await mountTheme(card, askableAccounts(), ["old"]);
  try {
    expect(view.picker()).toContain("Work, old");
    view.remember("new");
    await view.refresh(["new"]);
    expect(view.picker()).toContain("Work, new");
    await view.refresh([]);
    expect(view.picker()).toContain("Claude Code, Sonnet");
  } finally {
    await view.close();
  }
});

function render(bridge: ClawtrateBridge, askableIds: string[], host = fakeHost().host) {
  const state: ClawtrateState = { ...initialState, accounts: askableAccounts() };
  // The same bridge object: the designer's conversation is the one this bridge has.
  const full = Object.assign(bridge, { getState: () => state, subscribe: () => () => {} });
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: full,
      children: createElement(DesignerCard, { host, listed: { subscriptions: askableIds } }),
    }),
  );
}

describe("F-775: the card", () => {
  it("at rest: the box, the picker on the first agent that can be asked, and the cost line", () => {
    const html = render(heldBridge().bridge, ["claude", "codex"]);
    expect(html).toContain('<h4 id="td-title">Studio</h4>');
    expect(html).toContain('aria-label="Describe a theme"');
    expect(html).toContain("Describe a color palette…");
    expect(html).toContain('aria-label="Choose theme model: Claude Code, Sonnet"');
    expect(html).toContain(COST_LINE);
    expect(html).toContain('aria-label="Apply and save theme"');
    expect(html).not.toContain("Undo");
  });

  it("with nothing that can be asked, says which agents can design one", () => {
    const html = render(heldBridge().bridge, []);
    expect(html).toContain(NO_AGENT_LINE);
    expect(html).not.toContain("Describe a theme,");
  });

  it.each(["designer", "/theme"])(
    "while a question from %s is out, the box holds the words and offers Stop without a tool mark",
    (source) => {
      const held = heldBridge();
      const session = designerSession(held.bridge);
      const words = "midnight blue with mcp__clawtrate__make_bot";
      if (source === "/theme") {
        const command = themeCommandOf(`/theme ${words}`)!;
        void session.ask(fakeHost().host, CHOICE, { ...command, fresh: true });
      } else {
        session.type(words);
        void session.ask(fakeHost().host, CHOICE);
      }
      const html = render(held.bridge, ["claude"]);
      expect(html).toContain('aria-label="Stop creating theme"');
      expect(html).toContain("readOnly");
      // The header carries the status; the line under the box keeps the plan line.
      expect(html).toContain('<span role="status" aria-atomic="true">Designing theme</span>');
      expect(html).not.toContain("Designing…");
      expect(html).toContain(COST_LINE);
      expect(html).not.toContain('aria-label="Clawtrate"');
      expect(html).not.toContain('aria-label="Apply and save theme"');
      session.stop();
    },
  );

  it("with a theme applied: the words, the reply, Undo and New, and Refine after New", async () => {
    const held = heldBridge();
    const session = designerSession(held.bridge);
    session.type("midnight blue");
    const asking = session.ask(fakeHost().host, CHOICE);
    held.answer({ answer: MIDNIGHT });
    await asking;
    let html = render(held.bridge, ["claude"]);
    expect(html).toContain("midnight blue");
    expect(html).toContain("Created and saved Midnight Gold.");
    // Undo names the change, a new theme, and never the theme's own name (#3376).
    expect(html).toContain('aria-label="Undo new theme" title="Undo new theme"');
    expect(html).not.toContain("Undo Midnight Gold");
    expect(html).toContain(">New<");
    expect(html).toContain("Refine Midnight Gold colors…");
    session.startNew();
    html = render(held.bridge, ["claude"]);
    expect(html).toContain(">Refine<");
    expect(html).toContain("Describe a color palette…");
  });

  it("with a refused answer: its line, and what was typed kept", async () => {
    const held = heldBridge();
    const session = designerSession(held.bridge);
    session.type("midnight blue");
    const asking = session.ask(fakeHost().host, CHOICE);
    held.answer({ answer: "Something lovely, I think." });
    await asking;
    await flush();
    const html = render(held.bridge, ["claude"]);
    expect(html).toContain('role="alert"');
    expect(html).toContain("No theme came back. Try again.");
    expect(html).toContain(">midnight blue</textarea>");
  });
});

/** The window's store on a page and storage of the test's own. */
function realStore(storage = new Map<string, string>()) {
  const style = new Map<string, string>();
  const host: AppearanceHost = {
    read: (key) => storage.get(key) ?? null,
    write: (key, value) => {
      if (value === null) storage.delete(key);
      else storage.set(key, value);
    },
    search: () => "",
    systemLight: () => false,
    onSystemChange: () => () => {},
    root: () => ({
      dataset: {},
      style: {
        setProperty: (name, value) => void style.set(name, value),
        removeProperty: (name) => void style.delete(name),
      },
    }),
  };
  const store = createAppearanceStore(host);
  store.start();
  return { store, style, storage };
}

describe("F-775: the designer's host on the appearance store", () => {
  it("keeps an answer as a new saved theme in use, and Undo takes it away", () => {
    const { store, style } = realStore();
    const host = storeHost(store);
    const kept = host.keep(MIDNIGHT);
    if ("refused" in kept) throw new Error(kept.refused);
    expect(kept.name).toBe("Midnight Gold");
    expect(store.shownTheme()).toMatchObject({ name: "Midnight Gold", saved: true });
    expect(style.get("--bg")).toBeDefined();
    kept.undo();
    expect(store.get().saved).toEqual([]);
    expect(store.shownTheme().id).toBe("clawtrate");
  });

  it("saves a refinement over the theme in use, same name, and Undo puts the earlier colours back", () => {
    const { store } = realStore();
    const host = storeHost(store);
    const first = host.keep(MIDNIGHT);
    if ("refused" in first) throw new Error(first.refused);
    const id = store.shownTheme().id;
    const earlier = host.current();
    const refined = host.refine({
      ...MIDNIGHT,
      name: "Ignored",
      dark: { ...SIX, sidebar: "#2a0f3d" },
    });
    if ("refused" in refined) throw new Error(refined.refused);
    expect(refined).toMatchObject({ name: "Midnight Gold", copied: false });
    expect(store.get().saved.map((theme) => theme.id)).toEqual([id]);
    expect(host.current().dark.sidebar).not.toBe(earlier.dark.sidebar);
    refined.undo();
    expect(store.shownTheme().id).toBe(id);
    expect(host.current()).toEqual(earlier);
  });

  it("refines a built-in theme by making a copy first, which Undo removes", () => {
    const { store } = realStore();
    store.chooseTheme("ocean");
    const host = storeHost(store);
    const refined = host.refine(MIDNIGHT);
    if ("refused" in refined) throw new Error(refined.refused);
    expect(refined).toMatchObject({ name: "Ocean copy", copied: true });
    expect(store.shownTheme()).toMatchObject({ name: "Ocean copy", saved: true });
    // A later refinement saves over that copy.
    const again = host.refine({ ...MIDNIGHT, dark: { ...SIX, accent: "#ff7a59" } });
    expect(again).toMatchObject({ name: "Ocean copy", copied: false });
    expect(store.get().saved).toHaveLength(1);
    if ("refused" in again) throw new Error(again.refused);
    again.undo();
    refined.undo();
    expect(store.get().saved).toEqual([]);
    expect(store.shownTheme().id).toBe("ocean");
  });
});

describe("F-775: the card after a pick, and after the window opens again", () => {
  it("offers Undo after a theme picked in the gallery or a mode chosen, and one press puts back what was in use", () => {
    const { store } = realStore();
    const host = storeHost(store);
    const bridge = heldBridge().bridge;
    expect(render(bridge, ["claude"], host)).not.toContain("Undo");
    store.chooseTheme("ocean");
    // Its name and tooltip say what it takes back, never the theme it returns to (#3376).
    const undo = (change: string) => `aria-label="Undo ${change}" title="Undo ${change}"`;
    expect(render(bridge, ["claude"], host)).toContain(undo("theme switch"));
    store.chooseTheme("ember");
    expect(render(bridge, ["claude"], host)).toContain(undo("theme switch"));
    store.chooseMode("light");
    expect(render(bridge, ["claude"], host)).toContain(undo("appearance change"));
    store.chooseMode("system");
    expect(render(bridge, ["claude"], host)).toContain(undo("appearance change"));
    host.undoPick!();
    expect(render(bridge, ["claude"], host)).not.toContain("Ocean");
    expect(render(bridge, ["claude"], host)).toContain(undo("appearance change"));
    host.undoPick!();
    expect(store.get()).toMatchObject({ mode: "dark", light: "ember", dark: "ember" });
    host.undoPick!();
    expect(store.get()).toMatchObject({ mode: "dark", light: "ocean", dark: "ocean" });
    host.undoPick!();
    expect(store.get()).toMatchObject({ mode: "dark", light: "clawtrate", dark: "clawtrate" });
    expect(render(bridge, ["claude"], host)).not.toContain("Undo");
  });

  it("uses the Extended prompt for vector designs even without image generation", () => {
    const { host } = fakeHost();
    const bridge = heldBridge().bridge;
    const html = () => render(bridge, ["claude"], host);
    host.extended = () => true;
    expect(html()).toContain("Describe a theme…");
    designerSession(bridge).refine(host);
    expect(html()).toContain("Refine Midnight Gold…");
    host.extended = () => false;
    expect(html()).toContain("Refine Midnight Gold colors…");
    designerSession(bridge).startNew(host);
    expect(html()).toContain("Describe a color palette…");
  });

  it("after a restart, offers Refine for a theme it made, and New; never for one it didn't", () => {
    const first = realStore();
    const kept = storeHost(first.store).keep(MIDNIGHT);
    if ("refused" in kept) throw new Error(kept.refused);
    // The window opens again: a new store on the same storage, and a designer with no turns.
    const again = realStore(new Map(first.storage));
    const host = storeHost(again.store);
    const html = render(heldBridge().bridge, ["claude"], host);
    expect(html).toContain("Refine Midnight Gold…");
    expect(html).toContain(">New<");
    expect(createDesignerSession(heldBridge().bridge).refining(host)).toBe(true);
    // A theme of the same name that was imported, not made here: a new theme, as before.
    const imported = realStore();
    imported.store.keepDraft(MIDNIGHT);
    const plain = storeHost(realStore(new Map(imported.storage)).store);
    const other = render(heldBridge().bridge, ["claude"], plain);
    expect(other).not.toContain("Refine Midnight Gold…");
    // It has no picture of its own, so Studio follows the row's Colors only (#3557).
    expect(other).toContain("Describe a color palette…");
  });
});

describe("F-775: the card's other ways in", () => {
  it("offers Surprise me beside Send", () => {
    const html = render(heldBridge().bridge, ["claude"]);
    expect(html).toContain('aria-label="Surprise me"');
  });

  it("offers View in chat on a theme applied, inside Settings only", async () => {
    const held = heldBridge();
    const session = designerSession(held.bridge);
    session.type("midnight blue");
    const asking = session.ask(fakeHost().host, CHOICE);
    held.answer({ answer: MIDNIGHT });
    await asking;
    expect(render(held.bridge, ["claude"])).not.toContain("View in chat");
    const state: ClawtrateState = { ...initialState, accounts: askableAccounts() };
    const full = Object.assign(held.bridge, { getState: () => state, subscribe: () => () => {} });
    const html = renderToStaticMarkup(
      createElement(CloseSettings.Provider, {
        value: () => {},
        children: createElement(BridgeProvider, {
          bridge: full,
          children: createElement(DesignerCard, {
            host: fakeHost().host,
            listed: { subscriptions: ["claude"] },
          }),
        }),
      }),
    );
    expect(html).toContain("View in chat");
  });
});

/** The window's store with a theme the designer made in use, the card's session, and its card. */
async function designed() {
  const real = realStore();
  const host = storeHost(real.store);
  const held = heldBridge();
  const session = designerSession(held.bridge);
  session.type("midnight blue");
  const asking = session.ask(host, CHOICE);
  held.answer({ answer: MIDNIGHT });
  await asking;
  const card = () => render(held.bridge, ["claude"], host);
  return { ...real, ...held, host, session, card };
}

describe("F-775: the theme designer's New and Refine drafts", () => {
  it("New clears the card at once, and nothing on screen or in storage changes", async () => {
    const { store, style, storage, host, session, card } = await designed();
    session.type("a warmer sidebar");
    const stored = new Map(storage);
    const painted = new Map(style);
    const inUse = store.shownTheme();
    session.startNew(host);
    expect(session.get()).toMatchObject({ fresh: true, question: "", failure: "" });
    expect(storage).toEqual(stored);
    expect(style).toEqual(painted);
    expect(store.shownTheme()).toEqual(inUse);
    const html = card();
    expect(html).toContain("Describe a theme…");
    expect(html).toContain(">Refine<");
    expect(html).not.toContain("a warmer sidebar");
    expect(html).not.toContain("Created and saved");
  });

  it("brings Refine's words back after New, and New's back after Refine, storing nothing", async () => {
    const { storage, host, session, card } = await designed();
    const stored = new Map(storage);
    session.type("a warmer sidebar");
    session.startNew(host);
    session.type("a foggy morning");
    session.refine(host);
    expect(session.get()).toMatchObject({ fresh: false, question: "a warmer sidebar" });
    expect(card()).toContain(">a warmer sidebar</textarea>");
    expect(card()).toContain("Refine Midnight Gold…");
    session.startNew(host);
    expect(session.get()).toMatchObject({ fresh: true, question: "a foggy morning" });
    expect(card()).toContain(">a foggy morning</textarea>");
    session.refine(host);
    expect(session.get().question).toBe("a warmer sidebar");
    expect(storage).toEqual(stored);
  });

  const routes: [string, (store: AppearanceStore, host: ThemeDesignerHost) => void][] = [
    ["another theme picked", (store) => store.chooseTheme("ocean")],
    ["the theme deleted", (store) => void store.deleteTheme(store.shownTheme().id)],
    ["the theme edited", (store) => void store.saveTheme({ ...store.shownTheme(), name: "Dusk" })],
    [
      "a theme imported",
      (store) => void store.importTheme(themeFileText(store.shownTheme(), "dark")),
    ],
    [
      "the theme refined from elsewhere",
      (_, host) => void host.refine({ ...MIDNIGHT, dark: { ...SIX, accent: "#ff7a59" } }),
    ],
  ];
  for (const [route, change] of routes) {
    it(`drops Refine's words without a word when the theme in use changed: ${route}`, async () => {
      const { store, host, session, card } = await designed();
      session.type("a warmer sidebar");
      session.startNew(host);
      change(store, host);
      session.refine(host);
      expect(session.get()).toMatchObject({ fresh: false, question: "", failure: "" });
      const html = card();
      expect(html).not.toContain("a warmer sidebar");
      expect(html).not.toContain('role="alert"');
    });
  }

  it("keeps Refine's words when the very same saved theme is picked again", async () => {
    const { store, host, session } = await designed();
    const id = store.shownTheme().id;
    session.type("a warmer sidebar");
    session.startNew(host);
    store.chooseTheme("ocean");
    store.chooseTheme(id);
    session.refine(host);
    expect(session.get().question).toBe("a warmer sidebar");
  });

  it("drops Refine's words once a new theme is kept, from New or from /theme", async () => {
    const { host, session, answer } = await designed();
    session.type("a warmer sidebar");
    session.startNew(host);
    session.type("a foggy morning");
    const fresh = session.ask(host, CHOICE);
    answer({ answer: { ...MIDNIGHT, name: "Fog" } });
    await fresh;
    expect(session.get()).toMatchObject({ fresh: false, question: "" });
    // Words for refining Fog, parked by New, and a new theme kept from a chat meanwhile.
    session.type("a paler fog");
    session.startNew(host);
    const command = session.ask(host, CHOICE, { words: "a stormy sea", fresh: true });
    answer({ answer: { ...MIDNIGHT, name: "Storm" } });
    await command;
    session.startNew(host);
    session.refine(host);
    expect(session.get().question).toBe("");
  });

  it("keeps the words when a question is stopped, on New and on Refine", async () => {
    const { host, session, sent, answer } = await designed();
    const stopped = { refused: "The question was stopped." };
    session.type("a warmer sidebar");
    const refining = session.ask(host, CHOICE);
    session.stop();
    answer(stopped);
    await refining;
    expect(session.get()).toMatchObject({ asking: false, question: "a warmer sidebar" });
    session.startNew(host);
    session.type("a foggy morning");
    const fresh = session.ask(host, CHOICE);
    // A stray navigation event cannot interrupt the question or swap the drafts.
    session.refine(host);
    expect(session.get()).toMatchObject({ asking: true, question: "a foggy morning" });
    session.stop();
    answer(stopped);
    await fresh;
    session.refine(host);
    expect(sent.filter((command) => command.type === "stopAskingAgent")).toHaveLength(2);
    expect(session.get()).toMatchObject({ asking: false, question: "a warmer sidebar" });
    session.startNew(host);
    expect(session.get().question).toBe("a foggy morning");
  });

  it("refines a saved theme three times, keeping its id and name, and three Undos give back its colours", async () => {
    const { store, host, session, answer, card } = await designed();
    const id = store.shownTheme().id;
    const original = host.current();
    for (const accent of ["#ff7a59", "#5ad1a8", "#c08cff"]) {
      session.type("a new accent");
      session.startNew(host);
      session.refine(host);
      const asking = session.ask(host, CHOICE);
      answer({ answer: { ...MIDNIGHT, name: "Other", dark: { ...SIX, accent } } });
      await asking;
      expect(store.shownTheme()).toMatchObject({ id, name: "Midnight Gold" });
      expect(store.get().saved).toHaveLength(1);
      // A refinement saved over the theme in use is a theme edit (#3376).
      expect(card()).toContain('aria-label="Undo theme edit" title="Undo theme edit"');
    }
    session.undo();
    session.undo();
    session.undo();
    expect(store.shownTheme().id).toBe(id);
    expect(host.current()).toEqual(original);
  });

  it("refines a built-in theme twice, through New and Refine, leaving exactly one copy", async () => {
    const { store, host, session, answer } = await designed();
    store.chooseTheme("ocean");
    for (const accent of ["#ff7a59", "#5ad1a8"]) {
      session.type("a new accent");
      session.startNew(host);
      session.refine(host);
      const asking = session.ask(host, CHOICE);
      answer({ answer: { ...MIDNIGHT, dark: { ...SIX, accent } } });
      await asking;
    }
    expect(store.get().saved.filter((theme) => theme.name === "Ocean copy")).toHaveLength(1);
    expect(store.shownTheme()).toMatchObject({ name: "Ocean copy" });
    expect(host.current().dark.accent).not.toBe(SIX.accent);
  });
});

/** The line a `/theme` from a chat leaves where its remembered subscription can't be asked. */
const LINE = unavailableLine("Claude Code · Work");

describe("F-776: the line a /theme leaves when its subscription can't be asked", () => {
  it("has the exact words, in one place: one sentence, and with no name only what to do", () => {
    expect(LINE).toBe("Claude Code · Work isn't available now, so choose where to design this.");
    expect(unavailableLine()).toBe("Choose where to design this.");
  });

  it("with no name known, says only what to do, as the same quiet status", () => {
    const held = heldBridge();
    designerSession(held.bridge).bring(fakeHost().host, "midnight blue");
    const html = render(held.bridge, ["claude"]);
    expect(html).toContain('<p role="status" class="td-none">Choose where to design this.</p>');
    expect(html).not.toContain("isn&#x27;t available now");
    expect(html).toContain(">midnight blue</textarea>");
  });

  it("is a quiet status, as the session line is: no alert, no check mark", () => {
    const held = heldBridge();
    designerSession(held.bridge).bring(fakeHost().host, "midnight blue", "Claude Code · Work");
    const html = render(held.bridge, ["claude"]);
    expect(html).toContain(`<p role="status" class="td-none">${LINE.replace("'", "&#x27;")}</p>`);
    expect(html).not.toContain('role="alert"');
    expect(html).not.toContain("td-reply");
    expect(html).toContain(">midnight blue</textarea>");
    expect(html).toContain("Describe a color palette…");
    // The picker keeps its fallback, the first that can be asked.
    expect(html).toContain('aria-label="Choose theme model: Claude Code, Sonnet"');
  });

  it("never shows when the designer is opened any other way", () => {
    const held = heldBridge();
    designerSession(held.bridge).type("midnight blue");
    const html = render(held.bridge, ["claude"]);
    expect(html).not.toContain("isn&#x27;t available now");
    expect(html).not.toContain('<p role="status"');
  });

  it("puts the words on New over New's own, and parks words written to refine the theme in use", async () => {
    const { host, session, card } = await designed();
    session.type("a warmer sidebar");
    session.bring(host, "a stormy sea", "Claude Code · Work");
    expect(session.get()).toMatchObject({ fresh: true, question: "a stormy sea" });
    expect(card()).not.toContain("Inspect the generated palette");
    expect(card()).toContain(">Refine<");
    session.refine(host);
    expect(session.get().question).toBe("a warmer sidebar");
    // Already on New with words of its own: the chat's take their place.
    session.startNew(host);
    session.type("a foggy morning");
    session.bring(host, "a stormy sea", "Claude Code · Work");
    expect(session.get()).toMatchObject({ fresh: true, question: "a stormy sea" });
    session.refine(host);
    expect(session.get().question).toBe("a warmer sidebar");
  });

  const ends: [string, (session: DesignerSession, host: ThemeDesignerHost) => unknown][] = [
    ["a question sent", (session, host) => session.ask(host, CHOICE)],
    [
      "Surprise me with an empty box",
      (session, host) => {
        session.type("");
        return session.surprise(host, CHOICE);
      },
    ],
    ["New pressed", (session, host) => session.startNew(host)],
  ];
  for (const [how, end] of ends)
    it(`goes away on ${how}`, async () => {
      const { host, session, card } = await designed();
      session.bring(host, "a stormy sea", "Claude Code · Work");
      expect(card()).toContain("isn&#x27;t available now");
      void end(session, host);
      expect(session.get().unavailable).toBeNull();
      expect(card()).not.toContain("isn&#x27;t available now");
      session.stop();
    });

  it("goes away on Refine pressed, and stays while the person types", async () => {
    const { host, session } = await designed();
    session.bring(host, "a stormy sea", "Claude Code · Work");
    session.type("a stormy sea at dusk");
    expect(session.get().unavailable).toEqual({ name: "Claude Code · Work" });
    session.refine(host);
    expect(session.get().unavailable).toBeNull();
  });

  it("goes away when another subscription or model is picked, which is remembered with its name", async () => {
    const written: [string, string][] = [];
    const view = await mountTheme(
      createElement(ThemeDesigner, { host: fakeHost().host }),
      askableAccounts(),
      ["old"],
    );
    vi.stubGlobal("localStorage", {
      getItem: () => JSON.stringify({ subscription: "work", model: "gone" }),
      setItem: (key: string, value: string) => void written.push([key, value]),
    });
    const session = designerSession(view.bridge);
    try {
      await act(() => session.bring(fakeHost().host, "a stormy sea", "Claude Code · Work"));
      // The picker's own choice, as its menu makes it (the menu itself needs a page).
      const [picker] = view.tree.root.findAll((node) => typeof node.props.onChoose === "function");
      const choose = picker!.props.onChoose as (choice: {
        subscription: string;
        model: string;
      }) => void;
      await act(() => choose({ subscription: "work", model: "old" }));
      expect(session.get()).toMatchObject({ unavailable: null, question: "a stormy sea" });
      expect(written.filter(([key]) => !key.startsWith("clawtrate.draft."))).toEqual([
        [
          "clawtrate.themeDesigner",
          JSON.stringify({ subscription: "work", model: "old", name: "Claude Code · Work" }),
        ],
      ]);
      expect(view.asked).toEqual([]);
    } finally {
      await view.close();
    }
  });

  it("goes away when the person leaves Appearance, and not on strict mode's trial unmount", async () => {
    // Appearance opens after /theme left the line, as Settings opens on it.
    let open = false;
    const heard = new Set<() => void>();
    function Appearance() {
      const shown = useSyncExternalStore(
        (listener) => (heard.add(listener), () => void heard.delete(listener)),
        () => open,
      );
      return shown ? createElement(ThemeDesigner, { host: fakeHost().host }) : null;
    }
    const toggle = (next: boolean) =>
      act(() => {
        open = next;
        for (const listener of heard) listener();
      });
    const view = await mountTheme(
      createElement(StrictMode, null, createElement(Appearance)),
      askableAccounts(),
      ["old"],
    );
    const session = designerSession(view.bridge);
    try {
      session.bring(fakeHost().host, "a stormy sea", "Claude Code · Work");
      await toggle(true);
      await flush();
      expect(session.get().unavailable).toEqual({ name: "Claude Code · Work" });
      await toggle(false);
      await flush();
      expect(session.get()).toMatchObject({ unavailable: null, question: "a stormy sea" });
    } finally {
      await view.close();
    }
  });
});

describe("the theme designer's Quality scale", () => {
  const FIVE = ["low", "medium", "high", "xhigh", "max"];
  const asks = { claude: { effort: true as const } };
  /** Claude Code's Sonnet listing `levels`, on an engine stating effort for `stated`'s agents. */
  const rows = (
    levels: string[] | undefined,
    stated: Record<string, { effort: true }> | null = asks,
    defaultLevel?: string,
  ) => {
    const accounts = askableAccounts();
    accounts.models = accounts.models.map((model) =>
      model.id === "sonnet" && levels
        ? { ...model, levels, defaultLevel: defaultLevel ?? null }
        : model,
    );
    return askableOf(accounts, {
      subscriptions: ["claude", "codex"],
      ...(stated ? { asks: stated } : {}),
    });
  };

  it("offers exactly the levels the model lists, in the model's order, starting at its own default", () => {
    const listed = ["max", "low", "minimal", "high"];
    expect(scaleOf(rows(listed, asks, "low"), CHOICE)).toEqual({ levels: listed, level: "low" });
    expect(scaleOf(rows(FIVE, asks, "high"), CHOICE)).toEqual({ levels: FIVE, level: "high" });
    // A model naming no default starts at Medium where it lists that, else at its lowest level.
    expect(scaleOf(rows(FIVE), CHOICE)?.level).toBe("medium");
    expect(scaleOf(rows(["high", "low", "medium"]), CHOICE)?.level).toBe("medium");
    expect(scaleOf(rows(["high", "max"]), CHOICE)?.level).toBe("high");
    expect(scaleOf(rows(["low", "xhigh"], asks, "ultra"), CHOICE)?.level).toBe("low");
    // Each level once, plain text only.
    expect(scaleOf(rows(["low", "low", "", "x".repeat(101), "high"]), CHOICE)?.levels).toEqual([
      "low",
      "high",
    ]);
  });

  it("shows no scale for a model that lists none or one, or where the engine doesn't state effort for its agent", () => {
    expect(scaleOf(rows([]), CHOICE)).toBeNull();
    expect(scaleOf(rows(["high"], asks, "high"), CHOICE)).toBeNull();
    expect(choiceOf(rows(["high"]), { ...CHOICE, effort: "high" })).not.toHaveProperty("effort");
    expect(scaleOf(rows(undefined), CHOICE)).toBeNull();
    expect(scaleOf(rows(FIVE, null), CHOICE)).toBeNull();
    expect(scaleOf(rows(FIVE, { codex: { effort: true } }), CHOICE)).toBeNull();
    // Without a scale, nothing is sent: the choice carries no level, even one kept for it.
    expect(choiceOf(rows(FIVE, null), { ...CHOICE, effort: "max" })).not.toHaveProperty("effort");
    expect(choiceOf(rows([]), { ...CHOICE, effort: "max" })).not.toHaveProperty("effort");
    expect(choiceOf(rows(FIVE), { ...CHOICE, effort: "max" })).toMatchObject({ effort: "max" });
    expect(choiceOf(rows(FIVE), { ...CHOICE, effort: "ultra" })).not.toHaveProperty("effort");
  });

  it("names each level and what it does in one place, and says under the box what a higher level costs", () => {
    expect(FIVE.map(levelName)).toEqual(["Low", "Medium", "High", "Extra high", "Max"]);
    expect(FIVE.map(levelLine)).toEqual([
      "Make a quick first pass.",
      "Balance speed and detail.",
      "Check the reference, colors and contrast.",
      "Compare designs and refine the details.",
      "Take extra time to review the whole design.",
    ]);
    expect(costLine(true)).toBe(
      "Uses your plan, like any message. Higher effort can take longer and cost more.",
    );
    expect(costLine(false)).toBe(COST_LINE);
    // A level the design has no name for goes by the model's own, as a bot's Effort menu shows it,
    // with no tip.
    expect(levelName("minimal")).toBe("Minimal");
    expect(levelLine("minimal")).toBeUndefined();
    expect(levelName("toString")).toBe("ToString");
  });

  it("explains an unconfirmed quality level, and keeps the words", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host, did } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("midnight blue");
    const asking = session.ask(host, { ...CHOICE, effort: "max" });
    expect(sent.at(-1)).toMatchObject({ type: "askAgent", effort: "max" });
    const line = "Studio couldn’t confirm the requested effort. Your theme is unchanged.";
    answer({
      kind: "effort-not-offered",
      refused: "That model doesn't offer this quality level. Choose another level.",
    });
    expect(await asking).toEqual({ failure: line });
    expect(session.get()).toMatchObject({ failure: line, question: "midnight blue" });
    expect(did).toEqual([]);
  });

  /** Storage of the test's own, holding `kept` as the designer's remembered choice. */
  const storage = (kept?: object) => {
    const items = new Map<string, string>();
    if (kept) items.set("clawtrate.themeDesigner", JSON.stringify(kept));
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => void items.set(key, value),
      removeItem: (key: string) => void items.delete(key),
    });
    return () => JSON.parse(items.get("clawtrate.themeDesigner") ?? "null") as unknown;
  };

  /** The card on Work's models; each of `levels` by model id; the engine states effort. */
  async function card(
    levels: Record<string, { levels: string[]; defaultLevel?: string }>,
    kept?: object,
    stated: unknown = asks,
  ) {
    const { host, did } = fakeHost();
    const view = await mountTheme(createElement(ThemeDesigner, { host }), askableAccounts(), [
      "old",
      "new",
    ]);
    const stored = storage(kept ?? { subscription: "work", model: "old" });
    view.question.levels = levels;
    view.question.asks = stated;
    await view.refresh(["old", "new"]);
    const find = (match: (node: { type: unknown; props: Record<string, unknown> }) => boolean) =>
      view.tree.root.findAll(match)[0];
    const slider = () => find((node) => node.type === "input" && node.props.type === "range");
    const text = () => JSON.stringify(view.tree.toJSON());
    return {
      view,
      did,
      stored,
      slider,
      text,
      /** The level the scale stands at, by its value as a reader hears it. */
      shown: () =>
        (slider()?.props["aria-valuetext"] as string | undefined)?.replace(/ effort$/, ""),
      /** The line under the box. */
      under: () =>
        view.tree.root
          .findAll((node) => node.type === "p" && node.props.className === "td-cost")
          .map((node) => node.children.join(""))[0],
      stops: () => Number(slider()?.props.max) + 1,
      move: (index: number) =>
        act(() =>
          (slider()!.props.onChange as (event: unknown) => void)({
            target: { value: String(index) },
          }),
        ),
      press: (name: string) =>
        act(() =>
          (
            find((node) => node.type === "button" && node.props.children === name)!.props
              .onClick as () => void
          )(),
        ),
      choose: (model: string) =>
        act(() =>
          (
            find((node) => typeof node.props.onChoose === "function")!.props.onChoose as (
              choice: object,
            ) => void
          )({ subscription: "work", model }),
        ),
      async send(words: string) {
        const session = designerSession(view.bridge);
        await act(() => session.type(words));
        await act(async () => {
          (find((node) => node.type === "form")!.props.onSubmit as (event: object) => void)({
            preventDefault() {},
          });
          await flush();
        });
        return view.asked.at(-1);
      },
    };
  }

  it("is one slider named Quality, its value the level shown, with the stops the model lists", async () => {
    const at = await card({ old: { levels: FIVE, defaultLevel: "medium" } });
    try {
      const slider = at.slider()!;
      expect(at.stops()).toBe(5);
      expect(slider.props.value).toBe(1);
      expect(at.shown()).toBe("Medium");
      const named = at.view.tree.root.findAll(
        (node) => node.props.id === slider.props["aria-labelledby"],
      );
      expect(named.map((node) => node.children.join(""))).toEqual([QUALITY_LABEL]);
      // The level's line is its tip, which describes the slider; the cost goes under the box.
      const tip = at.view.tree.root.findAll(
        (node) => node.props.id === slider.props["aria-describedby"],
      );
      expect(tip.map((node) => [node.props.role, node.children.join("")])).toEqual([
        ["tooltip", "Balance speed and detail."],
      ]);
      expect(at.under()).toBe(costLine(true));
      // It sits in the bar, between the model and Surprise me.
      type Drawn = { props: { className?: string }; children: (Drawn | string)[] | null };
      const find = (node: Drawn | string, name: string): Drawn | undefined =>
        typeof node === "string"
          ? undefined
          : node.props.className === name
            ? node
            : (node.children ?? []).map((child) => find(child, name)).find(Boolean);
      const bar = find(at.view.tree.toJSON() as Drawn, "td-bar")!;
      expect(bar.children!.map((child) => (child as Drawn).props.className).slice(0, 3)).toEqual([
        "td-pick",
        "td-quality",
        "td-link td-surprise",
      ]);
      // The ends also name the quality they set.
      for (const end of [FASTER, MORE_DETAIL]) {
        const button = at.view.tree.root.findAll(
          (node) => node.type === "button" && node.props.children === end,
        )[0]!;
        expect(button.props["aria-label"]).toBe(
          end + ", set quality to " + (end === FASTER ? "Low" : "Max"),
        );
      }
      await at.press(MORE_DETAIL);
      expect(at.shown()).toBe("Max");
      await at.press(FASTER);
      expect(at.shown()).toBe("Low");
    } finally {
      await at.view.close();
    }
  });

  it("sends the level on the scale as each question is sent: New, then a refinement at another level", async () => {
    const at = await card({ old: { levels: FIVE, defaultLevel: "high" } });
    try {
      // Never moved: the level shown, the model's own default.
      at.view.question.end = { answer: MIDNIGHT };
      expect(await at.send("midnight blue")).toMatchObject({
        type: "askAgent",
        model: "old",
        effort: "high",
      });
      expect(at.did).toEqual(["keep Midnight Gold"]);
      // A refinement uses the level on the scale now, not the one that made the theme.
      await at.move(4);
      expect(at.stored()).toMatchObject({ subscription: "work", model: "old", effort: "max" });
      expect(await at.send("a warmer sidebar")).toMatchObject({ effort: "max" });
      expect(at.did.at(-1)).toBe("refine Midnight Gold");
      await at.move(0);
      expect(await at.send("cooler")).toMatchObject({ effort: "low" });
    } finally {
      await at.view.close();
    }
  });

  it("shows no scale and sends no level for a model that lists one level, or none", async () => {
    const at = await card(
      { new: { levels: FIVE }, old: { levels: ["high"], defaultLevel: "high" } },
      { subscription: "work", model: "new" },
    );
    try {
      expect(at.stops()).toBe(5);
      await at.choose("old");
      expect(at.slider()).toBeUndefined();
      expect(at.under()).toBe(COST_LINE);
      expect(await at.send("midnight blue")).not.toHaveProperty("effort");
      at.view.question.levels = { new: { levels: FIVE } };
      await at.view.refresh(["old", "new"]);
      expect(at.slider()).toBeUndefined();
      expect(at.text()).not.toContain(QUALITY_LABEL);
      expect(at.text()).not.toContain(HIGHER_COSTS);
      expect(await at.send("midnight blue")).not.toHaveProperty("effort");
    } finally {
      await at.view.close();
    }
  });

  it("shows no scale and sends no level where the engine doesn't state effort for the agent", async () => {
    const at = await card(
      { old: { levels: FIVE } },
      { subscription: "work", model: "old", effort: "max" },
    );
    try {
      expect(at.shown()).toBe("Max");
      for (const stated of [undefined, { codex: { effort: true } }]) {
        at.view.question.asks = stated;
        await at.view.refresh(["old", "new"]);
        expect(at.slider()).toBeUndefined();
        expect(await at.send("midnight blue")).not.toHaveProperty("effort");
      }
    } finally {
      await at.view.close();
    }
  });

  it("forgets, without a word, a kept level the model no longer lists, and starts at its default", async () => {
    const at = await card(
      { old: { levels: ["low", "medium", "high"], defaultLevel: "medium" } },
      { subscription: "work", model: "old", name: "Claude Code · Work", effort: "max" },
    );
    try {
      expect(at.shown()).toBe("Medium");
      expect(at.stored()).toEqual({
        subscription: "work",
        model: "old",
        name: "Claude Code · Work",
      });
      expect(remembered()).not.toHaveProperty("effort");
      expect(at.view.tree.root.findAll((node) => node.props.role === "alert")).toEqual([]);
      expect(await at.send("midnight blue")).toMatchObject({ effort: "medium" });
    } finally {
      await at.view.close();
    }
  });

  it("never brings back a level kept for a model the card no longer shows", async () => {
    // The saved model is gone: the card falls back to Sonnet, at its own default, Medium.
    const at = await card(
      {
        sonnet: { levels: ["low", "medium"], defaultLevel: "medium" },
        new: { levels: ["low", "high", "max"], defaultLevel: "low" },
      },
      { subscription: "work", model: "gone", name: "Claude Code · Work", effort: "max" },
    );
    try {
      expect(at.view.picker()).toBe("Choose theme model: Claude Code, Sonnet");
      expect(at.shown()).toBe("Medium");
      await at.choose("new");
      // The new model's own default, not the Max kept for the gone one.
      expect(at.shown()).toBe("Low");
      expect(at.stored()).toEqual({
        subscription: "work",
        model: "new",
        name: "Claude Code · Work",
      });
      expect(await at.send("midnight blue")).toMatchObject({ model: "new", effort: "low" });
    } finally {
      await at.view.close();
    }
  });

  it("with the saved model missing and the card fallen back, choosing a model offering Low and Max doesn't bring back the hidden Max", async () => {
    const at = await card(
      {
        sonnet: { levels: ["low", "high"], defaultLevel: "high" },
        new: { levels: ["low", "max"], defaultLevel: "low" },
      },
      { subscription: "work", model: "gone", effort: "max" },
    );
    try {
      expect(at.shown()).toBe("High");
      await at.choose("new");
      expect(at.shown()).toBe("Low");
      expect(at.stored()).not.toHaveProperty("effort");
      expect(await at.send("midnight blue")).toMatchObject({ model: "new", effort: "low" });
    } finally {
      await at.view.close();
    }
  });

  it("still carries a level the person chose to a model that lists it, and keeps it", async () => {
    const at = await card({
      old: { levels: FIVE, defaultLevel: "medium" },
      new: { levels: ["low", "max"], defaultLevel: "low" },
    });
    try {
      await at.press(MORE_DETAIL);
      expect(at.stored()).toMatchObject({ model: "old", effort: "max" });
      await at.choose("new");
      expect(at.shown()).toBe("Max");
      expect(at.stored()).toMatchObject({ model: "new", effort: "max" });
      expect(await at.send("midnight blue")).toMatchObject({ model: "new", effort: "max" });
    } finally {
      await at.view.close();
    }
  });

  it("doesn't carry a level the scale only started at: the next model shows and sends its own default", async () => {
    const at = await card({
      old: { levels: FIVE, defaultLevel: "high" },
      new: { levels: ["low", "high"], defaultLevel: "low" },
    });
    try {
      expect(at.shown()).toBe("High");
      await at.choose("new");
      // High was never chosen, though the next model lists it.
      expect(at.shown()).toBe("Low");
      expect(await at.send("midnight blue")).toMatchObject({ model: "new", effort: "low" });
      expect(at.stored()).not.toHaveProperty("effort");
    } finally {
      await at.view.close();
    }
  });

  it("re-reads the levels when the model changes: the level chosen stays where it is listed, else the model's default", async () => {
    const at = await card({
      old: { levels: FIVE, defaultLevel: "high" },
      new: { levels: ["low", "medium", "max"], defaultLevel: "medium" },
    });
    try {
      await at.move(4);
      await at.choose("new");
      expect(at.stops()).toBe(3);
      expect(at.shown()).toBe("Max");
      expect(at.stored()).toMatchObject({ model: "new", effort: "max" });
      await at.choose("old");
      await at.move(3);
      expect(at.shown()).toBe("Extra high");
      await at.choose("new");
      // Extra high isn't offered there: the scale starts at that model's own default, and nothing
      // is kept for it.
      expect(at.shown()).toBe("Medium");
      expect(at.stored()).toEqual({
        subscription: "work",
        model: "new",
        name: "Claude Code · Work",
      });
      expect(await at.send("midnight blue")).toMatchObject({ model: "new", effort: "medium" });
    } finally {
      await at.view.close();
    }
  });
});

describe("the theme designer's header", () => {
  /** The header's words, between its tags, from a render of the card. */
  const header = (html: string) =>
    /<div class="td-header"[\s\S]*?<\/strong>[\s\S]*?<\/div><\/div>/.exec(html)![0];
  /** A clock the test moves, from 0. */
  const clock = () => {
    let at = 0;
    return { now: () => at, set: (ms: number) => void (at = ms) };
  };

  it("says what each question makes for the whole wait", () => {
    expect(statusOf("new")).toBe("Designing theme");
    expect(statusOf("refine")).toBe("Refining theme");
  });

  it("at rest names the theme in use; after New, a new theme with a prompt to start", () => {
    const held = heldBridge();
    const { host } = fakeHost();
    let html = header(render(held.bridge, ["claude"], host));
    expect(html).toContain('<span role="status" aria-atomic="true">Current theme</span>');
    expect(html).toContain('<strong title="Midnight Gold">Midnight Gold</strong>');
    expect(html).toContain('data-phase="rest"');
    expect(html).not.toContain("td-swatches");
    expect(html).not.toContain('role="timer"');
    designerSession(held.bridge).startNew(host);
    html = header(render(held.bridge, ["claude"], host));
    expect(html).toContain('<strong title="New theme">New theme</strong>');
    expect(html).toContain("Start with a prompt.");
    expect(html).not.toContain("Current theme");
  });

  it("reads Designing theme for a new theme and Refining theme for a refinement, with the time from the send", async () => {
    const held = heldBridge();
    const { host } = fakeHost();
    const time = clock();
    const session = designerSession(held.bridge);
    const progress = designerProgress(session, time.now);
    time.set(5_000);
    session.type("midnight blue");
    const first = askFromCard(session, progress, host, CHOICE);
    let html = header(render(held.bridge, ["claude"], host));
    expect(html).toContain('<span role="status" aria-atomic="true">Designing theme</span>');
    expect(html).toContain('<strong title="New theme">New theme</strong>');
    expect(html).toContain('<span role="timer" aria-live="off" class="td-duration">0:00</span>');
    expect(html).toContain('data-phase="waiting"');
    time.set(5_000 + 61_000);
    expect(header(render(held.bridge, ["claude"], host))).toContain(">1:01</span>");
    held.answer({ answer: MIDNIGHT });
    await first;

    // A theme made here is in use: the next question refines it, timed from its own send.
    time.set(200_000);
    session.type("a warmer sidebar");
    const second = askFromCard(session, progress, host, CHOICE);
    time.set(200_000 + 59_999);
    html = header(render(held.bridge, ["claude"], host));
    expect(html).toContain('<span role="status" aria-atomic="true">Refining theme</span>');
    expect(html).toContain('<strong title="Midnight Gold">Midnight Gold</strong>');
    expect(html).toContain(">0:59</span>");
    stopFromCard(session, progress);
    await second;
  });

  it("cancels a design before toggling Extended and gives one step for each successful switch", async () => {
    const held = heldBridge();
    const session = designerSession(held.bridge);
    const events: string[] = [];
    let on = true;
    const host = {
      ...fakeHost().host,
      extended: () => on,
      chooseExtended(next: boolean) {
        events.push(session.get().asking ? "busy" : "idle");
        on = next;
        return undefined;
      },
    };
    const stop = hapticsFrom((kind) => events.push(kind));
    try {
      session.type("a foggy morning");
      const answer = askFromCard(session, designerProgress(session), host, CHOICE);
      toggleExtended(session, host, false);
      await answer;
      toggleExtended(session, host, true);
      expect(events).toEqual(["idle", "align", "idle", "align"]);
      const refused = { ...host, chooseExtended: () => ({ line: "Unavailable" }) };
      expect(toggleExtended(session, refused, false)).toBe("Unavailable");
      expect(events).toHaveLength(4);
    } finally {
      stop();
    }
  });

  it("heads the card, above its title row", () => {
    const html = render(heldBridge().bridge, ["claude"]);
    expect(html.indexOf('class="td-header"')).toBeGreaterThan(-1);
    expect(html.indexOf('class="td-header"')).toBeLessThan(html.indexOf('class="td-top"'));
  });

  it("turns New and Refine off while a question is out, so only Stop ends it", async () => {
    const { session, card } = await designed();
    const progress = designerProgress(session);
    const host = fakeHost().host;
    session.type("a warmer sidebar");
    void askFromCard(session, progress, host, CHOICE);
    expect(card()).toMatch(
      /<button type="button" class="td-link" title="Create a separate theme" aria-pressed="false" disabled="">/,
    );
    stopFromCard(session, progress);
    expect(card()).toMatch(
      /<button type="button" class="td-link" title="Create a separate theme" aria-pressed="false">/,
    );
    session.startNew();
    session.type("a foggy morning");
    void askFromCard(session, progress, host, CHOICE);
    expect(card()).toMatch(
      /<button type="button" class="td-link" title="Update Midnight Gold" aria-pressed="false" disabled="">/,
    );
    stopFromCard(session, progress);
  });

  it("writes the time waited as m:ss from a start and a clock", () => {
    expect(elapsedText(1_000, 1_000)).toBe("0:00");
    expect(elapsedText(1_000, 60_999)).toBe("0:59");
    expect(elapsedText(1_000, 61_000)).toBe("1:00");
    expect(elapsedText(0, (61 * 60 + 5) * 1000)).toBe("61:05");
  });

  it("shows no timer for a question it did not see sent", () => {
    const held = heldBridge();
    const { host } = fakeHost();
    const session = designerSession(held.bridge);
    session.type("midnight blue");
    void session.ask(host, CHOICE);
    const html = header(render(held.bridge, ["claude"], host));
    expect(html).toContain("Designing theme");
    expect(html).not.toContain('role="timer"');
    session.stop();
  });

  it("after Stop says it stopped, quietly, and what was typed stays", async () => {
    const held = heldBridge();
    const { host, did } = fakeHost();
    const session = designerSession(held.bridge);
    const progress = designerProgress(session);
    session.type("midnight blue");
    const asking = askFromCard(session, progress, host, CHOICE);
    stopFromCard(session, progress);
    // The stop is the session's own, unchanged: the question, then one stop, and nothing more.
    expect(held.sent.map((command) => command.type)).toEqual(["askAgent", "stopAskingAgent"]);
    await asking;
    const html = render(held.bridge, ["claude"], host);
    expect(STOPPED_LINE).toBe("Stopped designing the theme");
    expect(html).toContain('<p role="status" class="td-none">Stopped designing the theme</p>');
    expect(html).not.toContain('role="alert"');
    expect(html).toContain(">midnight blue</textarea>");
    expect(header(html)).toContain('<span role="status" aria-atomic="true">Current theme</span>');
    expect(did).toEqual([]);
    // Typing again: the line has done its work.
    session.type("midnight blue, darker");
    expect(render(held.bridge, ["claude"], host)).not.toContain(STOPPED_LINE);
  });

  it("changes nothing when an answer comes after Stop", async () => {
    const held = heldBridge();
    const { host, did } = fakeHost();
    const session = designerSession(held.bridge);
    const progress = designerProgress(session);
    const shown = progress.show(host);
    session.type("midnight blue");
    void askFromCard(session, progress, host, CHOICE);
    stopFromCard(session, progress);
    const before = progress.get();
    const html = render(held.bridge, ["claude"], host);
    // The fixture's engine already answered Stop; this one comes late.
    held.answer({ answer: { ...MIDNIGHT, name: "Too Late" } });
    await flush();
    expect(progress.get()).toBe(before);
    expect(render(held.bridge, ["claude"], host)).toBe(html);
    expect(did).toEqual([]);
    shown();
  });

  it("shows the answer's name and six swatches, in their order, while the answer is revealed", async () => {
    expect(swatchesOf(MIDNIGHT, "dark")).toEqual([
      "#101828",
      "#0b1220",
      "#7d93c7",
      "#d4a84b",
      "#26334d",
      "#f2ede1",
    ]);
    expect(swatchesOf(MIDNIGHT, "light")).toEqual([
      "#f7f3ea",
      "#0b1220",
      "#7d93c7",
      "#d4a84b",
      "#26334d",
      "#1d2433",
    ]);
    const held = heldBridge();
    const { host } = fakeHost(undefined, { ...MIDNIGHT, name: "Clawtrate" });
    const session = designerSession(held.bridge);
    const progress = designerProgress(session);
    const shown = progress.show(host);
    session.type("midnight blue");
    const asking = askFromCard(session, progress, host, CHOICE);
    held.answer({ answer: MIDNIGHT });
    await asking;
    let html = header(render(held.bridge, ["claude"], host));
    expect(html).toContain('data-phase="arrived"');
    expect(html).toContain('<span role="status" aria-atomic="true">Current theme</span>');
    expect(html).toContain('<strong title="Midnight Gold">Midnight Gold</strong>');
    expect(html).toContain(
      'role="img" aria-label="Studio palette #101828, #0b1220, #7d93c7, #d4a84b, #26334d, #f2ede1"',
    );
    expect([...html.matchAll(/background:(#[0-9a-f]{6})/g)].map((found) => found[1])).toEqual(
      swatchesOf(MIDNIGHT, "dark"),
    );
    // Once the reveal is over, the header rests on the name, with no swatches.
    progress.revealed(progress.get().run);
    html = header(render(held.bridge, ["claude"], host));
    expect(html).toContain('data-phase="rest"');
    expect(html).toContain("Midnight Gold");
    expect(html).not.toContain("td-swatches");
    shown();
  });

  async function revealing() {
    const { store } = realStore(new Map([["extended", "on"]]));
    const host = storeHost(store);
    const held = heldBridge();
    const session = designerSession(held.bridge);
    const progress = designerProgress(session);
    const hide = progress.show(host);
    const top = () => header(render(held.bridge, ["claude"], host));
    session.type("midnight blue");
    const asking = askFromCard(session, progress, host, CHOICE);
    held.answer({ answer: MIDNIGHT });
    await asking;
    expect(top()).toContain('data-phase="arrived"');
    return { store, host, session, top, hide, answer: held.answer };
  }

  it("Undo ends the reveal on the restored theme", async () => {
    const { session, top, hide } = await revealing();
    session.undo();
    expect(top()).toContain('data-phase="rest"');
    expect(top()).toContain('<strong title="Clawtrate">Clawtrate</strong>');
    expect(top()).not.toContain("td-swatches");
    hide();
  });

  it("Undo ends a refinement's reveal even when its colours were unchanged", async () => {
    const { session, host, top, hide, answer } = await revealing();
    const before = host.mark();
    session.type("keep these colours");
    const asking = session.ask(host, CHOICE);
    answer({ answer: MIDNIGHT });
    await asking;
    expect(host.mark()).toBe(before);
    expect(top()).toContain('data-phase="arrived"');
    session.undo();
    expect(top()).toContain('data-phase="rest"');
    hide();
  });

  it("New ends the reveal and Refine does not bring it back", async () => {
    const { session, host, top, hide } = await revealing();
    session.startNew(host);
    expect(top()).toContain('data-phase="rest"');
    expect(top()).toContain("New theme");
    expect(top()).toContain("Start with a prompt.");
    session.refine(host);
    expect(top()).toContain("Midnight Gold");
    expect(top()).not.toContain("td-swatches");
    hide();
  });

  it("picking another theme ends the reveal even if the person switches straight back", async () => {
    const { store, top, hide } = await revealing();
    const id = store.shownTheme().id;
    store.chooseTheme("ocean");
    store.chooseTheme(id);
    expect(top()).toContain('data-phase="rest"');
    expect(top()).not.toContain("td-swatches");
    hide();
  });

  it("never reveals an answer that came while no card was shown", async () => {
    const held = heldBridge();
    const { host } = fakeHost();
    const session = designerSession(held.bridge);
    const progress = designerProgress(session);
    session.type("midnight blue");
    const asking = askFromCard(session, progress, host, CHOICE);
    held.answer({ answer: MIDNIGHT });
    await asking;
    expect(progress.get().arrived).toBeNull();
    expect(header(render(held.bridge, ["claude"], host))).toContain('data-phase="rest"');
  });
});

describe("Studio references", () => {
  const choice = { ...CHOICE, recipient: "Claude Code" };
  const references = [
    { preview: "full", wire: "first" },
    { preview: "second full", wire: "second" },
  ];
  const loop = {
    preview: "frame",
    wire: "frame",
    wallpaper: "poster",
    moving: {
      kind: "video" as const,
      clip: new Blob(["loop"]),
      poster: "poster",
      pixels: new Uint8ClampedArray(),
    },
  };

  for (const outcome of ["kept", "saved"] as const) {
    it(`#3353: a typed request keeps the local loop after the theme is ${outcome}`, async () => {
      const { store } = realStore();
      const { bridge, sent, answer } = heldBridge();
      const session = createDesignerSession(bridge);
      session.attach([loop]);
      session.type("cooler accents");
      const asking = session.ask(storeHost(store), choice);
      expect(sent[0]).toMatchObject({ type: "askAgent", prompt: "cooler accents" });
      expect(sent[0]).not.toHaveProperty("images");
      if (outcome === "saved") store.chooseTheme("ocean");
      answer({ answer: MIDNIGHT });
      expect(await asking).toHaveProperty(outcome);
      expect(session.get()).toMatchObject({ question: "", references: [loop] });
    });
  }

  it("#3353: a successful request clears sent pictures and keeps only the local loop", async () => {
    const { bridge, sent, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    session.attach([loop, ...references]);
    session.type("cooler accents");
    const asking = session.ask(fakeHost().host, choice);
    expect(sent[0]).toMatchObject({ images: ["first", "second"] });
    answer({ answer: MIDNIGHT });
    await asking;
    expect(session.get()).toMatchObject({ question: "", references: [loop] });
  });

  it("Surprise me leaves a half typed question or an attached picture alone and asks nothing", async () => {
    const { bridge, sent } = heldBridge();
    const { host } = fakeHost();
    const session = createDesignerSession(bridge);
    session.type("half typed");
    const before = session.get();
    const attempt = session.surprise(host, choice);
    expect(sent).toEqual([]);
    expect(session.get()).toBe(before);
    expect(session.get()).toMatchObject({ question: "half typed" });
    await attempt;
    session.type("");
    session.attach(references.slice(0, 1));
    const attached = session.get();
    await session.surprise(host, choice);
    expect(sent).toEqual([]);
    expect(session.get()).toBe(attached);
  });

  for (const outcome of ["Stop", "refusal", "answer"]) {
    it(`Surprise me preserves New's parked question and picture after ${outcome}`, async () => {
      const { host, session, sent, answer } = await designed();
      session.startNew(host);
      session.type("a foggy morning");
      const picture = references.slice(0, 1);
      session.attach(picture);
      session.refine(host);
      expect(session.get()).toMatchObject({ question: "", references: [] });
      const asking = session.surprise(host, choice);
      expect(sent[1]).toMatchObject({
        type: "askAgent",
        prompt: expect.stringContaining("called "),
      });
      expect(sent[1]).not.toHaveProperty("images");
      expect(JSON.stringify(sent[1])).not.toContain("a foggy morning");
      if (outcome === "Stop") session.stop();
      else answer(outcome === "answer" ? { answer: MIDNIGHT } : { refused: "Try again." });
      await asking;
      session.refine(host);
      session.startNew(host);
      expect(session.get()).toMatchObject({ question: "a foggy morning", references: picture });
    });
  }

  it("Surprise me leaves Refine's parked words and picture tied to their original theme on Stop", async () => {
    const { host, session, sent } = await designed();
    session.type("a warmer sidebar");
    session.attach(references);
    session.startNew(host);
    const asking = session.surprise(host, choice);
    expect(sent[1]).not.toHaveProperty("images");
    session.stop();
    await asking;
    session.refine(host);
    expect(session.get()).toMatchObject({ question: "a warmer sidebar", references });
  });

  it("uses only an explicit image offer from the current agent, even with a remembered choice", () => {
    const offered = askableOf(askableAccounts(), {
      subscriptions: ["claude", "work", "codex"],
      asks: { claude: { effort: true, images: true }, codex: { effort: true } },
    });
    expect(choiceOf(offered, CHOICE)?.recipient).toBe("Claude Code");
    expect(offered.find((each) => each.subscription === "work")?.recipient).toBe("Claude Code");
    const codex = offered.find((each) => each.subscription === "codex")!;
    expect(
      choiceOf(offered, { ...choice, subscription: "codex", model: codex.models[0]!.id }),
    ).not.toHaveProperty("recipient");
  });
  it("sends only the fitted previews with the card, keeps drafts on refusal, and clears only on success", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host } = fakeHost();
    const session = createDesignerSession(bridge);
    session.attach(references);
    expect(await session.ask(host, CHOICE)).toMatchObject({
      failure: expect.stringContaining("can’t receive image references"),
    });
    expect(sent).toEqual([]);
    const rejected = session.ask(host, choice);
    expect(sent[0]).toMatchObject({
      prompt: "Create a cohesive theme from these references. Match the color palette.",
      images: ["first", "second"],
    });
    expect(session.get().sendingTo).toBe("Claude Code");
    answer({ kind: "bad-request", refused: "Bad preview." });
    expect(await rejected).toEqual({ failure: "Attach a PNG or JPEG under 12 MB and try again." });
    expect(session.get().references).toEqual(references);
    const chat = session.ask(host, choice, { words: "sunrise", fresh: true });
    expect(sent[1]).not.toHaveProperty("images");
    expect(session.get().sendingTo).toBeUndefined();
    answer({ answer: MIDNIGHT });
    await chat;
    session.startNew(host);
    expect(session.get().references).toEqual([]);
    session.attach(references.slice(0, 1));
    session.refine(host);
    expect(session.get().references).toEqual(references);
    session.startNew(host);
    expect(session.get().references).toEqual(references.slice(0, 1));
    session.refine(host);
    const updating = session.ask(host, choice);
    expect(sent.at(-1)).toMatchObject({
      prompt: expect.stringContaining(
        "Refine the current theme using these references. Match the color palette.",
      ),
    });
    answer({ answer: MIDNIGHT });
    await updating;
    expect(session.get().references).toEqual([]);
    expect(JSON.stringify(session.get().turns)).not.toContain("full");
  });
  it("retries a refused save locally only when the same previews are still attached", async () => {
    const { bridge, sent, answer } = heldBridge();
    const { host } = fakeHost("No space.");
    const session = createDesignerSession(bridge);
    session.attach(references);
    const first = session.ask(host, choice);
    answer({ answer: MIDNIGHT });
    expect(await first).toEqual({ failure: "No space." });
    expect(await session.ask(host, choice)).toEqual({ failure: "No space." });
    expect(sent).toHaveLength(1);

    session.attach([...references].reverse());
    const reordered = session.ask(host, choice);
    expect(sent[1]).toMatchObject({ images: ["second", "first"] });
    answer({ answer: MIDNIGHT });
    await reordered;
  });
  it("does not replace a stopped image draft or send it on a later text-only question", async () => {
    const { bridge, sent, answer } = heldBridge();
    const session = createDesignerSession(bridge);
    const { host } = fakeHost();
    session.attach(references.slice(0, 1));
    const run = session.ask(host, choice);
    expect(sent[0]).toMatchObject({
      prompt: "Create a cohesive theme from this reference. Match the color palette.",
      images: ["first"],
    });
    session.attach([]);
    session.stop();
    answer({ answer: MIDNIGHT });
    expect(await run).toEqual({ stopped: true });
    expect(session.get().references).toEqual(references.slice(0, 1));
    session.attach([]);
    session.type("a red sky");
    const next = session.ask(host, CHOICE);
    expect(sent.at(-1)).not.toHaveProperty("images");
    answer({ answer: MIDNIGHT });
    await next;
  });
});

describe("Studio history and inspection", () => {
  it("shows only this theme's successful turns, hides them on New and restores them on return until Undo", async () => {
    const { store, host, session, answer, card, bridge } = await designed();
    const original = store.shownTheme().id;
    expect(card()).not.toContain("Conversation history");
    session.type("warmer accents");
    const ask = session.ask(host, CHOICE);
    answer({ answer: MIDNIGHT });
    await ask;
    expect(card()).toContain("Conversation history");
    expect(card()).not.toContain("midnight blue");
    expect(render(bridge, [], host)).not.toContain("Conversation history");
    session.startNew(host);
    expect(card()).not.toContain("Conversation history");
    session.refine(host);
    expect(card()).toContain("Conversation history");
    store.chooseTheme("ocean");
    expect(card()).not.toContain("warmer accents");
    expect(card()).not.toContain("Inspect the generated palette");
    store.chooseTheme(original);
    expect(card()).toContain("Conversation history");
    session.undo();
    expect(card()).not.toContain("Conversation history");
    expect(card()).toContain("midnight blue");
  });

  it("keeps the requested model and effort and checked fields, never an answer's claims or pictures", async () => {
    const { host, session, answer, card } = await designed();
    expect(card()).not.toContain("sonnet ·");
    const choice = { ...CHOICE, modelName: "Sonnet", effort: "xhigh", recipient: "Claude Code" };
    session.type("a copper glow");
    session.attach([{ preview: "private thumbnail", wire: "private preview" }]);
    const ask = session.ask(host, choice);
    answer({
      answer: {
        ...MIDNIGHT,
        name: "Changed by answer",
        outputTokens: 428,
        scene: "alpine",
        raw: "Unverified",
      },
    });
    await ask;
    const html = card();
    expect(html).toContain("Inspect the generated palette");
    expect(html).toContain("Sonnet · Extra high effort");
    expect(html).toContain(
      "Theme: Midnight Gold\nPrimary: #d4a84b\nSecondary: #7d93c7\nNight background: #101828\nDay background: #f7f3ea",
    );
    expect(html).toContain("Contrast checked in light and dark modes.");
    expect(html).not.toMatch(
      /Changed by answer|Unverified|output tokens|Scene:|wallpaper was kept|Illustration verified/i,
    );
    expect(JSON.stringify(session.get().turns)).not.toContain("private");
  });

  it("omits checks and effort the question cannot verify", async () => {
    const { host, session, answer, card } = await designed();
    delete host.checkContrast;
    session.type("softer accents");
    const ask = session.ask(host, CHOICE);
    answer({ answer: MIDNIGHT });
    await ask;
    expect(card()).toContain("Inspect the generated palette");
    expect(card()).toContain(">sonnet</span>");
    expect(card()).not.toContain("Contrast checked in light and dark modes.");
    expect(session.get().turns.at(-1)).not.toHaveProperty("effort");
  });

  it("copies an earlier prompt to New without sending or sharing a picture, then restores the refinement", async () => {
    const { host, session, sent, card } = await designed();
    const references = [{ preview: "thumb", wire: "first" }];
    session.type("new directions");
    session.attach(references);
    session.reuse(host, session.get().turns[0]!);
    expect(session.get()).toMatchObject({ question: "midnight blue", references: [], fresh: true });
    expect(sent).toHaveLength(1);
    expect(card()).not.toContain("Inspect the generated palette");
    session.refine(host);
    expect(session.get()).toMatchObject({ question: "new directions", references });
  });

  it("keeps at most sixteen turns and ignores reuse during a question or for a different selection", async () => {
    const { host, store, session, answer } = await designed();
    for (let index = 1; index <= 16; index++) {
      session.type("revision " + index);
      const asking = session.ask(host, CHOICE);
      answer({ answer: MIDNIGHT });
      await asking;
    }
    const turns = session.get().turns;
    expect(turns).toHaveLength(16);
    expect(turns[0]?.text).toBe("revision 1");
    session.type("in progress");
    const asking = session.ask(host, CHOICE);
    session.reuse(host, turns[0]!);
    expect(session.get()).toMatchObject({ asking: true, question: "in progress" });
    session.stop();
    await asking;
    store.chooseTheme("ocean");
    session.reuse(host, turns[0]!);
    expect(session.get()).toMatchObject({ fresh: false, question: "in progress", turns });
  });
});

describe("Undo a prompt copied over New", () => {
  const notice = "Copied the prompt into New, replacing your draft.";
  const pictures = [
    { preview: "sky", wire: "one", wallpaper: "full sky" },
    { preview: "trees", wire: "two" },
  ];
  async function copy(words: string, images = false) {
    const context = await designed();
    const { session, host } = context;
    session.startNew(host);
    session.type(words);
    if (images) session.attach(pictures);
    session.refine(host);
    session.type("keep the sidebar");
    session.reuse(host, session.get().turns[0]!);
    return context;
  }
  it("opens an empty New without offering a second Undo", async () => {
    const { session, card } = await copy("");
    expect(card()).not.toContain(notice);
    expect(session.get()).toMatchObject({ question: "midnight blue", fresh: true, replaced: null });
    session.undoReuse();
    expect(session.get().question).toBe("midnight blue");
  });
  for (const [kind, words, images] of [
    ["words", "  a blue sky\n", false],
    ["pictures", "", true],
    ["words and pictures", "a blue sky", true],
  ] as const) {
    it("restores " + kind + " exactly without undoing the theme or losing Refine", async () => {
      const { session, store, host, card, sent } = await copy(words, images);
      const theme = store.shownTheme();
      const kept = session.get().kept;
      expect(card()).toContain(notice);
      expect(card()).toContain('aria-label="Undo replacing your draft"');
      expect(session.get()).toMatchObject({
        question: "midnight blue",
        references: [],
        fresh: true,
      });
      session.refine(host);
      expect(session.get().question).toBe("keep the sidebar");
      expect(card()).not.toContain(notice);
      session.type("edit only Refine");
      session.startNew(host);
      expect(card()).toContain(notice);
      session.undoReuse();
      expect(card()).not.toContain(notice);
      expect(session.get()).toMatchObject({
        question: words,
        references: images ? pictures : [],
        fresh: true,
      });
      expect(session.get().kept).toBe(kept);
      expect(store.shownTheme()).toBe(theme);
      expect(sent).toHaveLength(1);
      session.refine(host);
      expect(session.get().question).toBe("edit only Refine");
    });
  }
  for (const edit of ["typing", "attaching a picture", "sending"] as const) {
    it("retires the draft Undo on " + edit + " in New", async () => {
      const { session, card, host } = await copy("old words", true);
      expect(card()).toContain(notice);
      if (edit === "typing") session.type("new words");
      if (edit === "attaching a picture") session.attach(pictures.slice(0, 1));
      if (edit === "sending") {
        const sent = session.ask(host, CHOICE);
        expect(card()).not.toContain(notice);
        session.stop();
        await sent;
      }
      const after = session.get();
      expect(card()).not.toContain(notice);
      session.undoReuse();
      expect(session.get()).toBe(after);
    });
  }
});

it("the header follows the local gallery choice while a question only sees its colours", () => {
  const { store } = realStore();
  const host = storeHost(store);
  const { bridge } = heldBridge();
  store.chooseTheme("ocean");
  expect(host.source?.()).toEqual(store.shownTheme());
  expect(host.current()).toEqual({
    name: "Ocean",
    dark: expect.any(Object),
    light: expect.any(Object),
  });
  const header = render(bridge, ["claude"], host);
  expect(header).toContain('class="ap-print"');
  expect(header).toContain('aria-label="Play animation"');
  designerSession(bridge).bring(host, "mist at dawn");
  const fresh = render(bridge, ["claude"], host);
  expect(fresh).toContain('class="td-still"');
  expect(fresh).not.toContain('class="ap-print"');
});

it("replay, Stop and switching mode never send, replace the draft or create a turn", async () => {
  const { store } = realStore();
  const host = storeHost(store);
  const view = await mountTheme(createElement(ThemeDesigner, { host }), askableAccounts(), ["old"]);
  try {
    const session = designerSession(view.bridge);
    await act(() => session.bring(host, "the morning tide"));
    const draft = session.get();
    const press = (label: string) =>
      act(() =>
        (view.tree.root.findByProps({ "aria-label": label }).props.onClick as () => void)(),
      );
    const lights = () => view.tree.root.findAll((n) => n.props.className === "td-moving");
    await press("Play animation");
    expect(lights()).toHaveLength(1);
    await press("Stop animation");
    expect(lights()).toHaveLength(0);
    await press("Play animation");
    await act(() => {
      store.chooseMode("light");
    });
    expect(lights()).toHaveLength(0);
    expect(session.get()).toBe(draft);
    expect(view.asked).toEqual([]);
  } finally {
    await view.close();
  }
});

describe("Studio waits for artwork", () => {
  const source = {
    ...MIDNIGHT,
    name: "First light",
    scene: "cape",
    inspiration: "Gold on navy.",
    change: "both",
    imageBrief: "Paint the coast at dawn.",
    style: {
      font: "sans",
      density: "regular",
      shape: "soft",
      composer: "framed",
      rail: "stripe",
      finish: "solid",
      depth: "balanced",
    },
    layout: {
      frame: "full",
      shot: "wide",
      effect: "none",
      aura: "none",
      motion: "still",
      emblem: "none",
      heading: "sans",
      trim: "quiet",
      composer: "plain",
      leftFocus: 16,
      rightFocus: 84,
      heightFocus: 40,
    },
  };
  const artwork = { subscription: "codex", model: "paint", references: false };
  const withImages = { ...CHOICE, artwork, recipient: "Claude Code" };
  function start() {
    const { host, did } = fakeHost();
    host.extended = () => true;
    host.prepareArtwork = vi.fn(async () => ({ wallpaper: "id" }));
    const { bridge, answer, sent } = heldBridge();
    const session = createDesignerSession(bridge);
    session.type("First light");
    return { host, did, answer, sent, session };
  }

  const install = (store: AppearanceStore, wallpaper = "a".repeat(64)) => {
    const { light, dark } = store.shownTheme();
    const saved = store.saveTheme(
      {
        id: "",
        name: "My wallpaper",
        light,
        dark,
        designed: true,
        wallpaper,
        wallpaperContrast: "quiet",
      },
      undefined,
      "wallpaper",
    );
    if ("refused" in saved) throw new Error(saved.refused);
    return saved.theme;
  };

  it("a wallpaper installed in another window before Send blocks a stale Refine and retains the draft", async () => {
    const { store, storage } = realStore();
    const host = storeHost(store);
    const { bridge, sent } = heldBridge();
    const session = createDesignerSession(bridge);
    session.refine(host);
    session.type("Dawn in the forest");
    const original = store.shownTheme();
    const local = install(realStore(storage).store);
    expect(store.shownTheme()).toBe(original);
    const running = askFromCard(session, designerProgress(session), host, withImages);
    expect(sent).toEqual([]);
    expect(await running).toEqual({ failure: SELECTION_CHANGED });
    expect(session.get()).toMatchObject({ asking: false, question: "Dawn in the forest" });
    expect(store.shownTheme()).toEqual(local);
  });

  it("rejects a remembered Yes when Refine has a new reference and a local wallpaper", async () => {
    const { store } = realStore();
    const host = storeHost(store);
    const local = install(store);
    const { bridge, sent } = heldBridge();
    const session = createDesignerSession(bridge);
    session.installed({ name: local.name, undo: () => {} });
    const reference = { preview: "sky", wire: "sky" };
    session.attach([reference]);
    session.type("Match the colours");
    const running = session.ask(host, { ...withImages, artwork: { ...artwork, references: true } });
    expect(sent).toEqual([]);
    expect(await running).toEqual({ failure: SELECTION_CHANGED });
    expect(session.get()).toMatchObject({ question: "Match the colours", references: [reference] });
    expect(store.shownTheme()).toEqual(local);
  });

  it("a separate Yes covers only the selected record and the exact wallpaper it named", async () => {
    const { store } = realStore();
    const host = storeHost(store);
    const local = install(store);
    const { bridge, sent } = heldBridge();
    const session = createDesignerSession(bridge);
    session.refine(host);
    session.type("New sky");
    for (const replace of [
      { target: "another", wallpaper: local.wallpaper! },
      { target: local.id, wallpaper: "b".repeat(64) },
    ]) {
      const reply = session.ask(host, { ...withImages, artwork: { ...artwork, replace } });
      expect(sent).toEqual([]);
      expect(await reply).toEqual({ failure: SELECTION_CHANGED });
      expect(store.shownTheme()).toEqual(local);
    }
  });

  it("Undo after a replacement restores the local wallpaper and its contrast on disk", () => {
    const { store, storage } = realStore();
    const host = storeHost(store);
    const local = install(store);
    const { scene, look, layout } = readArtwork(source, "paint")!;
    const result = host.refine({
      ...MIDNIGHT,
      artwork: {
        scene,
        look,
        layout,
        wallpaper: "b".repeat(64),
        wallpaperContrast: "opaque",
      },
    });
    if ("refused" in result) throw new Error(result.refused);
    expect(result.copied).toBe(false);
    expect(store.shownTheme().wallpaper).toBe("b".repeat(64));
    result.undo();
    expect(store.shownTheme()).toEqual(local);
    expect(realStore(storage).store.shownTheme()).toEqual(local);
  });

  it("dropping a replacement look retains settings from a newer version", () => {
    const local = install(realStore().store);
    const { look } = readArtwork(source, "paint")!;
    const previous = JSON.stringify([
      { id: local.id, look: { ...look, future: "unknown" }, extra: 42 },
    ]);
    const [saved] = JSON.parse(savedThemesText([local], previous)!);
    expect(saved.look).toEqual({ future: "unknown" });
    expect(saved.extra).toBe(42);
  });

  it("sends just the brief and chosen previews to the plan, and saves nothing when it refuses", async () => {
    const { host, did, answer, sent, session } = start();
    const pictures = [
      { preview: "one", wire: "a" },
      { preview: "two", wire: "b" },
    ];
    session.attach(pictures);
    const job = session.ask(host, { ...withImages, artwork: { ...artwork, references: true } });
    answer({ answer: source });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({
      type: "askAgent",
      subscription: "codex",
      model: "paint",
      illustration: true,
      prompt: source.imageBrief,
      images: ["a", "b"],
      wait: "long",
    });
    expect(session.get().artwork?.line).toBe("Editing artwork");
    answer({ kind: "image-limit", refused: "Limit" });
    await job;
    expect(session.get()).toMatchObject({
      asking: false,
      question: "First light",
      references: pictures,
      turns: [],
      failure: "Your ChatGPT image allowance is used up. Try later or set Use GPT Image Gen to No.",
    });
    expect(session.get().signIn).toBeUndefined();
    expect(did).toEqual([]);
  });

  it("#8548: a failed image sign-in keeps the named painter, even with a different designer", async () => {
    const { host, answer, sent, session } = start();
    const job = session.ask(host, { ...withImages, artwork: { ...artwork, subscription: "work" } });
    answer({ answer: source });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    answer({ kind: "signed-out", refused: "Refused" });
    await job;
    expect(session.get()).toMatchObject({ signIn: "work", question: "First light" });
  });

  it("#5714: signed out before the artwork, it says that this takes a paid ChatGPT plan", async () => {
    for (const kind of ["signed-out", "no-subscription"] as const) {
      const { host, answer, sent, session } = start();
      const job = session.ask(host, withImages);
      answer({ answer: source });
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      answer({ kind, refused: "Refused" });
      await job;
      expect(session.get().signIn).toBe(artwork.subscription);
      expect(session.get().failure).toBe(
        "GPT Image needs a paid ChatGPT plan. Your draft is here.",
      );
    }
  });

  it("Stop ends the second question and a late answer cannot paint, save or add history", async () => {
    const { host, did, answer, sent, session } = start();
    const job = session.ask(host, withImages);
    answer({ answer: source });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    session.stop();
    expect(await job).toEqual({ stopped: true });
    expect(sent[2]).toEqual({ type: "stopAskingAgent" });
    answer({ answer: { route: "chatgpt", model: "gpt-image", photo: "ignored" } });
    expect(host.prepareArtwork).not.toHaveBeenCalled();
    expect(session.get()).toMatchObject({ turns: [], question: "First light", asking: false });
    expect(did).toEqual([]);
  });

  it("an invalid plan or an unsupported image choice cannot turn into a normal question", async () => {
    const { host, did, answer, sent, session } = start();
    const job = session.ask(host, withImages);
    answer({ answer: { ...source, imageBrief: " " } });
    expect(await job).toEqual({
      failure: "The layout didn’t pass validation. Your current theme is unchanged.",
    });
    host.extended = () => false;
    await session.ask(host, withImages);
    expect(sent).toHaveLength(1);
    expect(did).toEqual([]);
  });
});

it("a finished illustration saved aside keeps its checked picture and leaves the later selection alone", () => {
  const { store, storage } = realStore();
  const host = storeHost(store);
  const source = store.shownTheme();
  store.chooseTheme("ocean");
  const choice = store.shownTheme();
  const wallpaper = "a".repeat(64);
  vi.stubGlobal("localStorage", {
    getItem: storage.get.bind(storage),
    setItem: storage.set.bind(storage),
  });
  try {
    const result = host.saveAside!(
      { ...MIDNIGHT, artwork: { scene: "night", wallpaper, wallpaperContrast: "quiet" } },
      source,
    );
    if ("refused" in result) throw new Error(result.refused);
    expect(store.shownTheme()).toEqual(choice);
    expect(store.get().saved[0]).toMatchObject({
      id: result.target,
      scene: "night",
      wallpaper,
      wallpaperContrast: "quiet",
    });
    store.chooseTheme(result.target);
    expect(host.picture?.()).toEqual({ id: wallpaper, generated: true });
  } finally {
    vi.unstubAllGlobals();
  }
});

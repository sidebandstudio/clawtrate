// Leaving a chat while Dictate still listens (#6738): the words heard so far are in its draft, which
// says to check them until they are looked at. The real composer, with scripted speech and no engine.
import {
  initialState,
  scriptedSpeech,
  type ClawtrateBridge,
  type SpeechStep,
} from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { endWhy, whyBack } from "../src/draft-why.ts";
import { writeDraftHandTo } from "../src/hand-to.ts";
import { needsRecipient, readDraft, writeDraft } from "../src/kept-drafts.ts";
import { act, create, setUpRailWorld, storage, textOf, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const heard = (text: string, final = false): SpeechStep => ({
  after: 0,
  event: { kind: "words", text, final },
});
const DRAFT = "Put seven jars on the shelf.";
const CHECK = "Check the dictated words";

let worlds = 0;
/** A window with one chat's box at a time; `beds` holds `draft`. Its speech goes as `steps` say. */
async function world(steps: readonly SpeechStep[], draft = DRAFT, appId?: string) {
  const gateway = `engine:left-${++worlds}`;
  const home = (task: string) => `${gateway}|${task}`;
  writeDraft(home("beds"), draft);
  const source = scriptedSpeech([{ after: 0, event: { kind: "ready" } }, ...steps]);
  let hide = () => {};
  source.onWindowHidden = (listener) => {
    hide = listener;
    return () => {};
  };
  const sent: unknown[] = [];
  const bridge = {
    ...{ getState: () => initialState, subscribe: () => () => {}, send: async () => {} },
    info: { kind: "desktop", version: "0.0.0-test" },
    speech: source,
    invoke: async (command: { type: string }) => {
      if (command.type === "sendMessage") sent.push(command);
      return null;
    },
  } as unknown as ClawtrateBridge;
  let task = "beds";
  let tree!: Renderer;
  /** The field as the browser has it: only where its selection stands is used. */
  const field = {
    ...{ selectionStart: draft.length, selectionEnd: draft.length },
    focus() {},
    setSelectionRange(start: number, end: number) {
      Object.assign(field, { selectionStart: start, selectionEnd: end });
    },
  };
  const draw = () =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Composer, {
        ...{ key: task, bot: { id: "ada", name: "Ada" }, gateway, gatewayId: "here" },
        ...{ taskKey: task, connected: true, canAnswer: true, limits: null, needsYou: null, appId },
        // As the conversation hands on what is kept with the draft.
        ...{ notesHost: {}, notices: whyBack(home(task)), focusRef: { current: null } },
        onDismissNotice: (id: string) => endWhy(home(task), id),
        ...{ onReview() {}, onNotice() {}, onClearNotices() {}, onAnnounce() {} },
      } as unknown as ComponentProps<typeof Composer>),
    });
  await act(() => {
    tree = create(draw(), {
      createNodeMock: ({ type }: { type: string }) => (type === "textarea" ? field : null),
    });
  });
  const button = (name: string) =>
    tree.root.findAll(
      ({ type, props }) =>
        type === "button" && (props["aria-label"] === name || props["data-testid"] === name),
    )[0] ?? tree.root.findAll((node) => node.type === "button" && textOf(node).trim() === name)[0];
  const redraw = () => act(() => tree.update(draw()));
  const at = {
    sent,
    home,
    text: () =>
      tree.root.findAll(
        ({ type, props }) => type === "textarea" && props["data-testid"] === "composer-input",
      )[0]!.props.value,
    /** What the box says above it. */
    says: () =>
      tree.root.findAll(({ props }) => props.role === "alert").map((node) => textOf(node)),
    offers: (name: string) => button(name) !== undefined,
    async press(name: string) {
      await act(() => (button(name)!.props.onClick as (event: object) => void)({ detail: 1 }));
      await act(() => void vi.advanceTimersByTime(5));
      await redraw();
    },
    /** Selects `words` and dictates over them. */
    async dictateOver(words: string) {
      const start = draft.indexOf(words);
      field.setSelectionRange(start, start + words.length);
      await at.press("dictate");
    },
    async go(to: string) {
      task = to;
      await redraw();
      await redraw();
    },
    async hideWindow() {
      await act(() => hide());
      await redraw();
    },
    async type(value: string) {
      const input = tree.root.findAllByProps({ "data-testid": "composer-input" })[0]!;
      const change = input.props.onChange as (event: object) => void;
      await act(() => change({ target: { value, selectionStart: value.length } }));
      await redraw();
    },
    close: () => act(() => tree.unmount()),
  };
  return at;
}

it("#8397: leaving dictation beside another window's words for a different bot asks who gets them", async () => {
  const at = await world([heard("Water the beds")]);
  const key = at.home("roses");
  const garden = { botId: "garden", name: "Garden", insert: "@Garden" };
  writeDraftHandTo(key, garden);
  await at.go("roses");
  await at.press("dictate");
  vi.resetModules();
  const other = await import("../src/kept-drafts.ts");
  const desk = { botId: "desk", name: "Desk", insert: "@Desk" };
  other.changeChoices(key, { to: JSON.stringify(desk), app: "notes" });
  other.writeEntry(key, "Check the list", false, "", null);
  await at.go("beds");
  await at.close();
  vi.resetModules();
  const fresh = await import("../src/kept-drafts.ts");
  expect(fresh.needsRecipient(key)).toBe(true);
  expect(fresh.readDraft(key)).toBe("Check the list\n\nWater the beds");
  expect(fresh.readDraftApp(key)).toBe("");
  expect(needsRecipient(key)).toBe(true);
  expect(other.draftRecipient(key)).toBe(JSON.stringify(desk));
});

it("#8397: words dictated beside an app keep it when another window's words are for the same app", async () => {
  const at = await world([heard("Water the beds")], "", "notes");
  const key = at.home("roses");
  await at.go("roses");
  await at.press("dictate");
  vi.resetModules();
  const other = await import("../src/kept-drafts.ts");
  other.changeChoices(key, { app: "notes" });
  other.writeEntry(key, "Check the list", false, "", null);
  await at.go("beds");
  await at.close();
  vi.resetModules();
  const fresh = await import("../src/kept-drafts.ts");
  expect(fresh.readDraft(key)).toBe("Check the list\n\nWater the beds");
  expect(fresh.readDraftApp(key)).toBe("notes");
});

it.each([
  ["message", "answer"],
  ["answer", "message"],
])(
  "#8397: dictation leaves a message when another window changes the same words from %s to %s",
  async (before, after) => {
    const at = await world([heard("Speak")]);
    const key = at.home("roses");
    vi.resetModules();
    const other = await import("../src/kept-drafts.ts");
    other.writeEntry(key, "First", false, "", before === "answer" ? "q1" : null);
    await at.go("roses");
    expect(at.text()).toBe("First");
    await at.press("dictate");
    other.writeEntry(key, "First", false, "", after === "answer" ? "q1" : null);
    await at.go("beds");
    await at.close();
    expect(other.keptEntry(key)).toEqual({ words: "First Speak", answers: null });
  },
);

it("#6738: words left before they were settled say to check them on return, and the original comes back", async () => {
  const at = await world([heard("thirty")]);
  await at.dictateOver("seven");
  await at.go("roses");
  expect([at.text(), at.says()]).toEqual(["", []]);
  await at.go("beds");
  expect(at.text()).toBe("Put thirty jars on the shelf.");
  expect(at.says()).toHaveLength(1);
  expect(at.says()[0]).toContain(CHECK);
  // Still so after another look elsewhere: nothing was reviewed.
  await at.go("roses");
  await at.go("beds");
  expect(at.says()).toHaveLength(1);
  await at.press("Restore original");
  expect(at.text()).toBe(DRAFT);
  expect(at.says()).toEqual([]);
  await at.go("roses");
  await at.go("beds");
  expect([at.text(), at.says()]).toEqual([DRAFT, []]);
  expect(at.sent).toEqual([]);
  await at.close();
});

it.each(["dismissed", "changed", "sent"])(
  "#6738: the line about unsettled words goes once they are %s",
  async (how) => {
    const at = await world([heard("thirty")]);
    await at.dictateOver("seven");
    await at.go("roses");
    await at.go("beds");
    expect(at.says()).toHaveLength(1);
    if (how === "dismissed") await at.press("Dismiss");
    else if (how === "changed") await at.type("Put twenty jars on the shelf.");
    else await at.press("send");
    expect(at.says()).toEqual([]);
    await at.go("roses");
    await at.go("beds");
    expect(at.says()).toEqual([]);
    const left = { dismissed: "Put thirty", changed: "Put twenty", sent: "" }[how]!;
    expect(at.text()).toBe(left && `${left} jars on the shelf.`);
    expect(at.sent).toHaveLength(how === "sent" ? 1 : 0);
    await at.close();
  },
);

it("#6738: settled words, and none at all, need no line", async () => {
  for (const steps of [[heard("thirty"), heard("thirty", true)], []]) {
    const at = await world(steps);
    await at.dictateOver("seven");
    await at.go("roses");
    await at.go("beds");
    expect(at.text()).toBe(steps.length ? "Put thirty jars on the shelf." : DRAFT);
    expect(at.says()).toEqual([]);
    await at.close();
  }
});

it("#6738: words added where nothing was selected say to check them, with nothing to restore", async () => {
  const at = await world([heard("thirty")], "Jars:");
  await at.press("dictate");
  await at.go("roses");
  await at.go("beds");
  expect(at.text()).toBe("Jars: thirty");
  expect(at.says()[0]).toContain(CHECK);
  expect(at.offers("Restore original")).toBe(false);
  await at.close();
});

it("#6738: a window hidden before the words were settled leaves the same line, and it is kept", async () => {
  const at = await world([heard("thirty")]);
  await at.dictateOver("seven");
  await at.hideWindow();
  expect(at.text()).toBe("Put thirty jars on the shelf.");
  expect(at.says()[0]).toContain(CHECK);
  expect(storage.get(`clawtrate.draft-why.${at.home("beds")}`)).toContain(CHECK);
  await at.press("Restore original");
  expect(readDraft(at.home("beds"))).toBe(DRAFT);
  await at.close();
});

it("#6738: the original waits while Dictate listens again, so what is said lands where it was meant", async () => {
  const at = await world([heard("thirty")]);
  await at.dictateOver("seven");
  await at.hideWindow();
  const left = "Put thirty jars on the shelf.";
  await at.press("dictate");
  await at.press("Restore original");
  expect(at.text()).toBe(left);
  expect(at.offers("Restore original")).toBe(true);
  await at.press("Discard");
  expect(at.text()).toBe(left);
  await at.press("Restore original");
  expect([at.text(), at.says()]).toEqual([DRAFT, []]);
  await at.close();
});

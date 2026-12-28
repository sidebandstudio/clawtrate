// Undo after Dictate (#6740): words put over a selection are one step of the field's own undo, which
// ⌘Z and Edit › Undo use. The real composer with scripted speech, over a field that keeps a history as a
// browser's does: an edit made in it is a step, and a value set from outside ends what was there. As in a
// browser, the page is drawn before an edit returns, also one it makes itself.
import { initialState, scriptedSpeech, type ClawtrateBridge } from "@clawtrate/core";
import { createElement, type ComponentProps } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Composer } from "../src/Composer.tsx";
import { readDraft, writeDraft } from "../src/kept-drafts.ts";
import { act, create, setUpRailWorld, type Renderer } from "./rail-harness.ts";

setUpRailWorld();
beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  Object.assign(document, { activeElement: null, execCommand: undefined });
});

type Step = { value: string; start: number; end: number };
let worlds = 0;
/** One box that holds `draft`, whose Dictate hears `words`. `covered`: a dialog stands over it. */
async function box(draft: string, words: string, covered = false) {
  const gateway = `engine:undo-${++worlds}`;
  const home = `${gateway}|t1`;
  writeDraft(home, draft);
  const sent: unknown[] = [];
  const speech = scriptedSpeech(
    [
      { after: 0, event: { kind: "ready" } },
      { after: 0, event: { kind: "words", text: words, final: false } },
    ],
    { onFinish: () => [{ after: 0, event: { kind: "words", text: words, final: true } }] },
  );
  let hide = () => {};
  speech.onWindowHidden = (listener) => {
    hide = listener;
    return () => {};
  };
  const bridge = {
    ...{ getState: () => initialState, subscribe: () => () => {}, send: async () => {} },
    info: { kind: "desktop", version: "0.0.0-test" },
    speech,
    invoke: async (command: { type: string }) => {
      if (command.type === "sendMessage") sent.push(command);
      return null;
    },
  } as unknown as ClawtrateBridge;
  let tree!: Renderer;
  const found = (testId: string) =>
    tree.root.findAll(
      ({ type, props }) => typeof type === "string" && props["data-testid"] === testId,
    )[0]!;
  const row = () => tree.root.findAllByProps({ className: "composer-row" })[0]!;
  const parent = { hidden: false };
  const [undos, redos]: [Step[], Step[]] = [[], []];
  const field = {
    ...{ value: draft, selectionStart: draft.length, selectionEnd: draft.length },
    ...{ isConnected: true, parentElement: parent, closest: () => (covered ? {} : null) },
    checkVisibility: () => !parent.hidden,
    // One that isn't drawn, or stands under a dialog, takes no focus.
    focus() {
      if (!parent.hidden && !covered) Object.assign(document, { activeElement: field });
    },
    setSelectionRange(start: number, end: number) {
      Object.assign(field, { selectionStart: start, selectionEnd: end });
    },
  };
  const now = (): Step => ({
    ...{ value: field.value, start: field.selectionStart, end: field.selectionEnd },
  });
  const put = ({ value, start, end }: Step, inputType: string) => {
    Object.assign(field, { value, selectionStart: start, selectionEnd: end });
    const change = found("composer-input").props.onChange as (event: object) => void;
    const { unstable_flushSync } = tree as unknown as {
      unstable_flushSync(work: () => void): void;
    };
    unstable_flushSync(() => change({ target: field, nativeEvent: { inputType } }));
  };
  /** The browser's own edit: a step to undo, or more of the last one. */
  const insert = (text: string, more = false) => {
    const { value, start, end } = now();
    if (!more) undos.push({ value, start, end });
    redos.length = 0;
    const caret = start + text.length;
    put(
      { value: value.slice(0, start) + text + value.slice(end), start: caret, end: caret },
      "insertText",
    );
  };
  Object.assign(document, {
    execCommand: (name: string, _: boolean, text: string) => {
      if (name !== "insertText" || (document.activeElement as unknown) !== field) return false;
      insert(text);
      return true;
    },
  });
  /** What the page does once it is drawn: a value that isn't the field's ends its history. */
  const drawn = async (work: () => void) => {
    await act(work);
    parent.hidden = row().props.hidden === true;
    const value = found("composer-input").props.value as string;
    if (value === field.value) return;
    // The page has put the caret where it goes by now.
    field.value = value;
    undos.length = redos.length = 0;
  };
  await act(() => {
    tree = create(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(Composer, {
          ...{ bot: { id: "ada", name: "Ada" }, gateway, gatewayId: "here", taskKey: "t1" },
          ...{ connected: true, canAnswer: true, limits: null, needsYou: null, notices: [] },
          ...{ notesHost: {}, focusRef: { current: null }, onReview() {}, onNotice() {} },
          ...{ onDismissNotice() {}, onClearNotices() {}, onAnnounce() {} },
        } as unknown as ComponentProps<typeof Composer>),
      }),
      { createNodeMock: ({ type }: { type: string }) => (type === "textarea" ? field : null) },
    );
  });
  const press = async (testId: string) => {
    await drawn(() => (found(testId).props.onClick as (event: object) => void)({ detail: 1 }));
    await drawn(() => void vi.advanceTimersByTime(5));
  };
  const step = (from: Step[], to: Step[], inputType: string) =>
    drawn(() => {
      const last = from.pop();
      if (!last) return;
      to.push(now());
      put(last, inputType);
    });
  return {
    sent,
    text: () => field.value,
    kept: () => readDraft(home),
    caret: () => [field.selectionStart, field.selectionEnd],
    /** Selects `over` (or puts the caret after `after`), dictates, and presses Done or hides the window. */
    async dictate(over: string, after = "", hidden = false) {
      const start = draft.indexOf(over || after) + (over ? 0 : after.length);
      field.setSelectionRange(start, start + over.length);
      await press("dictate");
      if (hidden) await drawn(() => hide());
      else await press("dictation-done");
    },
    /** Key by key, as one step: how many keys one Undo takes back is the browser's own. */
    async type(text: string) {
      for (const [at, key] of [...text].entries()) await drawn(() => insert(key, at > 0));
    },
    undo: () => step(undos, redos, "historyUndo"),
    redo: () => step(redos, undos, "historyRedo"),
    close: () => act(() => tree.unmount()),
  };
}

const GREY = "Wrap them in grey paper.";
const BLUE = "Wrap them in blue paper.";

it("#6740: one Undo takes back a dictated correction and restores what it replaced, and Redo puts back only that", async () => {
  const at = await box(GREY, "blue");
  await at.dictate("grey");
  expect([at.text(), at.kept()]).toEqual([BLUE, BLUE]);
  expect(at.caret()).toEqual(Array(2).fill("Wrap them in blue".length));
  await at.undo();
  expect([at.text(), at.kept()]).toEqual([GREY, GREY]);
  await at.redo();
  expect([at.text(), at.kept()]).toEqual([BLUE, BLUE]);
  await at.type("!");
  await at.undo();
  expect(at.text()).toBe(BLUE);
  await at.undo();
  expect([at.text(), at.kept()]).toEqual([GREY, GREY]);
  expect(at.sent).toEqual([]);
  await at.close();
});

it("#6740: words typed before a dictation are undone after it, and words added at the caret go in one step", async () => {
  const at = await box("Water", "the beds");
  await at.type(" now");
  await at.dictate("", "Water");
  expect(at.text()).toBe("Water the beds now");
  expect(at.caret()).toEqual(Array(2).fill("Water the beds".length));
  await at.undo();
  expect(at.text()).toBe("Water now");
  await at.undo();
  expect([at.text(), at.kept()]).toEqual(["Water", "Water"]);
  await at.close();
});

it.each([
  ["Done", false],
  ["the window was hidden", true],
])("#6740: what is typed right after %s follows the dictated words", async (_, hidden) => {
  const at = await box("Water", "the beds");
  await at.dictate("", "Water", hidden);
  expect(at.text()).toBe("Water the beds");
  await at.type(" now");
  expect([at.text(), at.kept()]).toEqual(Array(2).fill("Water the beds now"));
  expect(at.caret()).toEqual(Array(2).fill("Water the beds now".length));
  await at.undo();
  expect(at.text()).toBe("Water the beds");
  await at.undo();
  expect([at.text(), at.kept()]).toEqual(["Water", "Water"]);
  expect(at.sent).toEqual([]);
  await at.close();
});

it("#6740: under a dialog the words still land in the draft, and the focus stays where it is", async () => {
  const at = await box(GREY, "blue", true);
  await at.dictate("grey");
  expect([at.text(), at.kept()]).toEqual([BLUE, BLUE]);
  expect(document.activeElement).toBeNull();
  await at.close();
});

// A pending question card's answer and its words (conversation.md section 13), apart from any
// drawing: what the desktop's card and the iPhone's both build on.
import type { QuestionCard, QuestionItem } from "@clawtrate/core";
import { describe, expect, it } from "vitest";
import {
  answeredCount,
  answersAtOnce,
  answersOf,
  chooseOption,
  dismissName,
  draftOf,
  hasAnswer,
  itemCount,
  itemTitle,
  optionsLine,
  ownAnswerName,
  pendingTitle,
  progressWords,
  QUESTION_WORDS,
  readsOnly,
  readyToSend,
  sendWords,
  settledName,
  typedDraft,
  unanswerableTitle,
} from "../src/cards/question-draft.ts";

const item = (
  id: string,
  multiSelect = false,
  labels = ["Lake loop", "Ridge trail", "Town walk"],
) =>
  ({
    id,
    header: id.toUpperCase(),
    question: `Which ${id}?`,
    options: labels.map((label, index) => ({ index, label, description: null, value: null })),
    optionsOmitted: 0,
    multiSelect,
    allowsOther: true,
  }) satisfies QuestionItem;

describe("a question card's answer", () => {
  it("one answer replaces the choice; several toggle, in the card's order; either clears what was typed", () => {
    const one = item("route");
    const many = item("packing", true);
    const typed = typedDraft("Coast");
    expect(chooseOption(one, typed, 2)).toEqual({ picked: [2], own: "" });
    expect(chooseOption(one, { picked: [2], own: "" }, 0)).toEqual({ picked: [0], own: "" });
    let draft = chooseOption(many, typed, 2);
    draft = chooseOption(many, draft, 0);
    expect(draft).toEqual({ picked: [0, 2], own: "" });
    expect(chooseOption(many, draft, 2)).toEqual({ picked: [0], own: "" });
  });

  it("typing clears that question's chosen options, and blank text is no answer", () => {
    expect(typedDraft("  ")).toEqual({ picked: [], own: "  " });
    expect(hasAnswer(typedDraft("  "))).toBe(false);
    expect(hasAnswer(typedDraft("Coast"))).toBe(true);
    expect(hasAnswer({ picked: [1], own: "" })).toBe(true);
    expect(draftOf({}, "route")).toEqual({ picked: [], own: "" });
  });

  it("reads a question's draft as the drafts' own: an id such as constructor names none", () => {
    const empty = { picked: [], own: "" };
    expect(draftOf({}, "constructor")).toEqual(empty);
    expect(draftOf({}, "toString")).toEqual(empty);
    const asked = item("constructor");
    expect(answeredCount([asked], {})).toBe(0);
    expect(readyToSend([asked], {})).toBe(false);
    expect(draftOf({ constructor: { picked: [1], own: "" } }, "constructor")).toEqual({
      picked: [1],
      own: "",
    });
  });

  it("sends a typed answer as typed, trimmed, else each chosen option by its place", () => {
    const route = item("route");
    const packing = item("packing", true);
    // The engine's place, not the row's: a card shows an option at its own index.
    packing.options[1] = { ...packing.options[1]!, index: 7 };
    expect(
      answersOf([route, packing], {
        route: { picked: [0], own: "  Coast weekend " },
        packing: { picked: [0, 1], own: "" },
      }),
    ).toEqual({ route: ["Coast weekend"], packing: [{ option: 0 }, { option: 7 }] });
  });

  it("leaves out a kept choice that its card no longer offers", () => {
    const packing = item("packing", true);
    const kept = { packing: { picked: [0, 2, 3], own: "" } };
    expect(answersOf([packing], kept)).toEqual({ packing: [{ option: 0 }, { option: 2 }] });
    expect(progressWords([packing], kept)).toBe("2 chosen");
    const gone = { packing: { picked: [3], own: "" } };
    expect(answersOf([packing], gone)).toEqual({ packing: [] });
    expect([readyToSend([packing], gone), progressWords([packing], gone)]).toEqual([
      false,
      "Nothing chosen yet",
    ]);
  });

  it("answers at once only for one question that takes one answer", () => {
    expect(answersAtOnce([item("route")])).toBe(true);
    expect(answersAtOnce([item("route", true)])).toBe(false);
    expect(answersAtOnce([item("route"), item("time")])).toBe(false);
    expect(answersAtOnce([])).toBe(false);
  });

  it("can be sent once every question has an answer, and says how far it is", () => {
    const route = item("route");
    const time = item("time");
    const items = [route, time];
    expect([readyToSend(items, {}), progressWords(items, {})]).toEqual([false, "0 of 2 answered"]);
    const half = { route: { picked: [1], own: "" } };
    expect([answeredCount(items, half), readyToSend(items, half)]).toEqual([1, false]);
    const both = { ...half, time: typedDraft("9:30") };
    expect([readyToSend(items, both), progressWords(items, both)]).toEqual([
      true,
      "2 of 2 answered",
    ]);
    const many = [item("packing", true)];
    expect(progressWords(many, {})).toBe("Nothing chosen yet");
    expect(progressWords(many, { packing: { picked: [0, 2], own: "" } })).toBe("2 chosen");
    expect(progressWords(many, { packing: typedDraft("A map") })).toBe("Your own answer");
  });

  it("reads only while connected without question access", () => {
    expect(readsOnly(true, false)).toBe(true);
    expect(readsOnly(true, true)).toBe(false);
    expect(readsOnly(false, false)).toBe(false);
  });
});

describe("a question card's words", () => {
  it("are the desktop's", () => {
    const route = item("route");
    expect(pendingTitle([route], "Otto")).toBe("Which route?");
    expect(pendingTitle([{ ...route, question: "" }], "Otto")).toBe("ROUTE");
    expect(pendingTitle([route, item("time")], "Otto")).toBe("Otto has 2 questions");
    expect(itemTitle({ ...route, question: "" })).toBe("ROUTE");
    expect(itemCount(0, 3)).toBe("1 of 3");
    expect(dismissName("Otto", false)).toBe("Dismiss Otto's question");
    expect(dismissName("Otto", true)).toBe("Dismiss Otto's questions");
    expect(ownAnswerName(false, 0)).toBe("Type your own answer");
    expect(ownAnswerName(true, 1)).toBe("Type your own answer to question 2");
    expect([sendWords(false, false), sendWords(false, true), sendWords(true, true)]).toEqual([
      "Send answer",
      "Send answers",
      "Sending…",
    ]);
    expect(QUESTION_WORDS).toMatchObject({
      chooseAll: "Choose all that apply.",
      readOnly: "You can read this question but not answer it from this device.",
    });
    expect(unanswerableTitle("Otto")).toBe("Otto asked something this app can't answer yet");
    expect(optionsLine({ ...route, optionsOmitted: 2 })).toBe(
      "Options: Lake loop · Ridge trail · Town walk and 2 more",
    );
    expect(optionsLine({ ...route, options: [] })).toBeNull();
    expect(
      settledName({ status: "dismissed", questions: [route] } as unknown as QuestionCard),
    ).toBe("Question, dismissed: Which route?");
  });
});

// The engine client's two sentences for a press with no answer of the engine's (#7254), and the
// screens that decide by them once the error's name is lost, as it is on its way from the preview's
// host.
import { ENGINE_AWAY, ENGINE_UNCONFIRMED } from "@clawtrate/core";
import { expect, it } from "vitest";
import { NOT_CONNECTED, OutcomeUnknownError } from "../../engine-client/src/index.ts";
import { createOutcome } from "../src/bots/first-request.ts";
import { pressFailed } from "../src/cards/mail-words.ts";
import { ACCESS_WORDS, changeFailed } from "../src/connections/words.ts";
import { unsure } from "../src/task-model.ts";

it("#7254: no connection, and a lost answer, each say what to do and name no engine", () => {
  expect(NOT_CONNECTED).toBe(ENGINE_AWAY);
  expect(new OutcomeUnknownError().message).toBe(ENGINE_UNCONFIRMED);
  for (const words of [ENGINE_AWAY, ENGINE_UNCONFIRMED]) {
    expect(words).toMatch(/\btry again\b/i);
    expect(words).not.toMatch(/\bengine\b/i);
  }
});

it("#7254: the four places that look for a lost answer still find it by its words alone", () => {
  const lost = new Error(new OutcomeUnknownError().message);
  expect(createOutcome(lost)).toBe("unconfirmed");
  expect(pressFailed(lost)).toBe(pressFailed(new OutcomeUnknownError()));
  expect(pressFailed(lost)).not.toBe(pressFailed(new Error("That task is archived.")));
  expect(unsure(lost)).toBe(true);
  expect(changeFailed(lost)).toBe(ACCESS_WORDS.unknown);
});

it("#7254: a Create with no connection was never sent, and another refusal is one", () => {
  expect(createOutcome(new Error(ENGINE_AWAY))).toBe("not-sent");
  expect(createOutcome(new Error("That name is taken."))).toBe("refused");
  expect(unsure(new Error(ENGINE_AWAY))).toBe(false);
});

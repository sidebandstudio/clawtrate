// When Settings closes by itself: something was opened behind it, or another computer is in use.
import { expect, it } from "vitest";
import { openedOver, type Behind } from "../src/settings-close.ts";

const PIP: Behind = {
  gatewayId: "engine-1",
  chat: "pip main",
  routines: false,
  listed: true,
  opened: true,
};
const NONE: Behind = { ...PIP, chat: null, opened: false };
const STARTING: Behind = { ...NONE, gatewayId: null, listed: false };

it.each<[string, Behind, Behind, boolean]>([
  ["another chat opened", PIP, { ...PIP, chat: "june main" }, true],
  ["Routines opened", PIP, { ...PIP, routines: true }, true],
  ["a chat opened from Routines", { ...PIP, routines: true }, PIP, true],
  ["another computer's chat", PIP, { ...PIP, gatewayId: "engine-2", chat: "otto main" }, true],
  ["another computer with no bot", PIP, { ...NONE, gatewayId: "engine-2" }, true],
  ["a computer whose session ended", PIP, { ...NONE, listed: false }, true],
  ["a bot made or opened here, the first there is", NONE, PIP, true],
  ["nothing", PIP, PIP, false],
  ["the last bot deleted", PIP, NONE, false],
  [
    "the last bot deleted, with Routines behind",
    { ...PIP, routines: true },
    { ...NONE, routines: true },
    false,
  ],
  ["the first bot made on another device", NONE, { ...PIP, opened: false }, false],
  ["the first list of bots", STARTING, PIP, false],
  ["the first list, with no bot", STARTING, NONE, false],
])("#4657: behind Settings, %s: closes it %s", (_what, was, now, closes) => {
  expect(openedOver(was, now)).toBe(closes);
});

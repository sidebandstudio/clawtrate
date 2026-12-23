// What a bot and the question on the other computer say to press for a code is the button's label.
import { expect, it } from "vitest";
import { COMPUTERS_WORDS } from "../packages/engine/src/tools/computers.ts";
import { OWN_MARK_WORDS } from "../packages/ui/src/setup/own-mark-words.ts";
import { PAIRED_WORDS } from "../packages/ui/src/setup/paired-device-words.ts";

it("#4146: a bot that may not ask, and the question for the code, name the button by the label it has in the app", () => {
  expect(COMPUTERS_WORDS.notTheOwner("Studio", false)).toContain(
    `go to Settings › Computers, choose Studio and press ${OWN_MARK_WORDS.makeCode}.`,
  );
  expect(PAIRED_WORDS.markCodeHint("Laptop", "Studio")).toContain(
    `press ${OWN_MARK_WORDS.makeCode}.`,
  );
});

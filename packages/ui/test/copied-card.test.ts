// What holds Send back on an engine that was copied to another Mac (#7319), and what it says.
import { initialState, type ClawtrateState } from "@clawtrate/core";
import { expect, it } from "vitest";
import { copiedHold } from "../src/CopiedCard.tsx";

it("#7319: Send waits while the bots of a copied engine don't work there, and says where to choose", () => {
  const hold = (engineCopied?: ClawtrateState["engineCopied"], canManage = true) =>
    copiedHold({
      connection: { ...initialState.connection, computer: "this Mac", canManage },
      ...(engineCopied && { engineCopied }),
    });
  expect(hold()).toBeNull();
  expect(hold({ state: "asking", from: "first" })).toBe("Choose above first.");
  const off = "These bots don't work on this Mac. You can change that in Settings › Computers.";
  expect(hold({ state: "not-here", from: "first" })).toBe(off);
  // No card asks one who can't answer it, so nothing is above.
  expect(hold({ state: "asking" }, false)).toBe(off);
  // Its bots work there: nothing is held, whatever is still said of the phones.
  expect(hold({ from: "first", phones: true })).toBeNull();
});

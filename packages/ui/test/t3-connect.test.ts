// T3 Code in Settings › Gateway: the words an address and a write are refused with, and the part's
// state in a few words (docs/design/bots.md section 16).
import { describe, expect, it } from "vitest";
import {
  T3_ADDRESS_WORDS,
  T3_CARD_WAITING,
  T3_DESKTOP_ADDRESS_WORDS,
  T3_STATE_WORDS,
  t3Refusal,
  t3Shown,
} from "../src/bots/t3-code-words.ts";

describe("T3 Code in Settings", () => {
  it("F-482: an address is refused in a person's words", () => {
    expect(T3_ADDRESS_WORDS).toEqual({
      empty: "Enter T3 Code's MCP URL.",
      "own-port": "A development build never uses T3 Code's own port.",
      "too-long": "That address is too long.",
      "not-an-address": "That isn't an address the gateway can use.",
      "not-secure": "Use an https address, or http on the gateway's own machine.",
      "not-plain": "Use the address alone, with no name, password, ? or #.",
    });
  });

  it("F-482: the desktop asks for T3 Code's address, not its MCP URL; the phone's words stay", () => {
    expect(T3_DESKTOP_ADDRESS_WORDS).toEqual({
      ...T3_ADDRESS_WORDS,
      empty: "Enter T3 Code's address.",
    });
    expect(t3Refusal({ status: "refused", reason: "address" }, T3_DESKTOP_ADDRESS_WORDS)).toBe(
      "Enter T3 Code's address.",
    );
    expect(t3Refusal({ status: "refused", reason: "address" })).toBe("Enter T3 Code's MCP URL.");
  });

  it("F-482: a write that can't go ahead says why, and that nothing changed", () => {
    expect(t3Refusal({ status: "refused", reason: "theirs" })).toBe(
      "A T3 Code server Clawtrate didn't add is on the gateway. Nothing changed.",
    );
    expect(t3Refusal({ status: "refused", reason: "nothing" })).toBe(
      "T3 Code isn't on the gateway. Nothing changed.",
    );
    expect(t3Refusal({ status: "refused", reason: "no-hash" })).toBe(
      "The gateway didn't say which version of its settings it read, so nothing was written.",
    );
    expect(t3Refusal({ status: "refused", reason: "no-receipts" })).toBe(
      "This connection keeps no preferences on the gateway, so Clawtrate can't keep its record of T3 Code. Nothing changed.",
    );
    expect(t3Refusal({ status: "refused", reason: "gateway", message: "invalid config" })).toBe(
      "The gateway refused it: invalid config. Nothing changed.",
    );
    expect(t3Refusal({ status: "refused", reason: "address", problem: "not-plain" })).toBe(
      T3_ADDRESS_WORDS["not-plain"],
    );
  });

  const view = {
    entry: "ours" as const,
    url: "https://code.example.net/mcp",
    applied: true,
    receipts: true,
    on: false,
    windowAt: null,
    signedInAt: null,
    linkSignIn: true,
  };
  const NOW = 100 * 24 * 60 * 60_000;

  it("says when the gateway has the server on for the current sign-in", () => {
    for (const entry of ["ours", "theirs"] as const)
      for (const approving of [false, true])
        for (const ended of [null, "not-completed", "unreachable"] as const)
          for (const signedInAt of [null, NOW - 1_000]) {
            const shown = t3Shown({ ...view, entry, on: true, signedInAt }, NOW, approving, ended);
            expect(shown === "approving" ? approving && entry === "ours" : shown === "on").toBe(
              true,
            );
          }
    expect(T3_STATE_WORDS.on).toBe("On");
    expect(T3_STATE_WORDS.approving).toBe("On at this gateway for the sign-in");
    // The desktop card's line stands alone, so it names what is on; the phone's row name already does.
    expect(T3_CARD_WAITING).toBe("T3 Code is on at this gateway for the sign-in.");
  });

  it("connected lasts 30 days from the proved sign-in; then Connect again", () => {
    const day = 24 * 60 * 60_000;
    expect(t3Shown({ ...view, signedInAt: NOW - 29 * day }, NOW, false, null)).toBe("connected");
    expect(t3Shown({ ...view, signedInAt: NOW - 30 * day }, NOW, false, null)).toBe("expired");
    expect(t3Shown(view, NOW, false, null)).toBe("not-connected");
    expect(t3Shown({ ...view, entry: "none", url: null }, NOW, false, null)).toBe("not-connected");
  });

  it("each other state in a few words", () => {
    expect(t3Shown(view, NOW, false, "not-completed")).toBe("not-completed");
    expect(t3Shown(view, NOW, false, "unreachable")).toBe("unreachable");
    expect(t3Shown({ ...view, linkSignIn: false }, NOW, false, null)).toBe("needs-update");
    expect(t3Shown({ ...view, applied: false }, NOW, false, null)).toBe("unapplied");
    expect(t3Shown({ ...view, entry: "theirs" }, NOW, false, null)).toBe("theirs");
    expect(T3_STATE_WORDS).toEqual({
      "not-connected": "Not connected",
      approving: "On at this gateway for the sign-in",
      on: "On",
      connected: "Connected",
      expired: "Sign-in expired",
      "not-completed": "Sign-in wasn't completed",
      unreachable:
        "The gateway couldn't start the sign-in at this address. Check that the address opens T3 Code on the gateway's computer.",
      "needs-update": "OpenClaw needs an update for this",
      unapplied: "Saved, not applied yet",
      theirs: "Added outside Clawtrate",
    });
  });
});

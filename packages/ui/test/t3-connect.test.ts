// T3 Code in Settings › Gateway: the words an address and a write are refused with, and the part's
// state in a few words (docs/design/bots.md section 16).
import { describe, expect, it } from "vitest";
import { T3_ADDRESS_WORDS, t3Refusal, t3State } from "../src/bots/T3CodeConnect.tsx";

describe("T3 Code in Settings", () => {
  it("F-482: an address is refused in a person's words", () => {
    expect(T3_ADDRESS_WORDS).toEqual({
      empty: "Enter T3 Code's MCP URL.",
      "too-long": "That address is too long.",
      "not-an-address": "That isn't an address the gateway can use.",
      "not-secure": "Use an https address, or http on the gateway's own machine.",
      "not-plain": "Use the address alone, with no name, password, ? or #.",
    });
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

  it("F-482: the state says only what is saved, never that a bot can use T3 Code", () => {
    const view = { url: "https://code.example.net/mcp", applied: true, receipts: true };
    expect(t3State({ ...view, entry: "none", url: null })).toBe("Not connected");
    expect(t3State({ ...view, entry: "ours" })).toBe("Saved");
    expect(t3State({ ...view, entry: "ours", applied: false })).toBe("Saved, not applied yet");
    expect(t3State({ ...view, entry: "theirs" })).toBe("Added outside Clawtrate");
  });
});

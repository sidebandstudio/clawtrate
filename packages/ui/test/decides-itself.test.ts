// When a bot's change of agent asks the person first: it is set to ask before changes, and the
// agent it goes to decides that by itself.
import type { ClawtrateState } from "@clawtrate/core";
import { expect, it } from "vitest";
import {
  asksFirstNow,
  decidesItself,
  decidesThere,
  needsYes,
  neverAsksNow,
  notHeldTo,
} from "../src/bots/decides-itself.ts";

const on = (provider: string, agents?: { agent: string; canAskFirst?: boolean }[]) =>
  ({
    engineAgents: agents ?? [
      { agent: "claude", canAskFirst: true },
      { agent: "codex", canAskFirst: true },
      { agent: "kiro", canAskFirst: false },
    ],
    accounts: { bindings: [{ botId: "otto", provider }] },
  }) as unknown as ClawtrateState;
const bot = (permissions?: "ask" | "full") => ({ id: "otto", ...(permissions && { permissions }) });

it("#2990: a bot that asks before changes needs a yes to go to Kiro, and to nothing else", () => {
  expect(needsYes(on("claude"), bot("ask"), "kiro")).toBe(true);
  expect(needsYes(on("claude"), bot("ask"), "codex")).toBe(false);
  expect(needsYes(on("claude"), bot("full"), "kiro")).toBe(false);
  expect(needsYes(on("claude"), bot(), "kiro")).toBe(false);
  expect(needsYes(on("claude"), undefined, "kiro")).toBe(false);
  // On Kiro already, and on an engine that says nothing of it.
  expect(needsYes(on("kiro"), bot("ask"), "kiro")).toBe(false);
  expect(needsYes(on("claude", [{ agent: "kiro" }]), bot("ask"), "kiro")).toBe(false);
});

it("#2990: a bot set to ask before changes counts as asking first on Claude Code, never on Kiro", () => {
  expect(asksFirstNow(on("claude"), bot("ask"))).toBe(true);
  expect(asksFirstNow(on("claude"), bot("full"))).toBe(false);
  expect(asksFirstNow(on("kiro"), bot("ask"))).toBe(false);
  expect(decidesItself(on("kiro").engineAgents, "kiro")).toBe(true);
  expect(decidesItself(undefined, "kiro")).toBe(false);
});

it("#5080: a bot with full access never asks on Claude Code, and on Kiro that is for Kiro to decide", () => {
  expect(neverAsksNow(on("claude"), bot("full"))).toBe(true);
  expect(neverAsksNow(on("claude"), bot("ask"))).toBe(false);
  expect(neverAsksNow(on("kiro"), bot("full"))).toBe(false);
  expect(decidesThere(on("kiro"), bot("full"))).toBe("kiro");
  expect(decidesThere(on("claude"), bot("full"))).toBeUndefined();
});

it("#2990: above a move's own button, both sentences stand together", () => {
  expect(notHeldTo("Otto", "kiro")).toBe(
    "Otto won't be held to asking first on Kiro. Kiro decides by itself when it asks.",
  );
});

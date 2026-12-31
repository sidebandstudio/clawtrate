// The card where a bot's turn stopped because its agent's own free models are used up: what it
// says, with a time and with none, in the clock of the device that shows it, and when it goes.
import "./english-times.ts";
import {
  initialState,
  type AccountsState,
  type BotBinding,
  type ClawtrateBridge,
  type ConnectionState,
  type GatewayAccount,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usedUpOf } from "../src/bots/runs-on-words.ts";
import { usageLimitReason } from "../src/live.ts";

// Drawn once on the server: a store's snapshot is its current one.
vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof React>();
  return {
    ...react,
    useSyncExternalStore: <T>(
      subscribe: (listener: () => void) => () => void,
      get: () => T,
      server?: () => T,
    ) => react.useSyncExternalStore(subscribe, get, server ?? get),
  };
});

const NOW = Date.parse("2026-12-24T19:00:00.000Z");
const MIDNIGHT = Date.parse("2026-12-25T00:00:00.000Z");
const zone = process.env.TZ;
beforeEach(() => void vi.useFakeTimers({ now: NOW, toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

const openCode = (out?: { until: number | null }): GatewayAccount =>
  ({
    ...{ id: "opencode:opencode", provider: "opencode", label: "OpenCode", status: "unknown" },
    ...{ subscription: "opencode", startsHere: true, ...(out ? { out } : {}) },
  }) as unknown as GatewayAccount;
const run = (more: { resetsAt?: number; free?: true }) => ({
  error: { kind: "usage-limit", subscription: "opencode", ...more },
});

/** The card's line on a device whose clock is in `tz`. */
async function card(
  account: GatewayAccount,
  more: { resetsAt?: number; free?: true },
  tz = "America/New_York",
): Promise<string | null> {
  process.env.TZ = tz;
  // A device's clock is read as its app starts.
  vi.resetModules();
  const { BridgeProvider } = await import("../src/bridge.tsx");
  const { UsedUp } = await import("../src/bots/UsedUp.tsx");
  const used = usedUpOf(run(more), [account], NOW);
  if (used === null) return null;
  const connection: ConnectionState = {
    ...initialState.connection,
    ...{ status: "connected", canManage: true, engine: true },
  };
  const state = { ...initialState, connection };
  const bridge = { getState: () => state, subscribe: () => () => {} } as unknown as ClawtrateBridge;
  const props = {
    ...{ runId: "run-1", botName: "Otto", used, connection, retry: null },
    binding: { botId: "otto", account: account.id, provider: "opencode" } as BotBinding,
    accounts: { ...initialState.accounts, accounts: [account] } as AccountsState,
  };
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, { bridge, children: createElement(UsedUp, props) }),
  );
  return /<p class="fr-name">([^<]*)</u.exec(html)![1]!.replaceAll("&#x27;", "'");
}

describe("OpenCode's free models used up, in the chat", () => {
  it.each([
    ["America/New_York", "OpenCode's free models are used up until 7:00 PM."],
    ["America/Los_Angeles", "OpenCode's free models are used up until 4:00 PM."],
    ["America/Halifax", "OpenCode's free models are used up until 8:00 PM."],
  ])("#5467: says until when in the clock of the device that shows it: %s", async (tz, line) => {
    const out = openCode({ until: MIDNIGHT });
    expect(await card(out, { resetsAt: MIDNIGHT, free: true }, tz)).toBe(line);
  });

  it("#5467: says it for now when no time is known", async () => {
    expect(await card(openCode({ until: null }), { free: true })).toBe(
      "OpenCode's free models are used up for now.",
    );
  });

  it("#5467: says it where OpenCode has another provider, by the turn's own time, until that time", async () => {
    const used = run({ resetsAt: MIDNIGHT, free: true });
    expect(await card(openCode(), { resetsAt: MIDNIGHT, free: true })).toBe(
      "OpenCode's free models are used up until 7:00 PM.",
    );
    expect(usedUpOf(used, [openCode()], MIDNIGHT)).toBeNull();
    // With no time either, the card of a turn that didn't run says it, with its Try again.
    expect(usedUpOf(run({ free: true }), [openCode()], NOW)).toBeNull();
    const message = "OpenCode's free models are used up for now.";
    expect(usageLimitReason({ message, kind: "usage-limit", free: true })).toBe(message);
  });

  it("#5467: any other limit reads as before", async () => {
    expect(await card(openCode({ until: MIDNIGHT }), { resetsAt: MIDNIGHT })).toBe(
      "OpenCode is used up until 7:00 PM.",
    );
    expect(usedUpOf(run({ resetsAt: MIDNIGHT }), [openCode()], NOW)).toBeNull();
    expect(usageLimitReason({ message: "Limit.", kind: "usage-limit" })).toBe(
      "This turn hit a usage limit.",
    );
  });
});

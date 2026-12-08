// A bot's Settings tab on the engine, which keeps no account binding: nothing waits for one, and
// where the bot runs and its usage, both the gateway's, are gone. On a gateway the tab still waits
// for the bot's binding, with both rows.
import {
  initialAccountsState,
  initialState,
  type Bot,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { BotSettingsWithUsage } from "../src/usage/BotUsage.tsx";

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

const BOT: Bot = {
  id: "ada",
  name: "Ada",
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
};

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;

function draw(engine: boolean, accountsStatus: "ready" | "error" = "ready"): string {
  const connection: ConnectionState = {
    ...initialState.connection,
    status: "connected",
    gatewayUrl: "ws://127.0.0.1:1/ws",
    gatewayId: "gw",
    target: 1,
    connectedAt: 9,
    canWrite: true,
    canAdmin: true,
    ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
  };
  const accounts = { ...initialAccountsState, status: accountsStatus };
  const state: ClawtrateState = { ...initialState, connection, accounts, bots: [BOT] };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(BotSettingsWithUsage, {
        bot: BOT,
        accounts,
        bots: [BOT],
        tasks: [],
        transcripts: {},
        connection,
        info,
        visible: true,
        announce: () => {},
        task: null,
      }),
    }),
  ).replaceAll("&#x27;", "'");
}

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

describe("a bot's Settings on the engine", () => {
  it("waits for no binding, and has no Runs on or Usage row", () => {
    const gateway = draw(false);
    expect(gateway).toContain('data-testid="settings-loading"');
    expect(gateway).toContain('data-testid="usage-row"');
    expect(gateway).toContain('data-bs="runs-on"');
    expect(draw(false, "error")).toContain("The gateway did not answer.");

    for (const html of [draw(true), draw(true, "error")]) {
      expect(html).not.toContain('data-testid="settings-loading"');
      expect(html).not.toContain("Couldn't load Ada's settings");
      expect(html).not.toContain('data-testid="usage-row"');
      expect(html).not.toContain('data-bs="runs-on"');
      expect(html).not.toContain("gateway");
      // What stays: the bot's instructions and its memory.
      expect(html).toContain('data-bs="instructions"');
      expect(html).toContain('data-bs="memory"');
    }
  });
});

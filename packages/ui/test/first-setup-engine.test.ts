// First setup opens by itself over a gateway with no account that can answer; on the engine it
// opens only from the welcome's Get started, where every agent is listed with its state. For the
// engine's owner, whose engine looks at its agents, the first run opens on what the bots run on.
import {
  initialAccountsState,
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { Shell } from "../src/Shell.tsx";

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

const READ = { gatewayId: "engine", target: 1, connectedAt: 9 };

/** A connected admin with no bots, whose one account can't answer. */
function stateOn(engine: boolean, agents = false): ClawtrateState {
  return {
    ...initialState,
    ...(agents
      ? {
          engineAgents: [
            {
              agent: "codex" as const,
              state: "not-found" as const,
              canInstall: true,
              canSignIn: true,
              installCommand: null,
              installing: false,
              installUnfinished: false,
              signingIn: false,
              lastSignIn: null,
            },
          ],
        }
      : {}),
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:1/ws",
      gatewayId: READ.gatewayId,
      target: READ.target,
      connectedAt: READ.connectedAt,
      canOperate: true,
      canManage: true,
      scopes: ["read", "operate", "manage", "owner"],
      ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
    },
    discovery: { ...initialState.discovery, status: "ready", partial: false },
    accounts: {
      ...initialAccountsState,
      status: "ready",
      modelsStatus: "ready",
      readOn: READ,
      labels: true,
      accounts: [
        {
          id: "codex:codex",
          provider: "codex",
          label: "Default",
          type: null,
          status: "not-found",
          expiresAt: null,
          kind: "subscription",
          made: null,
          keptBy: null,
          logoutSupported: false,
        },
      ],
    },
  };
}

function draw(engine: boolean, agents = false): string {
  const state = stateOn(engine, agents);
  const bridge = {
    send: () => Promise.resolve(),
    invoke: () => new Promise(() => {}),
    getState: () => state,
    subscribe: () => () => {},
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Shell, {
        state,
        info: { readOnly: false } as never,
        theme: "dark",
        onTheme: () => {},
        bubbles: "on",
        onBubbles: () => {},
        onOpenSettings: () => {},
      } as never),
    }),
  );
}

beforeAll(() => vi.stubGlobal("document", { activeElement: null, createElement: () => ({}) }));

describe("first setup opening by itself", () => {
  it("doesn't open by itself on the engine", () => {
    expect(draw(true)).not.toContain('data-testid="new-bot"');
  });

  it("still opens by itself on a gateway with no account that can answer", () => {
    expect(draw(false)).toContain('data-testid="new-bot"');
  });

  it("#6764: the first run offers to set up the first bot before making it", () => {
    const page = draw(true, true);
    expect(page).toContain(">Set up your first bot</button>");
    expect(page).not.toContain("Start makes your first bot");
    expect(page).not.toContain('data-testid="new-bot"');
  });

  it("opens on what the bots run on for the engine's owner, and never on a gateway", () => {
    expect(draw(true, true)).toContain('data-testid="first-run"');
    expect(draw(true, true)).not.toContain('data-testid="new-bot"');
    // A gateway's first run is as it was, whatever the state holds.
    expect(draw(false, true)).not.toContain('data-testid="first-run"');
    expect(draw(false, true)).toContain('data-testid="new-bot"');
  });
});

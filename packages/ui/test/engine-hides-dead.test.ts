// The main window and a task on the engine: what only a gateway answers is not drawn (the Computer
// tab, Request access, the full-control offer, the rail button's "Open the gateway menu."), and on a
// gateway everything is as it was.
import { initialState, type ClawtrateBridge, type ClawtrateState } from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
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

const TASK = "agent:ada:main";

/** One bot on its main task, the Work pane open on the tab kept from before: Computer. */
function stateOn(engine: boolean, may: { write: boolean }): ClawtrateState {
  return {
    ...initialState,
    connection: {
      ...initialState.connection,
      status: "connected",
      gatewayUrl: "ws://127.0.0.1:1/ws",
      gatewayId: "g1",
      target: 1,
      connectedAt: 9,
      serverVersion: "2026.12.1",
      canWrite: may.write,
      canAnswer: may.write,
      canApprove: may.write,
      canAdmin: may.write,
      // A gateway's one-time offer; the engine never makes one, and its screen doesn't draw it.
      fullOffer: "offer",
      ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
    },
    discovery: { ...initialState.discovery, status: "ready", partial: false },
    bots: [
      {
        id: "ada",
        name: "Ada",
        emoji: null,
        avatarUrl: null,
        theme: null,
        model: null,
        isDefault: false,
      },
    ],
    tasksByBot: {
      ada: [
        {
          key: TASK,
          botId: "ada",
          sessionId: "s1",
          title: "Main",
          preview: null,
          updatedAt: 1,
          status: "idle",
          unread: false,
          isMain: true,
        },
      ],
    },
  };
}

function draw(engine: boolean, may = { write: true }): string {
  const state = stateOn(engine, may);
  const bridge = {
    send: () => Promise.resolve(),
    invoke: () => new Promise(() => {}),
    getState: () => state,
    subscribe: () => () => {},
    info: { readOnly: false },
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

const kept: Record<string, string> = {
  "clawtrate.panel": "open",
  "clawtrate.workTab": "computer",
  "clawtrate.selection": JSON.stringify({ bot: "ada", task: TASK }),
};

beforeAll(() => {
  vi.stubGlobal("document", { activeElement: null, documentElement: { dataset: {} } });
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => kept[key] ?? null,
    setItem: () => {},
    removeItem: () => {},
  });
});
afterAll(() => vi.unstubAllGlobals());

describe("the main window and a task on the engine", () => {
  it("has no Computer tab, and a pane kept on it opens on Details", () => {
    const html = draw(true);
    expect(html).toContain('id="work-tab-details"');
    expect(html).not.toContain('id="work-tab-computer"');
    expect(html).not.toContain('id="work-tabpanel-computer"');
    expect(html).toMatch(/id="work-tab-details"[^>]*aria-selected="true"/);
  });

  it("names the rail's connection without the gateway's menu", () => {
    const html = draw(true);
    expect(html).toContain('class="gateway-pill"');
    expect(html).not.toContain("Open the gateway menu.");
  });

  it("draws no full-control offer", () => {
    expect(draw(true)).not.toContain("full control");
  });

  it("offers no Request access on a connection that only reads", () => {
    const html = draw(true, { write: false });
    expect(html).toContain('data-testid="access-bar"');
    expect(html).not.toContain("Request access");
    // The bar keeps its one line; nothing empty is left where the button was.
    expect(html).toContain("Read-only.");
  });
});

describe("the same on a gateway", () => {
  it("keeps the Computer tab, open as it was kept", () => {
    const html = draw(false);
    expect(html).toMatch(/id="work-tab-computer"[^>]*aria-selected="true"/);
    expect(html).toContain('id="work-tabpanel-computer"');
  });

  it("keeps the rail's gateway menu, the offer and Request access", () => {
    expect(draw(false)).toContain("Open the gateway menu.");
    expect(draw(false)).toContain("full control");
    expect(draw(false, { write: false })).toContain("Request access");
  });
});

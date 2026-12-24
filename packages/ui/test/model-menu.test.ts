// The Model menu (docs/design/bots.md, section 9): the agent's models, and the chosen model
// always has one checked row, whatever has arrived; Refresh says what it found.

import {
  initialAccountsState,
  initialConnectionState,
  type AccountsState,
  type CatalogModel,
  type ConnectionState,
  type ModelRefresh,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Menu } from "../src/Menu.tsx";
import { awayRefresh, heldKey, modelMenu, refreshLine } from "../src/bots/ModelPair.tsx";

const model = (id: string, available = true): CatalogModel => ({
  provider: "openai",
  id,
  name: null,
  available,
  levels: [],
  defaultLevel: null,
});

const PICKER = [model("gpt-5.5"), model("gpt-5.5-codex", false)];

const state = (picker: CatalogModel[]): AccountsState => ({
  ...initialAccountsState,
  models: picker,
});

/** How many rows the menu shows for the chosen model: the pinned one and the agent's. */
function rowsFor(picker: CatalogModel[], chosen: string) {
  const menu = modelMenu(state(picker), "openai", chosen);
  return [...(menu.pinned ? [menu.pinned] : []), ...menu.picker.map((m) => m.id)].filter(
    (id) => id === chosen,
  ).length;
}

describe("the Model menu", () => {
  it("F-478: the chosen model has exactly one row whatever has arrived", () => {
    for (const [when, picker] of [
      ["nothing yet", []],
      ["the agent's models", PICKER],
    ] as const)
      for (const chosen of ["gpt-5.5", "gpt-9"])
        expect(rowsFor([...picker], chosen), `${when}, ${chosen}`).toBe(1);
  });

  it("F-478: a model the agent doesn't list is pinned first, with no row of its own", () => {
    const menu = modelMenu(state(PICKER), "openai", "gpt-5.4");
    expect([menu.pinned, menu.row]).toEqual(["gpt-5.4", undefined]);
    const listed = modelMenu(state(PICKER), "openai", "gpt-5.5");
    expect([listed.pinned, listed.row?.id]).toEqual([null, "gpt-5.5"]);
  });
});

describe("F-588: Refresh in the Model menu", () => {
  const done = (change: Partial<Extract<ModelRefresh, { status: "done" }>> = {}): ModelRefresh => ({
    status: "done",
    provider: "openai",
    added: [],
    addedCount: 0,
    removed: [],
    removedCount: 0,
    removedIds: [],
    outcome: "ready",
    configured: false,
    hostedList: null,
    counts: null,
    cut: null,
    partial: false,
    failed: false,
    ...change,
  });

  it("F-588: names the new models, the first few and a count, and the ones no longer listed", () => {
    expect(refreshLine(done({ added: ["gpt-6.2-sol"], addedCount: 1 }))).toBe("New: gpt-6.2-sol.");
    expect(
      refreshLine(
        done({ added: ["a", "b", "c", "d", "e"], addedCount: 12, removed: ["z"], removedCount: 1 }),
      ),
    ).toBe("New: a, b, c, d, e and 7 more. No longer listed: z.");
  });

  it("F-588: nothing found says so, and a refresh refused says why", () => {
    expect(refreshLine(done())).toBe("Nothing new.");
    expect(refreshLine({ status: "error", error: "This bot no longer exists." })).toBe(
      "Couldn't refresh: This bot no longer exists.",
    );
  });

  it("#4240: a refresh for a bot on another computer that isn't connected says so", () => {
    const garden = { id: "m1", name: "Garden Mac", connected: false, lastSeenAt: 9 };
    expect(refreshLine(awayRefresh(garden)!)).toBe("Couldn't refresh: Garden Mac isn't connected");
    expect(awayRefresh({ ...garden, connected: true })).toBeNull();
    expect(awayRefresh(undefined)).toBeNull();
  });

  it("F-588: the line's small item says what it opens, and the panel is plain text in the menu, outside any live region", () => {
    const render = (open: boolean) =>
      renderToStaticMarkup(
        createElement(Menu, {
          label: "Model",
          onClose: () => {},
          entries: [
            { kind: "item", label: "Refresh", note: "Look for new models", onSelect: () => {} },
            {
              kind: "line",
              text: "Nothing new.",
              more: { label: "Why", open, panel: "why-1", onToggle: () => {} },
            },
            ...(open ? [{ kind: "panel" as const, id: "why-1", lines: ["One.", "Two."] }] : []),
          ],
        }),
      );
    const closed = render(false);
    expect(closed).toContain('role="menuitem" aria-expanded="false" aria-controls="why-1"');
    expect(closed).not.toContain("aria-describedby");
    expect(closed).not.toContain("One.");
    const open = render(true);
    expect(open).toContain('aria-expanded="true" aria-controls="why-1" aria-describedby="why-1"');
    expect(open).toContain(
      '<li id="why-1" class="menu-panel" role="none"><p>One.</p><p>Two.</p></li>',
    );
    expect(open).not.toMatch(/aria-live|role="status"|role="alert"/);
  });

  it("F-588: an answer is held for one provider and one connection: another connection, a reconnect or a hidden pair is another key", () => {
    const connection: ConnectionState = {
      ...initialConnectionState,
      status: "connected",
      gatewayId: "engine-a",
      target: 4,
      connectedAt: 1_000,
    };
    const key = heldKey("openai", connection, true);
    expect(heldKey("openai", { ...connection }, true)).toBe(key);
    for (const other of [
      heldKey("anthropic", connection, true),
      heldKey("openai", { ...connection, gatewayId: "engine-b" }, true),
      heldKey("openai", { ...connection, connectedAt: 2_000 }, true),
      heldKey("openai", { ...connection, target: 5 }, true),
      heldKey("openai", { ...connection, status: "reconnecting" }, true),
    ])
      expect(other).not.toBe(key);
    expect(heldKey("openai", connection, false)).toBe("");
  });
});

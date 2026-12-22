// Moving this computer's bots to the engine it joined (#2535): Move bots on this computer's page,
// as its engine says the move goes, and the sheet for a stopped move, in the engine's own words for
// each refusal. Every name is made up.
import {
  initialState,
  type ClawtrateBridge,
  type ConnectionState,
  type EngineMove,
  type EngineWork,
  type HostInfo,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { MOVE_HELD, MOVE_UNCONFIRMED } from "../../engine/src/keep-work.ts";
import {
  fileTooLarge,
  MESSAGE_FILES,
  MOVE_CHANGED,
  MOVE_NOT_ALLOWED,
  MOVE_TOO_OLD,
  OTHER_DISK,
} from "../../engine/src/move.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { MoveBotsRow, MoveSheet } from "../src/setup/MoveBots.tsx";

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

beforeAll(() => vi.stubGlobal("document", { activeElement: null }));

const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  canOperate: true,
  canManage: true,
  engine: true,
};

function drawn(element: React.ReactElement, engineWork?: EngineWork, canManage = true) {
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" } as HostInfo,
    getState: () => ({
      ...initialState,
      connection: { ...connection, canManage },
      ...(engineWork && { engineWork }),
    }),
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }))
    .replaceAll("&#x27;", "'")
    .replaceAll("&amp;", "&");
}

const bots = [
  { id: "wren", name: "Wren" },
  { id: "pip", name: "Pip" },
];
const move = (change: Partial<EngineMove>): EngineMove => ({
  id: "move-1",
  bots,
  moved: 0,
  state: "moving",
  ...change,
});

describe("Move bots on this computer", () => {
  it("F-713 #2535: shows once this computer has joined another engine, and says how its move goes", () => {
    const row = (work?: EngineWork, canManage = true) =>
      drawn(createElement(MoveBotsRow), work, canManage);
    expect(row()).toBe("");
    expect(row({ joined: false })).toBe("");
    expect(row({ joined: true }, false)).toBe("");
    expect(row({ joined: true })).toContain(
      "They go to the computer this one joined, and keep working here.",
    );
    expect(row({ joined: true, move: move({ moved: 1 }) })).toContain("Moving 2 of 2…");
    expect(row({ joined: true, move: move({ waitsForAllow: true }) })).toContain(
      "Waiting for the computer this one joined to allow it.",
    );
    expect(row({ joined: true, move: move({ state: "stopped", reason: MOVE_CHANGED }) })).toContain(
      "The move stopped. Move the bots again to finish.",
    );
  });

  it("F-713 #2535: a stopped move says why in the engine's words, for each refusal, with Move again", () => {
    for (const reason of [
      MOVE_CHANGED,
      MOVE_TOO_OLD,
      OTHER_DISK,
      MESSAGE_FILES,
      fileTooLarge("notes.md"),
      MOVE_NOT_ALLOWED,
      MOVE_HELD,
      MOVE_UNCONFIRMED,
    ]) {
      const sheet = drawn(createElement(MoveSheet, { onClose() {} }), {
        joined: true,
        move: move({ moved: 1, state: "stopped", reason }),
      });
      expect(sheet).toContain(reason);
      expect(sheet).toContain("Move again");
      // Wren went; Pip is the one that didn't.
      expect(sheet).toMatch(
        /Wren<\/p><\/div><span class="fr-state"><i class="fr-dot" data-tone="ok"><\/i>Moved/,
      );
      expect(sheet).toMatch(/Pip<\/p><\/div><span class="fr-state">.*Didn't move/);
    }
  });

  it("F-713 #4464: a bot removed on the computer this one joined after it left here says so, and is not shown as moved", () => {
    const otto = { id: "otto", name: "Otto", removedThere: true as const };
    const sheet = drawn(createElement(MoveSheet, { onClose() {} }), {
      joined: true,
      move: move({
        bots: [bots[0]!, otto, bots[1]!],
        moved: 2,
        state: "stopped",
        reason: MOVE_CHANGED,
      }),
    });
    expect(sheet).toContain(
      'Otto</p><p class="fr-line">Otto was removed on the computer this one joined.</p></div><span class="fr-state"></span>',
    );
    expect(sheet).toMatch(
      /Wren<\/p><\/div><span class="fr-state"><i class="fr-dot" data-tone="ok"><\/i>Moved/,
    );
    expect(sheet).toMatch(/Pip<\/p><\/div><span class="fr-state">.*Didn't move/);
    expect(sheet).toContain("Move again");
  });

  it("F-713 #2535: a running move shows each bot's place and can be closed; one that went opens on Choose", () => {
    const sheet = (change: Partial<EngineMove>) =>
      drawn(createElement(MoveSheet, { onClose() {} }), { joined: true, move: move(change) });
    const moving = sheet({ moved: 1 });
    expect(moving).toMatch(/Pip<\/p><\/div><span class="fr-state">Moving…/);
    expect(moving).toContain("You can close this. The move goes on.");
    expect(moving).not.toContain("Move again");
    expect(moving).not.toContain("Allow it on the computer this one joined");
    // Until the engine it joined allows it, no bot is moving.
    const waiting = sheet({ waitsForAllow: true });
    expect(waiting).toContain(
      "Allow it on the computer this one joined, in its Settings › Computers. The move goes on once it does.",
    );
    expect(waiting).not.toContain("Moving…");
    // The bots that went are gone from here: the next move is chosen afresh.
    const went = sheet({ moved: 2, state: "moved" });
    expect(went).toContain("Bots go to the computer this one joined");
    expect(went).toContain("This computer has no bots to move.");
  });
});

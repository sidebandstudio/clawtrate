// Moving this computer's bots to the engine it joined (#2535): Move bots on this computer's page,
// as its engine says the move goes, and the sheet for a stopped move, in the engine's own words for
// each refusal. Every name is made up.
import {
  initialState,
  type Bot,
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
import { MOVE_UNCONFIRMED, moveWords } from "../../engine/src/keep-work.ts";
import {
  fileTooLarge,
  MESSAGE_FILES,
  MOVE_CHANGED,
  MOVE_NOT_ALLOWED,
  MOVE_TOO_OLD,
  OTHER_DISK,
} from "../../engine/src/move.ts";
import { WORK_HELD } from "../../engine/src/work.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { MOVE_WORDS } from "../src/setup/move-words.ts";
import { MoveBotsRow, MoveSheet, tickedAtFirst } from "../src/setup/MoveBots.tsx";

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

function drawn(
  element: React.ReactElement,
  engineWork?: EngineWork,
  canManage = true,
  bots = initialState.bots,
  routines: object[] = [],
) {
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" } as HostInfo,
    getState: () => ({
      ...initialState,
      connection: { ...connection, canManage },
      botsElsewhere: true as const,
      bots,
      ...(engineWork && { engineWork }),
      routines: { ...initialState.routines, routines },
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
/** This computer as Settings › Computers names it to its owner, and the one it joined. */
const here = "this Mac";
const joined = { joined: true, computer: "office.local" } as const;
const words = moveWords("studio", "office");
const move = (change: Partial<EngineMove>): EngineMove => ({
  id: "move-1",
  bots,
  moved: 0,
  state: "moving",
  ...change,
});

const bot = (id: string, name: string): Bot => ({
  ...{ id, name, emoji: null, avatarUrl: null, theme: null, model: null, isDefault: false },
});

describe("Move bots on this computer", () => {
  it("F-713 #2535: shows once this computer has joined another engine, and says how its move goes", () => {
    const row = (work?: EngineWork, canManage = true) =>
      drawn(createElement(MoveBotsRow, { here }), work, canManage);
    expect(row()).toBe("");
    expect(row({ joined: false })).toBe("");
    expect(row(joined, false)).toBe("");
    expect(row(joined)).toContain("They go to office, and keep working on this Mac.");
    expect(row({ ...joined, move: move({ moved: 1 }) })).toContain("Moving 2 of 2…");
    expect(row({ ...joined, move: move({ waitsForAllow: true }) })).toContain(
      "Waiting for office to allow it.",
    );
    expect(row({ ...joined, move: move({ state: "stopped", reason: MOVE_CHANGED }) })).toContain(
      "The move stopped. Move the bots again to finish.",
    );
  });

  it("F-713 #2535: a stopped move says why in the engine's words, for each refusal, with Move again", () => {
    const said = [MOVE_CHANGED, MOVE_TOO_OLD, OTHER_DISK, MESSAGE_FILES, fileTooLarge("notes.md")];
    for (const reason of [...said, MOVE_NOT_ALLOWED, WORK_HELD, MOVE_UNCONFIRMED].map(words)) {
      const sheet = drawn(createElement(MoveSheet, { here, onClose() {} }), {
        ...joined,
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

  it("#2531: a move one of its bots can't join shows the choice again, its bots ticked, with why and what to take out", () => {
    const reason = `${words(OTHER_DISK)} None of the bots moved. Take Pip out to move the others.`;
    const sheet = drawn(
      createElement(MoveSheet, { here, onClose() {} }),
      { ...joined, move: move({ state: "stopped", reason, cantGo: "pip" }) },
      true,
      [bot("wren", "Wren"), bot("finn", "Finn"), bot("pip", "Pip")],
    );
    expect(sheet).toContain(`role="alert">${reason}</p>`);
    expect(sheet.match(/checked=""/g)).toHaveLength(2);
    expect(sheet).toMatch(/data-off=""[^>]*>(?:(?!<\/li>).)*Finn/);
    expect(sheet).toContain("Move 2 bots");
    expect(sheet).not.toContain("Move again");
  });

  it("#2531: a sheet opened over a move ticks that move's bots and no other, before one of them can't go too", () => {
    const here = [{ id: "wren" }, { id: "finn" }, { id: "pip" }];
    const all = new Set(["wren", "finn", "pip"]);
    expect(tickedAtFirst(undefined, here)).toEqual(all);
    expect(tickedAtFirst(move({ state: "moved", moved: 2 }), here)).toEqual(all);
    for (const change of [{}, { state: "stopped" }, { state: "stopped", cantGo: "pip" }] as const)
      expect(tickedAtFirst(move(change), here)).toEqual(new Set(["wren", "pip"]));
  });

  it("F-713 #4464: a bot removed on the computer this one joined after it left here says so, and is not shown as moved", () => {
    const otto = { id: "otto", name: "Otto", removedThere: true as const };
    const sheet = drawn(createElement(MoveSheet, { here, onClose() {} }), {
      ...joined,
      move: move({
        bots: [bots[0]!, otto, bots[1]!],
        moved: 2,
        state: "stopped",
        reason: MOVE_CHANGED,
      }),
    });
    expect(sheet).toContain(
      'Otto</p><p class="fr-line">Otto was removed on office.</p></div><span class="fr-state"></span>',
    );
    expect(sheet).toMatch(
      /Wren<\/p><\/div><span class="fr-state"><i class="fr-dot" data-tone="ok"><\/i>Moved/,
    );
    expect(sheet).toMatch(/Pip<\/p><\/div><span class="fr-state">.*Didn't move/);
    expect(sheet).toContain("Move again");
  });

  it("#4320: a bot that moved and takes messages from no other bot there says so, once it has gone", () => {
    const closed = { ...bots[0]!, closedToAll: true as const };
    const sheet = drawn(createElement(MoveSheet, { here, onClose() {} }), {
      ...joined,
      move: move({ bots: [closed, bots[1]!], moved: 1 }),
    });
    expect(sheet).toMatch(
      /Wren<\/p><p class="fr-line">Wren takes messages from no other bot on office\.<\/p><\/div><span class="fr-state"><i class="fr-dot" data-tone="ok"><\/i>Moved/,
    );
    expect(sheet.match(/takes messages/g)).toHaveLength(1);
  });

  it("F-713 #2535: a running move shows each bot's place and can be closed; one that went opens on Choose", () => {
    const sheet = (change: Partial<EngineMove>) =>
      drawn(createElement(MoveSheet, { here, onClose() {} }), { ...joined, move: move(change) });
    const moving = sheet({ moved: 1 });
    expect(moving).toMatch(/Pip<\/p><\/div><span class="fr-state">Moving…/);
    expect(moving).toContain("You can close this. The move goes on.");
    expect(moving).not.toContain("Move again");
    expect(moving).not.toContain("The move continues once");
    // Until the engine it joined allows it, no bot is moving.
    const waiting = sheet({ waitsForAllow: true });
    expect(waiting).toContain("The move continues once someone approves it on office.");
    expect(waiting).not.toContain("Moving…");
    // The bots that went are gone from here: the next move is chosen afresh.
    const went = sheet({ moved: 2, state: "moved" });
    expect(went).toContain("Bots go to office");
    expect(went).toContain("This Mac has no bots to move.");
  });

  it("#5966: Move bots says before it starts that skills stay on this computer, and only a skill's instructions can go", () => {
    const choose = (at: string, work: EngineWork) =>
      drawn(createElement(MoveSheet, { here: at, onClose() {} }), work);
    expect(choose(here, joined)).toContain(
      "Bots go to office, with their chats and memory. Their skills stay on this Mac; only a skill's instructions can go along.</p>",
    );
    expect(choose("studio", { joined: true })).toContain(
      "Bots go to the computer studio joined, with their chats and memory. Their skills stay on studio; only a skill's instructions can go along.</p>",
    );
  });

  it("#8003: moving one bot or several leaves paused routines paused and names where the bots run", () => {
    const sheet = drawn(createElement(MoveSheet, { here, onClose() {} }), joined);
    expect(sheet).toContain("Paused routines stay paused.");
    expect(MOVE_WORDS.stillWork(1, here, "office")).toBe(
      "It runs on this Mac whenever this Mac is connected to office.",
    );
    expect(MOVE_WORDS.stillWork(2, here, "office")).toBe(
      "They run on this Mac whenever this Mac is connected to office.",
    );
  });

  it("#7086: Move bots says to choose a routine's files again only where a bot that goes has a routine with files", () => {
    const again = "Files a routine uses don't go along, so choose them again on office.";
    const both = [bot("wren", "Wren"), bot("pip", "Pip")];
    const says = (...routines: object[]) =>
      drawn(
        createElement(MoveSheet, { here, onClose() {} }),
        // Only Wren is ticked: the last move stopped at it.
        {
          ...joined,
          move: move({
            ...{ bots: [{ id: "wren", name: "Wren" }], state: "stopped", cantGo: "wren" },
          }),
        },
        true,
        both,
        routines,
      ).includes(again);
    const files = [{ id: "f1", name: "Delivery.xlsx" }];
    expect(says({ botId: "wren", files })).toBe(true);
    expect(says({ botId: "wren" }, { botId: "wren", files: [] }, { botId: "pip", files })).toBe(
      false,
    );
    expect(says()).toBe(false);
  });

  it("#8562: the sending computer names where approval is needed without offering to approve", () => {
    const waiting = drawn(createElement(MoveSheet, { here, onClose() {} }), {
      joined: true,
      move: move({ waitsForAllow: true }),
    });
    expect(waiting).toContain(
      "The move continues once someone approves it on the computer this Mac joined.",
    );
    expect(waiting).not.toContain("Settings");
    expect(waiting).not.toContain(">Allow</button>");
  });

  it("F-713 #4489: Move bots names this computer and the one it joined, as their engines named them, from any device", () => {
    const sheet = (at: string, work: EngineWork) =>
      drawn(createElement(MoveSheet, { here: at, onClose() {} }), work);
    // Seen from another device, this computer is named too.
    const choose = sheet("studio", joined);
    expect(choose).toContain("Bots go to office, with their chats and memory.");
    expect(choose).toContain(
      "Each bot keeps its folder on studio, and runs there whenever studio is connected to office. Paused routines stay paused. The move needs approval on office.",
    );
    expect(choose).toContain("studio has no bots to move.");
    const waiting = sheet("studio", { ...joined, move: move({ waitsForAllow: true }) });
    expect(waiting).toContain("The move continues once someone approves it on office.");
    // A join kept with no name of the computer joined names it by this one.
    expect(drawn(createElement(MoveBotsRow, { here: "studio" }), { joined: true })).toContain(
      "They go to the computer studio joined, and keep working on studio.",
    );
    for (const shown of [choose, waiting, sheet("studio", { joined: true })])
      expect(shown).not.toMatch(/this (computer|one)|\bhere\b/i);
  });
});

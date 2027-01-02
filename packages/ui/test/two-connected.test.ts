// A computer two have connected as (`WorkMachine.twoConnected`), in each place the Mac app
// speaks of its connection: connected now or not, each says that. Every name is made up.
import {
  initialState,
  type AccountsState,
  type Bot,
  type ClawtrateBridge,
  type ConnectionState,
  type HostInfo,
  type WorkMachine,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  machineNote,
  machineRunsOnLine,
  moveSheet,
  sendsOnceBack,
  waitingComputer,
  waitingLine,
  waitingMachine,
  workPlace,
} from "../src/bots/works-on-words.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { AllowSheet } from "../src/setup/MoveBots.tsx";
import { WorkPage, WorkRemoveSheet, WorkRow } from "../src/setup/WorkMachines.tsx";
import { ComputerPlace } from "../src/work/MacComputer.tsx";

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

const TWO = "Two computers have connected as Studio";
const one: WorkMachine = {
  id: "m-1",
  name: "Studio",
  connected: true,
  lastSeenAt: 1,
  agents: [{ agent: "claude", state: "ready" }],
};
/** Two have connected as it: one of them connected now, and neither. */
const BOTH: WorkMachine[] = [true, false].map((connected) => ({
  ...one,
  connected,
  twoConnected: true,
}));
const connection = {
  ...initialState.connection,
  status: "connected" as const,
  canManage: true,
  engine: true,
  computer: "this Mac",
};

/** `element` as drawn, with bots of these names on the machine, and its text alone. */
function drawn(
  element: React.ReactElement,
  names: string[],
  machines: WorkMachine[] = BOTH,
  said: Partial<ConnectionState> = {},
  info: Partial<HostInfo> = {},
) {
  const bridge = {
    info: { kind: "desktop", version: "1.0.0", ...info } as HostInfo,
    getState: () => ({
      ...initialState,
      connection: { ...connection, ...said },
      botsElsewhere: true as const,
      workMachines: machines,
      bots: names.map((name) => ({ id: name, name, worksOn: "m-1" }) as Bot),
    }),
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, { bridge, children: element }),
  ).replaceAll("&#x27;", "'");
  return { html, text: html.replace(/<[^>]*>/g, "|").replace(/\|+/g, "|") };
}

describe("a computer two have connected as", () => {
  it("#2531: its row in Computers says so once, under its name, with a dot that isn't green", () => {
    for (const machine of BOTH) {
      const { html, text } = drawn(createElement(WorkRow, { machine, onOpen() {} }), ["Otto"]);
      expect(text.split(`${TWO}.`)).toHaveLength(2);
      expect(text).not.toMatch(/\|Connected|Last seen/);
      expect(html).not.toContain("data-tone");
    }
  });

  it("#2531: its page says so, and to remove it and connect the one to keep", () => {
    for (const machine of BOTH) {
      const page = createElement(WorkPage, {
        ...{ machine, home: "this Mac", onRemove() {}, onClose() {} },
      });
      const { text } = drawn(page, ["Otto"]);
      expect(text).toContain(
        `|${TWO}.|That can happen after a Mac is copied to a new one. Remove Studio here, then connect the one you want to keep.|`,
      );
      expect(text).not.toMatch(/\|Connected|Not connected|Last seen/);
    }
  });

  it("#5661: its page says a Mac was copied in the app on a Mac, and a PC in the app on Windows", () => {
    const line = (said: Partial<ConnectionState>) => {
      const page = createElement(WorkPage, {
        ...{ machine: BOTH[0]!, home: "this Mac", onRemove() {}, onClose() {} },
      });
      return /That can happen after [^.]*\./.exec(drawn(page, [], BOTH, said).text)?.[0];
    };
    const MAC = "That can happen after a Mac is copied to a new one.";
    const PC = "That can happen after a PC is copied to a new one.";
    // On its own engine, with no other computer kept: `computer` is the app's own words.
    expect(line({ computer: "this Mac" })).toBe(MAC);
    expect(line({ computer: "this PC" })).toBe(PC);
    // Another computer kept or in use: its name, whatever it is, says nothing of this one.
    const other = (here: string, computer: string, current: boolean) =>
      line({ computer, otherComputer: { name: "Studio", host: "studio", current, here } });
    expect(other("this PC", "this PC", false)).toBe(PC);
    expect(other("this PC", "Mac mini", true)).toBe(PC);
    expect(other("this Mac", "Desk PC", true)).toBe(MAC);
    expect(other("this Mac", "this PC", true)).toBe(MAC);
    // Not known yet, or an app that is told only the engine's name.
    expect(line({ computer: "this computer" })).toBe(MAC);
    expect(line({ computer: "Desk PC" })).toBe(MAC);
  });

  it("#5951: with another computer in use and this one not named yet, its page goes by the app's system", () => {
    const line = (platform: "darwin" | "win32") => {
      const page = createElement(WorkPage, {
        ...{ machine: BOTH[0]!, home: "Office", onRemove() {}, onClose() {} },
      });
      const other = { name: "Office", host: "office", current: true, here: "this computer" };
      const setup = { platform } as NonNullable<HostInfo["setup"]>;
      return drawn(page, [], BOTH, { computer: "Office", otherComputer: other }, { setup }).text;
    };
    expect(line("win32")).toContain("That can happen after a PC is copied to a new one.");
    expect(line("darwin")).toContain("That can happen after a Mac is copied to a new one.");
  });

  it("#2531: Remove's question says the working folders are on both computers, for one bot and for several", () => {
    const line = (machine: WorkMachine, names: string[]) =>
      drawn(
        createElement(WorkRemoveSheet, {
          machine,
          home: "this Mac",
          onRemoved() {},
          onClose() {},
        }),
        names,
      ).text;
    expect(line(BOTH[0]!, ["Otto"])).toContain(
      "|Otto needs a subscription on this Mac before it can work there. Its working folder stays on both computers, and each may hold work the other doesn't. Check both before you erase one.|",
    );
    expect(line(BOTH[1]!, ["Otto", "Pip"])).toContain(
      "|Otto and Pip need a subscription on this Mac before they can work there. Their working folders stay on both computers, and each may hold work the other doesn't. Check both before you erase one.|",
    );
    expect(line(one, ["Otto"])).toContain(
      "before it can work there. Its working folder stays on Studio.|",
    );
  });

  it("#2531: the chat's line says the bot waits, and where to choose one to somebody who can open it", () => {
    for (const machine of BOTH) {
      expect(waitingMachine([machine], "m-1")).toBe(machine);
      expect(waitingLine(machine, "Otto", true)).toEqual({
        text: `${TWO}, so Otto waits. Choose one in Settings › Computers.`,
        more: null,
        whole: true,
      });
      expect(waitingLine(machine, "Otto", false)).toEqual({
        text: `${TWO}, so Otto waits.`,
        more: null,
        whole: true,
      });
    }
    expect(waitingMachine([one], "m-1")).toBeUndefined();
  });

  it("#2531: a waiting message says it waits for that computer", () => {
    for (const machine of BOTH)
      expect(waitingComputer([machine], "m-1", true)).toEqual({
        label: "Waiting for Studio",
        removed: false,
      });
    expect(waitingComputer([one], "m-1", true)).toBeUndefined();
  });

  it("#9564: a message for a computer that isn't connected says it goes once that is back, and not while two are connected as it", () => {
    const away = { ...one, connected: false };
    expect(sendsOnceBack([away], "m-1")).toBe("Sends when Studio is back");
    for (const machine of BOTH) expect(sendsOnceBack([machine], "m-1")).toBeUndefined();
    expect(sendsOnceBack([one], "m-1")).toBeUndefined();
    expect(sendsOnceBack([away], "other")).toBeUndefined();
    expect(sendsOnceBack(undefined, "m-1")).toBeUndefined();
  });

  it("#2531: Works on and Runs on say so, and the sheet that moves a bot there offers no subscription", () => {
    for (const machine of BOTH) {
      expect(machineNote(machine)).toBe(TWO);
      expect(machineRunsOnLine("claude", machine)).toBe(TWO);
      const sheet = moveSheet({
        bot: { id: "otto", name: "Otto" },
        to: "m-1",
        machines: [machine],
        accounts: { accounts: [], bindings: [] } as Pick<AccountsState, "accounts" | "bindings">,
        connection,
        picked: undefined,
      });
      expect(sheet).toMatchObject({ states: [TWO], choices: [], chosen: null, canMove: false });
    }
  });

  it("#2531: the Computer tab's first row says so, and that its runs wait", () => {
    for (const machine of BOTH) {
      const place = workPlace({ worksOn: "m-1" }, [machine], connection)!;
      expect(place.connected).toBe(false);
      expect(drawn(createElement(ComputerPlace, { place }), []).text).toBe(
        `|Studio|${TWO}|Waiting|`,
      );
    }
  });

  it("#2531: the sheet that lets a computer bring its bots says so, with nothing to allow", () => {
    const sheet = createElement(AllowSheet, { here: "this Mac", onClose() {} });
    for (const machine of BOTH) {
      const { html, text } = drawn(sheet, [], [machine]);
      expect(text).toContain(`|Studio|${TWO}|`);
      expect(text).not.toMatch(/\|Allow\||Not connected/);
      expect(html).not.toContain("<input");
    }
    expect(drawn(sheet, [], [one]).text).toContain("|Allow|");
  });
});

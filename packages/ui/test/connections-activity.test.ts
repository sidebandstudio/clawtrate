// Settings › Connections › Activity, with a stand-in for the engine's answers. No account is real.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type GoogleAccount,
  type GoogleActivity,
  type GoogleSendActivity,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { MAIL_NOT_CONFIRMED } from "../src/cards/mail-words.ts";
import { ActivityPage } from "../src/connections/ActivityPage.tsx";
import { ACCESS_WORDS as W } from "../src/connections/words.ts";

const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as {
  create(element: unknown): { toJSON(): unknown; unmount(): void };
  act(work: () => void | Promise<void>): Promise<void>;
};

const PIP = { id: "pip", name: "Pip", permissions: "ask" } as Bot;
const DESK: GoogleAccount = {
  ...{ id: "account-desk", address: "desk@example.com", state: "connected", confirmed: true },
  ...{ offered: ["read"], grantsKnown: true, bots: [] },
};

let opened: { unmount(): void } | undefined;
afterEach(async () => {
  await act(() => opened?.unmount());
  opened = undefined;
  vi.unstubAllGlobals();
});

/** The page as in a window, and the accounts it asked about; an older engine refuses to be asked. */
async function page(
  unknownAccounts: boolean,
  accounts: GoogleAccount[],
  sends: Omit<GoogleSendActivity, "at">[] = [],
) {
  // The one thing a face looks for: its keyframes, there already.
  vi.stubGlobal("document", { getElementById: () => ({}) });
  const connection = { ...initialState.connection, status: "connected", engine: true };
  const state = {
    ...{ ...initialState, bots: [PIP] },
    connection: { ...connection, unknownAccounts },
  } as ClawtrateState;
  const asked = new Set<string | null>();
  const at = Date.now();
  const tried: GoogleActivity = {
    ...{ id: 1, at, botId: "pip", botName: "Pip", ability: "read", outcome: "blocked" },
  };
  const bridge = {
    info: { kind: "desktop", version: "1.0.0" },
    getState: () => state,
    subscribe: () => () => {},
    invoke: async (command: BridgeCommand) => {
      if (command.type !== "readGoogleActivity" && command.type !== "readGoogleSendActivity")
        throw new Error(command.type);
      asked.add(command.connectionId);
      if (command.connectionId !== null)
        return command.type === "readGoogleActivity" ? [] : sends.map((each) => ({ ...each, at }));
      if (!unknownAccounts) throw new Error("This isn't available yet.");
      return command.type === "readGoogleActivity" ? [tried] : [];
    },
  } as unknown as ClawtrateBridge;
  const children = createElement(ActivityPage, {
    ...{ bots: [PIP], accounts, filter: null, shown: true },
  });
  let tree!: ReturnType<typeof create>;
  await act(async () => {
    tree = create(createElement(BridgeProvider, { bridge, children }));
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
  opened = tree;
  return { asked: [...asked], shown: JSON.stringify(tree.toJSON()) };
}

for (const accounts of [[DESK], []]) {
  const having = accounts.length > 0 ? "with an account" : "with no account";
  it(`#4249: ${having}, Activity on an engine from before says there was none today, with no error`, async () => {
    const { asked, shown } = await page(false, accounts);
    expect(asked).toEqual(accounts.map(({ id }) => id));
    expect(shown).toContain(W.noActivity);
    for (const none of [W.tryAgain, W.notConnected, W.notConnectedIn, W.loading])
      expect(shown).not.toContain(none);
  });

  it(`#4249: ${having}, Activity lists a try on an account that isn't connected`, async () => {
    const { asked, shown } = await page(true, accounts);
    expect(asked).toEqual([...accounts.map(({ id }) => id), null]);
    expect(shown).toContain(W.notConnected);
    expect(shown).not.toContain(W.noActivity);
  });
}

it("#4177: Activity says an email may have gone as its card does, and a refused press as its device's, not the bot's", async () => {
  const email = { botId: "pip", botName: "Pip", ability: "send" as const };
  const { shown } = await page(
    false,
    [DESK],
    [
      { ...email, id: 2, outcome: "failed", unconfirmed: true },
      { ...email, id: 1, outcome: "blocked", pressedBy: { device: "Kitchen iPad" } },
    ],
  );
  expect(shown).toContain("Pip · Send email");
  expect(shown).toContain(MAIL_NOT_CONFIRMED.title);
  expect(shown).toContain(MAIL_NOT_CONFIRMED.line);
  expect(shown).not.toContain("Failed");
  expect(shown).toContain("Kitchen iPad · Send Pip's email");
  // The bot's own try is the one row under its name.
  expect(shown.split("Pip · Send email")).toHaveLength(2);
});

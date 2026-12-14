// #1292: what the Accounts screens say when some bots' account reads failed. No gateway sentence and
// no path on them: where the load failed, the heading's words alone. When some bots' reads failed
// and others answered, the list says who above its rows, with Try again.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type BotBinding,
  type ClawtrateBridge,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
} from "@clawtrate/core";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { useAccountsSection } from "../src/bots/AccountsSection.tsx";
import { useModelsSection } from "../src/bots/ModelsSection.tsx";
import { failedReadsNote } from "../src/bots/words.ts";

const info: HostInfo = { kind: "desktop", version: "test", devGateway: null, fullControl: true };
const admin: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  scopes: ["operator.read", "operator.write", "operator.admin"],
  canWrite: true,
  canAdmin: true,
  serverVersion: "2026.11.12",
};
const NAMES = ["Juniper", "Chooser", "Maple", "Marlow", "Otto", "Pip", "Wren", "Second", "Rook"];
const bots = NAMES.map((name, at) => ({
  id: at === 0 ? "main" : name.toLowerCase(),
  name,
  isDefault: at === 0,
}));
/** The gateway's own refusal, with its state path: never shown. */
const REFUSED = (bot: string) =>
  `Error: prepared model runtime publication was superseded for /made-up/state/agents/${bot}/agent`;

const binding = (botId: string, failed: boolean): BotBinding =>
  ({
    botId,
    evidence: {
      status: failed ? "failed" : "none",
      error: failed ? REFUSED(botId) : null,
      checkedAt: null,
      lastMatchAt: null,
      lostAt: null,
    },
  }) as unknown as BotBinding;
const account = (id: string): GatewayAccount =>
  ({
    id,
    provider: id.split(":")[0]!,
    label: "Work",
    type: "api_key",
    status: "static",
    expiresAt: null,
    kind: "key",
    made: null,
    keptBy: null,
    logoutSupported: true,
  }) as GatewayAccount;

/** Accounts as a load leaves them: `failed` bots' reads refused, the others answered. */
function state(failed: string[], options: { noAccounts?: boolean } = {}): AccountsState {
  return {
    ...initialAccountsState,
    status: failed.length > 0 ? "error" : "ready",
    error: failed.length > 0 ? REFUSED(failed[0]!) : null,
    labels: true,
    accounts: options.noAccounts ? [] : [account("acme:work")],
    bindings: bots.map((bot) => binding(bot.id, failed.includes(bot.id))),
  };
}

function render(hook: "accounts" | "models", accounts: AccountsState): string {
  const options = { accounts, bots: bots as never, connection: admin, info, announce: () => {} };
  function Accounts(): ReactNode {
    const view = useAccountsSection({ ...options, refreshOnOpen: false, toNav: null }).view!;
    return createElement("div", null, view.title, view.body, view.foot);
  }
  function Models(): ReactNode {
    const view = useModelsSection({ ...options, toNav: null });
    return createElement("div", null, view.title, view.body, view.foot);
  }
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: {
        info,
        getState: () => ({ connection: admin }),
        send: () => Promise.resolve(),
      } as unknown as ClawtrateBridge,
      children: createElement(hook === "accounts" ? Accounts : Models),
    }),
  );
}
/** What a person reads: the markup's text, with its quotes as written. */
const text = (html: string) =>
  html
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ");
/** Neither the gateway's sentence nor a path. */
function nothingRaw(html: string) {
  expect(html).not.toContain("superseded");
  expect(text(html)).not.toMatch(/\/[\w.-]+\/[\w.-]+/);
}

describe("#1292: the note above the account list says whose reads failed", () => {
  it("main answered and two others refused: the note names both, and the rows are shown", () => {
    const html = render("accounts", state(["chooser", "maple"]));
    expect(text(html)).toContain(
      "Couldn't load the gateway's accounts for Chooser and Maple. The accounts below may not be all of them.",
    );
    expect(html).toContain('data-testid="accounts-partial"');
    expect(text(html)).toContain("Try again");
    expect(text(html)).toContain("Acme");
    nothingRaw(html);
  });

  it("one refused: by its name", () => {
    expect(failedReadsNote(state(["otto"]), bots)).toBe(
      "Couldn't load the gateway's accounts for Otto. The accounts below may not be all of them.",
    );
  });

  it("seven refused: the first two in the bots' own order, and 5 more", () => {
    const seven = ["rook", "pip", "chooser", "second", "maple", "wren", "otto"];
    expect(failedReadsNote(state(seven), bots)).toBe(
      "Couldn't load the gateway's accounts for Chooser, Maple and 5 more. The accounts below may not be all of them.",
    );
  });

  it("all refused, no account read: the heading alone, with Try again, and no gateway sentence", () => {
    const html = render(
      "accounts",
      state(
        bots.map((bot) => bot.id),
        { noAccounts: true },
      ),
    );
    expect(text(html)).toContain("Couldn't load the gateway's accounts");
    expect(text(html)).toContain("Try again");
    expect(html).not.toContain('data-testid="accounts-partial"');
    nothingRaw(html);
  });

  it("a failed read is one line with Try again, and Connect an account stays below it", () => {
    const html = render(
      "accounts",
      state(
        bots.map((bot) => bot.id),
        { noAccounts: true },
      ),
    );
    expect(html).toContain('data-testid="accounts-failed"');
    expect(text(html)).toContain("Connect an account");
    // The failure doesn't replace the section with an empty state.
    expect(text(html)).not.toContain("No accounts yet");
  });

  it("nothing refused: no note, as today", () => {
    const html = render("accounts", state([]));
    expect(html).not.toContain('data-testid="accounts-partial"');
    expect(text(html)).not.toContain("Couldn't load");
    expect(failedReadsNote(state([]), bots)).toBeNull();
  });
});

describe("#1292: the Models section never shows the gateway's sentence", () => {
  it("a failed load: the heading's words and Try again, neither 'superseded' nor a path", () => {
    const html = render("models", state(["marlow"], { noAccounts: true }));
    expect(text(html)).toContain("Couldn't load the gateway's accounts");
    expect(text(html)).toContain("Try again");
    nothingRaw(html);
  });
});

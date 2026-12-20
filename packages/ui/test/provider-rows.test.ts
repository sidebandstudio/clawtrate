// A subscription's row on Providers, from what the engine's shell says of it through the client's
// fold: an added subscription's line, its spoken name and its sign-in hook come from its own
// evidence only, never from its agent's own row, and agree with each other.
import { initialState, type ClawtrateBridge, type GatewayAccount } from "@clawtrate/core";
import type { Shell, ShellAgent, ShellSubscription } from "../../engine/src/wire/frames.ts";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { ProviderRow } from "../src/bots/ProvidersSection.tsx";

const READ = { gatewayId: "engine", target: 1, connectedAt: 9 };
const NOW = 1_795_000_000_000;

const own = (agent: "claude" | "codex"): ShellSubscription => ({
  id: agent,
  agent,
  name: "Default",
  isDefault: true,
  homeChanged: false,
  limits: null,
  out: null,
  models: [],
  modelsListed: false,
  modelsAt: null,
});
/** Claude Code's added "Work", with its own sign-in when `state` is given. */
const work = (
  state?: Exclude<ShellAgent["state"], "looking">,
  more: Partial<ShellSubscription> = {},
): ShellSubscription => ({
  ...own("claude"),
  id: "work",
  name: "Work",
  home: "/work",
  isDefault: false,
  ...(state === undefined ? {} : { state, signingIn: false, lastSignIn: null }),
  ...more,
});
const agent = (state: ShellAgent["state"], more: Partial<ShellAgent> = {}): ShellAgent => ({
  agent: "claude",
  state,
  models: [],
  modelsListed: false,
  modelsAt: null,
  lookedAt: 1,
  canInstall: false,
  canSignIn: false,
  installCommand: null,
  signInCommand: null,
  installing: false,
  installUnfinished: false,
  signingIn: false,
  lastSignIn: null,
  ...more,
});

/** The accounts as the client folds a shell of `subscriptions`, with Claude Code's row `found`. */
function accounts(subscriptions: ShellSubscription[], found: ShellAgent = agent("ready")) {
  const shell: Shell = { sequence: 1, tasks: [], bots: [], subscriptions, agents: [found] };
  return foldAccounts(initialState, shell, READ, 10).accounts.accounts;
}

/** A row as Providers draws it on Harbor, among `siblings`: its line, spoken name and sign-in hook. */
function row(account: GatewayAccount, bots = 1, siblings: readonly GatewayAccount[] = [account]) {
  const html = renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge: { getState: () => ({ bots: [] }) } as unknown as ClawtrateBridge,
      children: createElement(ProviderRow, {
        account,
        siblings,
        bots,
        computer: "Harbor",
        now: NOW,
        onOpen: () => {},
        beside: null,
      }),
    }),
  );
  const sub = /class="b-choice-sub">(?:<span data-tone="warn">)?([^<]*)</.exec(html)?.[1] ?? null;
  return {
    line: sub?.replaceAll("&#x27;", "'").replaceAll("&amp;", "&") ?? null,
    warn: /class="b-choice-sub"><span data-tone="warn">/.test(html),
    spoken:
      /aria-label="([^"]*)"/.exec(html)?.[1]?.replaceAll("&#x27;", "'").replaceAll("\u00a0", " ") ??
      null,
    signIn: /data-sign-in="([^"]*)"/.exec(html)?.[1] ?? null,
  };
}
const byId = (rows: GatewayAccount[], id: string) => rows.find((each) => each.id === id)!;

describe("an added subscription's row says its own sign-in, never its agent's", () => {
  it("unreachable is not a confirmed sign-out: its own words, beside a ready agent", () => {
    const rows = accounts([
      own("claude"),
      work("not-signed-in", { signedOutBecause: "unreachable" }),
    ]);
    expect(row(byId(rows, "claude:work"))).toEqual({
      line: "Clawtrate can’t reach this sign-in.",
      warn: true,
      spoken: "Your Claude plan · Work, Clawtrate can’t reach this sign-in. Open.",
      signIn: "unreachable",
    });
  });

  it("its own program not on this computer is said, beside a ready agent", () => {
    const rows = accounts([own("claude"), work("not-found")]);
    expect(row(byId(rows, "claude:work"))).toEqual({
      line: "Not on Harbor",
      warn: true,
      spoken: "Your Claude plan · Work, Not on Harbor. Open.",
      signIn: "not-found",
    });
  });

  it("its agent's missing program never reaches it: ready, it reads as ready", () => {
    const rows = accounts([own("claude"), work("ready")], agent("not-found"));
    expect(row(byId(rows, "claude:claude")).line).toBe("Not on Harbor");
    expect(row(byId(rows, "claude:work"))).toEqual({
      line: "Claude Code · 1 bot",
      warn: false,
      spoken: "Your Claude plan · Work, Claude Code · 1 bot, Signed in. Open.",
      signIn: "ready",
    });
  });

  it("unknown says so, unlike ready", () => {
    const rows = accounts([own("claude"), work("unknown")]);
    expect(row(byId(rows, "claude:work"))).toEqual({
      line: "Sign-in status unknown",
      warn: false,
      spoken: "Your Claude plan · Work, Sign-in status unknown. Open.",
      signIn: "unknown",
    });
  });

  it("unchecked is not checked yet, neither signed in nor out", () => {
    const rows = accounts([own("claude"), work("unchecked")]);
    expect(row(byId(rows, "claude:work"))).toEqual({
      line: "Not checked yet",
      warn: false,
      spoken: "Your Claude plan · Work, Not checked yet. Open.",
      signIn: "unchecked",
    });
  });

  it("a confirmed sign-out says signed out, with its bots counted when it has any", () => {
    const account = byId(accounts([own("claude"), work("not-signed-in")]), "claude:work");
    expect([0, 1, 2].map((bots) => row(account, bots))).toEqual([
      {
        line: "Signed out",
        warn: true,
        spoken: "Your Claude plan · Work, Signed out. Open.",
        signIn: "not-signed-in",
      },
      {
        line: "Signed out · 1 bot",
        warn: true,
        spoken: "Your Claude plan · Work, Signed out · 1 bot. Open.",
        signIn: "not-signed-in",
      },
      {
        line: "Signed out · 2 bots",
        warn: true,
        spoken: "Your Claude plan · Work, Signed out · 2 bots. Open.",
        signIn: "not-signed-in",
      },
    ]);
  });

  it("a change of its reason alone, its state the same, is drawn anew", () => {
    const shell = (subscriptions: ShellSubscription[]): Shell => ({
      sequence: 1,
      tasks: [],
      bots: [],
      subscriptions,
      agents: [agent("ready")],
    });
    const first = foldAccounts(
      initialState,
      shell([own("claude"), work("not-signed-in", { signedOutBecause: "unreachable" })]),
      READ,
      10,
    );
    const then = foldAccounts(first, shell([own("claude"), work("not-signed-in")]), READ, 11);
    expect(then).not.toBe(first);
    expect(row(byId(first.accounts.accounts, "claude:work")).line).toBe(
      "Clawtrate can’t reach this sign-in.",
    );
    expect(row(byId(then.accounts.accounts, "claude:work"))).toMatchObject({
      line: "Signed out · 1 bot",
      signIn: "not-signed-in",
    });
  });

  it("from an engine that doesn't say, it makes no sign-in claim, whatever its agent's", () => {
    for (const found of [
      agent("ready"),
      agent("not-signed-in"),
      agent("unchecked"),
      agent("unknown"),
    ]) {
      expect(row(byId(accounts([own("claude"), work()], found), "claude:work"))).toEqual({
        line: "Claude Code · 1 bot",
        warn: false,
        spoken: "Your Claude plan · Work, Claude Code · 1 bot. Open.",
        signIn: null,
      });
    }
    // Only its program found missing from the computer is said, with no sign-in claim.
    expect(row(byId(accounts([own("claude"), work()], agent("not-found")), "claude:work"))).toEqual(
      {
        line: "Not on Harbor",
        warn: true,
        spoken: "Your Claude plan · Work, Not on Harbor. Open.",
        signIn: null,
      },
    );
  });
});

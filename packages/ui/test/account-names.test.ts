// An account shows its gateway id only when another account on the same screen
// would otherwise read the same (same provider name and label, or neither).

import { initialAccountsState, type AccountsState, type GatewayAccount } from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AccountChoices, AccountRow } from "../src/bots/AccountChoices.tsx";
import { accountName, accountParts, howMade, stateWord } from "../src/bots/words.ts";

const account = (
  id: string,
  label: string | null,
  over: Partial<GatewayAccount> = {},
): GatewayAccount => ({
  id,
  provider: id.split(":")[0]!,
  label,
  type: "oauth",
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: "sign-in",
  keptBy: null,
  logoutSupported: true,
  ...over,
});

const names = (list: GatewayAccount[], labels: boolean) =>
  list.map((each) => accountName(each, { labels, accounts: list }));

describe("account names", () => {
  it("shows no id for an only account of its provider with no label, on admin or below admin", () => {
    const solo = account("openai:default", null);
    const other = account("anthropic:default", null);
    expect(accountParts(solo, { labels: true, accounts: [solo, other] })).toEqual({
      label: null,
      id: null,
    });
    expect(accountParts(solo, { labels: false, accounts: [solo, other] })).toEqual({
      label: null,
      id: null,
    });
    expect(accountName(solo, { labels: true, accounts: [solo, other] })).toBe("OpenAI");
  });

  it("tells two unlabelled accounts of one provider apart on admin", () => {
    const list = [account("acme:work", null), account("acme:home", null)];
    expect(names(list, true).map((name, i) => name.endsWith(list[i]!.id))).toEqual([true, true]);
    expect(new Set(names(list, true)).size).toBe(2);
  });

  it("tells two accounts sharing a label apart, whatever its case", () => {
    const list = [account("acme:work", "Work"), account("acme:home", "work")];
    expect(new Set(names(list, true)).size).toBe(2);
    expect(accountParts(list[0]!, { labels: true, accounts: list }).id).toBe("acme:work");
  });

  it("tells two accounts apart when different provider ids read with the same provider name", () => {
    const list = [account("openai:default", null), account("openai-codex:work", null)];
    expect(accountParts(list[0]!, { labels: true, accounts: list })).toEqual({
      label: null,
      id: "openai:default",
    });
    expect(accountParts(list[1]!, { labels: true, accounts: list })).toEqual({
      label: null,
      id: "openai-codex:work",
    });
  });

  it("labels that read the same, differing only in spaces or case, each show their id", () => {
    const list = [account("acme:home", "My  plan"), account("acme:work", " my PLAN ")];
    expect(names(list, true)).toEqual(["Acme · My plan acme:home", "Acme · my PLAN acme:work"]);
  });

  it("names a labelled account by its label alone when the label is its own", () => {
    const list = [account("acme:work", "Work"), account("acme:home", "Home")];
    expect(accountParts(list[0]!, { labels: true, accounts: list })).toEqual({
      label: "Work",
      id: null,
    });
  });

  it("shows ids below admin only for rows that would otherwise read the same", () => {
    const list = [
      account("acme:work", "Work"),
      account("acme:home", null),
      account("xai:personal", "Personal"),
    ];
    expect(names(list, false)).toEqual(["Acme acme:work", "Acme acme:home", "xAI"]);
  });

  it("an account another bot keeps, not shown on this screen, does not make a row show its id", () => {
    const shared = account("openai:work", "Work");
    const kept = account("openai:private", "Work", { keptBy: "other-bot" });
    const state = { labels: true, accounts: [shared, kept] };
    expect(accountParts(shared, state, [shared])).toEqual({ label: "Work", id: null });
    expect(accountParts(shared, { ...state, labels: false }, [shared])).toEqual({
      label: null,
      id: null,
    });
  });
});

describe("AccountChoices and AccountRow", () => {
  const state = (accounts: GatewayAccount[], labels = true): AccountsState => ({
    ...initialAccountsState,
    status: "ready",
    labels,
    accounts,
  });

  const choicesHtml = (list: GatewayAccount[], accounts: AccountsState, keptToo = false): string =>
    renderToStaticMarkup(
      createElement(AccountChoices, {
        label: "Accounts",
        list,
        accounts,
        bots: [],
        chosen: null,
        onChoose: () => {},
        disabled: false,
        gatewayLine: "No fixed account.",
        now: 0,
        keptToo,
      }),
    );

  const visible = (html: string) => html.replace(/<[^>]+>/g, " ");

  it("shows no id or unlabelled hint for an only account of its provider with no label", () => {
    const solo = account("github-copilot:github", null);
    const html = choicesHtml([solo], state([solo], true));
    expect(visible(html)).not.toContain("github-copilot:github");
    expect(html).not.toContain("b-choice-id");
    expect(html).not.toContain("unlabelled-hint");
    expect(html).toContain('aria-label="GitHub Copilot, Subscription, Not used yet"');
  });

  it("shows ids on both rows when two shown rows would read the same", () => {
    const first = account("openai:work", null);
    const second = account("openai:home", null);
    const html = choicesHtml([first, second], state([first, second], true));
    expect(visible(html)).toContain("openai:work");
    expect(visible(html)).toContain("openai:home");
    expect(html).toContain("b-choice-id");
    expect(html).toContain("unlabelled-hint");
  });

  it("ignores an account kept by another bot that is not shown on this screen", () => {
    const shared = account("anthropic:manual", "Lab key", { kind: "key", type: "api_key" });
    const kept = account("anthropic:pip", "Lab key", {
      kind: "key",
      type: "api_key",
      keptBy: "pip",
    });
    const html = choicesHtml([shared], state([shared, kept], true));
    expect(visible(html)).not.toContain("anthropic:manual");
    expect(html).not.toContain("b-choice-id");
    const belowAdmin = choicesHtml([shared], state([shared, kept], false));
    expect(visible(belowAdmin)).not.toContain("anthropic:manual");
    expect(belowAdmin).not.toContain("b-choice-id");
  });

  it("AccountRow omits the id suffix when a row is unique and shows it when two shown rows match", () => {
    const solo = account("github-copilot:github", null);
    const soloHtml = renderToStaticMarkup(
      createElement(AccountRow, {
        account: solo,
        accounts: state([solo], true),
        shown: [solo],
        bots: [],
        now: 0,
        onOpen: () => {},
      }),
    );
    expect(visible(soloHtml)).not.toContain("github-copilot:github");
    expect(visible(soloHtml)).not.toContain("github ·");
    expect(soloHtml).toContain('aria-label="GitHub Copilot, Subscription, Not used yet. Open."');

    const first = account("openai:work", null);
    const second = account("openai:home", null);
    const pairHtml = renderToStaticMarkup(
      createElement(AccountRow, {
        account: first,
        accounts: state([first, second], true),
        shown: [first, second],
        bots: [],
        now: 0,
        onOpen: () => {},
      }),
    );
    expect(visible(pairHtml)).toContain("work ·");
    expect(visible(pairHtml)).not.toContain("openai:work");
  });
});

describe("how an account was made", () => {
  it("says a key typed into Clawtrate was entered here, and a key a browser sign-in saved was not", () => {
    const key = { ...account("openrouter:default", null), type: "api_key", kind: "key" as const };
    expect(howMade({ ...key, made: "typed" })).toBe("An API key, entered in Clawtrate");
    expect(howMade({ ...key, made: "sign-in" })).toBe("A sign-in that saves a key");
  });

  it("claims nothing of a key whose record doesn't say where it was entered", () => {
    const key = { ...account("openrouter:default", null), type: "api_key", kind: "key" as const };
    expect(howMade({ ...key, made: null })).toBe("An API key");
  });
});

describe("an account's state", () => {
  const DAY = 86_400_000;
  const token = (status: GatewayAccount["status"], expiresAt: number | null) => ({
    ...account("github-copilot:github", null),
    type: "token" as const,
    status,
    expiresAt,
  });

  it("a sign-in that still works says when it expires in plain words; amber only once it has run out", () => {
    expect(stateWord(token("expiring", 3 * DAY), 0)).toEqual({
      tone: null,
      word: "Expires in 3 days",
    });
    expect(stateWord(token("expired", 0), DAY)).toEqual({ tone: "danger", word: "Expired" });
    expect(stateWord(token("missing", null), 0)).toEqual({ tone: "warn", word: "Needs sign-in" });
  });
});

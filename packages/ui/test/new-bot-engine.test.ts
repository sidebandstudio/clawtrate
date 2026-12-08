// New bot and first-bot setup on the engine: each account in its own words, the one model as
// words, an account that can't answer saying why and not chosen, and nothing of the gateway's.
// The same dialog on a gateway is the control.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type ClawtrateBridge,
  type ConnectionState,
  type GatewayAccount,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { remember } from "../src/bots/memory.ts";
import { NewBot } from "../src/bots/NewBot.tsx";

const READ = { gatewayId: "engine", target: 1, connectedAt: 9 };

const account = (id: string, more: Partial<GatewayAccount>): GatewayAccount => ({
  id,
  provider: id.split(":")[0]!,
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  ...more,
});

const model = (provider: string, name: string) => ({
  provider,
  id: "default",
  name,
  available: true,
  levels: [],
  defaultLevel: null,
});

const CODEX = account("codex:codex", {
  title: "Your ChatGPT plan",
  detail: "Through Codex on this Mac.",
});
const CLAUDE = account("claude:claude", {
  title: "Your Claude plan",
  detail: "Through Claude Code on this Mac.",
  status: "not-found",
});
const WORK = account("codex:w1", {
  label: "Work",
  title: "Work",
  detail: "Through Codex on this Mac.",
  status: "missing",
});

const accountsOf = (list: GatewayAccount[]): AccountsState => ({
  ...initialAccountsState,
  status: "ready",
  modelsStatus: "ready",
  readOn: READ,
  labels: true,
  accounts: list,
  models: [model("codex", "Codex's default"), model("claude", "Claude Code's default")],
});

const connectionOf = (engine: boolean): ConnectionState => ({
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: READ.gatewayId,
  target: READ.target,
  connectedAt: READ.connectedAt,
  canWrite: true,
  canAdmin: true,
  ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
});

const bridge = {
  send: () => Promise.resolve(),
  invoke: () => new Promise(() => {}),
} as unknown as ClawtrateBridge;

/** The dialog as drawn first: New bot on its Account step with `chosen`, or first-bot setup. */
function draw(
  {
    engine,
    first = false,
    chosen = null,
  }: { engine: boolean; first?: boolean; chosen?: string | null },
  list: GatewayAccount[] = [CODEX, CLAUDE, WORK],
) {
  if (!first)
    remember("new-bot", {
      draft: {
        name: "Ada",
        job: "Keeps my reading list.",
        picture: null,
        account: chosen,
        model: chosen ? "default" : null,
        effort: null,
      },
      step: "account",
    });
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(NewBot, {
        accounts: accountsOf(list),
        bots: [],
        connection: connectionOf(engine),
        info: { readOnly: false } as never,
        first,
        onClose: () => {},
        onCreated: () => {},
      }),
    }),
  );
}

/** Each radio row: its name as spoken, whether it is chosen, and whether it can be. */
const radios = (html: string) =>
  [...html.matchAll(/<button[^>]*role="radio"[^>]*>/g)].map(([tag]) => ({
    name: /aria-label="([^"]*)"/.exec(tag)?.[1]?.replaceAll("&#x27;", "'"),
    checked: tag.includes('aria-checked="true"'),
    disabled: tag.includes('aria-disabled="true"'),
  }));

const create = (html: string) => /<button[^>]*data-testid="create"[^>]*>/.exec(html)?.[0];

const GATEWAY_LINES = [
  "Let the gateway choose",
  "let the gateway choose",
  "The sign-in stays on your gateway",
  "Connect another account",
  "Connect an account",
  "test message",
  "as the gateway lists them",
];

// The dialog keeps the control that opened it: none here.
beforeAll(() => vi.stubGlobal("document", { activeElement: null }));
afterEach(() => remember("new-bot", null));

describe("New bot on the engine", () => {
  it("shows each account's title and line, why one can't answer, and the model as words", () => {
    const html = draw({ engine: true, chosen: "codex:codex" });
    expect(radios(html)).toEqual([
      { name: "Your ChatGPT plan, Through Codex on this Mac.", checked: true, disabled: false },
      {
        name: "Your Claude plan, Through Claude Code on this Mac., Not on this Mac",
        checked: false,
        disabled: true,
      },
      { name: "Work, Through Codex on this Mac., Not signed in", checked: false, disabled: true },
    ]);
    expect(html).toContain(
      '<p class="b-model-plain" data-testid="model-plain">Codex&#x27;s default</p>',
    );
    expect(html).not.toContain('data-testid="model-select"');
    expect(html).not.toContain('data-testid="effort-select"');
    for (const line of GATEWAY_LINES) expect(html).not.toContain(line);
    expect(create(html)).not.toContain("disabled");
  });

  it("can't create on an account that can't answer, chosen before it stopped", () => {
    const html = draw({ engine: true, chosen: "codex:w1" });
    expect(radios(html).some((each) => each.checked)).toBe(false);
    expect(create(html)).toContain("disabled");
  });

  it("is unchanged on a gateway: the gateway's choice and lines stay", () => {
    // Nothing chosen, so no model menu, which draws only in a window.
    const html = draw({ engine: false });
    expect(html).toContain("Let the gateway choose");
    expect(html).toContain("The sign-in stays on your gateway.");
    expect(html).toContain("Connect another account");
    expect(html).toContain("Choose an account, or let the gateway choose.");
    // An account that can't answer says nothing of the engine's, and is not held back.
    expect(html).not.toContain("Not on this Mac");
    expect(html).not.toContain('aria-disabled="true"');
  });
});

describe("first-bot setup on the engine", () => {
  it("lists every account, the one that can answer chosen, the others saying why", () => {
    const html = draw({ engine: true, first: true });
    expect(radios(html)).toEqual([
      { name: "Your ChatGPT plan, Through Codex on this Mac.", checked: true, disabled: false },
      {
        name: "Your Claude plan, Through Claude Code on this Mac., Not on this Mac",
        checked: false,
        disabled: true,
      },
      { name: "Work, Through Codex on this Mac., Not signed in", checked: false, disabled: true },
    ]);
    expect(create(html)).toBeDefined();
    for (const line of GATEWAY_LINES) expect(html).not.toContain(line);
  });

  it("with no account that can answer, shows why for each and offers nothing", () => {
    const html = draw({ engine: true, first: true }, [{ ...CODEX, status: "missing" }, CLAUDE]);
    expect(radios(html).map((each) => [each.name, each.disabled])).toEqual([
      ["Your ChatGPT plan, Through Codex on this Mac., Not signed in", true],
      ["Your Claude plan, Through Claude Code on this Mac., Not on this Mac", true],
    ]);
    expect(create(html)).toBeUndefined();
    expect(html).not.toContain("No account is ready");
    for (const line of GATEWAY_LINES) expect(html).not.toContain(line);
  });
});

// Settings › Providers on the engine, drawn from the shell as the engine's client folds it: each
// subscription with its agent's logo, its plan, Default where its agent's new bots start and the
// faces of its bots; each bot with what it runs on, a press away from the sheet its own settings
// open, and its label; Add account at the title; View all
// usage; and every link to a subscription landing on its own page.
import {
  initialState,
  type Bot,
  type BridgeCommand,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
} from "@clawtrate/core";
import { createRequire } from "node:module";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { foldAccounts } from "../../engine-client/src/fold/accounts.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { HelpProvider } from "../src/help-context.tsx";
import { requestProvidersPage, setProvidersPageHandler } from "../src/bots/providers-page.ts";
import { useProvidersSection } from "../src/bots/ProvidersSection.tsx";
import { ProviderRow } from "../src/settings/ProvidersPage.tsx";
import { Settings } from "../src/Settings.tsx";

const NOW = Date.parse("2026-12-10T12:00:00Z");
const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;
const connection: ConnectionState = {
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  canOperate: true,
  canManage: true,
  engine: true,
  computer: "this Mac",
};

const shellBot = (id: string, name: string, agent: string, subscription: string) => ({
  id,
  name,
  picture: null,
  agent,
  model: null,
  effort: null,
  subscription,
  createdAt: 1,
  status: "ready",
  failure: null,
  nameBy: null,
});
const sub = (id: string, agent: string, name: string, plan: string | null, startsHere = false) => ({
  id,
  agent,
  name,
  isDefault: id === agent,
  homeChanged: false,
  ...(startsHere ? { startsHere: true } : {}),
  limits: plan === null ? null : { windows: [], plan, seenAt: 1 },
  out: null,
  models: [],
  modelsListed: false,
  modelsAt: null,
});

/**
 * Otto and Fern on Claude Code's own (Max), where its new bots start; Juniper on an added Claude
 * Code "Work" (Team); Marlow on Codex's own; an added Codex "Side" with no bot, where Codex's new
 * bots start.
 */
const SHELL = {
  sequence: 1,
  tasks: [],
  bots: [
    shellBot("otto", "Otto", "claude", "claude"),
    shellBot("fern", "Fern", "claude", "claude"),
    shellBot("juniper", "Juniper", "claude", "work"),
    shellBot("marlow", "Marlow", "codex", "codex"),
  ],
  subscriptions: [
    sub("claude", "claude", "Default", null, true),
    sub("codex", "codex", "Default", null),
    sub("work", "claude", "Work", "team"),
    sub("side", "codex", "Side", "plus", true),
  ],
  agents: [
    { agent: "claude", state: "ready", plan: "max" },
    { agent: "codex", state: "ready" },
  ],
} as unknown as Parameters<typeof foldAccounts>[1];

const bot = (name: string, more: Partial<Bot> = {}): Bot => ({
  id: name.toLowerCase(),
  name,
  emoji: null,
  avatarUrl: null,
  theme: null,
  model: null,
  isDefault: false,
  ...more,
});
const BOTS: Bot[] = ["Otto", "Fern", "Juniper", "Marlow"].map((name) => bot(name));

function folded(bots: Bot[] = BOTS): ClawtrateState {
  const start = { ...initialState, connection, bots };
  return foldAccounts(start, SHELL, { gatewayId: "gw", target: 1, connectedAt: 9 }, NOW);
}

function draw(state: ClawtrateState, child: ReactElement): string {
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  // A name's dot keeps no-break spaces: read here as plain ones.
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: child }))
    .replaceAll("&#x27;", "'")
    .replaceAll("\u00a0", " ");
}

/** Settings at Providers, or at `account`'s own page, as `state` and `bots` stand. */
function providers(state: ClawtrateState, bots: Bot[] = BOTS, account: string | null = null) {
  return draw(
    state,
    createElement(HelpProvider, {
      open: () => {},
      children: createElement(Settings, {
        connection: state.connection,
        info,
        accounts: state.accounts,
        bots,
        waitingMessages: "",
        initialSection: "accounts",
        initialAccount: account,
        updateReading: {} as never,
        onClose: () => {},
      }),
    }),
  );
}

/** Both agents' rows, where the engine can start their sign-in. */
const agents = (canSignIn = true) =>
  (["claude", "codex"] as const).map((agent) => ({
    agent,
    state: "ready",
    canInstall: true,
    canSignIn,
    installCommand: null,
    installing: false,
    installUnfinished: false,
    signingIn: false,
    lastSignIn: null,
  })) as unknown as NonNullable<ClawtrateState["engineAgents"]>;

/** Each bot's row on the Bots card, by bot id: the whole row. */
const botRows = (html: string) =>
  Object.fromEntries(
    [
      ...html.matchAll(
        /<(button|div) [^>]*class="sp-row"[^>]*data-testid="providers-bot-([^"]+)"[^>]*>[\s\S]*?<\/\1>/g,
      ),
    ].map((match) => [match[2]!, match[0]]),
  );

/** Each `<li>` of the list `testId` names. */
const rowsOf = (html: string, testId: string) =>
  new RegExp(`data-testid="${testId}"[\\s\\S]*?</ul>`).exec(html)![0].split("<li>").slice(1);

beforeAll(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("innerHeight", 900);
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Settings › Providers' subscriptions", () => {
  it("#6461: the free model choice names the computer and the effect on existing bots", () => {
    const state = { ...folded(), freeModelChoice: "chosen" as const };
    const html = providers(state);
    expect(html).toContain("Ask again for new bots");
    expect(html).toContain("New bots on this Mac can use these models.");
    expect(html).toContain("Existing bots keep their settings.");
    expect(providers({ ...state, freeModelChoice: "legacy" })).toContain(
      "The engine on this Mac needs an update to change this choice.",
    );
    expect(providers(folded())).not.toContain("Ask again for new bots");
  });

  it("#6461: every Owner can ask again about free models, and a Manager or Member can't", () => {
    const as = (told: Partial<ConnectionState>) => {
      const state = { ...folded(), freeModelChoice: "chosen" as const };
      return providers({ ...state, connection: { ...state.connection, ...told } });
    };
    // The original owner is told nothing; another Owner, that some things are the first one's alone.
    for (const owner of [{}, { ownersAlone: true as const }])
      expect(as(owner)).toContain("Ask again for new bots");
    const manager = { cantRunComputer: true, ownersAlone: true } as const;
    for (const other of [
      manager,
      { ...manager, canManage: false },
      { onlyReads: true, ownersAlone: true, canManage: false } as const,
    ])
      expect(as(other)).not.toContain("Ask again for new bots");
  });

  it("#4656: each with its agent's logo, its program and given name, its plan, Default where its agent's new bots start, and its bots' faces", () => {
    const rows = rowsOf(providers(folded()), "providers");
    // Named by its program, and by the name a person gave it; never by one given for them.
    expect(rows.map((row) => /class="b-choice-name">([^<]+)</.exec(row)![1])).toEqual([
      "Claude Code",
      "Claude Code · Work",
      "Codex",
      "Codex · Side",
    ]);
    expect(rows).toHaveLength(4);
    // By agent: Claude Code's own, then Work, then Codex's own, then Side.
    const [own, work, codex, side] = rows as [string, string, string, string];
    expect(own).toContain('data-logo="claude-code"');
    expect(codex).toContain('data-logo="codex"');
    // Its line is its plan as a person pays for it; its bots are its faces.
    expect(work).toMatch(/class="b-choice-sub">Claude Team</);
    expect(own).toMatch(/class="b-choice-sub">Claude Max</);
    expect(side).toMatch(/class="b-choice-sub">ChatGPT Plus</);
    // One whose agent reported no plan has no line to guess.
    expect(codex).not.toContain("b-choice-sub");
    // Default only where its agent has another new bots could start on instead.
    expect(own).toContain('class="providers-tag">Default<');
    expect(side).toContain('class="providers-tag">Default<');
    expect(work).not.toContain("providers-tag");
    expect(codex).not.toContain("providers-tag");
    // Otto and Fern's faces; none yet says so.
    expect(own.match(/class="providers-face"/g)).toHaveLength(2);
    expect(side).toContain('class="providers-none">No bots<');
    // Read out by the same name, then its plan, its bots and where new bots start in words.
    expect(own).toContain('aria-label="Claude Code, Claude Max · 2 bots · New bots start here');
    expect(side).toContain(
      'aria-label="Codex · Side, ChatGPT Plus · No bots yet · New bots start here. Open."',
    );
    expect(providers(folded())).toContain(
      "The default applies to new bots. Each bot uses its own selected account.",
    );
  });

  it("#8636: Providers says when a signed-in subscription needs a paid plan on its row and its page", () => {
    const state = folded();
    for (const id of ["claude:claude", "claude:work"]) {
      const accounts = state.accounts.accounts.map((account) => {
        if (account.id !== id) return account;
        const { plan: _plan, ...withoutPlan } = account;
        return {
          ...withoutPlan,
          ...(id === "claude:work" && { ownSignIn: "needs-plan" as const }),
          namesNoPaidPlan: true as const,
        };
      });
      const next = { ...state, accounts: { ...state.accounts, accounts } };
      const rows = rowsOf(providers(next), "providers");
      const warned = rows.filter((row) => row.includes("Needs a paid plan"));
      expect(warned).toHaveLength(1);
      expect(warned[0]).toContain(`data-account="${id}"`);
      expect(warned[0]).toContain('<span data-tone="warn">Needs a paid plan</span>');
      expect(providers(next, BOTS, id)).toContain("<dd>Needs a paid plan</dd>");
    }
    // Codex supplied no plan name and made no such report.
    expect(providers(state)).not.toContain("Needs a paid plan");
    expect(providers(state, BOTS, "codex:codex")).not.toContain("Needs a paid plan");
  });

  it("#4656: more bots than fit: three faces, then how many more", () => {
    const many = ["A", "B", "C", "D", "E"].map((name) => bot(name));
    const account = folded().accounts.accounts.find((each) => each.id === "claude:claude")!;
    const html = draw(
      folded(),
      createElement(
        "ul",
        null,
        createElement(ProviderRow, {
          account,
          siblings: [account],
          on: [...many.map((each) => each.id), "gone"],
          bots: many,
          computer: "this Mac",
          now: NOW,
          onOpen: () => {},
          beside: null,
        }),
      ),
    );
    expect(html.match(/class="providers-face"/g)).toHaveLength(3);
    expect(html).toContain('class="providers-face providers-more">+3<');
  });

  it("#4656: one in trouble says it in its second line, in words: signed out, folder moved, used up", () => {
    const account = folded().accounts.accounts.find((each) => each.id === "codex:codex")!;
    const line = (change: Partial<GatewayAccount>) =>
      /class="b-choice-sub">(<span data-tone="warn">)?([^<]*)</
        .exec(
          draw(
            folded(),
            createElement(ProviderRow, {
              account: { ...account, ...change },
              siblings: [{ ...account, ...change }],
              on: ["marlow"],
              bots: BOTS,
              computer: "this Mac",
              now: NOW,
              onOpen: () => {},
              beside: null,
            }),
          ),
        )!
        .slice(1);
    expect(line({ status: "missing" })).toEqual([
      '<span data-tone="warn">',
      "Signed out. Its bot waits.",
    ]);
    expect(line({ homeChanged: true })).toEqual([
      '<span data-tone="warn">',
      "Its folder has moved or changed.",
    ]);
    expect(line({ out: { until: null } } as Partial<GatewayAccount>)).toEqual([
      '<span data-tone="warn">',
      "Used up for now",
    ]);
  });

  it("#8989: one whose program couldn't be checked has Get help beside Check again; one that doesn't start has Set up in its place, for who may use it", () => {
    const state = folded();
    /** The buttons after Codex's own row, with its program as `more` says. */
    const buttons = (more: Partial<GatewayAccount>, canManage = true) => {
      const accounts = state.accounts.accounts.map((each) =>
        each.id === "codex:codex" ? { ...each, status: "unchecked" as const, ...more } : each,
      );
      const html = providers({
        ...state,
        connection: { ...connection, canManage },
        engineAgents: agents(),
        accounts: { ...state.accounts, accounts },
      });
      const own = html.slice(html.indexOf('aria-label="Check again for Codex"'));
      return [...own.slice(0, own.indexOf("</li>")).matchAll(/>([^<]+)<\/button>/gu)].map(
        ([, words]) => words,
      );
    };
    expect(buttons({})).toEqual(["Check again", "Get help"]);
    expect(buttons({ doesntStart: true })).toEqual(["Check again", "Set up"]);
    expect(buttons({ doesntStart: true }, false)).toEqual(["Check again", "Get help"]);
  });

  it("#4656: Add account at the title is today's Add, offered where the engine can start a sign-in", () => {
    const html = providers({ ...folded(), engineAgents: agents() });
    expect(html).toMatch(
      /<header class="b-section-head sp-title-row"[\s\S]*?<span class="sp-title-action"><button[^>]*data-page="add-subscription"[^>]*>[\s\S]*?Add account<\/button><\/span>/,
    );
    expect(providers({ ...folded(), engineAgents: agents(false) })).not.toContain(
      'data-page="add-subscription"',
    );
  });

  it("#4656: View all usage, under the bots", () => {
    const html = providers(folded());
    expect(html).toMatch(
      /data-testid="providers-bots"[\s\S]*data-bs="view-usage"[^>]*>[\s\S]*?View all usage</,
    );
  });
});

describe("Settings › Providers' bots", () => {
  it("#4656: each bot with what it runs on, a press away from its Runs on sheet", () => {
    const rows = botRows(providers(folded()));
    expect(Object.keys(rows)).toEqual(["otto", "fern", "juniper", "marlow"]);
    expect(rows.otto).toMatch(/^<button[^>]*data-open=""/);
    // Named as its subscription's row names it: never "Default".
    expect(rows.otto).toMatch(/class="sp-value"[^>]*><span>Claude Code<\/span>/);
    expect(rows.juniper).toMatch(/class="sp-value"[^>]*><span>Claude Code · Work<\/span>/);
    expect(rows.marlow).toMatch(/class="sp-value"[^>]*><span>Codex<\/span>/);
    expect(rows.otto).toContain('class="icon sp-chevron"');
  });

  it("#4656: a bot on another computer says so, and isn't changed from here; one back without a subscription asks for one", () => {
    const bots = [
      bot("Otto", { worksOn: "studio" }),
      bot("Fern", { needsSubscription: true }),
      bot("Juniper"),
      bot("Marlow"),
    ];
    const state = {
      ...folded(bots),
      workMachines: [{ id: "studio", name: "Studio Mac", connected: true, lastSeenAt: NOW }],
    };
    const rows = botRows(providers(state, bots));
    expect(rows.otto).toMatch(/^<div class="sp-row"/);
    expect(rows.otto).toContain('class="sp-value"><span>Works on Studio Mac</span>');
    expect(rows.otto).not.toContain("<button");
    expect(rows.fern).toMatch(/^<button/);
    expect(rows.fern).toMatch(/class="sp-value"[^>]*><span>Choose…<\/span>/);
  });

  it("#5506: a bot's row has its label as its line, and none without one", () => {
    const labelled = BOTS.map((each) =>
      each.id === "otto" ? { ...each, theme: "Planning" } : each,
    );
    const rows = botRows(providers(folded(), labelled));
    expect(rows.otto).toMatch(/class="sp-line"[^>]*>Planning</);
    expect(rows.fern).not.toContain("sp-line");
  });
});

describe("a link to a subscription", () => {
  it("#4656: from a failed run, Get help or a line, lands on that subscription's own page", () => {
    const opened: string[] = [];
    const forget = setProvidersPageHandler((account) => opened.push(account));
    for (const id of ["claude:claude", "claude:work", "codex:side"]) {
      expect(requestProvidersPage(id)).toBe(true);
      const html = providers(folded(), BOTS, id);
      expect(html).toContain(`data-testid="subscription" data-account="${id}"`);
      expect(html).not.toContain('data-testid="providers"');
    }
    expect(opened).toEqual(["claude:claude", "claude:work", "codex:side"]);
    forget();
    expect(requestProvidersPage("claude:work")).toBe(false);
  });

  it("#4655: opened from Usage, its way back is to Usage, and it says when its limits were read", () => {
    const state: ClawtrateState = {
      ...folded(),
      usage: {
        ...initialState.usage,
        limits: {
          providers: [
            {
              account: "codex:side",
              windows: [{ label: "5h", usedPercent: 20, resetAt: null, readAt: NOW - 60_000 }],
            },
          ],
        },
      } as unknown as NonNullable<ClawtrateState["usage"]>,
    };
    const Page = ({ asked }: { asked: { account: string } | null }) => {
      const view = useProvidersSection({
        accounts: state.accounts,
        bots: BOTS,
        connection,
        announce: () => {},
        toNav: null,
        shown: true,
        initialShown: "claude:work",
        asked,
        onAskedBack: () => {},
        onClose: () => {},
      });
      return createElement("section", null, view.back, view.body);
    };
    const asked = draw(state, createElement(Page, { asked: { account: "codex:side" } }));
    expect(asked).toContain('data-testid="subscription" data-account="codex:side"');
    expect(asked).toMatch(/aria-label="Back to Usage".*?<span>Usage<\/span>/);
    expect(asked).toMatch(/data-testid="limits-read"><dt>Limits read<\/dt><dd>\d+:\d\d\s[AP]M</);
    // Opened any other way, it leads back to the list, and says nothing of limits never read.
    const own = draw(state, createElement(Page, { asked: null }));
    expect(own).toContain('data-testid="subscription" data-account="claude:work"');
    expect(own).toMatch(/aria-label="Back to Providers".*?<span>Providers<\/span>/);
    expect(own).not.toContain("limits-read");
  });
});

type Renderer = {
  update(element: unknown): void;
  unmount(): void;
  root: {
    findAll(
      match: (node: { type: unknown; props: Record<string, unknown> }) => boolean,
    ): { props: Record<string, unknown> }[];
  };
};
// The renderer the phone app's tests use, taken from where it is installed.
const { create, act } = createRequire(import.meta.url)(
  "../../../apps/mobile/node_modules/react-test-renderer",
) as { create(element: unknown): Renderer; act(work: () => Promise<void> | void): Promise<void> };

/** Settings at Providers, with a stand-in for the engine. */
function page(bots: Bot[], state = folded(), add?: (command: BridgeCommand) => Promise<unknown>) {
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: (command: BridgeCommand) =>
      command.type === "addSubscription" && add ? add(command) : new Promise(() => {}),
  } as unknown as ClawtrateBridge;
  return createElement(BridgeProvider, {
    bridge,
    children: createElement(Settings, {
      connection: state.connection,
      info,
      accounts: state.accounts,
      bots,
      waitingMessages: "",
      initialSection: "accounts",
      updateReading: {} as never,
      onClose: () => {},
    }),
  });
}

describe("Settings › Providers, mounted", () => {
  const hadDocument = "document" in globalThis;
  const was = (globalThis as { document?: unknown }).document;
  beforeAll(() => {
    vi.stubGlobal("requestAnimationFrame", (run: FrameRequestCallback) => run(0));
    vi.stubGlobal("cancelAnimationFrame", () => {});
    (globalThis as { document?: unknown }).document = {
      body: {},
      activeElement: null,
      // The avatars' keyframes, as if already on the page.
      getElementById: (id: string) => (id === "avatar-keyframes" ? {} : null),
      querySelector: () => null,
      addEventListener: () => {},
      removeEventListener: () => {},
    };
  });
  afterAll(() => {
    if (hadDocument) (globalThis as { document?: unknown }).document = was;
    else delete (globalThis as { document?: unknown }).document;
  });

  async function addForm(reply = new Promise<unknown>(() => {})) {
    const invoke = vi.fn(() => reply);
    let on = connection;
    const programs = (...available: string[]) =>
      page(
        BOTS,
        {
          ...folded(),
          connection: on,
          accounts: { ...folded().accounts, readOn: on },
          engineAgents: agents().map((row) => ({
            ...row,
            state: available.includes(row.agent) ? "ready" : "not-found",
          })),
        },
        invoke,
      );
    let tree!: Renderer;
    await act(() => {
      tree = create(programs("claude", "codex"));
    });
    const button = (key: string, value: string) =>
      tree.root.findAll((node) => node.type === "button" && node.props[key] === value)[0]!.props;
    const name = () =>
      tree.root.findAll((node) => node.type === "input" && node.props["aria-label"] === "Name")[0]!
        .props;
    const click = (key: string, value: string) =>
      act(() => (button(key, value).onClick as () => void)());
    const type = (value: string) =>
      act(() => (name().onChange as (event: unknown) => void)({ target: { value } }));
    await click("data-page", "add-subscription");
    const move = (gatewayId: string) => {
      on = { ...on, gatewayId, target: on.target + 1 };
      return act(() => tree.update(programs("claude", "codex")));
    };
    return { tree, programs, button, name, click, type, invoke, move };
  }

  it("#7986: Add account keeps the name on the chosen program until another is selected", async () => {
    const { tree, programs, button, name, click, type, invoke } = await addForm();
    await click("data-agent", "codex");
    await type("Studio");
    for (const next of [programs("claude"), programs()]) {
      await act(() => tree.update(next));
      expect(name().value).toBe("Studio");
      expect(button("data-agent", "codex")).toMatchObject({ "aria-checked": true, disabled: true });
      expect(button("data-bs", "add-subscription").disabled).toBe(true);
      await act(() => (name().onKeyDown as (event: unknown) => void)({ key: "Enter" }));
      expect(invoke).not.toHaveBeenCalled();
    }
    await act(() => tree.update(programs("codex")));
    expect(button("data-agent", "codex")["aria-checked"]).toBe(true);
    expect(button("data-bs", "add-subscription").disabled).toBe(false);
    await act(() => tree.update(programs("claude")));
    await click("data-agent", "claude");
    await click("data-bs", "add-subscription");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith(
      expect.objectContaining({ type: "addSubscription", agent: "claude", name: "Studio" }),
    );
    await click("aria-label", "Back to Providers");
    await act(() => tree.unmount());
  });

  it("#4656: the Runs on sheet shows the bot as it is now, and closes once the bot is gone", async () => {
    let tree: Renderer | null = null;
    await act(() => {
      tree = create(page(BOTS));
    });
    const sheets = () =>
      tree!.root.findAll(
        (node) => node.type === "dialog" && node.props["data-testid"] === "runs-on",
      );
    const row = tree!.root.findAll(
      (node) => node.type === "button" && node.props["data-testid"] === "providers-bot-otto",
    )[0]!;
    await act(() => (row.props.onClick as () => void)());
    expect(sheets()).toHaveLength(1);

    const renamed = BOTS.map((each) => (each.id === "otto" ? { ...each, name: "Otto II" } : each));
    await act(() => tree!.update(page(renamed)));
    const named = tree!.root.findAll((node) => typeof node.props["botName"] === "string");
    expect(named.map((node) => node.props["botName"])).toEqual(["Otto II"]);

    await act(() => tree!.update(page(BOTS.slice(1))));
    expect(sheets()).toHaveLength(0);
    await act(() => tree!.unmount());
  });

  it("#8023: a late Add account reply leaves the next form alone, even on another computer", async () => {
    for (const switched of [false, true])
      for (const refused of [false, true]) {
        const reply = Promise.withResolvers<unknown>();
        const { tree, button, name, click, type, invoke, move } = await addForm(reply.promise);
        await click("data-agent", "codex");
        await type("Studio");
        await click("data-bs", "add-subscription");
        expect(name().readOnly).toBe(true);
        if (switched) {
          await move("other");
          expect(
            tree.root.findAll((node) => node.props["data-testid"] === "add-subscription"),
          ).toHaveLength(0);
        } else await click("aria-label", "Back to Providers");
        await click("data-page", "add-subscription");
        expect(name()).toMatchObject({ value: "", readOnly: false });
        await type("Home");
        await act(async () => {
          if (refused) reply.reject(new Error("Couldn't add Studio."));
          else reply.resolve({ profileId: "codex:studio" });
        });
        expect(name().value).toBe("Home");
        expect(name()["aria-invalid"]).toBeUndefined();
        expect(button("data-bs", "add-subscription").disabled).toBe(false);
        expect(invoke).toHaveBeenCalledTimes(1);
        expect(invoke).toHaveBeenCalledWith(
          expect.objectContaining({
            agent: "codex",
            name: "Studio",
            stamp: { gatewayId: "gw", target: 1 },
          }),
        );
        if (switched) {
          await move("gw");
          await click("data-page", "add-subscription");
          expect(name().value).toBe(refused ? "Studio" : "");
          if (refused) expect(button("data-agent", "codex")["aria-checked"]).toBe(true);
          await click("aria-label", "Back to Providers");
          await move("other");
          await click("data-page", "add-subscription");
          expect(name().value).toBe("Home");
        }
        await click("aria-label", "Back to Providers");
        await act(() => tree.unmount());
      }
  });
});

// Settings › Providers on the engine, drawn from the shell as the engine's client folds it: each
// subscription with its agent's logo, its plan, Default where its agent's new bots start and the
// faces of its bots; each bot with what it runs on, a press away from the sheet its own settings
// open, its job read once per opening and connection; Add account at the title; View all
// usage; and every link to a subscription landing on its own page.
import {
  initialState,
  type Bot,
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
import { requestProvidersPage, setProvidersPageHandler } from "../src/bots/providers-page.ts";
import { useProvidersSection } from "../src/bots/ProvidersSection.tsx";
import { noteJobSaved } from "../src/bots/setup-ask.ts";
import { offerScope } from "../src/bots/setup-offers.ts";
import { jobLine, jobShown, ProviderRow } from "../src/settings/ProvidersPage.tsx";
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
    createElement(Settings, {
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
});

describe("Settings › Providers' subscriptions", () => {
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

  it("#4656: a bot's job shows its first line, and a full personality its first paragraph, never its markdown", () => {
    expect(jobLine("\n  Plans my week.\nAnd more.")).toBe("Plans my week.");
    expect(jobLine(null)).toBeNull();
    expect(jobLine(" \n ")).toBeNull();
    const personality =
      "# Pip\n\nPlans my **week**, and says what's coming up.\n\n## Tone\n\nWarm.\n";
    expect(jobShown(personality, true)).not.toMatch(/#|\*/);
    expect(jobShown(personality, true)).toContain("Plans my week");
    expect(jobShown("Plans my week.", true)).toBe("Plans my week.");
    expect(jobShown("Plans my week.\nAnd more.", false)).toBe("Plans my week.");
    expect(jobShown(null, true)).toBeNull();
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
      return createElement("section", { "data-back-to": view.backTo }, view.back, view.body);
    };
    const asked = draw(state, createElement(Page, { asked: { account: "codex:side" } }));
    expect(asked).toContain('data-testid="subscription" data-account="codex:side"');
    expect(asked).toContain('data-back-to="Usage"');
    expect(asked).toContain('aria-label="Back to Usage"');
    expect(asked).toMatch(/data-testid="limits-read"><dt>Limits read<\/dt><dd>\d+:\d\d\s[AP]M</);
    // Opened any other way, it leads back to the list, and says nothing of limits never read.
    const own = draw(state, createElement(Page, { asked: null }));
    expect(own).toContain('data-testid="subscription" data-account="claude:work"');
    expect(own).not.toContain("Back to Usage");
    expect(own).not.toContain("data-back-to");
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

/** Lets answers, and a failed read's next try, arrive. */
const settle = (ms = 50) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));

/**
 * Settings at Providers, mounted, over a bridge that counts each bot's job reads. `fails` has its
 * first read fail.
 */
function mounted(fails: string) {
  const reads: Record<string, number> = {};
  let state = folded();
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: (command: { type: string; botId?: string }) => {
      if (command.type !== "readBotJob") return new Promise(() => {});
      const id = command.botId!;
      reads[id] = (reads[id] ?? 0) + 1;
      if (id === fails && reads[id] === 1) return Promise.reject(new Error("away"));
      return Promise.resolve({ job: `${id}'s job`, stamp: { gatewayId: "gw", target: 1 } });
    },
  } as unknown as ClawtrateBridge;
  const page = (bots: Bot[], at: ConnectionState) =>
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Settings, {
        connection: at,
        info,
        accounts: state.accounts,
        bots,
        waitingMessages: "",
        initialSection: "accounts",
        updateReading: {} as never,
        onClose: () => {},
      }),
    });
  return {
    reads,
    page,
    set: (next: ClawtrateState) => {
      state = next;
    },
  };
}

describe("Settings › Providers' job lines", () => {
  const hadDocument = "document" in globalThis;
  const was = (globalThis as { document?: unknown }).document;
  beforeAll(() => {
    (globalThis as { document?: unknown }).document = {
      body: {},
      activeElement: null,
      // The avatars' keyframes, as if already on the page.
      getElementById: (id: string) => (id === "avatar-keyframes" ? {} : null),
      querySelector: () => null,
    };
  });
  afterAll(() => {
    if (hadDocument) (globalThis as { document?: unknown }).document = was;
    else delete (globalThis as { document?: unknown }).document;
  });

  it("#4656: each bot's job is read once per opening and connection, an added or saved one alone, a failed one again", async () => {
    const three = BOTS.slice(0, 3);
    const { reads, page } = mounted("fern");
    let tree: Renderer | null = null;
    await act(() => {
      tree = create(page(three, connection));
    });
    // Fern's failed read is asked again after half a second.
    await settle(700);
    expect(reads).toEqual({ otto: 1, fern: 2, juniper: 1 });

    await act(() => noteJobSaved(offerScope(connection), "otto", "Plans my week."));
    await settle();
    expect(reads).toEqual({ otto: 2, fern: 2, juniper: 1 });

    const four = [...three, bot("Wren")];
    await act(() => tree!.update(page(four, connection)));
    await settle();
    expect(reads).toEqual({ otto: 2, fern: 2, juniper: 1, wren: 1 });

    const again = { ...connection, connectedAt: 10 };
    await act(() => tree!.update(page(four, again)));
    await settle();
    expect(reads).toEqual({ otto: 3, fern: 3, juniper: 2, wren: 2 });

    await act(() => tree!.unmount());
    await settle();
    expect(reads).toEqual({ otto: 3, fern: 3, juniper: 2, wren: 2 });
  });

  it("#4656: the Runs on sheet shows the bot as it is now, and closes once the bot is gone", async () => {
    const { page } = mounted("");
    let tree: Renderer | null = null;
    await act(() => {
      tree = create(page(BOTS, connection));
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
    await act(() => tree!.update(page(renamed, connection)));
    const named = tree!.root.findAll((node) => typeof node.props["botName"] === "string");
    expect(named.map((node) => node.props["botName"])).toEqual(["Otto II"]);

    await act(() => tree!.update(page(BOTS.slice(1), connection)));
    expect(sheets()).toHaveLength(0);
    await act(() => tree!.unmount());
  });
});

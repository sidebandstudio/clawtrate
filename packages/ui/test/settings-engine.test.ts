// Settings on the engine: each row whose every command the engine refuses is gone, with nothing
// empty left behind; a row the engine doesn't answer yet is one grey line; on a gateway every
// section is drawn as before.
import {
  initialAccountsState,
  initialState,
  type AccountsState,
  type Bot,
  type BotHome,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type GatewayAccount,
  type HostInfo,
  type NotificationsSnapshot,
  type ProviderLimits,
  QUIET_HOURS_DEFAULT,
} from "@clawtrate/core";
import type * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import type * as Notify from "../src/notify.ts";
import { readdirSync, readFileSync } from "node:fs";
import { settingEntries, settingRow } from "../src/search/SearchPalette.tsx";
import { findIn } from "../src/search/match.ts";
import { offersLanguage } from "../src/speech-languages.ts";
import { settingsGroupsOn } from "../src/settings-meta.ts";
import { focusAtRow, Settings, type SettingsSection } from "../src/Settings.tsx";

// Drawn once on the server: a store's snapshot is its current one.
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

// Drawn once: a host's notifications are the snapshot it holds, read at once.
vi.mock("../src/notify.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Notify>()),
  useNotificationsSnapshot: (host: { held?: NotificationsSnapshot } | undefined) =>
    host?.held ?? null,
}));

const CODEX: GatewayAccount = {
  id: "codex:codex",
  provider: "codex",
  label: "Default",
  type: null,
  status: "ok",
  expiresAt: null,
  kind: "subscription",
  made: null,
  keptBy: null,
  logoutSupported: false,
  title: "Your ChatGPT plan",
  detail: "Through Codex on this Mac.",
};

const ready: AccountsState = {
  ...initialAccountsState,
  status: "ready",
  modelsStatus: "ready",
  labels: true,
};

const connectionOf = (engine: boolean): ConnectionState => ({
  ...initialState.connection,
  status: "connected",
  gatewayUrl: "ws://127.0.0.1:1/ws",
  gatewayId: "gw",
  target: 1,
  connectedAt: 9,
  serverVersion: "2026.10.6",
  canOperate: true,
  canManage: true,
  ...(engine ? { engine: true as const, computer: "this Mac" } : {}),
});

const info = { kind: "desktop", version: "1.0.0", readOnly: false } as HostInfo;

const LIMITS: ProviderLimits = { status: "ok", updatedAt: null, providers: [], refreshing: false };

function draw(
  section: SettingsSection | null,
  engine: boolean,
  list = [CODEX],
  host = info,
  limits?: ProviderLimits,
  device: Partial<ClawtrateBridge> = {},
  keeps: Partial<
    Pick<
      ConnectionState,
      "backgroundEngine" | "botTeams" | "cantSetTurnLimit" | "computer" | "retryAt" | "status"
    >
  > = {},
  homes?: BotHome[],
  people?: number,
  staysAwake?: boolean,
): string {
  const connection = { ...connectionOf(engine), ...keeps };
  const accounts: AccountsState = { ...ready, accounts: list };
  const state: ClawtrateState = {
    ...initialState,
    connection,
    accounts,
    ...(limits && { usage: { ...initialState.usage!, limits } }),
    ...(homes && { botHomes: homes }),
    ...(people !== undefined && { people }),
    ...(staysAwake !== undefined && { staysAwake }),
  };
  const bridge = {
    info: host,
    getState: () => state,
    subscribe: () => () => {},
    send: () => new Promise(() => {}),
    invoke: () => new Promise(() => {}),
    ...device,
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(Settings, {
        connection,
        info: host,
        accounts,
        bots: [],
        waitingMessages: "",
        initialSection: section,
        updateReading: {
          snapshot: null,
          localChoice: null,
          working: false,
          message: null,
          pending: null,
        } as never,
        onClose: () => {},
      }),
    }),
  ).replaceAll("&#x27;", "'");
}

/** A Mac's notifications, `enabled` or off, and its Dictate switch. */
const macWith = (enabled = true): Partial<ClawtrateBridge> =>
  ({
    notifications: {
      subscribe: () => () => {},
      get: () => new Promise(() => {}),
      held: {
        enabled,
        off: [],
        system: "on",
        platform: "darwin",
        quiet: QUIET_HOURS_DEFAULT,
        tasks: [],
      } satisfies NotificationsSnapshot,
    },
    speech: { choice: { on: () => false, set: () => {}, subscribe: () => () => {} } },
  }) as unknown as Partial<ClawtrateBridge>;

/** The settings list's sections, by name. */
const nav = (html: string) =>
  [...html.matchAll(/class="b-nav-item"[^>]*>.*?<span>([^<]+)</g)].map(([, name]) => name);

/** Each card's label on the section shown. */
const groups = (html: string) =>
  [...html.matchAll(/<h4[^>]*>(?:<span>)?([^<]+)/g)].map(([, name]) => name);

// Settings keeps the control that opened it: none here.
beforeAll(() => {
  vi.stubGlobal("document", { activeElement: null });
  vi.stubGlobal("innerHeight", 900);
});

describe("Settings on the engine", () => {
  it("#4654: lists Preferences, Bots, Access and System in order, names the Gateway section Computers, and opens Computers for it; a gateway's list keeps its own names", () => {
    const gateway = [
      "General",
      "Appearance",
      "Accounts",
      "Usage",
      "Gateway",
      "Updates",
      "Advanced",
    ];
    expect(nav(draw("general", false))).toEqual(gateway);
    expect(nav(draw("general", true))).toEqual([
      "General",
      "Appearance",
      "Providers",
      "Usage",
      "Allowed without asking",
      "Computers",
      "Updates",
      "Advanced",
    ]);
    expect(draw("gateway", true)).toContain('<h3 id="b-section-title" tabindex="-1">Computers');
  });

  it("#4315: Allowed without asking is there with nothing in it yet, and search finds it by the button's words", () => {
    const words = draw("allowed", true).replace(/<[^>]*>/g, " ");
    // The line on removing one waits until there is one.
    expect(words).not.toContain("Remove one and that bot asks again.");
    expect(words).toContain("Nothing yet. When you answer Always allow, it shows here.");
    expect(nav(draw("general", false))).not.toContain("Allowed without asking");
    const found = settingEntries(true).find(([section]) => section === "allowed")!;
    expect(found[1]).toBe("Allowed without asking");
    expect(found[3]).toContain("always allow");
  });

  it("General: no other chats, bot voice, check-ins, skills or bot guides; the turn limit is set as on a gateway", () => {
    const gateway = draw("general", false);
    expect(gateway).toContain("Stop a reply that runs longer than");
    expect(gateway).toContain('data-testid="turn-limit"');

    const html = draw("general", true);
    for (const row of [
      "Other chats",
      "Bot voice",
      "Check-ins",
      "Skills",
      "skill library",
      "AGENTS.md",
    ])
      expect(html).not.toContain(row);
    // The engine keeps the limit and stops a turn at it: the same control as a gateway's.
    expect(html).toContain('data-testid="turn-limit"');
    expect(html).not.toContain("isn't available yet.");
    expect(html).not.toContain("Check-ins aren't available yet.");
    // The engine stops every turn at it, whichever device started it.
    expect(html).toContain("For every bot, whichever device started the reply.");
    expect(gateway).toContain("For replies started on this device.");
    // Bots has no row left on the engine, so no card; the two switches are in Advanced (#3888).
    expect(groups(html)).toEqual(["Conversation"]);
  });

  it("#5515: this Mac's dot stays grey while the app tries again by itself, between two tries too", () => {
    const state = (keeps: Parameters<typeof draw>[6]) =>
      /data-testid="gateway-state"><span class="status-dot" data-status="([^"]*)"[^>]*><\/span>([^<]*)</
        .exec(draw("gateway", true, undefined, undefined, undefined, undefined, keeps))
        ?.slice(1);
    expect(state({ status: "reconnecting", retryAt: null })).toEqual(["busy", "Connecting"]);
    expect(state({ status: "reconnecting", retryAt: 1 })).toEqual([
      "busy",
      "Offline, trying again",
    ]);
    expect(state({ status: "error" })).toEqual(["error", "Offline"]);
    // Nothing starts its background engine: red, in the words of the sidebar's foot.
    const backgroundEngine: NonNullable<ConnectionState["backgroundEngine"]> = {
      app: "on",
      state: "stopped",
    };
    expect(state({ status: "reconnecting", retryAt: null, backgroundEngine })).toEqual([
      "error",
      "Not running",
    ]);
  });

  it("Machines: this Mac where the bots live, running, Add a machine and a phone; nothing of a gateway's", () => {
    const html = draw("gateway", true);
    expect(html).toContain('This Mac<span class="mh-tag">Your bots</span>');
    // Its bots aren't named: no list of them has been read here.
    expect(html).toContain('<span class="sp-line">This device</span>');
    expect(html).toMatch(/data-testid="gateway-state">.*Running<\/span>/);
    // Add a computer goes to the title row's end once the page is drawn in a window.
    expect(html).toContain('<span class="sp-title-action"></span>');
    expect(html).toContain("Connect a phone to this Mac");
    for (const gone of [">Switch<", ">Disconnect<", "Use another gateway", "pairing", "OpenClaw"])
      expect(html).not.toContain(gone);
    expect(html).not.toContain("T3 Code");
    expect(groups(html)).toEqual(["Where your bots live"]);
  });

  it("Updates: the app's own updates alone, no OpenClaw", () => {
    expect(draw("updates", true)).not.toContain("OpenClaw");
    expect(groups(draw("updates", true))).toEqual(["Clawtrate on this device", "Your computers"]);
  });

  it("#4658: Updates lists each other computer with its engine's version, and each row opens its computer's page", () => {
    const home = (id: string, change: Partial<BotHome>): BotHome => ({
      id,
      name: id,
      kind: "code",
      current: false,
      connected: true,
      gatewayId: `${id}-engine`,
      bots: [],
      tasksByBot: {},
      ...change,
    });
    const rows = (homes: BotHome[]) =>
      [
        ...draw("updates", true, [CODEX], info, undefined, {}, {}, homes).matchAll(
          /<(button|div)[^>]*data-testid="updates-(?:other-)?computer".*?<\/\1>/g,
        ),
      ].map(([html, tag]) => [tag, html.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|")]);
    const studio = home("studio", { current: true, engineVersion: "2026.10.6" });
    const here = home("this Mac", { kind: "here", engineVersion: "1.0.0" });
    expect(
      rows([
        here,
        studio,
        home("homelab", { kind: "ssh", engineVersion: "0.9.0" }),
        // An engine from before it said its version.
        home("shed", {}),
        home("attic", { connected: false }),
      ]),
    ).toEqual([
      ["button", "|studio|Engine 2026.10.6|"],
      ["button", "|This Mac|Engine 1.0.0|"],
      ["button", "|homelab|Engine 0.9.0|"],
      ["button", "|shed|"],
      ["button", "|attic|Offline|"],
    ]);
    // Two of one name, and this Mac's two sides, each as Computers names it.
    expect(
      rows([
        home("a1b2", { name: "studio · A1B2", current: true }),
        home("c3d4", { name: "studio · C3D4", engineVersion: "0.9.0" }),
      ]).map(([, words]) => words),
    ).toEqual(["|studio · A1B2|Engine 2026.10.6|", "|studio · C3D4|Engine 0.9.0|"]);
    expect(
      rows([
        home("here", { name: "This Mac, while Clawtrate is open", kind: "here", current: true }),
        home("background", { name: "This Mac", thisMac: true, engineVersion: "0.9.0" }),
      ]).map(([, words]) => words),
    ).toEqual(["|This Mac, while Clawtrate is open|Engine 2026.10.6|", "|This Mac|Engine 0.9.0|"]);
  });

  it("#3617: General shows how long a reply may take to a person who can't change it, with no field and with whose it is", () => {
    const row = (keeps: { cantSetTurnLimit?: true }) =>
      draw("general", true, [CODEX], info, undefined, {}, keeps)
        .split('data-testid="turn-limit-row"')[1]!
        .split("</section>")[0]!;
    const shown = row({ cantSetTurnLimit: true });
    expect(shown).toContain("Stop a reply that runs longer than");
    expect(shown).toContain("50 minutes");
    expect(shown).toContain("Only the owner can change this.");
    expect(shown).not.toMatch(/<input|<label/);
    expect(row({})).toContain('data-testid="turn-limit"');
    expect(row({})).not.toContain("Only the owner can change this.");
  });

  it("#6095: General keeps the bots' computer awake, by its name, only where its engine can", () => {
    const page = (on?: boolean, keeps: { cantSetTurnLimit?: true; computer?: string } = {}) =>
      draw("general", true, [CODEX], info, undefined, {}, keeps, undefined, undefined, on);
    expect(page()).not.toContain("awake");
    for (const on of [true, false]) {
      expect(page(on)).toContain("Keep this Mac awake while a bot works");
      expect(page(on)).toMatch(new RegExp(`aria-checked="${on}"[^>]*data-testid="stays-awake"`));
    }
    // Another computer's switch is that computer's.
    const other = page(true, { computer: "studio" });
    expect(other).toContain("Keep studio awake while a bot works");
    expect(other).not.toContain("this Mac awake");
    // Who may not change it sees how it stands, and whose it is.
    const theirs = page(false, { cantSetTurnLimit: true }).split('data-testid="stays-awake"')[1]!;
    expect(theirs).toContain("Only the owner can change this.");
    expect(theirs).toContain("Off");
    expect(theirs).not.toContain('role="switch"');
  });

  it("#6095: searching awake or sleep finds General, only where it has that row", () => {
    const found = (awake: boolean, query: string) =>
      settingEntries(true, ALL_SHOWN, false, awake)
        .filter(([, , , also = []]) => also.some((word) => findIn(word, query)))
        .map(([section]) => section);
    for (const query of ["awake", "sleep"]) {
      expect(found(true, query)).toEqual(["general"]);
      expect(found(false, query)).toEqual([]);
    }
  });

  it("#4655: Usage: the plans' limits, and no figure of what bots used until it is read; no budgets", () => {
    const gateway = draw("usage", false);
    for (const part of ["Provider limits", "By bot", "Budgets"]) expect(gateway).toContain(part);
    expect(gateway).toContain('id="limits-note"');

    const html = draw("usage", true, [CODEX], info, LIMITS);
    // What the bots used is being read: its shape, with no figure. The limits stand beside it.
    expect(html).toContain('data-testid="usage-reading"');
    expect(html).not.toContain('data-testid="usage-report"');
    expect(html).toContain(">Plan limits</h4>");
    expect(html).not.toContain("What used your plans");
    expect(html).not.toContain("Budget");
    expect(html).not.toContain("gateway");
  });

  it("#6766: opened with no page asked for, it is on General, the first in its list, and a page asked for still opens", () => {
    const title = (html: string) => /<h3 id="b-section-title"[^>]*>([^<]+)/.exec(html)?.[1];
    const drawn = draw(null, true, [CODEX]);
    expect(title(drawn)).toBe("General");
    expect(/<button[^>]*class="b-nav-item"[^>]*>/.exec(drawn)![0]).toContain('aria-current="page"');
    expect(title(draw("usage", true, [CODEX]))).toBe("Usage");
  });

  it("#3706: Usage: each plan with what is left, its reset and bar, and plain words where the engine has no limits", () => {
    const claude: GatewayAccount = {
      ...CODEX,
      id: "claude:claude",
      provider: "claude",
      title: "Your Claude plan",
      detail: "Through Claude Code on this Mac.",
    };
    const at = Date.now();
    const html = draw("usage", true, [CODEX, claude], info, {
      ...LIMITS,
      providers: [
        {
          provider: "codex",
          displayName: "Codex",
          account: "codex:codex",
          error: null,
          windows: [
            { label: "5-hour", usedPercent: 42, resetAt: at + 2 * 3_600_000 },
            { label: "Weekly", usedPercent: 18, resetAt: at + 5 * 86_400_000 },
          ],
        },
        {
          provider: "claude",
          displayName: "Claude Code",
          account: "claude:claude",
          error: null,
          windows: [],
        },
      ],
    });
    expect(html).toContain('<h3 id="b-section-title" tabindex="-1">Usage');
    const plans = html
      .split(/(?=<div class="u-plan" )/)
      .slice(1)
      .map((plan) => plan.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"));
    expect(plans[0]).toMatch(/^\|Codex\|58%\|in 2h [01]m\|82%\|in 5d 0h\|/);
    expect(html).toContain(
      'aria-valuenow="58" aria-label="Codex, 5 hours: 58% left, resets in 2h ',
    );
    expect(plans[1]).toMatch(/^\|Claude Code\|Claude Code hasn't given its limits yet\.\|/);
  });

  it("Providers: an agent that couldn't be checked says so, with Check again and nothing else to do", () => {
    const html = draw("accounts", true, [{ ...CODEX, status: "unchecked" }]);
    expect(html).toContain("Couldn't check Codex.");
    expect(html).toContain(">Check again</button>");
    expect(html).not.toContain("Connected");
    for (const offer of ["Not on this Mac", "Not signed in", "Needs sign-in", "Install", "Sign in"])
      expect(html).not.toContain(offer);
    // A ready one offers no Check again.
    expect(draw("accounts", true)).not.toContain("Check again");
    // A gateway's status of "unchecked" is nothing of the engine's: the row is as ever.
    const { title: _title, detail: _detail, ...plain } = CODEX;
    const gateway = draw("accounts", false, [{ ...plain, status: "unchecked" }]);
    expect(gateway).not.toContain("Couldn't check");
    expect(gateway).not.toContain("Check again");
    expect(gateway).toBe(draw("accounts", false, [plain]));
  });

  it("Providers: a program that isn't on this Mac says so on its row and its page, not that it needs a sign-in", () => {
    const html = draw("accounts", true, [{ ...CODEX, id: "codex:work", status: "not-found" }]);
    expect(html).toContain("Not on this Mac");
    expect(html).not.toContain("Needs sign-in");
  });

  it("Providers: no sign-in or Claude plan of the gateway's, no connecting or default model", () => {
    // A gateway's account carries no title or line of the engine's.
    const { title: _title, detail: _detail, ...plain } = CODEX;
    const gateway = draw("accounts", false, [plain]);
    expect(gateway).toContain('data-open="connect"');
    expect(gateway).toContain('data-testid="existing-sign-in"');
    expect(gateway).toContain("Your gateway signs in");
    expect(gateway).toContain("Default · Not used yet");

    const html = draw("accounts", true);
    expect(html).not.toContain('data-open="connect"');
    expect(html).not.toContain('data-testid="existing-sign-in"');
    expect(html).not.toContain("gateway");
    // Providers: no line about adding, no default model, no New bots card.
    expect(html).not.toContain("isn't available yet");
    expect(html).not.toContain("Default model");
    expect(groups(html)).toEqual(["Subscriptions"]);
    // Its agent's only subscription goes by its program's name alone.
    expect(html).toContain('<span class="b-choice-name">Codex</span>');
    expect(html).toContain('aria-label="Codex, No bots yet, Signed in. Open."');

    // With no subscriptions: no empty card.
    const none = draw("accounts", true, []);
    expect(none).not.toContain('data-testid="providers"');
    expect(none).not.toContain("No accounts yet");
  });

  it("F-561: a Beta numbered with three numbers says Beta beside Updates before any update reading", () => {
    const foot = (html: string) => /data-testid="settings-version"[^>]*>([^<]+)</.exec(html)?.[1];
    const beta = { ...info, version: "0.2.2", runningTrack: "nightly" } as const;
    expect(foot(draw("general", true, [CODEX], beta))).toBe("Beta · 0.2.2");
    expect(foot(draw("general", true, [CODEX], { ...beta, runningTrack: "stable" }))).toBe("0.2.2");
    expect(foot(draw("general", true))).toBe("1.0.0");
    // Inside Updates' own entry in the list.
    expect(draw("general", true)).toMatch(
      /<span>Updates<\/span><span class="b-nav-version" data-testid="settings-version" aria-hidden="true">/,
    );
  });

  it("#4654: Updates is named Updates and described by its version, and its page says the version before any update reading", () => {
    const html = draw("updates", true);
    expect(html).toMatch(
      /aria-describedby="settings-version-said"[^>]*>.*?<span>Updates<\/span><span class="b-nav-version"[^>]*aria-hidden="true">1\.0\.0<\/span><span id="settings-version-said" hidden="">Version 1\.0\.0<\/span>/,
    );
    expect(html).toContain('data-testid="update-version">Version 1.0.0</span>');
  });

  it("#4654: each group of the list is a group named by its heading, in the order shown", () => {
    const html = draw("general", true);
    const named = [
      ...html.matchAll(/role="group" aria-labelledby="([^"]+)"><h3 id="([^"]+)">([^<]+)</g),
    ];
    expect(named.map(([, labelled, id, name]) => [labelled === id, name])).toEqual([
      [true, "Preferences"],
      [true, "Bots"],
      [true, "Access"],
      [true, "System"],
    ]);
    // A gateway has nothing in Access: no empty group.
    expect(draw("general", false)).not.toContain(">Access</h3>");
  });
});

describe("#4322: Bot teams in Settings", () => {
  const names = (engine: boolean, teams: boolean) =>
    settingsGroupsOn(engine, { ...ALL_SHOWN, teams }).map(([group, entries]) => [
      group,
      entries.map(([id]) => id),
    ]);

  it("#4322: the page is listed in Bots between Usage and Skills, only on an engine that keeps teams", () => {
    expect(names(true, true)).toContainEqual(["Bots", ["accounts", "usage", "teams", "skills"]]);
    expect(names(true, false)).toContainEqual(["Bots", ["accounts", "usage", "skills"]]);
    expect(names(false, true)).toContainEqual(["Bots", ["accounts", "usage"]]);
  });

  it("#4322: search offers Bot teams by its name, only where Settings lists it", () => {
    const found = (teams: boolean) =>
      settingEntries(true, { ...ALL_SHOWN, teams }).filter(([, name]) => findIn(name, "bot team"));
    expect(found(true).map(([section]) => section)).toEqual(["teams"]);
    expect(found(false)).toEqual([]);
  });
});

describe("#3737: Settings in plain words", () => {
  it("#3737: General says when a reply stops", () => {
    for (const engine of [true, false]) {
      const html = draw("general", engine);
      expect(html).toContain(">Stop a reply that runs longer than</label>");
      expect(html).not.toMatch(/turn time limit/i);
      expect(groups(html)).toEqual(["Conversation"]);
    }
  });

  it("#3888: Show thinking and Show commands are a section of their own, Advanced, right after Updates, both off, with Credits and licenses; General and Updates hold neither", () => {
    for (const engine of [true, false]) {
      const names = nav(draw("general", engine));
      expect(names.at(-1)).toBe("Advanced");
      expect(names.at(-2)).toBe("Updates");
      const html = draw("advanced", engine);
      expect(html).toContain('<h3 id="b-section-title" tabindex="-1">Advanced');
      for (const id of ["show-thinking", "show-commands"])
        expect(html).toMatch(new RegExp(`aria-checked="false"[^>]*data-testid="${id}"`));
      expect(html.indexOf('data-testid="show-thinking"')).toBeLessThan(
        html.indexOf('data-testid="show-commands"'),
      );
      expect(html).toContain('data-testid="credits-open"');
      expect(html).toContain("Credits and licenses");
      for (const section of ["general", "updates"] as const) {
        const other = draw(section, engine);
        expect(other).not.toContain('data-testid="show-thinking"');
        expect(other).not.toContain('data-testid="show-commands"');
        expect(other).not.toContain('data-testid="credits-open"');
      }
    }
  });

  it("#4654: Your iPhone is a row on Computers after them, not in the list, and no Machines anywhere in Settings", () => {
    expect(nav(draw("general", true))).not.toContain("Your iPhone");
    const computers = draw("gateway", true);
    const body = computers.slice(computers.indexOf('class="b-section-body"'));
    expect(body.indexOf("This Mac")).toBeGreaterThan(-1);
    expect(body.indexOf('data-testid="settings-your-phone"')).toBeGreaterThan(
      body.indexOf("This Mac"),
    );
    expect(body.match(/data-testid="settings-your-phone"/g)).toHaveLength(1);
    expect(computers).toMatch(/data-testid="settings-your-phone"[^>]*>.*?Your iPhone/);
    // A gateway has no computers, so no row to its phone. Ids keep their names; the words don't.
    expect(draw("gateway", false)).not.toContain("Your iPhone");
    for (const section of ["general", "gateway", "usage"] as const)
      expect(draw(section, true).replace(/<[^>]*>/g, " ")).not.toMatch(/machine/i);
  });

  it.each(["time limit", "turn"])(
    "#3737: searching %s still finds General, on the engine and on a gateway",
    (query) => {
      for (const engine of [true, false]) {
        const found = settingEntries(engine).filter(
          ([, name, line, also = []]) =>
            findIn(name, query) ||
            (line !== null && findIn(line, query)) ||
            also.some((word) => findIn(word, query)),
        );
        expect(found.map(([section]) => section)).toEqual(["general"]);
      }
    },
  );

  it.each([
    ["thinking", "advanced"],
    ["commands", "advanced"],
    ["quiet hours", "notifications"],
    ["notifications", "notifications"],
    ["long replies", "general"],
    ["iphone", "gateway"],
    ["computer use", "computer-use"],
    ["mac access", "computer-use"],
    ["screen recording", "computer-use"],
  ])("#4654: searching %s on the engine finds %s", (query, section) => {
    const found = settingEntries(true, ALL_SHOWN).filter(
      ([, name, line, also = []]) =>
        findIn(name, query) ||
        (line !== null && findIn(line, query)) ||
        also.some((word) => findIn(word, query)),
    );
    expect(found.map(([each]) => each)).toEqual([section]);
  });
});

/** Every page that has something in it on some devices or engines, here with something in it. */
const ALL_SHOWN = {
  people: true,
  access: true,
  computerUse: true,
  teams: true,
  skills: true,
  notifications: true,
  voice: true,
  languages: true,
};

it.each(["about you", "memory about you", "remember"])(
  "#4658: searching %s finds General, only where it has its About you row",
  (query) => {
    const found = (aboutYou: boolean) =>
      settingEntries(true, ALL_SHOWN, aboutYou)
        .filter(
          ([, name, line, also = []]) =>
            findIn(name, query) ||
            (line !== null && findIn(line, query)) ||
            also.some((word) => findIn(word, query)),
        )
        .map(([section]) => section);
    expect(found(true)).toEqual(["general"]);
    expect(found(false)).toEqual([]);
  },
);

describe("#4654: what has moved is found by its old words", () => {
  const found = (engine: boolean, query: string) =>
    settingEntries(engine, ALL_SHOWN)
      .filter(
        ([, name, line, also = []]) =>
          findIn(name, query) ||
          (line !== null && findIn(line, query)) ||
          also.some((word) => findIn(word, query)),
      )
      .map(([section]) => [section, settingRow(engine, section, query) ?? null]);

  it.each(["help", "docs", "documentation", "guide", "Clawtrate Help", "Read the guide"])(
    "#6651: searching %s targets the guide link in Advanced",
    (query) => {
      expect(found(true, query)).toEqual([["advanced", "clawtrate-help"]]);
    },
  );

  it("#6651: searching for Advanced or About Clawtrate still lands on the page heading", () => {
    for (const query of ["Ad", "Advanced", "Clawtrate", "About Clawtrate"])
      expect(found(true, query)).toContainEqual(["advanced", null]);
  });

  it("#6651: Clawtrate Help offers the guide as a separate link in About Clawtrate", () => {
    const html = draw("advanced", true);
    expect(html).toContain(">Clawtrate Help<");
    expect(html).toMatch(
      /<a [^>]*data-testid="clawtrate-help"[^>]*href="https:\/\/clawtrate\.dev\/docs\/"[^>]*>Read the guide<\/a>/,
    );
  });

  it.each([
    ["quiet hours", "notifications", "quiet-hours-switch"],
    ["dictate", "voice", "dictate-switch"],
    ["microphone", "voice", "dictate-switch"],
    ["language", "voice", "voice-language"],
    ["subscriptions", "accounts", null],
    ["your plan", "usage", null],
    ["app access", "access", null],
    ["your phone", "gateway", "settings-your-phone"],
  ])("#4654: searching %s on the engine opens %s at its row", (query, section, row) => {
    expect(found(true, query)).toEqual([[section, row]]);
  });

  it.each([
    ["notifications", "Notifications", 'data-testid="quiet-hours-switch"'],
    ["voice", "Voice", 'data-testid="dictate-switch"'],
    ["gateway", "Computers", 'data-testid="settings-your-phone"'],
  ] as const)("#4654: search's row on %s is drawn on the page it opens", (section, title, row) => {
    const html = draw(section, true, [CODEX], info, undefined, macWith());
    expect(html).toContain(`<h3 id="b-section-title" tabindex="-1">${title}`);
    expect(html).toContain(row);
  });

  it("#4654: every heading and row a page draws on the engine is found by its own name, at that page", () => {
    // A row's title, past the tags it starts with.
    const titles = (html: string) =>
      [...html.matchAll(/id="[^"]*-title">(?:<[a-z][^>]*>)*([^<]+)/g)].map(([, title]) => title!);
    const plain = (text = "") =>
      text.replaceAll("&amp;", "&").replaceAll("&quot;", '"').replaceAll("&lt;", "<").trim();
    // What the page lists, not the page's own: the subscription and the computer drawn here.
    const listed = new Set(["Codex", "This Mac"]);
    const missing: string[] = [];
    const walked: string[] = [];
    for (const [section, title] of settingEntries(true, ALL_SHOWN)) {
      const html = draw(section, true, [CODEX], info, LIMITS, macWith());
      // The page from its title on, where it is the one drawn: not every page has its state here.
      const at = html.indexOf(`<h3 id="b-section-title" tabindex="-1">${title}`);
      if (at === -1) continue;
      walked.push(section);
      const page = html.slice(at);
      for (const name of new Set([...groups(page), ...titles(page)].map(plain)))
        if (!listed.has(name) && !found(true, name).some(([at]) => at === section))
          missing.push(`${section}: ${name}`);
    }
    expect(missing).toEqual([]);
    // Every page but Skills, Bot teams and People, which the engine drawn here has none of.
    expect(walked).toEqual(
      settingEntries(true, ALL_SHOWN)
        .map(([section]) => section)
        .filter((section) => !["skills", "teams", "people"].includes(section)),
    );
  });

  it("#3617: People is listed, opened and found only where the engine lets this device read who uses it", () => {
    const shown = (people?: number) =>
      draw("people", true, [CODEX], info, undefined, {}, {}, undefined, people);
    expect(nav(shown(1))).toContain("People");
    expect(shown(1)).toContain('<h3 id="b-section-title" tabindex="-1">People');
    expect(nav(shown())).not.toContain("People");
    expect(shown()).not.toContain('tabindex="-1">People');
    expect(found(true, "people")).toEqual([["people", null]]);
    expect(found(true, "invite someone")).toEqual([["people", "invite-someone"]]);
    for (const [engine, people] of [
      [true, false],
      [false, true],
    ] as const)
      expect(
        settingEntries(engine, { ...ALL_SHOWN, people }).map(([section]) => section),
      ).not.toContain("people");
  });

  it("#4654: limit finds Plan limits under Usage, and sound finds Notifications", () => {
    expect(found(true, "limit")).toContainEqual(["usage", null]);
    expect(found(true, "sound")).toEqual([["notifications", null]]);
  });

  it("#7234: mute, snooze, do not disturb and off for a while find Notifications", () => {
    for (const words of ["mute", "snooze", "do not disturb", "off for a while"])
      expect(found(true, words)).toEqual([["notifications", null]]);
  });

  it("#4658: spoken replies, their speed and their sample are found at their rows, only where Voice has them", () => {
    const at = (query: string, replies: boolean) =>
      settingEntries(true, { ...ALL_SHOWN, replies })
        .filter(([, , , also = []]) => also.some((word) => findIn(word, query)))
        .map(([section]) => [section, settingRow(true, section, query)]);
    for (const [query, row] of [
      ["spoken replies", "voice-choice"],
      ["sample", "voice-sample"],
      ["speed", "voice-speed"],
    ] as const) {
      expect(at(query, true)).toEqual([["voice", row]]);
      expect(at(query, false)).toEqual([]);
    }
    expect(found(true, "voice")).toEqual([["voice", null]]);
  });

  it("#4658: a speech key and its services find Voice only where it offers them", () => {
    const at = (query: string, services: boolean) =>
      settingEntries(true, { ...ALL_SHOWN, services })
        .filter(([, , , also = []]) => also.some((word) => findIn(word, query)))
        .map(([section]) => [section, settingRow(true, section, query) ?? null]);
    for (const [query, row] of [
      ["transcribe", "voice-transcribe"],
      ["Transcribe with", "voice-transcribe"],
      ["Privacy and billing", null],
      ["Use your own API", "voice-own-api"],
      ["API key", "voice-own-api"],
      ["ElevenLabs", "voice-own-api"],
    ] as const) {
      expect(at(query, true), query).toEqual([["voice", row]]);
      expect(at(query, false), query).toEqual([]);
    }
  });

  it("#4658: with Dictation Off, Dictate's words lead to what turns it on again, whose switch isn't there", () => {
    for (const query of ["dictate", "dictation", "microphone"]) {
      expect(settingRow(true, "voice", query, true), query).toBe("voice-transcribe");
      expect(settingRow(true, "voice", query, false), query).toBe("dictate-switch");
    }
    expect(settingRow(true, "voice", "language", true)).toBe("voice-language");
    expect(settingRow(true, "notifications", "quiet hours", true)).toBe("quiet-hours-switch");
  });

  it("#4658: language finds Voice only where there is another one to pick", () => {
    const at = (languages: boolean) =>
      settingEntries(true, { ...ALL_SHOWN, languages })
        .filter(([, , , also = []]) => also.some((word) => findIn(word, "language")))
        .map(([section]) => section);
    expect([at(true), at(false)]).toEqual([["voice"], []]);
    for (const [read, offers] of [
      [null, false],
      [{ chosen: null, own: "en-US", here: ["en-US"] }, false],
      [{ chosen: null, own: null, here: [] }, false],
      [{ chosen: null, own: null, here: null }, false],
      [{ chosen: null, own: "en-US", here: ["de-DE", "en-US"] }, true],
      [{ chosen: null, own: null, here: ["en-US"] }, true],
      [{ chosen: "nl-NL", own: "en-US", here: ["en-US"] }, true],
      [{ chosen: "nl-NL", own: null, here: null }, true],
    ] as const)
      expect(offersLanguage(read), JSON.stringify(read)).toBe(offers);
  });

  it("#4654: Notifications and Voice are listed only where this device has them", () => {
    expect(nav(draw("general", true))).not.toContain("Notifications");
    expect(nav(draw("general", true))).not.toContain("Voice");
    expect(nav(draw("general", true, [CODEX], info, undefined, macWith()))).toEqual([
      "General",
      "Appearance",
      "Notifications",
      "Voice",
      "Providers",
      "Usage",
      "Allowed without asking",
      "Computers",
      "Updates",
      "Advanced",
    ]);
  });

  it("#4654: Computer use is listed between Connections and Allowed without asking, only where the bots may use their Mac", () => {
    const bot = { id: "pip", name: "Pip", canUseMac: true } as Bot;
    const account = { id: "g", email: "pip@example.com" };
    const at = (engine: boolean, bots: Bot[]) =>
      nav(
        draw("general", engine, [CODEX], info, undefined, {
          getState: () =>
            ({
              ...initialState,
              connection: connectionOf(engine),
              connections: { accounts: [account] },
              accounts: ready,
              bots,
            }) as unknown as ClawtrateState,
        }),
      );
    const listed = at(true, [bot]);
    expect(listed.slice(listed.indexOf("Usage") + 1, listed.indexOf("Computers"))).toEqual([
      "Connections",
      "Computer use",
      "Allowed without asking",
    ]);
    expect(at(true, [{ id: "pip", name: "Pip" } as Bot])).not.toContain("Computer use");
    expect(at(false, [bot])).not.toContain("Computer use");
  });

  it("#4654: every page in the list has an icon of its own, Computer use and Computers too", () => {
    const html = draw("general", true, [CODEX], info, undefined, {
      ...macWith(),
      getState: () =>
        ({
          ...initialState,
          connection: connectionOf(true),
          connections: { accounts: [{ id: "g", email: "pip@example.com" }] },
          accounts: ready,
          bots: [{ id: "pip", name: "Pip", canUseMac: true }],
        }) as unknown as ClawtrateState,
    });
    const icons = [...html.matchAll(/class="b-nav-item"[^>]*><svg[^>]*>(.*?)<\/svg>/g)];
    expect(icons).toHaveLength(12);
    expect(new Set(icons.map(([, drawn]) => drawn)).size).toBe(12);
  });

  it("#4657: with no bot yet, Computer use is listed in the Mac app on an engine that offers its Mac, and its page opens there", () => {
    const at = (connection: Partial<ConnectionState>, device: Partial<ClawtrateBridge>) =>
      draw("computer-use", true, [CODEX], info, undefined, {
        ...device,
        getState: () => ({
          ...initialState,
          accounts: ready,
          bots: [],
          connection: {
            ...connectionOf(true),
            scopes: ["read", "operate", "manage", "owner"],
            macComputer: true,
            ...connection,
          },
        }),
      });
    const macApp = { macPermissions: { read: async () => ({}), open: () => {} } };
    const html = at({}, macApp);
    expect(nav(html)).toContain("Computer use");
    expect(html).toContain('data-testid="computer-use"');
    // Not on Linux, in a browser, on another computer, nor where the engine offers no Mac.
    const added = { name: "studio", host: "studio", current: true, here: "this Mac" };
    for (const other of [
      at({ macComputer: false }, {}),
      at({}, {}),
      at({ otherComputer: added } as Partial<ConnectionState>, macApp),
      at({ macComputer: false }, macApp),
    ])
      expect(nav(other)).not.toContain("Computer use");
  });

  it("#4654: searching quiet hours with notifications off leaves focus on the page's title, the switch in view", () => {
    // Notifications off: the quiet hours' switch is there, switched off.
    const html = draw("notifications", true, [CODEX], info, undefined, macWith(false));
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="quiet-hours-switch"/);
    // A disabled control doesn't take focus: the page's title does, without scrolling the switch away.
    const focused: string[] = [];
    const disabled = {
      scrollIntoView: () => focused.push("switch in view"),
      focus: () => {},
    } as unknown as HTMLElement;
    const title = {
      focus: (options?: FocusOptions) =>
        focused.push(options?.preventScroll ? "title, not scrolled" : "title"),
    } as unknown as HTMLElement;
    focusAtRow(disabled, title);
    expect(focused).toEqual(["switch in view", "title, not scrolled"]);
  });

  it("#4654: a row that takes focus keeps it", () => {
    const focused: string[] = [];
    const row = {
      scrollIntoView: () => focused.push("row in view"),
      focus: () => {
        focused.push("row");
        (document as { activeElement: unknown }).activeElement = row;
      },
    } as unknown as HTMLElement;
    const title = { focus: () => focused.push("title") } as unknown as HTMLElement;
    focusAtRow(row, title);
    expect(focused).toEqual(["row in view", "row"]);
    (document as { activeElement: unknown }).activeElement = null;
  });
});

describe("#4654: every way into Settings still lands on its page", () => {
  // Each place that opens Settings at a page: chat, search, menus and notices.
  const PAGES: Array<[SettingsSection, string]> = [
    ["accounts", "Providers"],
    ["usage", "Usage"],
    ["access", "Connections"],
    ["teams", "Bot teams"],
    ["gateway", "Computers"],
    ["general", "General"],
    ["appearance", "Appearance"],
    ["computer-use", "Computer use"],
    ["allowed", "Allowed without asking"],
    ["updates", "Updates"],
    ["advanced", "Advanced"],
    ["voice", "Voice"],
  ];

  it.each(PAGES)("#4654: opening Settings at %s shows %s", (section, title) => {
    // Voice is a page only on a host that has it, as is what leads there; Bot teams only on an
    // engine that keeps them; Connections only where there is something to connect, here Slack.
    const slack = {
      ...macWith(),
      getState: () => ({
        ...initialState,
        connection: { ...connectionOf(true), botTeams: true },
        accounts: { ...ready, accounts: [CODEX] },
        serviceLinks: {
          reviewed: 0,
          offered: ["slack" as const],
          reachable: true,
          links: [],
          cannotLink: [],
          linking: null,
        },
      }),
    };
    const html = draw(section, true, [CODEX], info, undefined, slack, { botTeams: true });
    expect(html).toContain(`<h3 id="b-section-title" tabindex="-1">${title}`);
  });

  it("#4654: every page the app opens Settings at is one of them", () => {
    const opened = new Set<string>();
    const walk = (dir: URL) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const at = new URL(entry.name + (entry.isDirectory() ? "/" : ""), dir);
        if (entry.isDirectory()) walk(at);
        else if (/\.tsx?$/.test(entry.name))
          for (const [, section] of readFileSync(at, "utf8").matchAll(
            /(?:onOpenSettings|openSettings)\??\.?\("([a-z]+)"/g,
          ))
            opened.add(section!);
      }
    };
    walk(new URL("../src/", import.meta.url));
    walk(new URL("../../../apps/desktop/src/", import.meta.url));
    expect([...opened].sort()).toEqual([
      "access",
      "accounts",
      "appearance",
      "gateway",
      "general",
      "teams",
      "updates",
      "voice",
    ]);
    for (const section of opened) expect(PAGES.map(([id]) => id)).toContain(section);
  });
});

// Get help's panel (#1649, F-653): one fixed line per check, its reason, source and the gateway's
// words behind its "i" only; the repair offered only while the connection or a restart isn't
// fine; and "Get help" beside a connection failure's Try again.
import {
  botChecks,
  createBridgeSession,
  helpChecks,
  initialAccountsState,
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type ConnectionState,
  type HelpState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { accountsClient } from "../../core/test/accounts-fake.ts";
import { deferred } from "../../core/test/fake-gateway.ts";
import { BridgeProvider } from "../src/bridge.tsx";
import { ConnectScreen } from "../src/ConnectScreen.tsx";
import { HelpProvider, HelpSheet, repairOffered } from "../src/GetHelp.tsx";

const URL = "ws://127.0.0.1:19940";
const info: HostInfo = { kind: "desktop", version: "test", devGateway: null };
const ORIGIN = { gatewayId: "gw-a", target: 1 };

const down: ConnectionState = {
  ...initialState.connection,
  status: "reconnecting" as const,
  gatewayUrl: URL,
  gatewayId: "gw-a",
  target: 1,
  serverVersion: "2026.10.6",
  error: { code: "UNAVAILABLE", message: "connect ECONNREFUSED [removed]", hint: null },
};
const up: ConnectionState = { ...down, status: "connected", error: null };

const helpFor = (connection: ConnectionState, answered: boolean): HelpState => ({
  status: "ready",
  origin: ORIGIN,
  checks: helpChecks({
    connection,
    origin: ORIGIN,
    read: answered ? { kind: "answered", gatewayId: "gw-a" } : { kind: "not-sent" },
    setup: undefined,
  }),
  repair: null,
  checkedAt: 1,
  subject: null,
  attempts: [],
});

/** The markup of `element` under a bridge whose state holds `help`. */
function render(element: ReturnType<typeof createElement>, help: HelpState | null) {
  const state: ClawtrateState = { ...initialState, help };
  const bridge = {
    info,
    getState: () => state,
    subscribe: () => () => {},
    send: async () => {},
    invoke: async () => undefined,
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(createElement(BridgeProvider, { bridge, children: element }));
}

describe("F-688: how the last attempt failed, and the recent attempts", () => {
  it("F-688: the kind is the line, its causes are said apart behind the information button, and the attempts with their codes are one step away", () => {
    const attempts = [
      {
        at: 3,
        stage: "socket" as const,
        kind: "not-listening" as const,
        code: "ECONNREFUSED",
        close: 1006,
      },
      {
        at: 2,
        stage: "asked" as const,
        kind: "credentials" as const,
        code: "AUTH_TOKEN_MISMATCH",
        close: 1000,
      },
    ];
    const help: HelpState = {
      ...helpFor(down, false),
      checks: helpChecks({
        connection: down,
        origin: ORIGIN,
        read: { kind: "not-sent" },
        setup: undefined,
        lastConnectFailure: "not-listening",
      }),
      attempts,
    };
    const html = render(createElement(HelpSheet, { onClose: () => {} }), help);
    expect(html).toContain("Nothing is listening at your gateway&#x27;s address.");
    const card =
      /<div class="info-tip-card" id="help-connection-why" role="note" hidden="">(.*?)<\/div>/.exec(
        html,
      );
    expect(card?.[1]).toContain("<p>This device&#x27;s last attempt to connect was refused");
    expect(card?.[1]).toContain(
      "Possible causes, not confirmed: OpenClaw may not be running there",
    );
    // The codes are inside the closed disclosure, never on a check's line.
    const list = /<details class="b-disclosure help-attempts"[^>]*>(.*?)<\/details>/.exec(
      html,
    )?.[1];
    expect(list).toContain("Recent attempts to connect");
    expect(list).toContain("Nothing listening at the address");
    expect(list).toContain("Opening the connection · ECONNREFUSED · close 1006");
    expect(list).toContain("Asked to connect · AUTH_TOKEN_MISMATCH · close 1000");
    expect(html.split("ECONNREFUSED ·").length).toBe(2);
    // No attempts kept: no disclosure.
    const none = render(createElement(HelpSheet, { onClose: () => {} }), helpFor(down, false));
    expect(none).not.toContain("help-attempts");
  });
});

describe("F-653: the Get help panel", () => {
  it("F-653: each check is one line, and its reason, its source and the gateway's words are behind its information button only", () => {
    const html = render(createElement(HelpSheet, { onClose: () => {} }), helpFor(down, false));
    expect(html).toContain("This device can&#x27;t reach your gateway.");
    expect(html).toContain("About This device can&#x27;t reach your gateway.");
    // The card is in the page, hidden until its button opens it.
    const card =
      /<div class="info-tip-card" id="help-connection-why" role="note" hidden="">(.*?)<\/div>/.exec(
        html,
      );
    expect(card?.[1]).toContain("The last attempt to connect got no greeting.");
    expect(card?.[1]).toContain("From: This device&#x27;s attempts to connect");
    expect(card?.[1]).toContain("What the gateway said: “connect ECONNREFUSED [removed]”");
    // The gateway's words appear nowhere else.
    expect(html.split("connect ECONNREFUSED").length).toBe(2);
    expect(html).toContain("They use no bot and no account, and send nothing anywhere else.");
  });

  it("F-653: the repair is offered while the connection isn't fine, and not once everything answers", () => {
    expect(repairOffered(helpFor(down, false))).toBe(true);
    expect(repairOffered(helpFor(up, false))).toBe(true);
    expect(repairOffered(helpFor(up, true))).toBe(false);
    const restarting = helpFor({ ...up, restart: "restarting" }, true);
    expect(repairOffered(restarting)).toBe(true);
    const offered = render(createElement(HelpSheet, { onClose: () => {} }), helpFor(down, false));
    expect(offered).toContain("Reconnect and check again");
    const fine = render(createElement(HelpSheet, { onClose: () => {} }), helpFor(up, true));
    expect(fine).not.toContain("Reconnect and check again");
    expect(fine).toContain("Your gateway answered.");
    expect(fine).toContain("Check again");
  });

  it("F-653: what the panel says while it checks, reconnects and after a repair", () => {
    const says = (help: HelpState | null) =>
      /data-testid="help-status">(.*?)<\/p>/.exec(
        render(createElement(HelpSheet, { onClose: () => {} }), help),
      )?.[1];
    expect(says(null)).toBe("Checking…");
    expect(says({ ...helpFor(down, false), status: "repairing" })).toBe(
      "Reconnecting to your gateway…",
    );
    expect(says({ ...helpFor(up, true), repair: "restored" })).toBe("Your gateway answers again.");
    expect(says({ ...helpFor(down, false), repair: "not-restored" })).toBe(
      "Clawtrate couldn&#x27;t reach your gateway again.",
    );
    expect(says({ ...helpFor(up, true), repair: "other-gateway" })).toContain(
      "A different gateway answered",
    );
  });

  it("#1738: a gateway that answers without saying which isn't said to answer again, and a connection disconnected in Settings is pointed to Reconnect there", () => {
    const says = (help: HelpState) =>
      /data-testid="help-status">(.*?)<\/p>/.exec(
        render(createElement(HelpSheet, { onClose: () => {} }), help),
      )?.[1];
    const unconfirmed = says({ ...helpFor(up, true), repair: "unconfirmed" });
    expect(unconfirmed).toBe(
      "A gateway answers, but Clawtrate couldn&#x27;t tell whether it&#x27;s the one you asked about.",
    );
    expect(unconfirmed).not.toContain("answers again");
    expect(
      says({ ...helpFor({ ...down, status: "disconnected" }, false), repair: "disconnected" }),
    ).toBe(
      "You disconnected from this gateway, so Help didn&#x27;t reconnect. Choose Reconnect in Settings to connect again.",
    );
  });

  it("F-653: a connection failure offers Get help beside Try again, where the app offers Help", () => {
    const screen = createElement(ConnectScreen, {
      info,
      setup: undefined,
      connection: { ...down, status: "error" as const },
      discovery: initialState.discovery,
    });
    const withHelp = render(
      createElement(HelpProvider, { open: () => {}, children: screen }),
      null,
    );
    expect(withHelp).toContain("Try again");
    expect(withHelp).toContain('data-testid="get-help"');
    expect(render(screen, null)).not.toContain('data-testid="get-help"');
  });
});

describe("F-654: Get help on a bot's failure", () => {
  /** The panel about Otto, its account's sign-in refused on the last attempt. */
  const aboutOtto = (): HelpState => ({
    ...helpFor(up, true),
    subject: { botId: "otto", run: { key: "agent:otto:main", runId: "run-1" } },
    checks: [
      ...helpFor(up, true).checks,
      ...botChecks({
        botId: "otto",
        accounts: { ...initialAccountsState, status: "error" },
        attempt: {
          state: "failed",
          beforeReply: true,
          cause: "other",
          reason: "auth",
          timedOut: false,
          words: "Couldn't sign in to the AI service.",
        },
      }),
    ],
  });

  it("F-654: each repair is the app's own, named as the app names it, one button a check", () => {
    const html = render(createElement(HelpSheet, { onClose: () => {} }), aboutOtto());
    expect(html).toContain('data-testid="help-sign-in-fix"');
    expect(html).toMatch(/data-testid="help-sign-in-fix"[^>]*>Sign in again</);
    expect(html).toMatch(/data-testid="help-account-fix"[^>]*>Read again</);
    expect(html).toMatch(/data-testid="help-model-fix"[^>]*>Read again</);
    expect(html).not.toContain('data-testid="help-attempt-fix"');
    expect(html).toContain("They send nothing to the bot&#x27;s provider");
  });

  it("F-654: opened from the menu, no bot's repair is offered", () => {
    const menu = { ...aboutOtto(), subject: null };
    const html = render(createElement(HelpSheet, { onClose: () => {} }), menu);
    expect(html).not.toContain('data-testid="help-sign-in-fix"');
    expect(html).toContain("They use no bot and no account");
  });

  it("#1761: opened from a failed routine run with no bot evidence, says the bot isn't known and offers no bot checks or repairs", () => {
    const unknownRoutine: HelpState = {
      ...helpFor(up, true),
      subject: { botId: null, routine: "routine-backup" },
      checks: [
        ...helpFor(up, true).checks,
        ...botChecks({
          botId: null,
          accounts: initialAccountsState,
          attempt: null,
          routine: {
            status: "error",
            error: "Couldn't sign in to the AI service.",
            specificRun: true,
          },
        }),
      ],
    };
    const html = render(createElement(HelpSheet, { onClose: () => {} }), unknownRoutine);
    expect(html).toContain(
      "Which bot ran this isn&#x27;t known, so no bot&#x27;s account, sign-in or model was checked.",
    );
    expect(html).toContain('data-testid="help-routine"');
    expect(html).not.toContain('data-testid="help-account"');
    expect(html).not.toContain('data-testid="help-sign-in"');
    expect(html).not.toContain('data-testid="help-model"');
    expect(html).not.toContain("-fix");
  });

  it("#1761: opened from a failed command routine run, says a command ran it on the gateway, not a bot", () => {
    const commandRoutine: HelpState = {
      ...helpFor(up, true),
      subject: { botId: null, routine: "routine-sync", command: true },
      checks: [
        ...helpFor(up, true).checks,
        ...botChecks({
          botId: null,
          accounts: initialAccountsState,
          attempt: null,
          routine: {
            status: "error",
            error: "Command exited with status 1.",
            specificRun: true,
          },
        }),
      ],
    };
    const html = render(createElement(HelpSheet, { onClose: () => {} }), commandRoutine);
    expect(html).toContain(
      "A command ran this on the gateway, not a bot, so no bot&#x27;s account, sign-in or model was checked.",
    );
    expect(html).not.toContain("Which bot ran this isn&#x27;t known");
    expect(html).toContain('data-testid="help-routine"');
    expect(html).not.toContain('data-testid="help-account"');
    expect(html).not.toContain("-fix");
  });

  it("#1761: opened from a failed routine run by a removed bot, states that once and omits bot checks and repairs", () => {
    const removedBot: HelpState = {
      ...helpFor(up, true),
      subject: {
        botId: "old-helper",
        routine: "routine-backup",
        routineRun: { runAt: 1_000, runId: "run-1" },
      },
      checks: [
        ...helpFor(up, true).checks,
        ...botChecks({
          botId: "old-helper",
          botRemoved: true,
          accounts: initialAccountsState,
          attempt: null,
          routine: {
            status: "error",
            error: "Couldn't sign in to the AI service.",
            specificRun: true,
          },
        }),
      ],
    };
    const html = render(createElement(HelpSheet, { onClose: () => {} }), removedBot);
    expect(html).toContain("The bot that ran this isn&#x27;t on your gateway any more.");
    expect(html).not.toMatch(/help-lead[^>]*>[^<]*isn&#x27;t on your gateway/);
    expect(html).not.toContain("this bot&#x27;s settings");
    expect(html).toContain('data-testid="help-bot"');
    expect(html).toContain('data-testid="help-routine"');
    expect(html).not.toContain('data-testid="help-account"');
    expect(html).not.toContain('data-testid="help-sign-in"');
    expect(html).not.toContain('data-testid="help-model"');
    expect(html).not.toContain("-fix");
  });

  it("#1761: closing Get help before Read again's accounts read ends leaves Help closed, so the next failure's panel has its own subject", async () => {
    const { client, fake } = await accountsClient({ read: true });
    try {
      const session = createBridgeSession(client);
      await session.apply({ type: "helpCheck", subject: { botId: "otto" } });
      expect(client.state.help?.subject).toEqual({ botId: "otto" });
      const hold = deferred<void>();
      const answer = fake.gateway.handlers["models.authStatus"]!;
      fake.gateway.handlers["models.authStatus"] = async (params) => {
        await hold.promise;
        return answer(params);
      };
      const reading = session.apply({ type: "helpReadAgain" });
      await session.apply({ type: "helpClose" });
      hold.resolve();
      await reading;
      expect(client.state.help).toBeNull();
      fake.gateway.handlers["models.authStatus"] = answer;
      await session.apply({ type: "helpCheck", subject: { botId: "fern" } });
      expect(client.state.help?.subject).toEqual({ botId: "fern" });
    } finally {
      client.stop();
    }
  });

  it("#1761: Read again while Help stays open reads the accounts and checks again, about the same bot", async () => {
    const { client, fake } = await accountsClient({ read: true });
    try {
      const session = createBridgeSession(client);
      await session.apply({ type: "helpCheck", subject: { botId: "otto" } });
      const before = fake.gateway.requests.length;
      await session.apply({ type: "helpReadAgain" });
      const sent = fake.gateway.requests.slice(before).map((each) => each.method);
      expect(sent).toContain("models.authStatus");
      expect(sent).toContain("gateway.identity.get");
      expect(client.state.help).toMatchObject({ status: "ready", subject: { botId: "otto" } });
    } finally {
      client.stop();
    }
  });
});

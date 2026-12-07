// Get help's panel (#1649, F-653): one fixed line per check, its reason, source and the gateway's
// words behind its "i" only; the repair offered only while the connection or a restart isn't
// fine; and "Get help" beside a connection failure's Try again.
import {
  botChecks,
  createBridgeSession,
  helpChecks,
  initialAccountsState,
  initialState,
  type BridgeCommand,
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
import { HelpProvider, HelpSheet, readHelpAgain, repairOffered } from "../src/GetHelp.tsx";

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

  it("#1761: closing Get help before Read again resolves leaves Help closed so the next failure starts clean", async () => {
    const { client, fake } = await accountsClient({ read: true });
    try {
      const session = createBridgeSession(client);
      const sent: BridgeCommand[] = [];
      const bridge = {
        // Structured-clone the snapshot as Electron IPC does, so checks cannot rely on identity.
        getState: () => structuredClone(client.state),
        send: async (command: BridgeCommand) => {
          sent.push(command);
          await session.apply(command);
        },
      };
      await bridge.send({ type: "helpCheck", subject: { botId: "otto" } });
      const started = bridge.getState().help!;
      expect(started.subject).toEqual({ botId: "otto" });

      const hold = deferred<void>();
      const answer = fake.gateway.handlers["models.authStatus"]!;
      fake.gateway.handlers["models.authStatus"] = async (params) => {
        await hold.promise;
        return answer(params);
      };

      let open = true;
      const reading = readHelpAgain(bridge, started, () => open);
      open = false;
      await bridge.send({ type: "helpClose" });
      expect(client.state.help).toBeNull();

      hold.resolve();
      await reading;
      // Help stays closed with no rebuilt panel state, and no late helpCheck was sent.
      expect(client.state.help).toBeNull();
      expect(sent.filter((each) => each.type === "helpCheck")).toHaveLength(1);

      // The next failure opens clean with its own subject instead of inheriting an empty one.
      fake.gateway.handlers["models.authStatus"] = answer;
      await bridge.send({ type: "helpCheck", subject: { botId: "fern" } });
      expect(client.state.help?.subject).toEqual({ botId: "fern" });
    } finally {
      client.stop();
    }
  });

  it("#1761: Read again drops a late answer after another check starts, and re-checks while the same check stays open", async () => {
    const { client, fake } = await accountsClient({ read: true });
    try {
      const session = createBridgeSession(client);
      const sent: BridgeCommand[] = [];
      const bridge = {
        getState: () => structuredClone(client.state),
        send: async (command: BridgeCommand) => {
          sent.push(command);
          await session.apply(command);
        },
      };
      await bridge.send({ type: "helpCheck", subject: { botId: "otto" } });
      const first = bridge.getState().help!;

      const answer = fake.gateway.handlers["models.authStatus"]!;
      const holdFirst = deferred<void>();
      fake.gateway.handlers["models.authStatus"] = async (params) => {
        await holdFirst.promise;
        return answer(params);
      };

      let turn = 1;
      const stale = readHelpAgain(bridge, first, () => turn === 1);
      // Starting Check again supersedes the earlier Read again even while Help stays open.
      turn = 2;
      await bridge.send({ type: "helpCheck" });
      holdFirst.resolve();
      await stale;
      expect(sent.filter((each) => each.type === "helpCheck")).toHaveLength(2);

      // Closing Help via the bridge alone (even before a component unmounts) also drops it.
      const beforeClose = bridge.getState().help!;
      const holdClosed = deferred<void>();
      fake.gateway.handlers["models.authStatus"] = async (params) => {
        await holdClosed.promise;
        return answer(params);
      };
      const afterClose = readHelpAgain(bridge, beforeClose);
      await bridge.send({ type: "helpClose" });
      holdClosed.resolve();
      await afterClose;
      expect(client.state.help).toBeNull();
      expect(sent.filter((each) => each.type === "helpCheck")).toHaveLength(2);

      // Still open on the current check: Read again finishes by checking the same subject again.
      fake.gateway.handlers["models.authStatus"] = answer;
      await bridge.send({ type: "helpCheck", subject: { botId: "otto" } });
      const current = bridge.getState().help!;
      await readHelpAgain(bridge, current, () => true);
      expect(sent.filter((each) => each.type === "helpCheck")).toHaveLength(4);
      expect(client.state.help?.subject).toEqual({ botId: "otto" });
    } finally {
      client.stop();
    }
  });
});

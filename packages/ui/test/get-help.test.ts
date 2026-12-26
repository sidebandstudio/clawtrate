// Get help's panel (#1649, F-653): one fixed line per check, its reason, source and the gateway's
// words behind its "i" only; the repair offered only while the connection or a restart isn't
// fine; and "Get help" beside a connection failure's Try again.
import {
  initialState,
  type ClawtrateBridge,
  type ClawtrateState,
  type HelpCheck,
  type HelpState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { HelpSheet, repairOffered } from "../src/GetHelp.tsx";

const info: HostInfo = { kind: "desktop", version: "test" };
const ORIGIN = { gatewayId: "gw-a", target: 1 };

const said = (
  id: HelpCheck["id"],
  outcome: HelpCheck["outcome"],
  line: string,
  more: Partial<HelpCheck> = {},
): HelpCheck => ({ id, outcome, line, reason: "", source: "", words: null, ...more });

/** A gateway's checks: its address unreachable, its connection open but unread, or answered. */
const DOWN = [
  said("connection", "problem", "This device can't reach your gateway.", {
    reason: "The last attempt to connect got no greeting. Clawtrate keeps trying by itself.",
    source: "This device's attempts to connect to the gateway it was given.",
    words: "connect ECONNREFUSED [removed]",
  }),
];
const UNREAD = [
  said(
    "connection",
    "unknown",
    "The connection is open, but no read was made, so its outcome is unknown.",
  ),
];
const UP = [
  said("connection", "ok", "Your gateway answered."),
  said("restart", "ok", "No restart or approval is waiting."),
];

const helpFor = (checks: HelpCheck[]): HelpState => ({
  status: "ready",
  origin: ORIGIN,
  checks,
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
      ...helpFor([
        said("connection", "problem", "Nothing is listening at your gateway's address.", {
          reason:
            "This device's last attempt to connect was refused: nothing at that address accepted the connection.",
          causes:
            "OpenClaw may not be running there, or a forward to another computer, such as an SSH tunnel, may have stopped.",
        }),
      ]),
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
    const none = render(createElement(HelpSheet, { onClose: () => {} }), helpFor(DOWN));
    expect(none).not.toContain("help-attempts");
  });
});

describe("F-653: the Get help panel", () => {
  it("F-653: each check is one line, and its reason, its source and the gateway's words are behind its information button only", () => {
    const html = render(createElement(HelpSheet, { onClose: () => {} }), helpFor(DOWN));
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
    expect(repairOffered(helpFor(DOWN))).toBe(true);
    expect(repairOffered(helpFor(UNREAD))).toBe(true);
    expect(repairOffered(helpFor(UP))).toBe(false);
    const restarting = helpFor([UP[0]!, said("restart", "waiting", "OpenClaw is restarting.")]);
    expect(repairOffered(restarting)).toBe(true);
    const offered = render(createElement(HelpSheet, { onClose: () => {} }), helpFor(DOWN));
    expect(offered).toContain("Reconnect and check again");
    const fine = render(createElement(HelpSheet, { onClose: () => {} }), helpFor(UP));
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
    expect(says({ ...helpFor(DOWN), status: "repairing" })).toBe("Reconnecting to your gateway…");
    expect(says({ ...helpFor(UP), repair: "restored" })).toBe("Your gateway answers again.");
    expect(says({ ...helpFor(DOWN), repair: "not-restored" })).toBe(
      "Clawtrate couldn&#x27;t reach your gateway again.",
    );
    expect(says({ ...helpFor(UP), repair: "other-gateway" })).toContain(
      "A different gateway answered",
    );
  });

  it("#1738: a gateway that answers without saying which isn't said to answer again, and a connection disconnected in Settings is pointed to Reconnect there", () => {
    const says = (help: HelpState) =>
      /data-testid="help-status">(.*?)<\/p>/.exec(
        render(createElement(HelpSheet, { onClose: () => {} }), help),
      )?.[1];
    const unconfirmed = says({ ...helpFor(UP), repair: "unconfirmed" });
    expect(unconfirmed).toBe(
      "A gateway answers, but Clawtrate couldn&#x27;t tell whether it&#x27;s the one you asked about.",
    );
    expect(unconfirmed).not.toContain("answers again");
    expect(says({ ...helpFor(DOWN), repair: "disconnected" })).toBe(
      "You disconnected from this gateway, so Help didn&#x27;t reconnect. Choose Reconnect in Settings to connect again.",
    );
  });
});

describe("F-654: Get help on a bot's failure", () => {
  /** The panel about Otto, its account's sign-in refused on the last attempt. */
  const aboutOtto = (): HelpState => ({
    ...helpFor(UP),
    subject: { botId: "otto", run: { key: "agent:otto:main", runId: "run-1" } },
    checks: [
      ...UP,
      said("account", "unknown", "Clawtrate couldn't read this bot's accounts.", {
        fix: "read-again",
      }),
      said("sign-in", "problem", "This account needs you to sign in again.", { fix: "connect" }),
      said("model", "unknown", "Clawtrate couldn't read this bot's accounts.", {
        fix: "read-again",
      }),
      said("attempt", "problem", "The provider refused the last attempt's sign-in.", {
        words: "Couldn't sign in to the AI service.",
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
});

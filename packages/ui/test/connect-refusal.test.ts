// Connect screen refusal words (#1738): a gateway's refusal shows a fixed Clawtrate sentence
// for known refusal codes and a generic sentence for any other code, while the gateway's own
// words, scrubbed of credentials and secrets, sit behind the "i" info tip.
import {
  CONNECT_REFUSAL_WORDS,
  GENERIC_CONNECT_REFUSAL,
  initialState,
  LOCAL_ROUTE_ONLY,
  NAMED_CONNECT_CODES,
  PAIRING_ENDED,
  type ClawtrateBridge,
  type ConnectionError,
  type ConnectionState,
  type HostInfo,
} from "@clawtrate/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { BridgeProvider } from "../src/bridge.tsx";
import { ConnectForm, ConnectScreen } from "../src/ConnectScreen.tsx";

const URL = "wss://gateway.example.invalid";
const info: HostInfo = { kind: "desktop", version: "test", devGateway: null };

// Made-up markers built at run time so the repo's leak check never sees a literal.
const HELD = ["typed", "gateway", "token", "4417"].join("-");
const MARKERS = [
  ["sk", "live", "9b1e4c2d7f3a6b8c"].join("-"),
  ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiJwaXAifQ", "bWFya2VyLXRocmVl"].join("."),
  ["hunter", "two", "marker"].join("-"),
  ["quoted", "marker", "with", "spaces"].join(" "),
  ["", "Users", "markerperson"].join("/"),
  [["pip", "markerpass"].join(":"), "gw.example"].join("@"),
];
const [KEY, JWT, ASSIGNED, QUOTED, HOME, SIGNED_IN] = MARKERS as [
  string,
  string,
  string,
  string,
  string,
  string,
];
const FORGED = `refused: ${KEY}; Authorization: Bearer ${JWT}; token=${ASSIGNED}; password: "${QUOTED}"; see ${HOME}/notes and wss://${SIGNED_IN}/x; held ${HELD}`;
const FORGED_HINT = `Try again. ${FORGED}`;

function renderScreen(error: ConnectionError, status: ConnectionState["status"] = "error"): string {
  const connection: ConnectionState = {
    ...initialState.connection,
    status,
    gatewayUrl: URL,
    error,
  };
  const bridge = {
    info,
    getState: () => ({ ...initialState, connection }),
    subscribe: () => () => {},
    send: async () => {},
    invoke: async () => undefined,
  } as unknown as ClawtrateBridge;
  return renderToStaticMarkup(
    createElement(BridgeProvider, {
      bridge,
      children: createElement(ConnectScreen, {
        info,
        connection,
        discovery: initialState.discovery,
      }),
    }),
  );
}

/** Visible alert text (the `.form-error` block, outside the hidden `.info-tip-card`). */
function alertHtml(html: string): string {
  const match = /<div class="form-error" role="alert">(.*?)<\/div>/.exec(html);
  expect(match, "expected a .form-error alert").not.toBeNull();
  return match![1]!;
}

/** Hidden info card contents for `id`. */
function cardHtml(html: string, id: string): string | null {
  return (
    new RegExp(`<div class="info-tip-card" id="${id}" role="note" hidden="">(.*?)</div>`).exec(
      html,
    )?.[1] ?? null
  );
}

describe("F-009: Connect shows fixed refusal sentences and puts scrubbed gateway words behind the info tip", () => {
  it("known refusal codes show their fixed Clawtrate sentence, with none of the planted markers in Connect's visible text, and scrubbed gateway words behind the info tip", () => {
    const html = renderScreen({
      code: "AUTH_TOKEN_MISMATCH",
      message: FORGED,
      hint: FORGED_HINT,
    });
    const visible = alertHtml(html);
    expect(visible).toContain(CONNECT_REFUSAL_WORDS.AUTH_TOKEN_MISMATCH);
    expect(visible).not.toContain("refused:");
    expect(visible).not.toContain("Authorization:");
    for (const marker of MARKERS) expect(visible, marker).not.toContain(marker);
    expect(visible).toContain('data-testid="connect-error-words-i"');
    expect(visible).toContain('aria-controls="connect-error-words"');

    const card = cardHtml(html, "connect-error-words");
    expect(card).not.toBeNull();
    for (const marker of MARKERS) expect(card, marker).not.toContain(marker);
    expect(card).toContain("What the gateway said: “refused: [removed];");
    expect(card).toContain("The gateway&#x27;s hint: “Try again. refused: [removed];");
  });

  it("also scrubs a token typed in the Connect form from the info tip", () => {
    const connection: ConnectionState = {
      ...initialState.connection,
      status: "error",
      gatewayUrl: URL,
      error: { code: "AUTH_TOKEN_MISMATCH", message: FORGED, hint: null },
    };
    const bridge = {
      info,
      getState: () => ({ ...initialState, connection }),
      subscribe: () => () => {},
      send: async () => {},
      invoke: async () => undefined,
    } as unknown as ClawtrateBridge;
    const html = renderToStaticMarkup(
      createElement(BridgeProvider, {
        bridge,
        children: createElement(ConnectForm, {
          connection,
          info,
          draft: { address: URL, token: HELD, sent: true },
          setDraft: () => {},
        }),
      }),
    );
    const visible = alertHtml(html);
    const card = cardHtml(html, "connect-error-words");
    for (const marker of MARKERS) expect(html, marker).not.toContain(marker);
    for (const marker of [...MARKERS, HELD]) {
      expect(visible, marker).not.toContain(marker);
      expect(card, marker).not.toContain(marker);
    }
    expect(visible).toContain(CONNECT_REFUSAL_WORDS.AUTH_TOKEN_MISMATCH);
    expect(card).toContain("held [removed]");
  });

  it("unknown refusal codes and a stopped reconnect show fixed sentences, with scrubbed gateway words behind the info tip", () => {
    // Core publishes any code the pinned protocol doesn't name as its own CONNECT_REFUSED.
    for (const [code, line] of [
      ["CONNECT_REFUSED", GENERIC_CONNECT_REFUSAL],
      ["STOPPED", "The connection stopped."],
    ] as const) {
      const html = renderScreen({ code, message: FORGED, hint: null });
      const visible = alertHtml(html);
      expect(visible, code).toContain(line);
      expect(visible, code).not.toContain("refused:");
      for (const marker of MARKERS) expect(html, `${code}: ${marker}`).not.toContain(marker);
      const card = cardHtml(html, "connect-error-words");
      expect(card, code).toContain("What the gateway said: “refused: [removed];");
    }
  });

  it("shows fixed sentences and the info tip on the connecting setup panel too", () => {
    const html = renderScreen(
      { code: "AUTH_DEVICE_TOKEN_MISMATCH", message: FORGED, hint: null },
      "connecting",
    );
    const visible = alertHtml(html);
    expect(visible).toContain(
      "The gateway refused this device&#x27;s saved pairing. Enter the gateway token to pair again.",
    );
    expect(visible).not.toContain("refused:");
    expect(visible).toContain('data-testid="setup-error-words-i"');
    const card = cardHtml(html, "setup-error-words");
    expect(card).toContain("What the gateway said: “refused: [removed];");
    for (const marker of MARKERS) expect(html, marker).not.toContain(marker);
  });

  it("omits the info tip when the refusal carried no words beyond the generic fallback", () => {
    const html = renderScreen({
      code: "AUTH_TOKEN_MISMATCH",
      message: GENERIC_CONNECT_REFUSAL,
      hint: null,
    });
    expect(alertHtml(html)).toContain(CONNECT_REFUSAL_WORDS.AUTH_TOKEN_MISMATCH);
    expect(html).not.toContain("connect-error-words-i");
    expect(cardHtml(html, "connect-error-words")).toBeNull();
  });

  it("keeps Clawtrate's own client error messages directly without an info tip", () => {
    const unreachable = renderScreen({
      code: "UNREACHABLE",
      message: "Nothing answered at 192.0.2.10:18789.",
      hint: "Check that the gateway is running and that the address is right.",
    });
    expect(alertHtml(unreachable)).toContain(
      "Nothing answered at 192.0.2.10:18789. Check that the gateway is running and that the address is right.",
    );
    expect(unreachable).not.toContain("connect-error-words-i");

    const ended = renderScreen({ ...PAIRING_ENDED, hint: null });
    expect(alertHtml(ended)).toContain(PAIRING_ENDED.message);
    expect(ended).not.toContain("connect-error-words-i");

    const localOnly = renderScreen({
      code: LOCAL_ROUTE_ONLY,
      message: "This device is paired for This computer.",
      hint: "Choose This computer to connect to it.",
    });
    expect(alertHtml(localOnly)).toContain(
      "This device is paired for This computer. Choose This computer to connect to it.",
    );
    expect(localOnly).not.toContain("connect-error-words-i");

    // A code of Clawtrate's own is never taken for the gateway's, whether or not a list names it.
    const own = renderScreen({
      code: "SETUP_NEXT_STEP",
      message: "The client wrote these words.",
      hint: null,
    });
    expect(alertHtml(own)).toContain("The client wrote these words.");
    expect(own).not.toContain("connect-error-words-i");
  });

  it("covers every named protocol refusal code with a fixed sentence that does not repeat the title", () => {
    for (const code of NAMED_CONNECT_CODES) {
      expect(CONNECT_REFUSAL_WORDS[code], code).toBeTruthy();
      expect(CONNECT_REFUSAL_WORDS[code], code).not.toMatch(/could not connect/i);
    }
    const rejected = renderScreen({
      code: "PAIRING_REJECTED",
      message: "rejected by owner",
      hint: null,
    });
    expect(alertHtml(rejected)).toContain("The gateway rejected this device&#x27;s pairing.");
    expect(alertHtml(rejected)).not.toContain("rejected by owner");
    expect(cardHtml(rejected, "connect-error-words")).toContain(
      "What the gateway said: “rejected by owner”",
    );
  });
});

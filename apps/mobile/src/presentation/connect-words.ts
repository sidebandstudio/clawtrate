// The copy and setup steps for the iOS connection and pairing screens.

import type { SetupCodeProblem } from "../setup-code.ts";
import { gatewayAddress, GATEWAY_SWITCH_WAITING, type ConnectionState } from "@clawtrate/core";
import { GATEWAY_LIMIT } from "../host/gateways.ts";
import { gatewayLabel, gatewayTitle } from "../../../../packages/ui/src/format.ts";

export const PRODUCT_NAME = "Clawtrate";
export const SLOGAN = "Your OpenClaw agents, orchestrated.";

export const CONNECT_WORDS = {
  /** The address form's submit, as on the desktop. */
  connect: "Connect a gateway",
  connecting: "Connecting…",
  connectTitle: "Connect to your gateway",
  address: "Gateway address",
  token: "Token, for the first pairing only",
  tokenLabel: "Gateway token, needed for the first pairing only",
  devGateway: "Use the development gateway",
  hint: `${PRODUCT_NAME} works with an OpenClaw gateway you already run. At a secure address (wss://) it asks once to read and send; at any other address it asks to read, and you can ask to send later. The token is used for the first pairing.`,
  missingAddress: {
    title: "Enter the gateway's address",
    message: "It looks like ws://host:port or wss://host.",
  },
  tryAgain: "Try again",
  useAnother: "Use another gateway",
  forgetting: "Forgetting gateway…",
  forgetFailed: "Could not forget this gateway",
  forgetAgain: (label: string) => `Tap ${label} to try again.`,
  approveTitle: "Approve this device",
  copyApprove: "Copy approve command",
  copied: "Copied.",
  scopesLabel: "This device asks to",
  checkNow: "Check now",
  checking: "Checking…",
  checkFailed: "Could not check for approval",
  checkAgain: "Tap Check now to try again.",
  setupLabel: "Setting up",
  waitingStep: "Waiting for approval",
  waiting: "Waiting for approval, checking again",
  notApproved: "Not approved yet",
  notYet: "Not approved yet, checking again",
  protocolTitle: "This gateway speaks another protocol",
  retry: "Retry",
  retrying: "Retrying…",
  chooseAnother: "Choose another gateway",
  preparingIdentity: "Preparing device identity…",
  details: "Details",
  /** The welcome screen's choice for a gateway kept from before: never taken without asking. */
  reconnectTo: (gateway: string) => `Reconnect to ${gateway}`,
} as const;

export const SETUP_CODE_WORDS = {
  title: "Connect to your OpenClaw",
  scan: "Scan a setup code",
  paste: "Paste a setup code",
  hint: "Get a setup code from the gateway's owner, made on the gateway's computer.",
  advanced: "Advanced",
  field: "Setup code",
  review: "Review code",
  aim: "Point the camera at the setup code.",
  unreadable: "Could not read a Clawtrate setup code. Try again or paste it.",
  severalCodes: "More than one QR code is visible. Show one setup code at a time.",
  savedGateway: "Go to saved gateways",
  noCamera: "This device has no camera. Paste a setup code instead.",
  cameraOff: "The camera is off for Clawtrate. Paste a setup code instead.",
  cameraFailed: "Could not open the camera. Paste a setup code instead.",
  connect: "Connect",
  address: (address: string) => `This code leads to ${address}, over an encrypted connection.`,
  connectTo: (host: string) => `Connect to ${host}?`,
  expires: (time: string) => `Expires at ${time}.`,
  approval: "Ask the gateway's owner to approve this iPhone. Its device code is:",
  problems: {
    invalid: "That isn't a setup code Clawtrate can use.",
    "unsafe-address":
      "That address can't be used safely. Clawtrate needs an encrypted address that isn't this phone's own.",
    cleartext:
      "That code leads to an unencrypted address. Ask for a code with an encrypted address.",
    expired: "This code has expired. Make a new one on the gateway's computer.",
    "full-access":
      "This code gives full access, which Clawtrate doesn't take. Ask for a limited code.",
    "code-refused": "This code couldn't be used. Make a new one on the gateway's computer.",
    "pairing-appeared": "This iPhone already has a pairing for this gateway. The pairing was kept.",
    "pairing-ended": "The pairing request is no longer pending.",
    unreachable: "Could not reach this gateway from your iPhone.",
    "too-old": "Update the gateway to use a setup code.",
    "switch-waiting": GATEWAY_SWITCH_WAITING,
    "gateway-limit": GATEWAY_LIMIT,
    unavailable: "Setup codes aren't available in this version. Use Advanced to connect.",
    // Also a setup that threw before the gateway answered: say only what it confirmed.
    failed: "Couldn't complete the setup connection.",
  } satisfies Record<SetupCodeProblem, string>,
} as const;

/**
 * A connection that is not encrypted: a `ws:` address whose host is not this
 * device. Clawtrate does not refuse it (a gateway on the person's own tailnet
 * is the usual case), but says so before connecting and beside the address.
 */
export const CLEARTEXT_WORDS = {
  title: "This connection is not encrypted",
  body: "Clawtrate does not encrypt a ws:// connection, so the gateway's token and your conversations can be read on the way. Use it only on a network you trust, such as your own tailnet.",
} as const;

/** Whether a gateway address is unencrypted and leaves this device. */
export function isCleartext(url: string | null | undefined): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return false;
  }
  if (parsed.protocol !== "ws:") return false;
  const host = parsed.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return !(host === "localhost" || host === "::1" || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host));
}

/**
 * The scopes the pending-approval screen lists: those this client asked for and
 * signed (`connection.requestedScopes`), never the gateway's echo of them. When
 * the echo differs, `echoed` holds it, so the screen can say so and show both.
 */
export function pairingScopes(connection: ConnectionState): {
  asked: string[];
  echoed: string[] | null;
} {
  const asked = connection.requestedScopes;
  const echo = connection.pairing?.requestedScopes ?? [];
  const same = echo.length === asked.length && echo.every((scope) => asked.includes(scope));
  return { asked, echoed: same ? null : echo };
}

/** What the screen says when the gateway's echo of the request differs from what was signed. */
export function scopesDifferWords(echoed: string[]): string {
  return `The gateway reports this request as asking for ${
    echoed.length > 0 ? echoed.map(scopeWords).join(", ") : "nothing"
  }. This device asked only for what is listed above.`;
}

/** A connection failure's title. */
export function failureTitle(code: string | null | undefined): string {
  switch (code) {
    case "PAIRING_ENDED":
      return "The pairing request is no longer pending";
    default:
      return "Could not connect";
  }
}

/** What a requested scope lets this device do, in plain words: the desktop's for the interactive tier. */
const SCOPE_WORDS: Record<string, string> = {
  "operator.read": "Read bots, tasks and conversations",
  "operator.write": "Send messages and stop runs",
  "operator.approvals": "Decide what a bot asks to run",
  "operator.questions": "Answer a bot's questions",
};

/** A requested scope in plain words; an unknown scope shows its id. */
export function scopeWords(scope: string): string {
  return SCOPE_WORDS[scope] ?? scope;
}

export function pairingGateway(connection: Pick<ConnectionState, "gatewayUrl" | "gatewayName">) {
  const { gatewayUrl, gatewayName } = connection;
  if (!gatewayName || !gatewayUrl) return gatewayLabel(gatewayUrl);
  return `${gatewayName} (${gatewayAddress(gatewayUrl) ?? gatewayLabel(gatewayUrl)})`;
}

/** The pairing screen's sentence under its title. */
export function pairingLede(
  gatewayUrl: string | null,
  automatic = true,
  gatewayName: string | null = null,
): string {
  const gateway = pairingGateway({ gatewayUrl, gatewayName });
  const retry = automatic ? ` and ${PRODUCT_NAME} will retry the connection` : "";
  return `${gateway} requires approval for this device. Approve it on the gateway's machine${retry}.`;
}

/** The seconds until the host's next retry, after the waiting words: " in 4s", or " now". */
export function countdownWords(until: number | null, now: number): string {
  // No retry waiting means an attempt is under way.
  if (until === null) return " now";
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return seconds > 0 ? ` in ${seconds}s` : " now";
}

/** The protocol notice's sentence: both versions, and what to do. */
export function protocolLede(
  connection: ConnectionState,
  protocol: { gateway: number | null; client: number } | undefined,
): string {
  const gateway = gatewayTitle(connection);
  return `${
    protocol?.gateway === null || protocol?.gateway === undefined
      ? `${gateway} does not speak protocol ${protocol?.client ?? ""}, the one this version of ${PRODUCT_NAME} speaks.`
      : `${gateway} speaks protocol ${protocol.gateway}. This version of ${PRODUCT_NAME} speaks protocol ${protocol.client}.`
  } Update the one that is older, then retry.`;
}

export type SetupStepState = "done" | "current" | "pending";

export type SetupStep = {
  state: SetupStepState;
  /** Null for the waiting step, whose words the screen writes with its countdown. */
  label: string | null;
  /** The pairing step while it waits for approval. */
  waiting?: boolean;
};

/**
 * Setting up a gateway, one step at a time: connecting, pairing this device,
 * loading its bots (F-003). The app opens as soon as the bots have loaded. Once
 * the screen shows a failure nothing is under way, so the step that was goes
 * back to its name.
 */
export function setupSteps(
  connection: ConnectionState,
  loadingBots: boolean,
  failed = false,
): SetupStep[] {
  const gateway = pairingGateway(connection);
  const pairing = connection.status === "pairing";
  const reached = pairing || loadingBots;
  return [
    reached
      ? { state: "done", label: `Connected to ${gateway}` }
      : failed
        ? { state: "pending", label: `Connect to ${gateway}` }
        : { state: "current", label: `Connecting to ${gateway}` },
    loadingBots || (connection.paired && !pairing)
      ? { state: "done", label: "This device is paired" }
      : pairing && !failed
        ? { state: "current", label: null, waiting: true }
        : { state: "pending", label: "Pair this device" },
    loadingBots && !failed
      ? { state: "current", label: "Loading bots" }
      : { state: "pending", label: "Load bots" },
  ];
}

/**
 * The waiting step's words, with the next retry's countdown. Under the title "Waiting for
 * approval" (a setup code's) it says what the gateway answered instead, so it doesn't repeat it.
 */
export function waitingWords(
  check: "idle" | "checking" | "checked" | "failed",
  countdown: string,
  titled: boolean,
): string {
  if (check === "checking" || check === "failed")
    return titled ? CONNECT_WORDS.notApproved : CONNECT_WORDS.waitingStep;
  return `${titled || check === "checked" ? CONNECT_WORDS.notYet : CONNECT_WORDS.waiting}${countdown}`;
}

/**
 * The connection screens' foot, for support: the host and its version ("iPhone 0.1.0"), on the
 * protocol notice after the gateway and its version. The ids are one level down, in `details`:
 * on the pairing screen the request and this device, else this device.
 */
export function footWords(
  screen: "connect" | "pairing" | "protocol",
  connection: ConnectionState,
  host: string,
): { line: string; details: string | null } {
  switch (screen) {
    case "pairing": {
      const pairing = connection.pairing!;
      const device = (connection.deviceId ?? pairing.deviceId).slice(0, 8);
      // A setup code's pairing keeps no request id (core's PAIRING_REQUIRED handling).
      return {
        line: host,
        details: pairing.requestId
          ? `Request ${pairing.requestId.slice(0, 8)} · this device ${device}`
          : `This device ${device}`,
      };
    }
    case "protocol":
      return {
        line: `${gatewayLabel(connection.gatewayUrl)}${connection.serverVersion ? ` · OpenClaw ${connection.serverVersion}` : ""} · ${host}`,
        details: null,
      };
    case "connect":
      return {
        line: host,
        details: connection.deviceId
          ? `This device ${connection.deviceId.slice(0, 8)}`
          : CONNECT_WORDS.preparingIdentity,
      };
  }
}

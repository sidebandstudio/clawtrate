// The copy and setup steps for the iOS connection and pairing screens.

import type { SetupCodeProblem } from "../setup-code.ts";
import { gatewayAddress, GATEWAY_SWITCH_WAITING, type ConnectionState } from "@clawtrate/core";
import { GATEWAY_LIMIT } from "../host/gateways.ts";
import { gatewayLabel, gatewayTitle } from "../../../../packages/ui/src/format.ts";

export const PRODUCT_NAME = "Clawtrate";
export const SLOGAN = "Your agents, orchestrated.";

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
  notYet: "Not approved yet, checking again",
  protocolTitle: "This gateway speaks another protocol",
  retry: "Retry",
  retrying: "Retrying…",
  chooseAnother: "Choose another gateway",
  preparingIdentity: "Preparing device identity…",
  /** The welcome screen's choice for a gateway kept from before: never taken without asking. */
  reconnectTo: (gateway: string) => `Reconnect to ${gateway}`,
} as const;

export const SETUP_CODE_WORDS = {
  title: "Connect to your computer",
  scan: "Scan a setup code",
  paste: "Paste a setup code",
  hint: "Make a code in Clawtrate on your computer: Settings, Machines, Connect a phone.",
  /** Add a gateway's hint: that screen is the gateway's alone. */
  gatewayHint: "Get a setup code from the gateway's owner, made on the gateway's computer.",
  sampleNote: "Made-up bots to look around with. Nothing to connect.",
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
  /** The review's line for an address that is this device's own. */
  addressHere: (address: string) => `This code leads to ${address}, on this device.`,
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
    unfinished:
      "This gateway was reached but didn't finish checking the code. Make a new one on the gateway's computer.",
    "too-old": "Update the gateway to use a setup code.",
    "join-dropped":
      "The connection dropped while joining, and a code works only once. Make a new one in Clawtrate on your computer.",
    "switch-waiting": GATEWAY_SWITCH_WAITING,
    "gateway-limit": GATEWAY_LIMIT,
    unavailable: "Setup codes aren't available in this version. Use Advanced to connect.",
    // Also a setup that threw before the gateway answered: say only what it confirmed.
    failed: "Couldn't complete the setup connection.",
  } satisfies Record<SetupCodeProblem, string>,
} as const;

/**
 * An address as drawn where it may wrap: after a dot or the colon, never inside a part (a word
 * joiner holds a hyphen to what follows it), so it is never cut. Only for what is drawn: what is
 * read aloud and the address used stay as they are.
 */
export const breakableAddress = (address: string): string =>
  address.replace(/[.:]/g, "$&\u200B").replace(/-/g, "-\u2060");

/** An engine's code where its words differ from a gateway's (`engine-join.ts`). */
export const ENGINE_CODE_WORDS = {
  expired: "This code has expired. Make a new one in Clawtrate on your computer.",
  "code-refused":
    "This code couldn't be used. It may have been used already. Make a new one in Clawtrate on your computer.",
  unreachable: (host: string) => `Could not reach ${host} from your iPhone.`,
  unfinished: (host: string) =>
    `${host} was reached but didn't finish checking the code. Make a new one on the gateway's computer.`,
  /** The session the engine ended, where the connection's state shows. */
  ended: (computer: string) => `This iPhone is no longer connected to ${computer}.`,
  endedWhy:
    "It was removed there, or went unused for 30 days. To use it again, scan a new setup code.",
  forget: "Forget this computer",
  forgetTitle: (computer: string) => `Forget ${computer}?`,
  forgetMessage: "This iPhone will need a new setup code to connect again.",
  forgetChoice: "Forget",
  forgetting: "Forgetting…",
  forgetFailed: "Could not forget this computer",
  forgetAgain: (computer: string, label: string) =>
    `${computer} is still saved on this iPhone. Tap ${label} to try again.`,
} as const;

/** On the engine, the connection screens' words, naming the machine (`phoneMachine`). */
export const ENGINE_CONNECT_WORDS = {
  connecting: (name: string) => `Connecting to ${name}…`,
  useAnother: "Use another machine",
  anotherTitle: "Connect to another machine",
  cantReach: (name: string) => `Can't reach ${name}`,
  cantReachLine: "Clawtrate keeps trying. Your bots keep running there.",
  check: (name: string, tailscale: boolean) =>
    tailscale
      ? `Check that ${name} is on and connected to Tailscale.`
      : `Check that your phone is on the same Wi-Fi as ${name}.`,
  tryNow: "Try now",
  versions: (name: string) => `This iPhone and ${name} are on different versions`,
  versionsLine: "Update Clawtrate on both, then press Try again.",
  version: (version: string, name: string) => `Clawtrate ${version} on ${name}`,
} as const;

/** What a setup code's problem says: an engine's in its own words where they differ. */
export function codeProblemWords(problem: SetupCodeProblem, engineHost?: string): string {
  if (engineHost !== undefined) {
    if (problem === "unreachable" || problem === "unfinished")
      return ENGINE_CODE_WORDS[problem](engineHost);
    if (problem === "expired" || problem === "code-refused") return ENGINE_CODE_WORDS[problem];
  }
  return SETUP_CODE_WORDS.problems[problem];
}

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
 * the attempt has stopped (`failed`) nothing is under way, so the step that was
 * goes back to its name. An attempt nobody answered is still under way while the
 * connection dials again by itself, and its step says when.
 */
export function setupSteps(
  connection: ConnectionState,
  loadingBots: boolean,
  now: number,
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
        : {
            state: "current",
            label:
              connection.error === null
                ? `Connecting to ${gateway}`
                : `Connecting to ${gateway}, trying again${countdownWords(connection.retryAt, now)}`,
          },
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
 * The connection screens' foot line, for support: on the pairing screen the
 * request and this device, on the protocol notice the gateway and its version,
 * else this device; then the host and its version ("Desktop 0.1.0").
 */
export function footWords(
  screen: "connect" | "pairing" | "protocol",
  connection: ConnectionState,
  host: string,
  /** On the engine, the machine's name, which its version is said with. */
  machine?: string,
): string {
  switch (screen) {
    case "pairing": {
      const pairing = connection.pairing!;
      return `Request ${pairing.requestId.slice(0, 8)} · this device ${(connection.deviceId ?? pairing.deviceId).slice(0, 8)} · ${host}`;
    }
    case "protocol": {
      const version = connection.serverVersion;
      const said =
        version &&
        (machine ? ENGINE_CONNECT_WORDS.version(version, machine) : `OpenClaw ${version}`);
      return `${gatewayLabel(connection.gatewayUrl)}${said ? ` · ${said}` : ""} · ${host}`;
    }
    case "connect":
      return `${connection.deviceId ? `This device ${connection.deviceId.slice(0, 8)}` : CONNECT_WORDS.preparingIdentity} · ${host}`;
  }
}

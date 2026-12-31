// The copy for the iOS connection screens.

import type { SetupCodeProblem } from "../engine-join.ts";
import type { ConnectionState } from "@clawtrate/core";
import { gatewayLabel } from "../../../../packages/ui/src/format.ts";
import { MACHINES_WORDS } from "../../../../packages/ui/src/setup/machine-words.ts";
import type { Unsent } from "../drafts.ts";

export const PRODUCT_NAME = "Clawtrate";
export const SLOGAN = "Your agents, orchestrated.";
export const PRIVACY_POLICY = {
  label: "Privacy policy",
  url: "https://clawtrate.dev/privacy/#iphone",
} as const;

export const CONNECT_WORDS = {
  connecting: "Connecting…",
  tryAgain: "Try again",
  retrying: "Retrying…",
} as const;

/** Under each end of a wait for a yes: the code was given, so it is used up. */
const CODE_USED = "That code is used up. Make a new one on your computer.";

export const SETUP_CODE_WORDS = {
  title: "Connect to your computer",
  scan: "Scan a setup code",
  paste: "Paste a setup code",
  hint: "Make a code in Clawtrate on your computer: Settings › Computers › Connect a phone or computer.",
  /** For someone with only the phone: the site's name is the link to the Mac download. */
  getMac: "Get Clawtrate for your Mac at ",
  macSite: "clawtrate.dev",
  macDownload: "https://clawtrate.dev/download/mac/",
  sampleNote: "Made-up bots to look around with. Nothing to connect.",
  field: "Setup code",
  review: "Review code",
  aim: "Point the camera at the setup code.",
  unreadable: "Could not read a Clawtrate setup code. Try again or paste it.",
  severalCodes: "More than one QR code is visible. Show one setup code at a time.",
  noCamera: "This device has no camera. Paste a setup code instead.",
  cameraOff: "Camera access is off for Clawtrate. Paste a setup code instead.",
  cameraFailed: "Could not open the camera. Paste a setup code instead.",
  destination: "Your messages and files go to this computer.",
  sharing:
    "Allow its bots to share them and task results with their AI provider, such as OpenAI or Anthropic?",
  connect: "Allow and connect",
  address: (address: string) => `This code leads to ${address}, over an encrypted connection.`,
  /** The review's line for an address that is this device's own. */
  addressHere: (address: string) => `This code leads to ${address}, on this device.`,
  connectTo: "Connect to your computer?",
  problems: {
    invalid: "That isn't a setup code Clawtrate can use.",
    newer: "This code needs a newer Clawtrate. Update Clawtrate, then try again.",
    "unsafe-address":
      "That address can't be used safely. Clawtrate needs an encrypted address that isn't this phone's own.",
    expired: "This code has expired. Make a new one in Clawtrate on your computer.",
    "code-refused":
      "This code couldn't be used. It may have expired or been used already. Make a new one in Clawtrate on your computer.",
    unreachable: "Could not reach this computer from your iPhone.",
    "join-dropped":
      "The connection dropped while joining, and a code works only once. Make a new one in Clawtrate on your computer.",
    "join-declined": `The request to connect was turned down.\n${CODE_USED}`,
    "join-expired": `No one answered in time.\n${CODE_USED}`,
    "join-closed": `The connection closed before anyone answered.\n${CODE_USED}`,
    "join-cancelled": CODE_USED,
    unavailable: "Setup codes aren't available in this version.",
    // Also a join that threw before the engine answered: say only what it confirmed.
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

/** An engine's code and session in words that name its machine (`engine-join.ts`). */
export const ENGINE_CODE_WORDS = {
  expired: "This code has expired. Make a new one in Clawtrate on your computer.",
  "code-refused":
    "This code couldn't be used. It may have expired or been used already. Make a new one in Clawtrate on your computer.",
  unreachable: (host: string) => `Could not reach ${host} from your iPhone.`,
  /** The session the engine ended, where the connection's state shows. */
  ended: (computer: string) => `This iPhone is no longer connected to ${computer}.`,
  endedWhy:
    "It was removed there, or went unused for 30 days. To use it again, scan a new setup code.",
  forget: "Forget this computer",
  forgetTitle: (computer: string) => `Forget ${computer}?`,
  forgetMessage: "This iPhone will need a new setup code to connect again.",
  /** After either message, while something typed for its bots goes too; null for what can't be read. */
  forgetTyped: (drafts: Unsent | null, entries: number | null) => {
    const { chats, unsaved } = drafts ?? { chats: 0, unsaved: false };
    const unread = [
      ...(drafts === null ? ["unsent words"] : []),
      ...(entries === null ? ["app entries waiting to be saved"] : []),
    ];
    return (
      (chats || entries || unsaved
        ? ` ${MACHINES_WORDS.removeTyped({ chats, entries: entries ?? 0, unsaved }, "this iPhone")}`
        : "") + (unread.length ? ` You may lose ${unread.join(" and ")}.` : "")
    );
  },
  forgetChoice: "Forget",
  forgetting: "Forgetting…",
  forgetFailed: "Could not forget this computer",
  forgetAgain: (computer: string, label: string) =>
    `${computer} is still saved on this iPhone. Tap ${label} to try again.`,
} as const;

/** On the engine, the connection screens' words, naming the machine (`phoneMachine`). */
export const ENGINE_CONNECT_WORDS = {
  connecting: (name: string) => `Connecting to ${name}…`,
  useAnother: "Use another computer",
  anotherTitle: "Connect to another computer",
  cantReach: (name: string) => `Can't reach ${name}`,
  cantReachLine: "Clawtrate keeps trying.",
  check: (name: string, tailscale: boolean) =>
    tailscale
      ? `Check that ${name} is on and connected to your private network (Tailscale).`
      : `Check that your phone is on the same Wi-Fi as ${name}.`,
  tryNow: "Try now",
  versions: (name: string) => `This iPhone and ${name} are on different versions`,
  versionsLine: "Update Clawtrate on both, then press Try again.",
  version: (version: string, name: string) => `Clawtrate ${version} on ${name}`,
} as const;

/**
 * A code given on the engine's own computer waits for a yes from a device already connected
 * (`JoinWait`); the devices that wait are asked about there (`join-requests.ts`).
 */
export const JOIN_WORDS = {
  waiting: "Waiting for your yes on another device.",
  noOther: "No other device? Run this in Terminal on your bots' computer:",
  copy: "Copy command",
  copied: "Copied command",
  cancel: "Cancel",
  title: "Let a new device in?",
  asked: (name: string, computer: string, time: string) =>
    `It calls itself “${name}”. It asked on ${computer} at ${time}. If that wasn't you, say no.`,
  letIn: "Let it in",
  no: "No",
  elsewhere: "To let it in, answer on another device.",
  failed: "Couldn't send your answer. Try again.",
} as const;

/**
 * A command as drawn, where it may wrap only between its words (design rule 25): never after a
 * hyphen or a slash, which a word joiner holds to what follows. Copy and VoiceOver take it as sent.
 */
export const shownCommand = (command: string): string => command.replace(/[-/]/g, "$&\u2060");

/** What a setup code's problem says, naming the engine's host where the code gave one. */
export function codeProblemWords(problem: SetupCodeProblem, engineHost?: string): string {
  if (engineHost !== undefined) {
    if (problem === "unreachable") return ENGINE_CODE_WORDS[problem](engineHost);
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

/**
 * The versions notice's foot line, for support: the machine's address and its version, then the
 * host and its version ("iPhone 0.2.0").
 */
export function footWords(connection: ConnectionState, host: string, machine: string): string {
  const version = connection.serverVersion;
  const said = version && ENGINE_CONNECT_WORDS.version(version, machine);
  return `${gatewayLabel(connection.gatewayUrl)}${said ? ` · ${said}` : ""} · ${host}`;
}

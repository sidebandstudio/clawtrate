// What the driver recognises in the app's window, as pure functions of an Accessibility read.
// A picture is published only when the window is a screen named here, the same before and
// after the capture, with no forbidden or private-looking text on it.
import { forbiddenKind, type Element } from "./verdict.ts";

/** The six grants the walk requires, named here so that the app dropping one fails the check. */
export const REQUIRED_SCOPES = [
  "operator.read",
  "operator.write",
  "operator.approvals",
  "operator.questions",
  "operator.admin",
  "operator.pairing",
] as const;

/** The windows a published picture may show. */
export const PICTURE_SCREENS = [
  "install-confirmation",
  "gateway-settings",
  "make-your-first-bot",
  "connect-an-account",
  "setting-up-openclaw",
  "openclaw-not-found",
  "where-openclaw-runs",
  "conversation",
  "set-up-your-first-bot",
] as const;
export type PictureScreen = (typeof PICTURE_SCREENS)[number];

const has = (elements: readonly Element[], pattern: RegExp, roles?: readonly string[]) =>
  elements.some(({ role, text }) => (!roles || roles.includes(role)) && pattern.test(text));
const BUTTONS = ["AXButton", "AXLink", "AXMenuItem"];

export const composerLabel = (elements: readonly Element[]) =>
  elements.find(({ role, text }) => /^AXText(?:Area|Field)$/.test(role) && /^Message /.test(text))
    ?.text ?? null;

/** The screen the window shows, a sheet or dialog before what is under it, or null. */
export function screenOf(elements: readonly Element[]): PictureScreen | null {
  if (
    elements.some(({ role }) => role === "AXSheet" || role === "AXDialog") &&
    has(elements, /^Set up OpenClaw on this computer\?$/i)
  )
    return "install-confirmation";
  if (has(elements, /^Granted scopes$/, ["AXStaticText"])) return "gateway-settings";
  if (has(elements, /^Make your first bot$/)) return "make-your-first-bot";
  if (has(elements, /^Connect an account$/) && has(elements, /^Close$/, BUTTONS))
    return "connect-an-account";
  if (has(elements, /^Setting up OpenClaw/i)) return "setting-up-openclaw";
  if (has(elements, /^Clawtrate didn't find OpenClaw here$/)) return "openclaw-not-found";
  if (has(elements, /^Where does OpenClaw run\?$/)) return "where-openclaw-runs";
  if (composerLabel(elements) !== null) return "conversation";
  if (has(elements, /^Set up your first bot$/) && has(elements, /^Get started$/, BUTTONS))
    return "set-up-your-first-bot";
  return null;
}

/**
 * How many scripted replies the open conversation shows: those in its Transcript region, or
 * none while it is still the bot's empty first conversation, which the app shows without a
 * Transcript region. Null when the window shows neither.
 */
export function repliesShown(
  transcript: readonly string[],
  window: readonly Element[],
  reply: string,
): number | null {
  if (transcript.includes("AXTranscript\tfound")) {
    return transcript.filter((line) => line.includes(reply)).length;
  }
  return has(window, /^Send a message to start$/, ["AXHeading", "AXStaticText"]) ? 0 : null;
}

const HOME = /\/(?:Users|home)\/|~\//;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const IPV4 = /(?<![0-9.])(\d{1,3})\.\d{1,3}\.\d{1,3}\.\d{1,3}(?![0-9.])/g;

/** Text that looks like a home path, an e-mail, a long key or an address that is not loopback. */
export function privateText(text: string): boolean {
  if (HOME.test(text) || EMAIL.test(text)) return true;
  for (const [word] of text.matchAll(/[A-Za-z0-9_-]{24,}/g)) {
    if (/\d/.test(word) && /[A-Za-z]/.test(word)) return true;
  }
  return [...text.matchAll(IPV4)].some(([, first]) => first !== "127");
}

export const WITHHELD = [
  "capture-failed",
  "not-a-window-crop",
  "read-failed",
  "forbidden-screen",
  "private-text",
  "unrecognised-screen",
  "screen-changed",
] as const;
export type Withheld = (typeof WITHHELD)[number];

/** Whether a capture may be published: reads of the window before and after it, and its kind. */
export function pictureDecision(
  before: readonly Element[] | null,
  after: readonly Element[] | null,
  cropped: boolean,
): { screen: PictureScreen | null; withheld: Withheld | null } {
  const screen = before && screenOf(before);
  const withheld: Withheld | null = !cropped
    ? "not-a-window-crop"
    : !before || !after
      ? "read-failed"
      : [...before, ...after].some((element) => forbiddenKind(element) !== null)
        ? "forbidden-screen"
        : [...before, ...after].some(({ text }) => privateText(text))
          ? "private-text"
          : !screen
            ? "unrecognised-screen"
            : screenOf(after) !== screen
              ? "screen-changed"
              : null;
  return { screen: screen ?? null, withheld };
}

const ROWS = ["Address", "State", "This device", "Granted scopes", "Access", "Gateway"];

/** The Gateway page's rows: each label's following text, up to the next label or control. */
export function gatewayRows(elements: readonly Element[]): Record<string, string> {
  const rows: Record<string, string> = {};
  let label: string | null = null;
  let parts: string[] = [];
  const close = () => {
    const value = parts.join(" ").replace(/\s+/g, " ").trim();
    if (label && value) rows[label] = value;
    label = null;
    parts = [];
  };
  for (const { role, text } of elements) {
    if (role === "AXStaticText" && ROWS.includes(text)) {
      close();
      label = text;
    } else if (label && role === "AXStaticText") {
      parts.push(text);
    } else {
      close();
    }
  }
  close();
  return rows;
}

export function grantedScopes(rows: Record<string, string>): string[] {
  return (rows["Granted scopes"] ?? "").split(/[,\s]+/).filter(Boolean);
}

/** The version in the Gateway row, which may also carry "· protocol N". */
export function gatewayVersionOf(rows: Record<string, string>): string | null {
  return (
    /^OpenClaw (\d{4}\.\d{1,2}\.\d{1,2})(?: · protocol \d+)?$/.exec(rows.Gateway ?? "")?.[1] ?? null
  );
}

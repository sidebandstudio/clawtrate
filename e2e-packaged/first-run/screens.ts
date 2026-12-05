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
  "work-drawer",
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
  // The Work pane as a drawer over the conversation, which is inert behind it.
  if (has(elements, /^Close work panel$/, BUTTONS)) return "work-drawer";
  if (composerLabel(elements) !== null) return "conversation";
  if (has(elements, /^Set up your first bot$/) && has(elements, /^Get started$/, BUTTONS))
    return "set-up-your-first-bot";
  return null;
}

/** The open conversation as its Conversation region reads, child by child. */
export type ConversationView = {
  /** The label of the composer in this region's footer, which names the conversation. */
  composer: string | null;
  /**
   * Its Transcript region's turns in order, or null while it has none. An `answer` is a scripted
   * reply that quotes the sent message, as the scripted model does; a `reply` doesn't quote it.
   */
  turns: ("answer" | "reply" | "message" | "other")[] | null;
  /** No Transcript yet, and the empty state of a bot's first conversation instead. */
  emptyFirst: boolean;
};

type Node = { role: string; subrole: string; classes: string[]; words: string; kids: Node[] };

function nodes(raw: string): Node[] {
  const roots: Node[] = [];
  const open: Node[] = [];
  for (const line of raw.split("\n")) {
    const [depthText = "", role = "", subrole = "", classes = "", ...rest] = line.split("\t");
    if (!/^\d+$/.test(depthText) || !role) continue;
    const depth = Number(depthText);
    const node = {
      role,
      subrole,
      classes: classes.split(" ").filter(Boolean),
      words: rest.join("\t").trim(),
      kids: [],
    };
    open.length = Math.min(open.length, depth);
    if (depth === 0) roots.push(node);
    else if (open.length === depth) open[depth - 1]!.kids.push(node);
    else continue;
    open[depth] = node;
  }
  return roots;
}

const below = (node: Node): Node[] => node.kids.flatMap((kid) => [kid, ...below(kid)]);

/**
 * Reads the `conversation` dump: the composer in the region's footer, and each `turn` of its
 * Transcript region (an AXLandmarkRegion with the class `transcript`): a scripted reply if a text
 * in it holds the reply (an answer if another of its texts also holds the sent message), the
 * sent message if a text in it is exactly that, or other.
 */
export function conversationView(raw: string, reply: string, message: string): ConversationView {
  const region = nodes(raw).find(
    (node) => node.subrole === "AXLandmarkRegion" && node.classes.includes("conversation"),
  );
  const all = region ? below(region) : [];
  const footer = all.find((node) => node.subrole === "AXSectionFooter");
  const composer =
    (footer ? below(footer) : []).find(
      (node) => node.role === "AXTextArea" && /^Message /.test(node.words),
    )?.words ?? null;
  const transcript = all.find(
    (node) => node.subrole === "AXLandmarkRegion" && node.classes.includes("transcript"),
  );
  const texts = (node: Node) =>
    below(node)
      .filter(({ role }) => role === "AXStaticText")
      .map(({ words }) => words);
  const turns = transcript
    ? transcript.kids
        .filter((kid) => kid.classes.includes("turn"))
        .map((turn) => {
          const said = texts(turn);
          if (said.some((text) => text.includes(reply))) {
            return said.some((text) => text.includes(message)) ? "answer" : "reply";
          }
          return said.includes(message) ? "message" : "other";
        })
    : null;
  const emptyFirst =
    !transcript &&
    all.some(({ role, words }) => role === "AXHeading" && words === "Send a message to start");
  return { composer, turns, emptyFirst };
}

/** Scripted replies the conversation shows: none in its empty first state, null if unread. */
export const repliesIn = (view: ConversationView) =>
  view.turns
    ? view.turns.filter((turn) => turn === "answer" || turn === "reply").length
    : view.emptyFirst
      ? 0
      : null;

/**
 * The answer to this send, in the same conversation: the composer is unchanged, there is one
 * reply more than before the send, the last turn of the sent message has after it a reply that
 * quotes that message, and the scripted provider has answered since the send.
 */
export function replyAfterSend(
  before: ConversationView,
  after: ConversationView,
  conversation: string,
  provider: { answeredBeforeSend: number; answeredNow: number },
): boolean {
  const was = repliesIn(before);
  const now = repliesIn(after);
  if (was === null || now === null || !after.turns) return false;
  if (before.composer !== conversation || after.composer !== conversation) return false;
  if (provider.answeredNow <= provider.answeredBeforeSend) return false;
  const sent = after.turns.lastIndexOf("message");
  return now > was && sent >= 0 && after.turns.indexOf("answer", sent + 1) > sent;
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
  "not-in-front",
] as const;
export type Withheld = (typeof WITHHELD)[number];

/** Whether a capture may be published: reads of the window before and after it, and its kind. */
export function pictureDecision(
  before: readonly Element[] | null,
  after: readonly Element[] | null,
  cropped: boolean,
  /** The app is in front, its window wholly on the screen, and no other window over it. */
  shownWhole = true,
): { screen: PictureScreen | null; withheld: Withheld | null } {
  const screen = before && screenOf(before);
  const withheld: Withheld | null = !cropped
    ? "not-a-window-crop"
    : !shownWhole
      ? "not-in-front"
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

/**
 * The version in the Gateway row, which may also carry "· protocol N". On Details the pairing
 * sentence follows the row as plain text, so the row's text may go on after the version.
 */
export function gatewayVersionOf(rows: Record<string, string>): string | null {
  return (
    /^OpenClaw (\d{4}\.\d{1,2}\.\d{1,2})(?: · protocol \d+)?(?: |$)/.exec(
      rows.Gateway ?? "",
    )?.[1] ?? null
  );
}

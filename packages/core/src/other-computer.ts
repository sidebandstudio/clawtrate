// Bots on another computer: the desktop app on its engine works with this computer's bots, or
// with the bots of one other computer's engine, paired by the setup link a phone uses. The host
// holds the paired session and answers these; a window only says what was pressed.

/** The other computer the host remembers, on the connection the window draws. */
export type OtherComputer = {
  /** What the app calls it: the name its engine reports, else its address without the port. */
  name: string;
  /** Its address, as its setup link gave it. */
  host: string;
  /** Whether the app works with its bots now, rather than this computer's own. */
  current: boolean;
  /** This computer, as the app says it on its own engine: "this Mac", "this PC". */
  here: string;
};

/** A pasted setup link, read before anything connects. */
export type OtherComputerRead =
  /** Where it leads; `here` when that is this computer's own address. */
  { kind: "read"; host: string; here: boolean } | { kind: "invalid" };

/** What Connect ended in. Nothing of the engine's words comes back. */
export type OtherComputerAnswer =
  | { kind: "connected" }
  | { kind: "invalid" }
  /** The code was held past its five minutes, and the engine refused it. */
  | { kind: "expired" }
  /** The engine refused the code, or the connection dropped once it went: it may be used up. */
  | { kind: "used" }
  /** Nothing answered at its address. */
  | { kind: "unreachable"; name: string }
  /** It didn't connect for another reason: the link's computer, and the reason when there is one. */
  | { kind: "failed"; name: string; reason?: string };

/**
 * "Connect a phone" there: a link to that computer, made by its engine. On a machine reached over
 * SSH, `made` also carries the Tailscale name the link leads to and the code's id (never the code)
 * once its engine gives one, and a code its engine didn't make is `refused`, with the machines
 * package's `state` (and `at`).
 */
export type OtherComputerPhoneCode =
  | { kind: "made"; link: string; expiresAtMs: number; host?: string; codeId?: string }
  | { kind: "failed" }
  | { kind: "refused"; state: "no-phone" | "not-installed" | "not-running" | "bad-name" }
  | { kind: "refused"; state: "phone-code-failed"; at: "status" | "pair" };

/** The longest pasted text a read or Connect takes. */
export const MAX_OTHER_COMPUTER_LINK_CHARS = 2048;

/** Why a host without another computer refuses these commands. */
export const NO_OTHER_COMPUTER = "This works in Clawtrate for Mac and Windows, on its own engine.";

// Bots on another computer: the desktop app on its engine works with this computer's bots, or
// with the bots of one other computer's engine, paired by the setup link a phone uses. The host
// holds the paired session and answers these; a window only says what was pressed.

import type { JoinWait } from "./joining.ts";
import type { KeyMissing, MarkMissing, TailscaleProblem, WifiProblem } from "./phone-wifi.ts";
import type { ConnectionState, KeyFound, HeldBack } from "./types.ts";

/**
 * The end of the name of the app's own engine while this Mac's background engine is listed beside it
 * ("This Mac, while Clawtrate is open"): until when its bots work.
 */
export const WHILE_OPEN = "while Clawtrate is open";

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
  /** Reached on the local network, by a code for the same Wi-Fi. */
  lan?: true;
};

/**
 * The desktop app on a Mac: what is known of the engine that runs in the background there
 * (`this-mac.ts` in the desktop app). Only the host makes it; no engine or other device is sent it.
 */
export type BackgroundEngine = {
  /**
   * Open to apps; starting; `held` closed after an update that failed; `stopped`, joined before and
   * nothing runs there now; `gone`, its folder is gone or holds another engine; `too-old`, or
   * `too-new`, for this app to show its bots; `no-answer`.
   */
  state: "open" | "starting" | "held" | "stopped" | "gone" | "too-old" | "too-new" | "no-answer";
  /** The version it said it runs, when it said one. */
  version?: string;
  /**
   * Held: `failing`, its update failed; `no-copy`, it couldn't copy its record first; `blocked`, it
   * can't read or change a file it needs.
   */
  why?: "failing" | "no-copy" | "blocked";
  /** Held as `blocked`: which file, in a sentence of the engine's. */
  reason?: string;
  /** The same: it tries again by itself, every few minutes. */
  retries?: true;
  /** Open: whether it lets devices in. */
  sharing?: boolean;
  /**
   * Stopped: whether this Mac has the service that starts it at login (`service install`'s launch
   * agent, for this engine's own folder), and whether the app can start it (`backgroundEngineStart`).
   * Too old, and `launcher` alone: whether the app can update it (`backgroundEngineUpdate`). Held,
   * the same: whether it can go back to the version before (`backgroundEngineBack`). `launcher`
   * is left out for no, but while it is stopped.
   */
  service?: boolean;
  launcher?: boolean;
  /** Held, with `launcher`: the version kept from before, which it can go back to. */
  back?: string;
  /** Not open: an update of it under way, whoever began it, or the last one, which failed. */
  update?: BackgroundEngineUpdate;
  /** Why the app doesn't join it by itself, and leaves that to the person. */
  offer?:
    | "device-removed"
    | "computer-removed"
    | "session-unreadable"
    | "no-secure-storage"
    | "unfinished"
    | "sharing-off"
    /** The person chose to open Clawtrate without it, and hasn't connected again since. */
    | "opened-without"
    /**
     * It let the app in, by a yes the app waited for or while something went on here: Clawtrate
     * restarts on it, or lists it beside bots of the app's own, at the person's Connect alone, with
     * no other yes.
     */
    | "let-in";
  /** With `let-in`: the app's own engine holds something, so Connect lists it there and doesn't restart. */
  lists?: true;
  /** The app is open on its bots (`on`), or on an engine of its own beside it (`beside`). */
  app: "on" | "beside";
  /**
   * The app gave it a code and waits for a yes on another device; `ended`, on an `unfinished` offer,
   * how the last wait there ended.
   */
  join?: JoinWait;
};

/** Why an update of this Mac's background engine didn't go through; each has a sentence of the app's. */
export type BackgroundUpdateWhy =
  | "no-feed"
  | "bad-signature"
  | "bad-feed"
  | "bad-download"
  | "bad-package"
  /** No release for this kind of Mac. */
  | "no-file"
  /** The newest release is the one it runs, or an older one. */
  | "newest"
  | "busy"
  | "no-room"
  | "disk-full"
  | "no-copy"
  /** The new version didn't start, and the one before runs again. */
  | "rolled-back"
  /** An earlier update there is neither finished nor undone. */
  | "unfinished"
  | "not-packaged"
  /** Going back: no version from before is kept, or the one kept can't read the record as it is. */
  | "no-previous"
  | "record-newer"
  /** The new version is in place, and its engine still runs the one before. */
  | "restart"
  /** Anything else, and one that ended without saying how. */
  | "failed";

/**
 * Where an update of it stands. `waiting`: it goes on once the bots at work finish. `missing`: with
 * `no-room`, how many bytes more have to be free. `back`: it goes back to the version before.
 * `restarting`: the engine is away for the restart, and with `long` has been for `LONG_RESTART_MS`.
 */
export type BackgroundEngineUpdate = {
  back?: true;
  restarting?: true;
  long?: true;
  state: "running" | "waiting" | "failed";
  why?: BackgroundUpdateWhy;
  missing?: number;
};

/**
 * Whether this Mac's background engine ended this app's connection there: removed there, or in this
 * app. Its bots may not be shown any more: the host lists none of them, and a cover takes the place
 * of a chat that is on screen.
 */
export const connectionEnded = ({
  backgroundEngine: engine,
  error,
  otherComputer,
}: ConnectionState): boolean =>
  engine?.app === "on" &&
  (engine.offer === "device-removed" ||
    engine.offer === "computer-removed" ||
    // The error is another computer's while that one is in use.
    (error?.code === "DEVICE_SESSION_ENDED" && !otherComputer?.current));

/**
 * The engine let this device in and lets it do nothing, as its last welcome said: its owner hasn't
 * marked it as theirs yet. One whose session ended is refused instead.
 */
export const waitsForMark = ({
  engine,
  hello,
  scopes,
}: Pick<ConnectionState, "engine" | "hello" | "scopes">): boolean =>
  engine === true && hello > 0 && scopes.length === 0;

/** What a screen drew of the background engine when the person pressed one of its buttons. */
export type BackgroundEngineDrawn = Pick<BackgroundEngine, "state" | "offer" | "app">;

/** What a press about the background engine ended in. Nothing of the engine's words comes back. */
export type BackgroundEngineAnswer =
  /** Done: Clawtrate restarts, or This Mac is listed, or what the look found is on the state. */
  | { kind: "done" }
  /** What the screen drew isn't so any more, and the state says what is; Clawtrate goes on. */
  | { kind: "changed" }
  /** Its sharing is off, and the press didn't agree to turn it on: nothing was asked of it. */
  | { kind: "sharing-off" }
  /** Something goes on here that a restart would end or lose, so Clawtrate doesn't restart. */
  | { kind: "working" }
  /** The same, for a message on its way to a bot and nothing else: it ends by itself. */
  | { kind: "sending" }
  /** Nothing was done for now: `message` says why, and when to press again. */
  | { kind: "busy"; message: string }
  /** It didn't connect, and nothing is left there: "Couldn't connect. Press Try again." */
  | { kind: "failed" }
  /**
   * Start: it doesn't run. `port`: with `port-in-use`, the port another program has. `loginItems`:
   * macOS lists it as Clawtrate in Login Items, where switched off it doesn't start.
   */
  | { kind: "not-started"; why: BackgroundStartWhy; port?: number; loginItems?: true }
  /** Let devices in: that way isn't on, and why, as a kind of its own. */
  | { kind: "not-let-in"; tailscale: TailscaleProblem }
  | { kind: "not-let-in"; wifi: WifiProblem }
  /** Make a new key: the engine isn't allowed to move the old one, so none was made. */
  | { kind: "old-key" }
  /** Nothing was done, and pressing again won't change that: `message` says what to do instead. */
  | { kind: "refused"; message: string };

/** Why this Mac's background engine didn't start. */
export type BackgroundStartWhy =
  | "port-in-use"
  /** Nobody is logged in at this Mac's screen, where its service runs. */
  | "no-session"
  /** The program that starts it isn't done yet. */
  | "slow"
  /** It was started, and answers nothing yet. */
  | "no-answer"
  | "failed";

/** What an engine says of its two ways in for a phone. */
type PhoneWays = {
  tunnel?: { on: boolean; available: boolean } | null;
  lan?: { on: boolean; listening: boolean } | null;
};

/** Whether an engine that could let devices in says none can reach it, by either way. */
export const phonesOut = ({ tunnel, lan }: PhoneWays): boolean =>
  tunnel?.on === false && lan?.listening !== true;

/** The one way Let devices in turns on. */
export type LetInWay = "tailscale" | "wifi";

/**
 * That way, for what the engine says: Tailscale where it can be, else the Wi-Fi where it is off.
 * Null once a phone can get in, and where neither would help: turning on a Wi-Fi that is on and
 * doesn't listen changes nothing.
 */
export function letInWay(ways: PhoneWays): LetInWay | null {
  if (!phonesOut(ways)) return null;
  if (ways.tunnel?.available === true) return "tailscale";
  return ways.lan?.on === false ? "wifi" : null;
}

/** What a press that did nothing says (`BackgroundEngineAnswer`'s `message`). */
export const BACKGROUND_ENGINE_SAYS = {
  /** Another press is under way. */
  pressing: "Clawtrate is still doing what you asked. Try again once it's done.",
  /** Clawtrate hasn't finished starting. */
  starting: "Clawtrate is still starting. Try again in a moment.",
  /** Clawtrate is quitting, or restarting. */
  quitting: "Clawtrate is closing. Try again once it's open.",
  /** The button isn't one for what is so now. */
  "not-offered": "This has changed. Close it and open it again to see what you can do now.",
  /** Not Clawtrate's own window, or a version of Clawtrate that doesn't do this. */
  "not-here": "Clawtrate can't do that here. Use the Clawtrate app on this Mac.",
} as const;

/** A pasted setup link, read before anything connects. */
export type OtherComputerRead =
  /**
   * Where it leads; `here` when that is this computer's own address, `there` when it is the address
   * of the computer that made it on that computer itself; `lan` for a code for the same Wi-Fi,
   * `asks` where macOS may first ask whether this app may use the local network.
   */
  | { kind: "read"; host: string; here: boolean; there?: true; lan?: true; asks?: true }
  /** A link only a newer Clawtrate reads. */
  | { kind: "newer" }
  | { kind: "invalid" };

/** What Connect ended in. Nothing of the engine's words comes back. */
export type OtherComputerAnswer =
  | { kind: "connected" }
  | { kind: "invalid" }
  /** The code was held past its five minutes, and the engine refused it. */
  | { kind: "expired" }
  /** The engine refused the code, or the connection dropped once it went: it may be used up. */
  | { kind: "used" }
  /**
   * The code was right, and no yes came: how the wait ended. The code is used up, but for `nobody`,
   * where none started.
   */
  | { kind: "not-let-in"; ended: NonNullable<JoinWait["ended"]> }
  /** Its wait for a yes was cancelled here, or the app quit. The code is used up. */
  | { kind: "cancelled" }
  /** Nothing answered at its address; `lan`: one on the local network. */
  | ({ kind: "unreachable"; name: string; lan?: true } & HeldBack)
  /** What answered there didn't show the key the code came with (`found`): the code wasn't sent. */
  | { kind: "key"; name: string; found: KeyFound }
  /**
   * A link a computer made for itself, and no engine the app reaches showed its key, or not at its
   * address: the code went nowhere.
   */
  | { kind: "not-reached" }
  /** It didn't connect for another reason: the link's computer, and the reason when there is one. */
  | { kind: "failed"; name: string; reason?: string }
  /**
   * Kept, but it couldn't be switched to as Switch does, its bots not here yet: by the name it is
   * listed by, and its bot home, which says how that goes on. `waited`: let in by a yes it waited
   * for, so it was only listed, and the app stays where the person is.
   */
  | { kind: "added"; name: string; homeId: string; waited?: true }
  /**
   * For a code pasted on a listed computer's page: the code worked and its new session is kept, but
   * its connection isn't up yet. It goes on trying by itself.
   */
  | { kind: "connecting"; name: string }
  /**
   * For a code pasted on a listed computer's page: it was for another one, connected now by the
   * name it is listed by, or still `connecting`, and
   * the page's is as it was (`was`: that other one before: not listed, connected already, or listed
   * and not connected); another change to the computers runs, and nothing was done; or the page's
   * computer isn't listed any more, and nothing was done.
   */
  | {
      kind: "another";
      /** As inside a sentence. */
      name: string;
      /** As the list has it, where that differs: "This Mac". */
      listed?: string;
      was: "new" | "connected" | "away";
      connecting?: true;
    }
  | { kind: "busy" }
  | { kind: "gone" };

/**
 * "Connect a phone or computer" there: a link to that computer, made by its engine. On a machine reached over
 * SSH, `made` also carries the Tailscale name the link leads to and the code's id (never the code)
 * once its engine gives one, and a code its engine didn't make is `refused`, with the machines
 * package's `state` (and `at`). For an app on that engine's own computer, `port-taken` names the
 * port another program holds, which keeps the engine off the local network.
 */
export type OtherComputerPhoneCode =
  | {
      kind: "made";
      link: string;
      expiresAtMs: number;
      host?: string;
      codeId?: string;
      /** As `PhoneWifiCode` has it. */
      waitsForMark?: true;
    }
  | KeyMissing
  | { kind: "port-taken"; port: number }
  /** The engine listens on the local network, and its computer has no address there. */
  | { kind: "no-network" }
  | MarkMissing
  | { kind: "failed" }
  | { kind: "refused"; state: "no-phone" | "not-installed" | "not-running" | "bad-name" }
  | { kind: "refused"; state: "phone-code-failed"; at: "status" | "pair" };

/** The longest pasted text a read or Connect takes. */
export const MAX_OTHER_COMPUTER_LINK_CHARS = 2048;

// The gateway's own computer as the iPhone draws it off an engine
// (apps/mobile/src/components/TaskComputer.tsx): OpenClaw's Host Desktop, an RFB stream the
// gateway relays from the computer it runs on. Nothing here opens it: an engine never does.

/** The longest account name and password the gateway passes on (the rest is cut). */
export const MAX_SIGN_IN_BYTES = 63;

export type DesktopStatus =
  /** Not read yet, or not in front of the person. */
  | "unknown"
  | "checking"
  /** Host Desktop is off on the gateway: the row's press turns it on. */
  | "off"
  | "setting-up"
  /** The computer asks for its account name and password. */
  | "sign-in"
  | "connecting"
  | "live"
  /** The stream can't be reached, or setup didn't finish: a few words and Retry. */
  | "unreachable"
  /** This device doesn't hold admin on the gateway: nothing is read or written. */
  | "needs-admin"
  /** This connection can't send: nothing is read or written. */
  | "read-only"
  /** This app runs on the gateway's own computer: nothing is opened. */
  | "same-computer";

export type DesktopPane = {
  status: DesktopStatus;
  /**
   * What the computer's sign-in asks for, while `status` is `sign-in`: an Apple account's name and
   * password (the gateway signs in), or a VNC password alone (this host signs in).
   */
  asks: "account" | "password" | null;
  /** The open observer passes keyboard and pointer (Take control). */
  control: boolean;
  /** The computer refused the last sign-in: it was forgotten, and the form shows again. */
  refused: boolean;
  /** The open observer's number: the viewer reads and writes only it. 0 when starting without one. */
  n: number;
};

export const noDesktop: DesktopPane = {
  status: "unknown",
  asks: null,
  control: false,
  refused: false,
  n: 0,
};

/** What a viewer's read gets: the stream's bytes, the view's end, or nothing within the wait. */
export type DesktopRead = { data: string } | { end: true } | null;

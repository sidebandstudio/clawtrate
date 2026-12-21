// What the Computer row says about this Mac (`ThisMacPane`). A host with no helper
// leaves the row as it was: `unavailable`.

export type ThisMacStatus =
  /** No helper serves this app here, or the gateway is on another computer: the row is as before. */
  | "unavailable"
  | "off"
  | "setting-up"
  /** A permission is missing: the row's press asks again, or opens its place in System Settings. */
  | "needs-screen"
  | "needs-accessibility"
  /** The node-only setup code needs admin, which this connection doesn't hold. */
  | "needs-admin"
  /** The gateway refused the node's pairing: the row's press pairs it again. */
  | "failed"
  | "awake"
  | "working";

export type ThisMacPane = {
  status: ThisMacStatus;
  /** The bot using this computer while `working`, when the app knows which; null otherwise. */
  bot: string | null;
};

export const noThisMac: ThisMacPane = { status: "unavailable", bot: null };

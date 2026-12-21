// "Connect a phone" (F-506; docs/design/setup.md §12): a limited setup code made through the
// gateway's own `device.pair.setupCode`, after the host's dialog, and what became of it
// (`device.pair.setupStatus`). Every failure is a kind: no words of the gateway's reach the screen.
//
// A code is a credential. It goes back only as the answer to the command that asked for it, to
// be drawn and read on that screen; it is never in the state, storage or a log line.

/**
 * Why a phone code's command did nothing, as a kind and never as words: `ended`, the connection it
 * was stamped on is gone; `gone`, the page that asked has gone, reloaded or been replaced;
 * `elsewhere`, it wasn't asked by the app's own page; `failed`, anything else (the gateway's or the
 * engine's words are never carried).
 */
export type PhoneCodeFailure = "ended" | "gone" | "elsewhere" | "failed";

/**
 * What kind of address a code leads to, said without promising the phone can reach it: a
 * Tailscale name or an encrypted address. A code for any other is never shown: Clawtrate's phone
 * refuses it.
 */
export type PhoneCodeAddress = { kind: "tailscale" | "encrypted"; host: string };

/** A code the gateway made, as the screen shows it. */
export type PhoneCode = {
  /** The gateway's id for this code, to ask what became of it. */
  setupId: string;
  /** The code as the person reads and types it. */
  text: string;
  /** What the QR carries: the code with the ceiling the gateway said it has. */
  qr: string;
  expiresAtMs: number;
  address: PhoneCodeAddress;
};

/** What asking for a code ended in. */
export type PhoneCodeAnswer =
  | { kind: "made"; code: PhoneCode }
  /** The host's dialog was answered No: nothing was asked of the gateway. */
  | { kind: "cancelled" }
  /** The gateway listens only on its own computer: it made no code. */
  | { kind: "loopback" }
  /**
   * The gateway refused, or answered with something that isn't a limited code Clawtrate's phone
   * can use: none is shown, and nothing of the gateway's words.
   */
  | { kind: "refused" }
  /** The code's address is one Clawtrate's phone refuses (not encrypted, or not valid). */
  | { kind: "unusable-address" }
  /**
   * The address or expiry inside the code isn't the one the gateway answered beside it: none is
   * shown.
   */
  | { kind: "mismatch" }
  /** Nothing was made or none is shown, for a reason `PhoneCodeFailure` names. */
  | { kind: PhoneCodeFailure };

/** What became of a code, as the gateway says. */
export type PhoneCodeUse =
  | { used: false }
  | {
      used: true;
      deviceId: string;
      /** The name the device reported, or null. */
      name: string | null;
      /** The gateway couldn't confirm the device got its pairing. */
      uncertain: boolean;
    };

/** A read of what became of a code: the use, or why there is none. */
export type PhoneCodeRead = { kind: "read"; use: PhoneCodeUse } | { kind: PhoneCodeFailure };

/** Removing the device a code let in: removed (read back as gone), or why not. */
export type PhoneCodeRemoval = { kind: "removed" } | { kind: PhoneCodeFailure };

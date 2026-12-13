// What Connect a phone shows, step by step (F-506; docs/design/setup.md §12): the screen's states,
// what changes them, and the reads of a code's use. No React here, so the end-to-end check drives
// the same logic against a real gateway.

import {
  MAX_PHONE_CODE_READ_FAILURES,
  type PhoneCode,
  type PhoneCodeAnswer,
  type PhoneCodeRead,
  type PhoneCodeUse,
  type PhoneStamp,
} from "@clawtrate/core";

/** How often the screen asks whether the code was used. */
export const PHONE_CODE_POLL_MS = 2000;

/**
 * A code taken off the screen by an approval whose use is still read: its setup id, which is not a
 * credential, and its own expiry; never the code or anything it can be rebuilt from. `failures`:
 * reads of its use that failed in a row.
 */
export type PhoneWatch = { setupId: string; expiresAtMs: number; failures?: number };

export type PhoneScreen =
  | { kind: "offer"; error: "refused" | "failed" | null }
  | { kind: "asking" }
  | { kind: "loopback" }
  | { kind: "unusable" }
  | { kind: "mismatch" }
  /**
   * `failures`: reads of its use that failed in a row (`MAX_PHONE_CODE_READ_FAILURES`);
   * `approvals`: the approvals the client had learned of when it was shown.
   */
  | { kind: "made"; code: PhoneCode; failures?: number; approvals?: number }
  | { kind: "expired" }
  | { kind: "ended" }
  | { kind: "unknown" }
  /** `watch`: the code this approval took off, while its use is still read. */
  | { kind: "approved"; watch?: PhoneWatch }
  | { kind: "approved-elsewhere"; watch?: PhoneWatch }
  /** `setupId`: the code that let the device in, which Remove it names to the host. */
  | {
      kind: "used";
      setupId: string;
      use: Extract<PhoneCodeUse, { used: true }>;
      removal: Removal;
    };

export type Removal = "idle" | "removing" | "removed" | "failed";

export type UsedCode = Extract<PhoneCodeUse, { used: true }>;

/** What happens to the screen: each names the code (by its setup id) or the use it is about. */
export type PhoneEvent =
  /**
   * The answer to the newest Make a code (an answer for an earlier press never comes here), with
   * the approvals the client had learned of when it came.
   */
  | { kind: "answer"; answer: PhoneCodeAnswer; approvals?: number }
  /** The newest Make a code failed before the gateway answered. */
  | { kind: "failed" }
  | { kind: "expired"; setupId: string }
  /** A read of the code `setupId`'s use: used, or not yet. */
  | { kind: "use"; setupId: string; use: PhoneCodeUse }
  /** A read of the code `setupId`'s use failed. */
  | { kind: "unread"; setupId: string }
  /** A device was approved from this screen, with the code `setupId` shown. */
  | { kind: "approved"; setupId: string }
  /** The approvals the client has learned of, anywhere, now. */
  | { kind: "approvals"; count: number }
  /** The connection the screen was opened on is no longer the live one. */
  | { kind: "gone" }
  /** Removing the device `use` names went this far. */
  | { kind: "removal"; use: UsedCode; removal: Removal };

/** The code whose use the screen reads now: the one shown, or the one an approval took off. */
export function followedOf(screen: PhoneScreen): PhoneWatch | null {
  if (screen.kind === "made")
    return { setupId: screen.code.setupId, expiresAtMs: screen.code.expiresAtMs };
  if (screen.kind === "approved" || screen.kind === "approved-elsewhere")
    return screen.watch ?? null;
  return null;
}

const watchOf = (code: PhoneCode): PhoneWatch => ({
  setupId: code.setupId,
  expiresAtMs: code.expiresAtMs,
});

/**
 * The screen after `event`. A code leaves when it expires, is used, a phone is approved here or
 * any device is approved anywhere, its connection is gone, or its use can't be read
 * `MAX_PHONE_CODE_READ_FAILURES` times in a row. When an approval takes it off, its use is still
 * read, and a read that names a device makes this the used screen, as if the read had come first;
 * the expiry, the bound on failed reads and the connection's end only stop that reading. An event
 * about another code or another use than the one followed changes nothing.
 */
export function phoneScreenAfter(now: PhoneScreen, event: PhoneEvent): PhoneScreen {
  const followed = (setupId: string) => followedOf(now)?.setupId === setupId;
  switch (event.kind) {
    case "answer": {
      const { answer } = event;
      switch (answer.kind) {
        case "made":
          return event.approvals === undefined
            ? { kind: "made", code: answer.code }
            : { kind: "made", code: answer.code, approvals: event.approvals };
        case "loopback":
          return { kind: "loopback" };
        case "unusable-address":
          return { kind: "unusable" };
        case "mismatch":
          return { kind: "mismatch" };
        case "ended":
          return { kind: "ended" };
        case "cancelled":
          return { kind: "offer", error: null };
        case "refused":
          return { kind: "offer", error: "refused" };
        default:
          return { kind: "offer", error: "failed" };
      }
    }
    case "failed":
      return { kind: "offer", error: "failed" };
    case "expired":
      if (!followed(event.setupId)) return now;
      return now.kind === "made" ? { kind: "expired" } : unwatched(now);
    case "use":
      if (!followed(event.setupId)) return now;
      if (event.use.used)
        return { kind: "used", setupId: event.setupId, use: event.use, removal: "idle" };
      if (now.kind === "made") return { ...now, failures: 0 };
      return watching(now, 0);
    case "unread": {
      if (!followed(event.setupId)) return now;
      if (now.kind === "made") {
        const failures = (now.failures ?? 0) + 1;
        return failures >= MAX_PHONE_CODE_READ_FAILURES
          ? { kind: "unknown" }
          : { ...now, failures };
      }
      const failures = (followedOf(now)?.failures ?? 0) + 1;
      return failures >= MAX_PHONE_CODE_READ_FAILURES ? unwatched(now) : watching(now, failures);
    }
    case "approved":
      return now.kind === "made" && now.code.setupId === event.setupId
        ? { kind: "approved", watch: watchOf(now.code) }
        : now;
    case "approvals":
      return now.kind === "made" && now.approvals !== undefined && event.count !== now.approvals
        ? { kind: "approved-elsewhere", watch: watchOf(now.code) }
        : now;
    case "gone":
      if (now.kind === "made") return { kind: "ended" };
      return followedOf(now) ? unwatched(now) : now;
    case "removal":
      return now.kind === "used" && now.use === event.use
        ? { ...now, removal: event.removal }
        : now;
  }
}

/** An approval's screen that no longer reads its code's use: it stays as it is. */
const unwatched = (now: PhoneScreen): PhoneScreen =>
  now.kind === "approved" || now.kind === "approved-elsewhere" ? { kind: now.kind } : now;

/** An approval's screen still reading its code's use, with `failures` failed reads in a row. */
const watching = (now: PhoneScreen, failures: number): PhoneScreen =>
  (now.kind === "approved" || now.kind === "approved-elsewhere") && now.watch
    ? { kind: now.kind, watch: { ...now.watch, failures } }
    : now;

/** Asks the gateway what became of a code, on the connection the screen was opened on. */
export type PhoneUseReader = (setupId: string, stamp: PhoneStamp) => Promise<PhoneCodeRead>;

/**
 * Follows the code `watch` names on the connection `stamp`: `tell` hears when it expires and, every
 * `PHONE_CODE_POLL_MS`, what a read of its use says, until a read names a device, the connection
 * ends, the code expires, or the returned stop is called. The screen calls stop as soon as it no
 * longer follows this code (`followedOf`): a new code, too many failed reads in a row, the screen
 * closed. Only the setup id is held here.
 */
export function followPhoneCode(
  read: PhoneUseReader,
  watch: { setupId: string; expiresAtMs: number },
  stamp: PhoneStamp,
  tell: (event: PhoneEvent) => void,
  now: () => number = Date.now,
): () => void {
  const { setupId } = watch;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
    clearTimeout(expiry);
  };
  const next = () => {
    if (!stopped) timer = setTimeout(ask, PHONE_CODE_POLL_MS);
  };
  const ask = () => {
    read(setupId, stamp).then(
      (answer) => {
        if (stopped) return;
        if (answer.kind === "read") {
          tell({ kind: "use", setupId, use: answer.use });
          if (answer.use.used) return stop();
        } else if (answer.kind === "ended") {
          tell({ kind: "gone" });
          return stop();
        } else tell({ kind: "unread", setupId });
        next();
      },
      () => {
        if (stopped) return;
        tell({ kind: "unread", setupId });
        next();
      },
    );
  };
  const expiry = setTimeout(
    () => {
      if (stopped) return;
      stop();
      tell({ kind: "expired", setupId });
    },
    Math.max(0, watch.expiresAtMs - now()),
  );
  next();
  return stop;
}

/**
 * Whether the connection a screen was opened on (`stamp`) is still the live one: the same
 * gateway, target and hello count.
 */
export const stillLive = (
  stamp: PhoneStamp,
  connection: { status: string; gatewayId: string | null; target: number; hello: number },
) =>
  connection.status === "connected" &&
  stamp.hello > 0 &&
  connection.hello === stamp.hello &&
  connection.gatewayId === stamp.gatewayId &&
  connection.target === stamp.target;

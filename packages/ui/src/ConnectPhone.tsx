// "Connect a phone" in Settings, Gateway (F-506; docs/design/setup.md §12). Before a code is made
// the screen says what the phone will ask for; the host's own dialog says what holding the code
// gives anyone, and only on yes does the gateway make a limited code. The code is on screen only
// while this screen is open, in React state alone, and only while the connection it came from is
// the live one; it leaves when it is used, when a phone is approved here, when it expires, and
// when Clawtrate can no longer tell whether it was used. No words of the gateway's are drawn here.

import {
  INTERACTIVE_SCOPES,
  MAX_PHONE_CODE_READ_FAILURES,
  PHONE_CODE_HOLDING,
  type DeviceRequest,
  type PhoneCode,
  type PhoneCodeAnswer,
  type PhoneCodeUse,
  type PhoneStamp,
} from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { toQR } from "toqr";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { CommandLine } from "./ConnectScreen.tsx";
import { ALLOWED_WORDS, DeviceRequestSheet } from "./DeviceApproval.tsx";
import { gatewayTitle } from "./format.ts";

/** What Clawtrate's phone asks for with a limited code: the four of its six. */
export const PHONE_SCOPES: readonly string[] = INTERACTIVE_SCOPES;
/** setup.md §12: a code can't be withdrawn. */
export const STAYS_VALID =
  "A setup code stays valid until it is used or expires, even after you close where it was shown.";
export const LOOPBACK_LINE =
  "This gateway listens only on its own computer, so a phone can't reach it. No code was made.";
export const TAILSCALE_LINE =
  "To reach it from a phone, turn on Tailscale Serve for OpenClaw on the gateway's computer, then make a code again:";
export const TAILSCALE_COMMAND =
  "openclaw config set gateway.tailscale.mode serve && openclaw gateway restart";
export const PROFILE_LINE =
  "Add --profile <name> after openclaw if the gateway doesn't use the default profile.";
export const EXPIRED_LINE = "This code has expired.";
/** Why no code was made, by the kind of failure: never the gateway's own words. */
export const REFUSED_LINE = "The gateway didn't make a code.";
export const FAILED_LINE = "Clawtrate couldn't make a code.";
export const ENDED_LINE =
  "The connection this code came from has ended, so the code isn't shown any more.";
export const UNUSABLE_LINE =
  "A phone can reach this gateway only at an encrypted address or a Tailscale name, so no code is shown.";
export const UNKNOWN_LINE =
  "Clawtrate can no longer tell whether this code was used, so it isn't shown any more.";
export const APPROVED_LINE = "The phone is connected.";
export const APPROVED_ELSEWHERE_LINE =
  "A device was approved while this code was shown, so the code isn't shown any more.";
export const MISMATCH_LINE =
  "The gateway's answer didn't agree with its own code, so no code is shown.";
export const REMOVE_FAILED_LINE = "Clawtrate couldn't remove it. Remove it in Settings, Machines.";
/** How often the screen asks whether the code was used. */
export const PHONE_CODE_POLL_MS = 2000;

const ADDRESS_WORDS: Record<PhoneCode["address"]["kind"], string> = {
  tailscale: "a Tailscale name",
  encrypted: "an encrypted address",
};

export const addressLine = (address: PhoneCode["address"]) =>
  `It leads to ${address.host}, ${ADDRESS_WORDS[address.kind]}.`;

export const usedLine = (name: string | null) =>
  `This code let in ${name ? `${name} (reported)` : "a device that gave no name"} without your approval.`;

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** The QR code as one SVG path, with a quiet zone of four modules, drawn here on the device. */
export function PhoneQr({ text }: { text: string }) {
  const path = useMemo(() => {
    const modules = toQR(text);
    const size = Math.round(Math.sqrt(modules.length));
    let d = "";
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) if (modules[y * size + x]) d += `M${x + 4} ${y + 4}h1v1h-1z`;
    return { d, view: size + 8 };
  }, [text]);
  return (
    <svg
      className="phone-qr"
      viewBox={`0 0 ${path.view} ${path.view}`}
      role="img"
      aria-label="QR code of the setup code"
      shapeRendering="crispEdges"
    >
      <path d={path.d} fill="currentColor" />
    </svg>
  );
}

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
  | { kind: "approved" }
  | { kind: "approved-elsewhere" }
  /** `setupId`: the code that let the device in, which Remove it names to the host. */
  | {
      kind: "used";
      setupId: string;
      use: Extract<PhoneCodeUse, { used: true }>;
      removal: Removal;
    };

export type Removal = "idle" | "removing" | "removed" | "failed";

type UsedCode = Extract<PhoneCodeUse, { used: true }>;

/** What happens to the screen: each names the code or the use it is about, where it has one. */
export type PhoneEvent =
  /**
   * The answer to the newest Make a code (an answer for an earlier press never comes here), with
   * the approvals the client had learned of when it came.
   */
  | { kind: "answer"; answer: PhoneCodeAnswer; approvals?: number }
  /** The newest Make a code failed before the gateway answered. */
  | { kind: "failed" }
  | { kind: "expired"; code: PhoneCode }
  /** A read of `code`'s use: used, or not yet. */
  | { kind: "use"; code: PhoneCode; use: PhoneCodeUse }
  /** A read of `code`'s use failed. */
  | { kind: "unread"; code: PhoneCode }
  /** A device was approved from this screen, with `code` shown. */
  | { kind: "approved"; code: PhoneCode }
  /** The approvals the client has learned of, anywhere, now. */
  | { kind: "approvals"; count: number }
  /** The connection the screen was opened on is no longer the live one. */
  | { kind: "gone" }
  /** Removing the device `use` names went this far. */
  | { kind: "removal"; use: UsedCode; removal: Removal };

/**
 * The screen after `event`. A code leaves when it expires, is used, a phone is approved here or
 * any device is approved anywhere, its connection is gone, or its use can't be read
 * `MAX_PHONE_CODE_READ_FAILURES` times in a row. An event about another code or another use than
 * the one shown changes nothing.
 */
export function phoneScreenAfter(now: PhoneScreen, event: PhoneEvent): PhoneScreen {
  const shown = (code: PhoneCode) => now.kind === "made" && now.code === code;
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
      return shown(event.code) ? { kind: "expired" } : now;
    case "use":
      if (!shown(event.code) || now.kind !== "made") return now;
      return event.use.used
        ? { kind: "used", setupId: now.code.setupId, use: event.use, removal: "idle" }
        : { ...now, failures: 0 };
    case "unread": {
      if (!shown(event.code) || now.kind !== "made") return now;
      const failures = (now.failures ?? 0) + 1;
      return failures >= MAX_PHONE_CODE_READ_FAILURES ? { kind: "unknown" } : { ...now, failures };
    }
    case "approved":
      return shown(event.code) ? { kind: "approved" } : now;
    case "approvals":
      return now.kind === "made" && now.approvals !== undefined && event.count !== now.approvals
        ? { kind: "approved-elsewhere" }
        : now;
    case "gone":
      return now.kind === "made" ? { kind: "ended" } : now;
    case "removal":
      return now.kind === "used" && now.use === event.use
        ? { ...now, removal: event.removal }
        : now;
  }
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

/** The connection a screen was opened on: its gateway, target and hello count. */
const phoneStampOf = (connection: {
  gatewayId: string | null;
  target: number;
  hello: number;
}): PhoneStamp => ({
  gatewayId: connection.gatewayId,
  target: connection.target,
  hello: connection.hello,
});

/** Settings, Gateway: the button, on a host that makes codes, for a device with admin. */
export function ConnectPhoneButton() {
  const bridge = useBridge();
  const { connection } = useClawtrateState();
  const [open, setOpen] = useState(false);
  if (
    !bridge.info.setup?.phone ||
    bridge.info.readOnly ||
    connection.status !== "connected" ||
    !connection.canAdmin
  )
    return null;
  return (
    <>
      <button type="button" className="button" onClick={() => setOpen(true)}>
        Connect a phone
      </button>
      {open && <ConnectPhoneDialog onClose={() => setOpen(false)} />}
    </>
  );
}

export function ConnectPhoneDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog kind="confirm" labelledBy="phone-title" onClose={onClose} testId="connect-phone">
      <ConnectPhoneView onClose={onClose} />
    </Dialog>
  );
}

export function ConnectPhoneView({ onClose }: { onClose: () => void }) {
  const bridge = useBridge();
  const { connection, deviceRequests } = useClawtrateState();
  const [stamp] = useState<PhoneStamp>(() => phoneStampOf(connection));
  const [screen, setScreen] = useState<PhoneScreen>({ kind: "offer", error: null });
  const titleRef = useRef<HTMLHeadingElement>(null);
  // Only the newest ask's answer is taken: an answer for an earlier one is dropped.
  const asked = useRef(0);
  const gateway = gatewayTitle(connection);
  const live = stillLive(stamp, connection);
  const after = (event: PhoneEvent) => setScreen((now) => phoneScreenAfter(now, event));
  // The approvals the client has learned of, read when an answer comes.
  const approvals = deviceRequests?.approvals ?? 0;
  const approvalsNow = useRef(approvals);
  useEffect(() => {
    approvalsNow.current = approvals;
  }, [approvals]);
  // A code from a connection that is no longer the live one leaves the screen at once, and so
  // does one shown while any device was approved, here or anywhere.
  if (screen.kind === "made") {
    const next = live
      ? phoneScreenAfter(screen, { kind: "approvals", count: approvals })
      : phoneScreenAfter(screen, { kind: "gone" });
    if (next !== screen) setScreen(next);
  }

  const make = () => {
    const ask = ++asked.current;
    setScreen({ kind: "asking" });
    bridge.invoke({ type: "makePhoneCode", stamp }).then(
      (answer) => {
        if (ask === asked.current)
          after({ kind: "answer", answer, approvals: approvalsNow.current });
      },
      () => {
        if (ask === asked.current) after({ kind: "failed" });
      },
    );
  };

  // The code leaves the screen when it expires.
  const madeCode = screen.kind === "made" && live ? screen.code : null;
  useEffect(() => {
    if (!madeCode) return;
    const timer = setTimeout(
      () => after({ kind: "expired", code: madeCode }),
      Math.max(0, madeCode.expiresAtMs - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [madeCode]);

  // While it is shown, the gateway is asked whether it let a device in by the code alone; once the
  // code leaves the screen, this stops.
  useEffect(() => {
    if (!madeCode) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      bridge.invoke({ type: "readPhoneCodeUse", setupId: madeCode.setupId, stamp }).then(
        (read) => {
          if (stopped) return;
          if (read.kind === "read") {
            after({ kind: "use", code: madeCode, use: read.use });
            if (read.use.used) return;
          } else if (read.kind === "ended") {
            after({ kind: "gone" });
            return;
          } else after({ kind: "unread", code: madeCode });
          timer = setTimeout(ask, PHONE_CODE_POLL_MS);
        },
        () => {
          if (stopped) return;
          after({ kind: "unread", code: madeCode });
          timer = setTimeout(ask, PHONE_CODE_POLL_MS);
        },
      );
    };
    timer = setTimeout(ask, PHONE_CODE_POLL_MS);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [madeCode, bridge, stamp]);

  // A screen that changes its content moves focus to its title (setup.md §2, Input).
  useEffect(() => {
    if (screen.kind !== "asking") titleRef.current?.focus();
  }, [screen.kind]);

  // Removing the device that used exactly this code, on the connection it came from; an answer
  // for an earlier screen is dropped.
  const remove = (setupId: string, use: UsedCode) => {
    after({ kind: "removal", use, removal: "removing" });
    bridge.invoke({ type: "removePhoneCodeDevice", setupId, deviceId: use.deviceId, stamp }).then(
      (answer) =>
        after({ kind: "removal", use, removal: answer.kind === "removed" ? "removed" : "failed" }),
      () => after({ kind: "removal", use, removal: "failed" }),
    );
  };

  // A phone approved from this screen has used, or is about to use, the code it was shown with:
  // that code leaves.
  const approved = (code: PhoneCode) => after({ kind: "approved", code });

  return (
    <ConnectPhoneBody
      gateway={gateway}
      screen={screen}
      onMake={make}
      onRemove={remove}
      onApproved={approved}
      onClose={onClose}
      titleRef={titleRef}
    />
  );
}

/** The screen's content for one state of it: what the tests and pictures draw. */
export function ConnectPhoneBody({
  gateway,
  screen,
  onMake,
  onRemove,
  onApproved,
  onClose,
  titleRef,
}: {
  gateway: string;
  screen: PhoneScreen;
  onMake: () => void;
  onRemove: (setupId: string, use: UsedCode) => void;
  onApproved?: (code: PhoneCode) => void;
  onClose: () => void;
  titleRef?: RefObject<HTMLHeadingElement | null>;
}) {
  return (
    <div className="b-confirm phone-code" data-screen={screen.kind}>
      <h2 id="phone-title" tabIndex={-1} ref={titleRef}>
        Connect a phone
      </h2>
      {(screen.kind === "offer" || screen.kind === "asking") && (
        <>
          <p>
            Make a code here, then scan or paste it in Clawtrate on the phone and approve the phone
            here. It connects to {gateway}.
          </p>
          <p className="device-allowed-title" id="phone-allowed">
            The phone will ask to
          </p>
          <ul className="device-allowed" aria-labelledby="phone-allowed">
            {PHONE_SCOPES.map((scope) => (
              <li key={scope}>{ALLOWED_WORDS[scope]}</li>
            ))}
          </ul>
          {screen.kind === "offer" && screen.error && (
            <p className="form-error" role="alert" data-testid="phone-error">
              {screen.error === "refused" ? REFUSED_LINE : FAILED_LINE}
            </p>
          )}
        </>
      )}
      {screen.kind === "loopback" && (
        <div role="status" data-testid="phone-loopback">
          <p>{LOOPBACK_LINE}</p>
          <p>{TAILSCALE_LINE}</p>
          <CommandLine command={TAILSCALE_COMMAND} label="Copy command" />
          <p className="settings-note">{PROFILE_LINE}</p>
        </div>
      )}
      {screen.kind === "made" && (
        <>
          <PhoneQr text={screen.code.qr} />
          <div className="phone-code-text">
            <CommandLine command={screen.code.text} label="Copy code" />
          </div>
          <p className="phone-facts">
            Expires at {clock(screen.code.expiresAtMs)}. {addressLine(screen.code.address)}
          </p>
          <p className="phone-holding" data-testid="phone-holding">
            {PHONE_CODE_HOLDING} {STAYS_VALID}
          </p>
          <PhoneRequests code={screen.code} onApproved={onApproved} />
        </>
      )}
      {screen.kind === "expired" && (
        <p role="status" data-testid="phone-expired">
          {EXPIRED_LINE}
        </p>
      )}
      {screen.kind === "unusable" && (
        <p role="status" data-testid="phone-unusable">
          {UNUSABLE_LINE}
        </p>
      )}
      {screen.kind === "ended" && (
        <p role="status" data-testid="phone-ended">
          {ENDED_LINE}
        </p>
      )}
      {screen.kind === "unknown" && (
        <p role="status" data-testid="phone-unknown">
          {UNKNOWN_LINE}
        </p>
      )}
      {screen.kind === "approved" && (
        <p role="status" data-testid="phone-approved">
          {APPROVED_LINE}
        </p>
      )}
      {screen.kind === "approved-elsewhere" && (
        <p role="status" data-testid="phone-approved-elsewhere">
          {APPROVED_ELSEWHERE_LINE}
        </p>
      )}
      {screen.kind === "mismatch" && (
        <p role="status" data-testid="phone-mismatch">
          {MISMATCH_LINE}
        </p>
      )}
      {screen.kind === "used" && (
        <div data-testid="phone-used">
          <p className="phone-holding" role="alert">
            {usedLine(screen.use.name)}
          </p>
          {screen.removal === "removed" ? (
            <p role="status">Removed. That device can no longer connect.</p>
          ) : (
            <p>If that wasn't your phone, remove it.</p>
          )}
          {screen.removal === "failed" && (
            <p className="form-error" role="alert">
              {REMOVE_FAILED_LINE}
            </p>
          )}
        </div>
      )}
      <div className="b-actions">
        {screen.kind === "used" && screen.removal !== "removed" && (
          <button
            type="button"
            className="button"
            data-tone="danger"
            aria-disabled={screen.removal === "removing" || undefined}
            onClick={() => {
              if (screen.removal !== "removing") onRemove(screen.setupId, screen.use);
            }}
          >
            Remove it
          </button>
        )}
        {screen.kind !== "made" &&
          screen.kind !== "loopback" &&
          screen.kind !== "unusable" &&
          screen.kind !== "mismatch" && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              aria-disabled={screen.kind === "asking" || undefined}
              onClick={() => {
                if (screen.kind !== "asking") onMake();
              }}
            >
              {screen.kind === "offer" || screen.kind === "asking"
                ? "Make a code"
                : "Make a new code"}
            </button>
          )}
        <button type="button" className="button" data-variant="quiet" onClick={onClose}>
          {screen.kind === "made" ? "Done" : "Close"}
        </button>
      </div>
    </div>
  );
}

/** A request may be approved here only within what a limited code lets a phone ask for. */
export const withinCode = (request: DeviceRequest) =>
  request.scopes.every((scope) => PHONE_SCOPES.includes(scope));

export const BEYOND_CODE = "Asks for more than this code allows, so it isn't approved here.";

/**
 * The devices asking while `code` is shown, each opening the approve sheet with its codes, in
 * fixed words only. An approval from here takes that code, and only that one, off the screen
 * (`onApproved`).
 */
function PhoneRequests({
  code,
  onApproved,
}: {
  code: PhoneCode;
  onApproved?: ((code: PhoneCode) => void) | undefined;
}) {
  const { deviceRequests } = useClawtrateState();
  const [open, setOpen] = useState<string | null>(null);
  const place = useRef<HTMLDivElement>(null);
  if (deviceRequests?.access !== "admin") return null;
  const requests = deviceRequests.requests;
  return (
    <div className="device-requests-place" ref={place} tabIndex={-1}>
      {requests.length === 0 ? (
        <p className="waiting" data-testid="phone-waiting">
          Waiting for the phone to ask.
        </p>
      ) : (
        <section className="device-requests" aria-labelledby="phone-requests-title">
          <h4 id="phone-requests-title">Devices asking</h4>
          <ul>
            {requests.map((request) => (
              <li key={request.requestId}>
                {withinCode(request) ? (
                  <button
                    type="button"
                    className="button"
                    data-variant="quiet"
                    onClick={() => setOpen(request.requestId)}
                  >
                    <span>{request.name ? `${request.name} (reported)` : "No name given"}</span>
                    <span className="device-request-seen">Compare codes</span>
                  </button>
                ) : (
                  <p className="settings-note" data-testid="phone-beyond">
                    {request.name ? `${request.name} (reported)` : "No name given"}. {BEYOND_CODE}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {open && (
        <DeviceRequestSheet
          requestId={open}
          onClose={() => setOpen(null)}
          fallbackFocus={place}
          plain
          onDecided={(decision) => {
            if (decision.kind === "approved") onApproved?.(code);
          }}
        />
      )}
    </div>
  );
}

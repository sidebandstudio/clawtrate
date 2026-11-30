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
  type PhoneCodeUse,
  type ReadStamp,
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
  | { kind: "made"; code: PhoneCode }
  | { kind: "expired" }
  | { kind: "ended" }
  | { kind: "unknown" }
  | { kind: "approved" }
  | { kind: "used"; use: Extract<PhoneCodeUse, { used: true }>; removal: Removal };

export type Removal = "idle" | "removing" | "removed" | "failed";

/** The connection a screen was opened on: its gateway, target and hello. */
const readStampOf = (connection: {
  gatewayId: string | null;
  target: number;
  connectedAt: number | null;
}): ReadStamp => ({
  gatewayId: connection.gatewayId,
  target: connection.target,
  connectedAt: connection.connectedAt,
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
  const { connection } = useClawtrateState();
  const [stamp] = useState<ReadStamp>(() => readStampOf(connection));
  const [screen, setScreen] = useState<PhoneScreen>({ kind: "offer", error: null });
  const titleRef = useRef<HTMLHeadingElement>(null);
  // Only the newest ask's answer is taken: an answer for an earlier one is dropped.
  const asked = useRef(0);
  const gateway = gatewayTitle(connection);
  // The connection the screen was opened on is still the live one: same gateway, same hello.
  const live =
    connection.status === "connected" &&
    stamp.connectedAt !== null &&
    connection.connectedAt === stamp.connectedAt &&
    connection.gatewayId === stamp.gatewayId &&
    connection.target === stamp.target;
  // A code from a connection that is no longer the live one leaves the screen at once.
  if (!live && screen.kind === "made") setScreen({ kind: "ended" });

  const make = () => {
    const ask = ++asked.current;
    setScreen({ kind: "asking" });
    bridge.invoke({ type: "makePhoneCode", stamp }).then(
      (answer) => {
        if (ask !== asked.current) return;
        if (answer.kind === "made") setScreen({ kind: "made", code: answer.code });
        else if (answer.kind === "loopback") setScreen({ kind: "loopback" });
        else if (answer.kind === "unusable-address") setScreen({ kind: "unusable" });
        else if (answer.kind === "ended") setScreen({ kind: "ended" });
        else if (answer.kind === "cancelled") setScreen({ kind: "offer", error: null });
        else setScreen({ kind: "offer", error: "refused" });
      },
      () => {
        if (ask === asked.current) setScreen({ kind: "offer", error: "failed" });
      },
    );
  };

  // The code leaves the screen when it expires.
  const madeCode = screen.kind === "made" && live ? screen.code : null;
  useEffect(() => {
    if (!madeCode) return;
    const timer = setTimeout(
      () => setScreen((now) => (now.kind === "made" ? { kind: "expired" } : now)),
      Math.max(0, madeCode.expiresAtMs - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [madeCode]);

  // While it is shown, the gateway is asked whether it let a device in by the code alone. Past a
  // few failed reads in a row, Clawtrate can no longer tell, and the code leaves the screen.
  useEffect(() => {
    if (!madeCode) return;
    let stopped = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      bridge.invoke({ type: "readPhoneCodeUse", setupId: madeCode.setupId, stamp }).then(
        (use) => {
          if (stopped) return;
          failures = 0;
          if (use.used)
            setScreen((now) =>
              now.kind === "made" && now.code === madeCode
                ? { kind: "used", use, removal: "idle" }
                : now,
            );
          else timer = setTimeout(ask, PHONE_CODE_POLL_MS);
        },
        () => {
          if (stopped) return;
          failures += 1;
          if (failures > MAX_PHONE_CODE_READ_FAILURES)
            setScreen((now) =>
              now.kind === "made" && now.code === madeCode ? { kind: "unknown" } : now,
            );
          else timer = setTimeout(ask, PHONE_CODE_POLL_MS);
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
  const remove = (use: Extract<PhoneCodeUse, { used: true }>) => {
    const mine = (now: PhoneScreen) => now.kind === "used" && now.use === use;
    setScreen((now) => (mine(now) ? { kind: "used", use, removal: "removing" } : now));
    bridge.invoke({ type: "removePhoneCodeDevice", deviceId: use.deviceId, stamp }).then(
      () => setScreen((now) => (mine(now) ? { kind: "used", use, removal: "removed" } : now)),
      () => setScreen((now) => (mine(now) ? { kind: "used", use, removal: "failed" } : now)),
    );
  };

  // A phone approved from this screen has used, or is about to use, the code: it leaves.
  const approved = () => setScreen((now) => (now.kind === "made" ? { kind: "approved" } : now));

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
  onRemove: (use: Extract<PhoneCodeUse, { used: true }>) => void;
  onApproved?: () => void;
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
          <PhoneRequests onApproved={onApproved} />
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
              if (screen.removal !== "removing") onRemove(screen.use);
            }}
          >
            Remove it
          </button>
        )}
        {screen.kind !== "made" && screen.kind !== "loopback" && screen.kind !== "unusable" && (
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
 * The devices asking while the code is shown, each opening the approve sheet with its codes. An
 * approval from here takes the code off the screen (`onApproved`).
 */
function PhoneRequests({ onApproved }: { onApproved?: (() => void) | undefined }) {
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
          onDecided={(decision) => {
            if (decision.kind === "approved") onApproved?.();
          }}
        />
      )}
    </div>
  );
}

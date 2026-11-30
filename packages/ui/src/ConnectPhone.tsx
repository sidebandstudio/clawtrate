// "Connect a phone" in Settings, Gateway (F-506; docs/design/setup.md §12). Before a code is made
// the screen says what the phone will be able to do; the host's own dialog says what holding the
// code means, and only on yes does the gateway make a limited code. The code is on screen only
// while this screen is open, in React state alone, and leaves it when it is used or expires.

import {
  gatewayStamp,
  INTERACTIVE_SCOPES,
  PHONE_CODE_HOLDING,
  type DeviceRequest,
  type GatewayStamp,
  type PhoneCode,
  type PhoneCodeUse,
} from "@clawtrate/core";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { toQR } from "toqr";
import { useBridge, useClawtrateState } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { CommandLine } from "./ConnectScreen.tsx";
import { ALLOWED_WORDS, DeviceRequestSheet } from "./DeviceApproval.tsx";
import { gatewayTitle } from "./format.ts";

/** What a phone connected with a limited code can do: the four our phone asks for. */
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
/** How often the screen asks whether the code was used. */
export const PHONE_CODE_POLL_MS = 2000;

const ADDRESS_WORDS: Record<PhoneCode["address"]["kind"], string> = {
  tailscale: "a Tailscale name",
  encrypted: "an encrypted address",
  local: "a local address that isn't encrypted until pairing",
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
  | { kind: "offer"; error: string | null }
  | { kind: "asking" }
  | { kind: "loopback" }
  | { kind: "made"; code: PhoneCode }
  | { kind: "expired" }
  | { kind: "used"; use: Extract<PhoneCodeUse, { used: true }>; removal: Removal };

export type Removal = "idle" | "removing" | "removed" | { failed: string };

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
  const [stamp] = useState<GatewayStamp>(() => gatewayStamp(connection));
  const [screen, setScreen] = useState<PhoneScreen>({ kind: "offer", error: null });
  const titleRef = useRef<HTMLHeadingElement>(null);
  // Only the newest ask's answer is taken: an answer for an earlier one is dropped.
  const asked = useRef(0);
  const gateway = gatewayTitle(connection);

  const make = () => {
    const ask = ++asked.current;
    setScreen({ kind: "asking" });
    bridge.invoke({ type: "makePhoneCode", stamp }).then(
      (answer) => {
        if (ask !== asked.current) return;
        if (answer.kind === "made") setScreen({ kind: "made", code: answer.code });
        else if (answer.kind === "loopback") setScreen({ kind: "loopback" });
        else if (answer.kind === "cancelled") setScreen({ kind: "offer", error: null });
        else setScreen({ kind: "offer", error: answer.message });
      },
      (error: unknown) => {
        if (ask !== asked.current) return;
        setScreen({
          kind: "offer",
          error: error instanceof Error ? error.message : String(error),
        });
      },
    );
  };

  // The code leaves the screen when it expires.
  const madeCode = screen.kind === "made" ? screen.code : null;
  useEffect(() => {
    if (!madeCode) return;
    const timer = setTimeout(
      () => setScreen((now) => (now.kind === "made" ? { kind: "expired" } : now)),
      Math.max(0, madeCode.expiresAtMs - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [madeCode]);

  // While it is shown, the gateway is asked whether it let a device in by the code alone.
  useEffect(() => {
    if (!madeCode) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = () => {
      bridge.invoke({ type: "readPhoneCodeUse", setupId: madeCode.setupId, stamp }).then(
        (use) => {
          if (stopped) return;
          if (use.used)
            setScreen((now) =>
              now.kind === "made" && now.code === madeCode
                ? { kind: "used", use, removal: "idle" }
                : now,
            );
          else timer = setTimeout(ask, PHONE_CODE_POLL_MS);
        },
        () => {
          if (!stopped) timer = setTimeout(ask, PHONE_CODE_POLL_MS);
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

  const remove = (deviceId: string) => {
    setScreen((now) => (now.kind === "used" ? { ...now, removal: "removing" } : now));
    bridge.invoke({ type: "removeDevice", deviceId, stamp }).then(
      () => setScreen((now) => (now.kind === "used" ? { ...now, removal: "removed" } : now)),
      (error: unknown) =>
        setScreen((now) =>
          now.kind === "used"
            ? {
                ...now,
                removal: { failed: error instanceof Error ? error.message : String(error) },
              }
            : now,
        ),
    );
  };

  return (
    <ConnectPhoneBody
      gateway={gateway}
      screen={screen}
      onMake={make}
      onRemove={remove}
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
  onClose,
  titleRef,
}: {
  gateway: string;
  screen: PhoneScreen;
  onMake: () => void;
  onRemove: (deviceId: string) => void;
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
            The phone will be able to
          </p>
          <ul className="device-allowed" aria-labelledby="phone-allowed">
            {PHONE_SCOPES.map((scope) => (
              <li key={scope}>{ALLOWED_WORDS[scope]}</li>
            ))}
          </ul>
          {screen.kind === "offer" && screen.error && (
            <p className="form-error" role="alert" data-testid="phone-error">
              Clawtrate couldn't make a code: {screen.error}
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
          <PhoneRequests />
        </>
      )}
      {screen.kind === "expired" && (
        <p role="status" data-testid="phone-expired">
          {EXPIRED_LINE}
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
          {typeof screen.removal === "object" && (
            <p className="form-error" role="alert">
              Clawtrate couldn't remove it: {screen.removal.failed} Remove it in Settings, Machines.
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
              if (screen.removal !== "removing") onRemove(screen.use.deviceId);
            }}
          >
            Remove it
          </button>
        )}
        {(screen.kind === "offer" ||
          screen.kind === "asking" ||
          screen.kind === "expired" ||
          screen.kind === "used") && (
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

/** The devices asking while the code is shown, each opening the approve sheet with its codes. */
function PhoneRequests() {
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
        <DeviceRequestSheet requestId={open} onClose={() => setOpen(null)} fallbackFocus={place} />
      )}
    </div>
  );
}

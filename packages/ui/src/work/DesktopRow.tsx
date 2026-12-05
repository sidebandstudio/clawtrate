// The gateway's own computer in the Computer tab (`desktop.ts` in core): one row with its name,
// one state word and, while it is watched, a small live picture. One press fills the window with
// that same picture, with one pill, Watching | Take control, and a way back. The picture is drawn
// by noVNC (MPL-2.0) on a channel to the host's observer (`DesktopChannel`).

import { MAX_SIGN_IN_BYTES, type ClawtrateBridge, type DesktopPane } from "@clawtrate/core";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { CollapseIcon } from "../icons.tsx";
import { DesktopChannel } from "./desktop-channel.ts";
import "./desktop.css";

/** The row's one state word; null while nothing is known yet. */
export function desktopWord(desktop: DesktopPane, working: boolean): string | null {
  switch (desktop.status) {
    case "unknown":
      return null;
    case "checking":
      return "Checking";
    case "off":
      return "Not set up";
    case "setting-up":
      return "Setting up";
    case "sign-in":
      return "Needs its login";
    case "connecting":
      return "Connecting";
    case "live":
    case "same-computer":
      return working ? "Working" : "Awake";
    case "unreachable":
      return "Can't reach it";
    case "needs-admin":
      return "Needs full control";
    case "read-only":
      return "Read-only";
  }
}

/** The part of noVNC's RFB client (MPL-2.0) used here. */
type RFBClient = EventTarget & {
  viewOnly: boolean;
  scaleViewport: boolean;
  resizeSession: boolean;
  focusOnClick: boolean;
  background: string;
  focus(): void;
  disconnect(): void;
};
type RFBConstructor = new (
  target: HTMLElement,
  channel: object,
  options: { shared: boolean },
) => RFBClient;
// @ts-expect-error noVNC ships no types: `RFBConstructor` is the part used here.
const loadRfb = (): Promise<{ default: RFBConstructor }> => import("@novnc/novnc");

/** One RFB client on the open observer, drawn into `target`; a new observer gets a new client. */
function useRfb(bridge: ClawtrateBridge, desktop: DesktopPane, target: HTMLElement | null) {
  const open = desktop.status === "connecting" || desktop.status === "live";
  const { n, control } = desktop;
  const client = useRef<RFBClient | null>(null);
  /** Counts the clients made: what waits for one (focus after Take control) runs again. */
  const [made, setMade] = useState(0);
  useEffect(() => {
    if (!open || !target || n === 0) return;
    let gone = false;
    let rfb: RFBClient | null = null;
    const channel = new DesktopChannel(bridge, n);
    void loadRfb().then(
      ({ default: RFB }) => {
        if (gone) return;
        rfb = new RFB(target, channel, { shared: true });
        rfb.viewOnly = !control;
        rfb.scaleViewport = true;
        rfb.resizeSession = false;
        rfb.focusOnClick = control;
        rfb.background = "transparent";
        // A computer that asks the viewer itself for a password isn't one this view signs in to.
        rfb.addEventListener("credentialsrequired", () => rfb?.disconnect());
        client.current = rfb;
        setMade((count) => count + 1);
      },
      () => channel.close(),
    );
    return () => {
      gone = true;
      if (client.current === rfb) client.current = null;
      rfb?.disconnect();
      channel.close();
    };
  }, [bridge, open, target, n, control]);
  return {
    made,
    focus: useCallback(() => client.current?.focus(), []),
    // The viewer measures its picture with any transform included: measured again once still.
    rescale: useCallback(() => {
      if (client.current) client.current.scaleViewport = true;
    }, []),
  };
}

const reduced = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * The picture grows from where it was, or shrinks back to it: transform only. `from` takes where
 * it is before it changes size; `settled` runs once it is still.
 */
function useGrow(element: HTMLElement | null, full: boolean, settled: () => void) {
  const before = useRef<DOMRect | null>(null);
  useLayoutEffect(() => {
    const from = before.current;
    before.current = null;
    if (!element || !from || reduced()) return;
    const after = element.getBoundingClientRect();
    if (after.width === 0 || after.height === 0) return;
    const dx = from.left - after.left;
    const dy = from.top - after.top;
    const sx = from.width / after.width;
    const sy = from.height / after.height;
    element
      .animate(
        [
          { transformOrigin: "0 0", transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
          { transformOrigin: "0 0", transform: "none" },
        ],
        { duration: 220, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      )
      .finished.then(settled, settled);
  }, [element, full, settled]);
  return () => {
    before.current = element?.getBoundingClientRect() ?? null;
  };
}

export type DesktopRowProps = {
  bridge: ClawtrateBridge;
  /** The computer's name: the gateway as this device names it. */
  name: string;
  desktop: DesktopPane;
  /** A `computer` call is running on it now. */
  working: boolean;
};

export function DesktopRow({ bridge, name, desktop, working }: DesktopRowProps) {
  const { status, control } = desktop;
  const open = status === "connecting" || status === "live";
  const [full, setFull] = useState(false);
  // The view ended or went elsewhere: back to the row.
  if (full && !open) setFull(false);
  const [picture, setPicture] = useState<HTMLDivElement | null>(null);
  const [screen, setScreen] = useState<HTMLDivElement | null>(null);
  const { made, focus, rescale } = useRfb(bridge, desktop, open ? screen : null);
  const from = useGrow(picture, full, rescale);
  const rowRef = useRef<HTMLButtonElement | null>(null);
  // "Not now" on the sign-in card: the row says so and asks nothing until it is pressed again.
  const [notNow, setNotNow] = useState(false);
  if (notNow && status !== "sign-in") setNotNow(false);
  const word = status === "sign-in" && notNow ? "Not signed in" : desktopWord(desktop, working);
  // One grey line: what a press will do before it changes the gateway, or what the card is for.
  const line =
    status === "off"
      ? "Press to show this computer's screen here. Turns on screen viewing on the gateway."
      : status === "sign-in" && !notNow
        ? "Shows this computer's screen while your bots work."
        : null;
  const send = (command: Parameters<ClawtrateBridge["send"]>[0]) =>
    void bridge.send(command).catch(() => {});

  // The full view opens in Watching, and leaving it always returns to Watching.
  const watchOnly = () => {
    if (control) send({ type: "desktopControl", control: false });
  };
  const close = () => {
    watchOnly();
    from();
    setFull(false);
    requestAnimationFrame(() => rowRef.current?.focus());
  };
  // Focus belongs to the picture: the way back is reached by the pointer, Tab and Escape, never
  // by a stray Enter.
  useEffect(() => {
    if (!full) return;
    picture?.focus();
  }, [full, picture]);
  useEffect(() => {
    // In control, keys go to the computer as soon as its client is there: no click first.
    if (full && control) focus();
  }, [full, control, focus, made]);
  useEffect(() => {
    // Escape returns only while watching: in control, it is the computer's key.
    if (!full || control) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  /** Tab stays in the full view: it never reaches the Work pane behind it. */
  const keepFocus = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    // The computer's own Tab, while in control, is the computer's.
    if (event.key !== "Tab" || event.defaultPrevented) return;
    const inside = [
      ...event.currentTarget.querySelectorAll<HTMLElement>("button, [tabindex]"),
    ].filter((each) => each.tabIndex >= 0);
    if (inside.length === 0) return;
    const at = inside.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey
      ? at <= 0
        ? inside.length - 1
        : at - 1
      : at < 0 || at === inside.length - 1
        ? 0
        : at + 1;
    event.preventDefault();
    inside[next]!.focus();
  };

  const pressable = status === "off" || status === "live" || (status === "sign-in" && notNow);
  const press = () => {
    if (status === "off") send({ type: "desktopSetUp" });
    else if (status === "sign-in") setNotNow(false);
    else if (status === "live") {
      watchOnly();
      from();
      setFull(true);
    }
  };
  // The small picture is there while the computer is watched; never of this same screen.
  const thumb = open;

  return (
    <div className="desktop-row" data-status={status} data-testid="desktop-row">
      {thumb && (
        <div className="desktop-thumb" aria-hidden={!full}>
          <div
            ref={setPicture}
            className="desktop-picture"
            data-full={full}
            data-live={status === "live"}
            {...(full
              ? {
                  role: "dialog",
                  "aria-modal": true,
                  "aria-label": name,
                  tabIndex: -1,
                  onKeyDown: keepFocus,
                }
              : {})}
          >
            <div
              ref={setScreen}
              className="desktop-screen"
              role="img"
              aria-label={`${name}'s screen`}
              // Watching, a press on the picture keeps focus on it (in control, the computer's).
              onPointerDown={() => {
                if (full && !control) picture?.focus();
              }}
            />
            {full && (
              <>
                <button
                  type="button"
                  className="icon-button desktop-back"
                  aria-label="Back"
                  title="Back"
                  onClick={close}
                >
                  <CollapseIcon />
                </button>
                <div className="desktop-pill" role="group" aria-label={`${name}'s screen`}>
                  <span className="desktop-pill-mark" data-control={control} aria-hidden="true" />
                  <button
                    type="button"
                    aria-pressed={!control}
                    onClick={() => send({ type: "desktopControl", control: false })}
                  >
                    Watching
                  </button>
                  <button
                    type="button"
                    aria-pressed={control}
                    // Only a live picture can be taken.
                    disabled={status !== "live"}
                    onClick={() => send({ type: "desktopControl", control: true })}
                  >
                    Take control
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
      <button
        ref={rowRef}
        type="button"
        className="desktop-row-press"
        disabled={!pressable}
        onClick={press}
        aria-label={word ? `${name}, ${word.toLowerCase()}` : name}
      >
        <span className="desktop-text">
          <span className="desktop-name">{name}</span>
          {line && (
            <small className="desktop-line" data-testid="desktop-line">
              {line}
            </small>
          )}
        </span>
        {word && (
          <span className="desktop-word" key={word} data-testid="desktop-word">
            {word}
          </span>
        )}
      </button>
      {status === "unreachable" && (
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => send({ type: "desktopRetry" })}
        >
          Retry
        </button>
      )}
      {status === "sign-in" && !notNow && (
        <SignIn
          name={name}
          password={desktop.asks === "password"}
          refused={desktop.refused}
          onSignIn={(signIn) => send(signIn)}
          onNotNow={() => {
            setNotNow(true);
            requestAnimationFrame(() => rowRef.current?.focus());
          }}
        />
      )}
    </div>
  );
}

/**
 * The computer's login, once. An account's goes only to the gateway, which signs in; a password
 * alone stays here, where this device signs in. Either is kept in this device's secure storage
 * (`desktopSignIns` in core), or only for this session on a device without one.
 */
function SignIn({
  name,
  password: passwordOnly,
  refused,
  onSignIn,
  onNotNow,
}: {
  name: string;
  /** The computer asks for its VNC password alone, not an account. */
  password: boolean;
  refused: boolean;
  onSignIn: (command: { type: "desktopSignIn"; username: string; password: string }) => void;
  onNotNow: () => void;
}) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [tooLong, setTooLong] = useState<"Account name" | "Password" | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  // Asked again after a refusal: the person is where the password goes.
  useEffect(() => {
    if (refused) passwordRef.current?.focus();
  }, [refused]);
  const note = tooLong
    ? `${tooLong} is too long.`
    : refused
      ? passwordOnly
        ? "That password didn't work."
        : "That account name or password didn't work."
      : null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if ((!passwordOnly && !username.trim()) || !password) return;
    const long = (text: string) => new TextEncoder().encode(text).length > MAX_SIGN_IN_BYTES;
    const which = long(username) ? "Account name" : long(password) ? "Password" : null;
    setTooLong(which);
    if (which) return;
    onSignIn({ type: "desktopSignIn", username: passwordOnly ? "" : username, password });
    setPassword("");
  };
  return (
    <form className="desktop-sign-in" onSubmit={submit} aria-label={`Sign in to ${name}`}>
      <p className="desktop-sign-in-why" data-testid="desktop-sign-in-why">
        {passwordOnly
          ? `${name} asks for its screen sharing password before it shares its screen. It stays here: this device signs in, and keeps it in its secure storage, or until Clawtrate quits where there is none.`
          : `${name} asks for a login before it shares its screen. It goes only to the gateway, and this device keeps it in its secure storage, or until Clawtrate quits where there is none.`}
      </p>
      {!passwordOnly && (
        <label className="field">
          <span className="desktop-field-label">Account name on {name}</span>
          <input
            className="input"
            name="desktop-account"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            aria-invalid={tooLong === "Account name" || undefined}
            placeholder="the short name you log in with"
            autoComplete="off"
            spellCheck={false}
          />
        </label>
      )}
      <label className="field">
        <span className="desktop-field-label">Password</span>
        <input
          ref={passwordRef}
          className="input"
          name="desktop-password"
          type="password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          autoComplete="off"
          aria-invalid={refused || tooLong === "Password" || undefined}
          aria-describedby={note ? "desktop-sign-in-note" : undefined}
        />
      </label>
      {note && (
        <p className="desktop-sign-in-note" id="desktop-sign-in-note" role="alert">
          {note}
        </p>
      )}
      <div className="desktop-sign-in-foot">
        <button
          type="button"
          className="button"
          data-variant="quiet"
          data-size="sm"
          onClick={onNotNow}
        >
          Not now
        </button>
        <button type="submit" className="button" data-size="sm" data-variant="primary">
          Sign in
        </button>
      </div>
    </form>
  );
}

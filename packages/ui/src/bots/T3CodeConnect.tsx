// T3 Code in Settings › Gateway (docs/design/bots.md section 16): one press connects it. Connect
// saves T3 Code's address on the gateway, switches its server on for every bot of the gateway while
// the person approves in their browser, and switches it off again at the first of: the sign-in
// proved, Cancel, the bound (`T3_WINDOW_MS`). The gateway runs the sign-in and keeps the token;
// Clawtrate itself never connects to T3 Code. Every press is bound to the gateway and connection
// the part was read on.

import {
  CONNECTION_CHANGED,
  signedIn,
  t3Address,
  type ConnectionState,
  type HostInfo,
  type T3AddressProblem,
  type T3CodeView,
  type T3Outcome,
} from "@clawtrate/core";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { sameShown, screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import { AdminBar } from "./parts.tsx";
import { OpenOpenClawUpdates, useUpdateLinkLine } from "./UpdateOpenClaw.tsx";

export const T3_ADDRESS_WORDS: Record<T3AddressProblem, string> = {
  empty: "Enter T3 Code's MCP URL.",
  "too-long": "That address is too long.",
  "not-an-address": "That isn't an address the gateway can use.",
  "not-secure": "Use an https address, or http on the gateway's own machine.",
  "not-plain": "Use the address alone, with no name, password, ? or #.",
};

/** What a refused write says, in a person's words. */
export function t3Refusal(outcome: Extract<T3Outcome, { status: "refused" }>): string {
  switch (outcome.reason) {
    case "address":
      return outcome.problem ? T3_ADDRESS_WORDS[outcome.problem] : T3_ADDRESS_WORDS.empty;
    case "theirs":
      return "A T3 Code server Clawtrate didn't add is on the gateway. Nothing changed.";
    case "nothing":
      return "T3 Code isn't on the gateway. Nothing changed.";
    case "no-hash":
      return "The gateway didn't say which version of its settings it read, so nothing was written.";
    case "no-receipts":
      return "This connection keeps no preferences on the gateway, so Clawtrate can't keep its record of T3 Code. Nothing changed.";
    case "gateway":
      return `The gateway refused it: ${outcome.message ?? "no reason given"}. Nothing changed.`;
  }
}

/** How a sign-in this screen ran ended, when it didn't end connected. */
export type T3Ended = "not-completed" | "unreachable";

export type T3Shown =
  | "not-connected"
  | "approving"
  | "on"
  | "connected"
  | "expired"
  | "not-completed"
  | "unreachable"
  | "needs-update"
  | "unapplied"
  | "theirs";

/**
 * The part's one state. Whenever the gateway has the server on, the state says it is on for every
 * bot: as this screen's own window while it runs, otherwise as it is, whoever switched it on.
 */
export function t3Shown(
  view: T3CodeView,
  now: number,
  approving: boolean,
  ended: T3Ended | null,
): T3Shown {
  if (view.on) return approving && view.entry === "ours" ? "approving" : "on";
  if (view.entry === "theirs") return "theirs";
  if (view.entry === "ours" && !view.applied) return "unapplied";
  if (view.entry === "ours" && view.signedInAt !== null)
    return signedIn(view, now) ? "connected" : "expired";
  if (view.linkSignIn === false) return "needs-update";
  return ended ?? "not-connected";
}

export const T3_STATE_WORDS: Record<T3Shown, string> = {
  "not-connected": "Not connected",
  approving: "Approve in your browser",
  on: "On for every bot",
  connected: "Connected",
  expired: "Sign-in expired",
  "not-completed": "Sign-in wasn't completed",
  unreachable: "Couldn't reach T3 Code at this address",
  "needs-update": "OpenClaw needs an update for this",
  unapplied: "Saved, not applied yet",
  theirs: "Added outside Clawtrate",
};

/** How often an open window asks whether its link was used. */
export const T3_CHECK_MS = 3_000;

/**
 * The window this app opened and is waiting on: its link and the read it was opened on. Kept
 * outside the part, so leaving Settings and coming back goes on asking.
 */
let waiting: { link: string; readOn: ShownStamp } | null = null;

export function T3CodeConnect({
  connection,
  info,
  announce,
}: {
  connection: ConnectionState;
  info: HostInfo;
  announce: (text: string) => void;
}) {
  const bridge = useBridge();
  const openUpdates = useContext(OpenOpenClawUpdates);
  const updateLine = useUpdateLinkLine();
  const [view, setView] = useState<T3CodeView | null>(null);
  // Where the view shown was read: a press goes only to that gateway, on that connection.
  const [readOn, setReadOn] = useState<ShownStamp | null>(null);
  const [readFailed, setReadFailed] = useState<string | null>(null);
  // The address field shows only after a press that couldn't reach T3 Code, holding what was tried.
  const [address, setAddress] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [approving, setApproving] = useState(waiting !== null);
  const [ended, setEnded] = useState<T3Ended | null>(null);
  // When the part was opened: a sign-in's 30 days are counted to it.
  const [openedAt] = useState(Date.now);
  const field = useRef<HTMLInputElement>(null);
  const checking = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const connected = connection.status === "connected";
  const admin = connected && connection.canAdmin && !info.readOnly;

  // Its answer, or why there is none, replaces what was shown; nothing is set before it comes.
  const read = useCallback(() => {
    const stamp = shownStamp(bridge.getState().connection);
    bridge.invoke({ type: "readT3Code" }).then(
      (next) => {
        if (!mounted.current) return;
        setReadFailed(null);
        setView(next);
        setReadOn(stamp);
        if (!next.on && waiting) {
          waiting = null;
          setApproving(false);
        }
      },
      (error: unknown) =>
        mounted.current && setReadFailed(error instanceof Error ? error.message : String(error)),
    );
  }, [bridge]);
  useEffect(() => {
    if (connected) read();
  }, [connected, read, connection.gatewayUrl, connection.connectedAt, connection.target]);

  const stop = useCallback(() => {
    waiting = null;
    if (mounted.current) setApproving(false);
  }, []);

  /** Whether the window's link was used yet: asked on a timer and when the app comes back. */
  const check = useCallback(async () => {
    const open = waiting;
    if (!open || checking.current) return;
    checking.current = true;
    try {
      const out = await bridge.invoke({
        type: "checkT3SignIn",
        link: open.link,
        stamp: await screenStamp(bridge, open.readOn),
      });
      if (out.status === "waiting") return;
      stop();
      if (!mounted.current) return;
      if (out.view) setView(out.view);
      else read();
      if (out.status === "connected") {
        setEnded(null);
        announce("T3 Code is connected.");
      } else setEnded(out.status === "ended" ? null : "not-completed");
    } catch (error) {
      stop();
      if (!mounted.current) return;
      setProblem(error instanceof Error ? error.message : String(error));
      read();
    } finally {
      checking.current = false;
    }
  }, [bridge, read, stop, announce]);
  useEffect(() => {
    if (!approving) return;
    const timer = setInterval(() => void check(), T3_CHECK_MS);
    const back = () => {
      if (document.visibilityState === "visible") void check();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [approving, check]);

  if (!connected) return null;

  /** A press: only on the connection the part was read on, and only to that gateway. */
  const pressStamp = async () => {
    setProblem(null);
    const now = shownStamp(bridge.getState().connection);
    if (!readOn || !sameShown(readOn, now)) {
      setProblem(CONNECTION_CHANGED);
      read();
      return null;
    }
    return { stamp: await screenStamp(bridge, readOn), shown: readOn };
  };

  const connect = async () => {
    const typed = address ?? (view?.entry === "ours" ? view.url : null) ?? info.t3CodeAddress;
    if (!typed) {
      setAddress("");
      setTimeout(() => field.current?.focus(), 0);
      return;
    }
    const checked = t3Address(typed);
    if ("problem" in checked) {
      setAddress(typed);
      setProblem(T3_ADDRESS_WORDS[checked.problem]);
      field.current?.focus();
      return;
    }
    setBusy(true);
    setEnded(null);
    try {
      const pressed = await pressStamp();
      if (!pressed) return;
      const out = await bridge.invoke({
        type: "connectT3Code",
        address: checked.url,
        stamp: pressed.stamp,
      });
      if (!mounted.current) return;
      if (out.status === "stopped") {
        const outcome = out.outcome;
        if (outcome.status === "refused") setProblem(t3Refusal(outcome));
        read();
        return;
      }
      if (out.view) setView(out.view);
      if (out.status === "unreachable") {
        setAddress(checked.url);
        setEnded("unreachable");
        return;
      }
      if (out.status === "link") {
        setAddress(null);
        waiting = { link: out.link, readOn: pressed.shown };
        setApproving(true);
        window.open(out.link, "_blank", "noopener,noreferrer");
        return;
      }
      setEnded(out.status === "connected" ? null : "not-completed");
      if (out.status === "connected") announce("T3 Code is connected.");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      read();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  /** Cancel, or Turn off: the server switched off, read back. */
  const switchOff = async () => {
    setBusy(true);
    try {
      const pressed = await pressStamp();
      if (!pressed) return;
      stop();
      const out = await bridge.invoke({ type: "endT3SignIn", stamp: pressed.stamp });
      if (!mounted.current) return;
      if (out.status === "refused") setProblem(t3Refusal(out));
      if (out.view) setView(out.view);
      else read();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      read();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    try {
      const pressed = await pressStamp();
      if (!pressed) return;
      const out = await bridge.invoke({ type: "disconnectT3Code", stamp: pressed.stamp });
      if (!mounted.current) return;
      if (out.status === "refused") setProblem(t3Refusal(out));
      else if (out.status === "done") announce("T3 Code is disconnected.");
      if (out.view) setView(out.view);
      else read();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const shown = view ? t3Shown(view, openedAt, approving, ended) : null;
  const noReceipts = view?.entry === "none" && !view.receipts;
  const canConnect =
    shown === "not-connected" ||
    shown === "expired" ||
    shown === "not-completed" ||
    shown === "unreachable";
  const ours = view?.entry === "ours";

  return (
    <section className="t3-connect" aria-labelledby="t3-connect-title" data-testid="t3-connect">
      <h4 className="b-group" id="t3-connect-title">
        T3 Code
      </h4>
      <p className="t3-connect-state" data-testid="t3-state" data-state={shown ?? undefined}>
        <span key={shown ?? "reading"} className="t3-connect-words">
          {shown ? T3_STATE_WORDS[shown] : readFailed ? "Couldn't read" : "Reading…"}
        </span>
      </p>
      {shown === "approving" && (
        <p className="settings-note" data-testid="t3-window">
          On for every bot until then.
        </p>
      )}
      {readFailed && (
        <p className="form-error" role="alert">
          Couldn't read the gateway's settings: {readFailed}{" "}
          <button type="button" className="button" data-size="sm" onClick={read}>
            Try again
          </button>
        </p>
      )}
      {view?.entry === "theirs" && view.url && (
        <p className="b-wrap-value mono" data-testid="t3-url">
          {view.url}
        </p>
      )}
      {noReceipts && (
        <p className="settings-note" data-testid="t3-no-receipts">
          This connection keeps no preferences on the gateway, so Clawtrate can't connect T3 Code
          from here.
        </p>
      )}
      {!admin && view?.entry !== "theirs" && (
        <AdminBar
          connection={connection}
          info={info}
          need={
            ours ? "Changing T3 Code needs admin access." : "Connecting T3 Code needs admin access."
          }
        />
      )}
      {shown === "needs-update" && openUpdates && updateLine !== null && (
        <div className="settings-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            data-testid="t3-update"
            onClick={openUpdates}
          >
            Update OpenClaw
          </button>
        </div>
      )}
      {canConnect && (
        <form
          className="t3-connect-form"
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
        >
          {address !== null && (
            <input
              ref={field}
              id="t3-address"
              className="input mono"
              aria-label="T3 Code's MCP URL"
              value={address}
              spellCheck={false}
              autoComplete="off"
              disabled={!admin || busy || noReceipts}
              aria-invalid={problem !== null}
              aria-describedby={problem ? "t3-address-error" : undefined}
              onChange={(event) => setAddress(event.target.value)}
            />
          )}
          <button
            type="submit"
            className="button"
            data-variant="primary"
            data-size="sm"
            disabled={!admin || busy || noReceipts}
          >
            {busy
              ? "Connecting…"
              : shown === "not-connected" || shown === "unreachable"
                ? "Connect T3 Code"
                : "Connect again"}
          </button>
        </form>
      )}
      {(shown === "approving" || (shown === "on" && ours)) && admin && (
        <div className="settings-actions">
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={busy}
            onClick={() => void switchOff()}
          >
            {shown === "approving" ? "Cancel" : "Turn off"}
          </button>
        </div>
      )}
      {shown === "unapplied" && (
        <div className="settings-actions">
          <button type="button" className="button" data-size="sm" onClick={read}>
            Read again
          </button>
        </div>
      )}
      {shown === "connected" && admin && (
        <div className="settings-actions">
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="sm"
            disabled={busy}
            onClick={() => void disconnect()}
          >
            {busy ? "Disconnecting…" : "Disconnect T3 Code"}
          </button>
        </div>
      )}
      {problem && (
        <p className="b-field-error" id="t3-address-error" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}

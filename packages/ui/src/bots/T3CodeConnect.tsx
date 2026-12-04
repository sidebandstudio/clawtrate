// T3 Code, a page of Settings › Gateway (docs/design/bots.md section 16): one press connects it. Connect
// saves T3 Code's address on the gateway, switches its server on for every bot of the gateway while
// the person approves in their browser, and switches it off again at the first of: the sign-in
// proved, Cancel, the bound (`T3_WINDOW_MS`). The engine runs that window (`t3-sign-in.ts`); this
// part shows its state (`ClawtrateState.t3Code`), which is what the gateway holds now. The gateway
// runs the sign-in and keeps the token; Clawtrate itself never connects to T3 Code. Every press is
// bound to the gateway and connection the part was read on.

import {
  CONNECTION_CHANGED,
  initialT3Code,
  signedIn,
  t3Address,
  type ConnectionState,
  type GatewayStamp,
  type HostInfo,
  type T3AddressProblem,
  type T3CodeState,
  type T3CodeView,
  type T3Outcome,
} from "@clawtrate/core";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useNow } from "../StatusLine.tsx";
import { sameShown, screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import { AdminBar } from "./parts.tsx";
import { OpenOpenClawUpdates, useUpdateLinkLine } from "./UpdateOpenClaw.tsx";

export const T3_ADDRESS_WORDS: Record<T3AddressProblem, string> = {
  empty: "Enter T3 Code's MCP URL.",
  "own-port": "A development build never uses T3 Code's own port.",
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

/** How this run's last attempt ended, when it ended without a sign-in. */
export type T3Ended = T3CodeState["ended"];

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
  ended: T3Ended,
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
  approving: "On for every bot until you approve",
  on: "On for every bot",
  connected: "Connected",
  expired: "Sign-in expired",
  "not-completed": "Sign-in wasn't completed",
  unreachable: "Couldn't reach T3 Code at this address",
  "needs-update": "OpenClaw needs an update for this",
  unapplied: "Saved, not applied yet",
  theirs: "Added outside Clawtrate",
};

/** The Gateway row's value: the state in a word or two; the page says it whole. */
const T3_ROW_WORDS: Record<T3Shown, string> = {
  "not-connected": "Not connected",
  approving: "Waiting for you",
  on: "On",
  connected: "Connected",
  expired: "Sign-in expired",
  "not-completed": "Not finished",
  unreachable: "Can't reach it",
  "needs-update": "Needs an update",
  unapplied: "Not applied yet",
  theirs: "Added elsewhere",
};

/**
 * T3 Code's state for the Gateway's row, read from the gateway while the Gateway is shown; null
 * while not connected, where the row isn't offered.
 */
export function useT3CodeWord(connection: ConnectionState, shown: boolean): string | null {
  const bridge = useBridge();
  const { view, readFailed, waiting, ended } = useClawtrateState().t3Code ?? initialT3Code;
  const now = useNow(view?.signedInAt != null);
  const connected = connection.status === "connected";
  useEffect(() => {
    if (shown && connected) bridge.invoke({ type: "readT3Code" }).catch(() => {});
  }, [shown, connected, bridge, connection.gatewayUrl, connection.connectedAt, connection.target]);
  if (!connected) return null;
  if (readFailed) return "Couldn't read";
  return view ? T3_ROW_WORDS[t3Shown(view, now, waiting, ended)] : "Reading…";
}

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
  const t3 = useClawtrateState().t3Code ?? initialT3Code;
  const { view, readFailed, waiting, ended, tried } = t3;
  // Where the view shown was read: a press goes only to that gateway, on that connection.
  const [readOn, setReadOn] = useState<ShownStamp | null>(null);
  // The field shows only after a press that couldn't reach T3 Code, holding what was tried.
  const [typed, setTyped] = useState<string | null>(null);
  const address = typed ?? (ended === "unreachable" ? tried : null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const connected = connection.status === "connected";
  const admin = connected && connection.canAdmin && !info.readOnly;
  // A sign-in's 30 days are counted on a running clock.
  const now = useNow(view?.signedInAt != null);

  const read = useCallback(() => {
    const stamp = shownStamp(bridge.getState().connection);
    bridge.invoke({ type: "readT3Code" }).then(
      () => mounted.current && setReadOn(stamp),
      () => {},
    );
  }, [bridge]);
  useEffect(() => {
    if (connected) read();
  }, [connected, read, connection.gatewayUrl, connection.connectedAt, connection.target]);

  // The app comes back to the front: an open window asks at once whether its link was used.
  useEffect(() => {
    if (!waiting || !readOn) return;
    const back = () => {
      if (document.visibilityState !== "visible") return;
      void screenStamp(bridge, readOn)
        .then((stamp) => bridge.invoke({ type: "checkT3SignIn", stamp }))
        .catch(() => {});
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [waiting, readOn, bridge]);

  const shown = view ? t3Shown(view, now, waiting, ended) : null;
  const before = useRef(shown);
  useEffect(() => {
    if (before.current !== "connected" && before.current !== null && shown === "connected")
      announce("T3 Code is connected.");
    before.current = shown;
  }, [shown, announce]);

  if (!connected) return null;

  /** A press: only on the connection the part was read on, and only to that gateway. */
  const pressStamp = async () => {
    setProblem(null);
    const current = shownStamp(bridge.getState().connection);
    if (!readOn || !sameShown(readOn, current)) {
      setProblem(CONNECTION_CHANGED);
      read();
      return null;
    }
    return screenStamp(bridge, readOn);
  };

  /** One press, its refusal said in a person's words; what is shown comes from the engine. */
  const press = async (run: (stamp: GatewayStamp) => Promise<T3Outcome | null>) => {
    setBusy(true);
    try {
      const stamp = await pressStamp();
      if (!stamp) return;
      const outcome = await run(stamp);
      if (outcome?.status === "refused" && mounted.current) setProblem(t3Refusal(outcome));
    } catch (error) {
      if (mounted.current) setProblem(error instanceof Error ? error.message : String(error));
      read();
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const connect = async () => {
    const chosen = address ?? (view?.entry === "ours" ? view.url : null) ?? info.t3CodeAddress;
    if (!chosen) {
      setTyped("");
      setTimeout(() => field.current?.focus(), 0);
      return;
    }
    const checked = t3Address(chosen);
    if ("problem" in checked) {
      setTyped(chosen);
      setProblem(T3_ADDRESS_WORDS[checked.problem]);
      field.current?.focus();
      return;
    }
    // What the person typed stays until an attempt opens with it: a failed Connect keeps it.
    await press(async (stamp) => {
      const out = await bridge.invoke({ type: "connectT3Code", address: checked.url, stamp });
      if (out.status === "link") {
        if (mounted.current) setTyped(null);
        window.open(out.link, "_blank", "noopener,noreferrer");
      }
      if (out.status !== "stopped") return null;
      if (out.outcome.status === "refused" && out.outcome.reason === "address") setTyped(chosen);
      return out.outcome;
    });
  };

  const switchOff = () => press((stamp) => bridge.invoke({ type: "endT3SignIn", stamp }));
  const disconnect = () =>
    press(async (stamp) => {
      const out = await bridge.invoke({ type: "disconnectT3Code", stamp });
      if (out.status === "done") announce("T3 Code is disconnected.");
      return out;
    });

  const noReceipts = view?.entry === "none" && !view.receipts;
  const canConnect =
    !readFailed &&
    (shown === "not-connected" ||
      shown === "expired" ||
      shown === "not-completed" ||
      shown === "unreachable");
  const ours = view?.entry === "ours";
  const actions = !readFailed;

  return (
    <section className="t3-connect" aria-labelledby="b-section-title" data-testid="t3-connect">
      <p className="t3-connect-state" data-testid="t3-state" data-state={shown ?? undefined}>
        <span key={readFailed ? "failed" : (shown ?? "reading")} className="t3-connect-words">
          {readFailed ? "Couldn't read" : shown ? T3_STATE_WORDS[shown] : "Reading…"}
        </span>
      </p>
      {shown === "approving" && actions && (
        <p className="settings-note" data-testid="t3-window">
          Choose Full access in T3 Code, then approve.
        </p>
      )}
      {readFailed && (
        <div className="settings-actions">
          <button type="button" className="button" data-size="sm" onClick={read}>
            Try again
          </button>
        </div>
      )}
      {actions && view?.entry === "theirs" && view.url && (
        <p className="b-wrap-value mono" data-testid="t3-url">
          {view.url}
        </p>
      )}
      {actions && noReceipts && (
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
      {actions && shown === "needs-update" && openUpdates && updateLine !== null && (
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
              onChange={(event) => setTyped(event.target.value)}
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
      {actions && (shown === "approving" || (shown === "on" && ours)) && admin && (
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
      {actions && shown === "unapplied" && (
        <div className="settings-actions">
          <button type="button" className="button" data-size="sm" onClick={read}>
            Read again
          </button>
        </div>
      )}
      {actions && shown === "connected" && admin && (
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

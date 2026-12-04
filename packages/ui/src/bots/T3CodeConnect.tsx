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
  t3Address,
  type ConnectionState,
  type GatewayStamp,
  type HostInfo,
  type T3Outcome,
} from "@clawtrate/core";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { useNow } from "../StatusLine.tsx";
import { sameShown, screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import {
  T3_ADDRESS_WORDS,
  T3_STATE_WORDS,
  t3Refusal,
  t3Shown,
  type T3Shown,
} from "./t3-code-words.ts";
import { AdminBar } from "./parts.tsx";
import { OpenOpenClawUpdates, useUpdateLinkLine } from "./UpdateOpenClaw.tsx";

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
  const { view, readFailed, waiting, ended, tried, away } = t3;
  // Where the view shown was read: a press goes only to that gateway, on that connection.
  const [readOn, setReadOn] = useState<ShownStamp | null>(null);
  // The field shows only after a press that couldn't reach T3 Code, holding what was tried; on a
  // gateway not known to be on this computer, after any press that didn't connect.
  const [typed, setTyped] = useState<string | null>(null);
  const address = typed ?? (ended === "unreachable" || away ? tried : null);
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

  // The page's own read while it is out: a press made before it lands waits for it.
  const reading = useRef<Promise<ShownStamp | null> | null>(null);
  const read = useCallback(() => {
    const stamp = shownStamp(bridge.getState().connection);
    const out: Promise<ShownStamp | null> = bridge.invoke({ type: "readT3Code" }).then(
      () => {
        if (mounted.current) setReadOn(stamp);
        return stamp;
      },
      () => null,
    );
    reading.current = out;
    void out.then(() => {
      if (reading.current === out) reading.current = null;
    });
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
    // Pressed before the page's own read landed (opened from the Gateway's row): the button
    // shows it working until the read is in, then the press goes on.
    const on = readOn ?? (reading.current ? await reading.current : null);
    const current = shownStamp(bridge.getState().connection);
    if (!on || !sameShown(on, current)) {
      setProblem(CONNECTION_CHANGED);
      read();
      return null;
    }
    return screenStamp(bridge, on);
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
      const out = await bridge.invoke({
        type: "connectT3Code",
        address: checked.url,
        stamp,
        // Not from the field: the address saved or offered, which the engine may choose past.
        ...(address === null ? { remembered: true as const } : {}),
      });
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
          {address !== null && away && (
            <p className="settings-note" id="t3-address-hint">
              Enter the address of T3 Code on the gateway's computer.
            </p>
          )}
          {address !== null && (
            <input
              ref={field}
              id="t3-address"
              className="input mono"
              aria-label="T3 Code's MCP URL"
              placeholder={away ? "https://t3.example.net" : undefined}
              value={address}
              spellCheck={false}
              autoComplete="off"
              disabled={!admin || busy || noReceipts}
              aria-invalid={problem !== null}
              aria-describedby={
                [problem && "t3-address-error", away && "t3-address-hint"]
                  .filter(Boolean)
                  .join(" ") || undefined
              }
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

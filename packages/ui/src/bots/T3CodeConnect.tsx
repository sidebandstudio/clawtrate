// T3 Code in Settings › Gateway (docs/design/bots.md section 16): saving T3 Code's address on the
// gateway is the one choice, and Disconnect takes it out. The person gives the address T3 Code
// shows as its MCP URL; the gateway keeps it with the server switched off, so no bot can reach T3
// Code from it. Clawtrate itself never connects to T3 Code. Every press is bound to the gateway and
// connection the part was read on.

import {
  CONNECTION_CHANGED,
  t3Address,
  type ConnectionState,
  type HostInfo,
  type T3AddressProblem,
  type T3CodeView,
  type T3Outcome,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBridge } from "../bridge.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { sameShown, screenStamp, shownStamp, type ShownStamp } from "../stamp.ts";
import { AdminBar } from "./parts.tsx";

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

/** The part's state, in a few words. */
export function t3State(view: T3CodeView): string {
  if (view.entry === "none") return "Not connected";
  if (view.entry === "theirs") return "Added outside Clawtrate";
  return view.applied ? "Saved" : "Saved, not applied yet";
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
  const [view, setView] = useState<T3CodeView | null>(null);
  // Where the view shown was read: a press goes only to that gateway, on that connection.
  const [readOn, setReadOn] = useState<ShownStamp | null>(null);
  const [readFailed, setReadFailed] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<string | null>(null);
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

  // Its answer, or why there is none, replaces what was shown; nothing is set before it comes.
  const read = useCallback(() => {
    const stamp = shownStamp(bridge.getState().connection);
    bridge.invoke({ type: "readT3Code" }).then(
      (next) => {
        if (!mounted.current) return;
        setReadFailed(null);
        setView(next);
        setReadOn(stamp);
      },
      (error: unknown) =>
        mounted.current && setReadFailed(error instanceof Error ? error.message : String(error)),
    );
  }, [bridge]);
  useEffect(() => {
    if (connected) read();
  }, [connected, read, connection.gatewayUrl, connection.connectedAt, connection.target]);

  if (!connected) return null;

  const settle = (outcome: T3Outcome, done: string): boolean => {
    if (outcome.status === "refused") {
      setProblem(t3Refusal(outcome));
      return false;
    }
    if (outcome.view) setView(outcome.view);
    if (outcome.status === "changed") {
      setLine("The gateway's settings changed meanwhile. They show as they are now.");
      return false;
    }
    if (outcome.status === "unsure") {
      setLine("The gateway's answer was lost. This shows what it holds now.");
      return false;
    }
    if (outcome.status === "unrecorded") {
      setLine(
        "Saved on the gateway, but Clawtrate couldn't keep its record of it, so it shows as added outside Clawtrate.",
      );
      return false;
    }
    if (outcome.status === "saved") {
      setLine("Saved. The gateway hasn't applied it yet.");
      return false;
    }
    setLine(done);
    announce(done);
    return true;
  };

  /** One press: only on the connection the part was read on, and only to that gateway. */
  const run = async (
    action: (stamp: Awaited<ReturnType<typeof screenStamp>>) => Promise<T3Outcome>,
    done: string,
  ) => {
    setProblem(null);
    setLine(null);
    const now = shownStamp(bridge.getState().connection);
    if (!readOn || !sameShown(readOn, now)) {
      setProblem(CONNECTION_CHANGED);
      read();
      return false;
    }
    setBusy(true);
    try {
      return settle(await action(await screenStamp(bridge, readOn)), done);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      if (mounted.current) setBusy(false);
    }
  };

  const connect = async (url: string) => {
    const checked = t3Address(url);
    if ("problem" in checked) {
      setProblem(T3_ADDRESS_WORDS[checked.problem]);
      field.current?.focus();
      return;
    }
    const ok = await run(
      (stamp) => bridge.invoke({ type: "connectT3Code", address: checked.url, stamp }),
      "T3 Code's address is saved on the gateway.",
    );
    if (ok) setAddress("");
    else field.current?.focus();
  };
  const disconnect = () =>
    run(
      (stamp) => bridge.invoke({ type: "disconnectT3Code", stamp }),
      "T3 Code's address is taken off the gateway.",
    );

  const noReceipts = view?.entry === "none" && !view.receipts;

  return (
    <section className="t3-connect" aria-labelledby="t3-connect-title" data-testid="t3-connect">
      <h4 className="b-group" id="t3-connect-title">
        T3 Code
      </h4>
      <dl className="facts">
        <div>
          <dt>State</dt>
          <dd data-testid="t3-state">
            {view ? t3State(view) : readFailed ? "Couldn't read" : "Reading…"}
          </dd>
        </div>
        {view?.url && view.entry !== "none" && (
          <div>
            <dt>MCP URL</dt>
            <dd className="b-wrap-value mono" data-testid="t3-url">
              {view.url}
            </dd>
          </div>
        )}
      </dl>
      {readFailed && (
        <p className="form-error" role="alert">
          Couldn't read the gateway's settings: {readFailed}{" "}
          <button type="button" className="button" data-size="sm" onClick={read}>
            Try again
          </button>
        </p>
      )}
      {view?.entry === "theirs" && (
        <p className="settings-note" data-testid="t3-theirs">
          This T3 Code server was added outside Clawtrate. Clawtrate leaves it as it is.
        </p>
      )}
      {view?.entry === "ours" && view.applied && (
        <>
          <p className="settings-note" data-testid="t3-saved">
            Saved on the gateway and switched off. No bot can use T3 Code yet.{" "}
            <InfoTip id="t3-saved-note" about="T3 Code on the gateway" />
          </p>
          <InfoCard id="t3-saved-note">
            The gateway keeps T3 Code's address with its server switched off, so no bot can reach T3
            Code from it, and the gateway doesn't sign in to it yet. Nothing is sent to T3 Code from
            here.
          </InfoCard>
        </>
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
            view?.entry === "ours"
              ? "Disconnecting T3 Code needs admin access."
              : "Connecting T3 Code needs admin access."
          }
        />
      )}
      {(!view || view.entry === "none") && (
        <form
          className="t3-connect-form"
          onSubmit={(event) => {
            event.preventDefault();
            void connect(address);
          }}
        >
          <label className="b-hint" htmlFor="t3-address">
            MCP URL <InfoTip id="t3-address-note" about="T3 Code's MCP URL" />
          </label>
          <InfoCard id="t3-address-note">
            Copy it from T3 Code: Settings, Sharing &amp; access. The gateway uses this address, so
            write it as the gateway's machine reaches T3 Code: https, or http on that machine.
            Nothing is sent to T3 Code from here.
          </InfoCard>
          <div className="t3-connect-row">
            <input
              ref={field}
              id="t3-address"
              className="input mono"
              value={address}
              placeholder="https://code.example.net/mcp"
              spellCheck={false}
              autoComplete="off"
              disabled={!admin || busy || !view || noReceipts}
              aria-invalid={problem !== null}
              aria-describedby={problem ? "t3-address-error" : undefined}
              onChange={(event) => setAddress(event.target.value)}
            />
            <button
              type="submit"
              className="button"
              data-variant="primary"
              data-size="sm"
              disabled={!admin || busy || !view || noReceipts}
            >
              {busy ? "Connecting…" : "Connect"}
            </button>
          </div>
        </form>
      )}
      {problem && (
        <p className="b-field-error" id="t3-address-error" role="alert">
          {problem}
        </p>
      )}
      {view?.entry === "ours" && (
        <div className="settings-actions">
          {!view.applied && (
            <button type="button" className="button" data-size="sm" onClick={read}>
              Read again
            </button>
          )}
          {admin && (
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
          )}
        </div>
      )}
      {line && (
        <p className="settings-note" role="status" data-testid="t3-line">
          {line}
        </p>
      )}
    </section>
  );
}

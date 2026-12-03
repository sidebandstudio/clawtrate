// T3 Code in Settings › Gateway (docs/design/bots.md section 16): connecting T3 Code to the
// gateway is the one choice, and disconnecting takes it out. The person gives the address T3 Code
// shows as its MCP URL, the gateway signs in to T3 Code on its own page, and the person approves
// on T3 Code's page. Clawtrate itself never connects to T3 Code, and can't see the gateway's
// sign-in: what it says of it is what it observed of T3 Code calls (`observedT3Call`).

import {
  selectMessageCards,
  t3Address,
  T3_SERVER,
  type ClawtrateState,
  type ConnectionState,
  type HostInfo,
  type T3AddressProblem,
  type T3CodeView,
  type T3Outcome,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { AdminBar } from "./parts.tsx";

export const T3_ADDRESS_WORDS: Record<T3AddressProblem, string> = {
  empty: "Enter T3 Code's MCP URL.",
  "too-long": "That address is too long.",
  "not-an-address": "That isn't an address the gateway can use.",
  "not-secure": "Use an https address, or http on the gateway's own machine.",
};

/** The latest T3 Code call through the gateway's `t3code` server that Clawtrate has seen. */
export function observedT3Call(
  state: Pick<ClawtrateState, "transcripts" | "bots">,
): { worked: boolean; at: number; bot: string; error: string | null } | null {
  let latest: { worked: boolean; at: number; bot: string; error: string | null } | null = null;
  for (const [key, transcript] of Object.entries(state.transcripts)) {
    const cards = selectMessageCards(transcript, { mcpTools: transcript.mcpTools ?? {} });
    for (const card of cards.mcpCalls) {
      if (!card.codingAgent || card.server !== T3_SERVER) continue;
      if (card.state !== "returned" && card.state !== "failed") continue;
      const at = card.endedAt ?? 0;
      if (latest && latest.at >= at) continue;
      const botId = /^agent:([^:]+):/.exec(key)?.[1] ?? "";
      latest = {
        worked: card.state === "returned",
        at,
        bot: state.bots.find((bot) => bot.id === botId)?.name ?? "A bot",
        error: card.error,
      };
    }
  }
  return latest;
}

/**
 * The gateway's own page where it signs in to tool servers: the address Clawtrate reaches the
 * gateway at, over http(s), with the page's path from the gateway's settings.
 */
export function gatewaySignInPage(gatewayUrl: string | null, path: string | null): string | null {
  if (!gatewayUrl || !path) return null;
  try {
    const url = new URL(gatewayUrl);
    if (url.protocol !== "ws:" && url.protocol !== "wss:") return null;
    url.protocol = url.protocol === "wss:" ? "https:" : "http:";
    url.pathname = path;
    url.search = "";
    url.hash = "";
    return url.toString();
  } catch {
    return null;
  }
}

const clock = (at: number) =>
  new Date(at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

type Line = { text: string; undo?: { label: string; run: () => void } } | null;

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
  const state = useClawtrateState();
  const [view, setView] = useState<T3CodeView | null>(null);
  const [readFailed, setReadFailed] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [line, setLine] = useState<Line>(null);
  const field = useRef<HTMLInputElement>(null);
  const mounted = useRef(true);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const connected = connection.status === "connected";
  const admin = connected && connection.canAdmin && !info.readOnly;

  // Its answer, or why there is none, replaces what was shown; nothing is set before it comes.
  const read = useCallback(() => {
    bridge.invoke({ type: "readT3Code" }).then(
      (next) => {
        if (!mounted.current) return;
        setReadFailed(null);
        setView(next);
      },
      (error: unknown) =>
        mounted.current && setReadFailed(error instanceof Error ? error.message : String(error)),
    );
  }, [bridge]);
  useEffect(() => {
    if (connected) read();
  }, [connected, read, connection.gatewayUrl]);

  if (!connected) return null;

  const settle = (outcome: T3Outcome, done: string, undo?: () => void): boolean => {
    if (outcome.status === "refused") {
      setProblem(
        outcome.reason === "address" && outcome.problem
          ? T3_ADDRESS_WORDS[outcome.problem]
          : outcome.reason === "too-many-bots"
            ? "The gateway has more bots than one change can cover. Nothing changed."
            : outcome.reason === "theirs"
              ? "A T3 Code server Clawtrate didn't add is on the gateway. Nothing changed."
              : `The gateway refused it: ${outcome.message ?? "no reason given"}. Nothing changed.`,
      );
      return false;
    }
    if (outcome.view) setView(outcome.view);
    if (outcome.status === "changed") {
      setLine({ text: "The gateway's settings changed meanwhile. They show as they are now." });
      return false;
    }
    if (outcome.status === "unsure") {
      setLine({ text: "The gateway's answer was lost. This shows what it holds now." });
      return false;
    }
    if (outcome.status === "saved") {
      setLine({ text: "Saved. The gateway hasn't applied it yet." });
      return false;
    }
    setLine({ text: done, ...(undo ? { undo: { label: "Undo", run: undo } } : {}) });
    announce(done);
    return true;
  };

  const run = async (action: () => Promise<T3Outcome>, done: string, undo?: () => void) => {
    setBusy(true);
    setProblem(null);
    setLine(null);
    try {
      return settle(await action(), done, undo);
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
      () => bridge.invoke({ type: "connectT3Code", address: checked.url }),
      "T3 Code is connected to the gateway.",
      () => void disconnect(checked.url),
    );
    if (ok) setAddress("");
    else field.current?.focus();
  };
  const disconnect = (url: string | null) =>
    run(
      () => bridge.invoke({ type: "disconnectT3Code" }),
      "T3 Code is disconnected from the gateway.",
      url ? () => void connect(url) : undefined,
    );

  const page = gatewaySignInPage(connection.gatewayUrl, view?.signInPath ?? null);
  const seen = view?.entry === "ours" ? observedT3Call(state) : null;
  const status =
    !view || view.entry === "none"
      ? "Not connected"
      : view.entry === "theirs"
        ? "Added outside Clawtrate"
        : !view.applied
          ? "Saved, not applied yet"
          : seen?.worked
            ? "Connected"
            : seen
              ? "Refused"
              : "Waiting for approval";

  return (
    <section className="t3-connect" aria-labelledby="t3-connect-title" data-testid="t3-connect">
      <h4 className="b-group" id="t3-connect-title">
        T3 Code
      </h4>
      <dl className="facts">
        <div>
          <dt>State</dt>
          <dd data-testid="t3-state">
            {view ? status : readFailed ? "Couldn't read" : "Reading…"}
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
          <p className="settings-note" data-testid="t3-signin">
            {seen?.worked
              ? `${seen.bot}'s T3 Code call worked at ${clock(seen.at)}.`
              : seen
                ? `T3 Code refused ${seen.bot}'s call at ${clock(seen.at)}, or its sign-in expired.`
                : "Waiting for your approval on T3 Code's page."}{" "}
            <InfoTip id="t3-signin-note" about="signing in to T3 Code" />
          </p>
          <InfoCard id="t3-signin-note">
            The gateway signs in to T3 Code and keeps the sign-in. Press Sign in on the gateway's
            page, then approve on T3 Code's page. Clawtrate can't see the sign-in: it shows here
            once a T3 Code call works or is refused.
          </InfoCard>
          {seen && !seen.worked && seen.error && (
            <p className="form-error" data-testid="t3-refusal">
              {seen.error}
            </p>
          )}
        </>
      )}
      {view?.entry === "ours" && view.undenied.length > 0 && (
        <p className="settings-note" data-testid="t3-undenied">
          {view.undenied
            .map((id) => state.bots.find((bot) => bot.id === id)?.name ?? id)
            .join(", ")}{" "}
          can use T3 Code's tools: made after T3 Code was connected.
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
              disabled={!admin || busy || !view}
              aria-invalid={problem !== null}
              aria-describedby={problem ? "t3-address-error" : undefined}
              onChange={(event) => setAddress(event.target.value)}
            />
            <button
              type="submit"
              className="button"
              data-variant="primary"
              data-size="sm"
              disabled={!admin || busy || !view}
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
          {view.applied && page && !seen?.worked && (
            // The gateway's own page, where its sign-in starts; nothing goes to T3 Code from here.
            <a
              className="button"
              data-variant="primary"
              data-size="sm"
              href={page}
              target="_blank"
              rel="noopener noreferrer"
            >
              Sign in on the gateway's page
            </a>
          )}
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
              onClick={() => void disconnect(view.url)}
            >
              {busy ? "Disconnecting…" : "Disconnect T3 Code"}
            </button>
          )}
        </div>
      )}
      {line && (
        <p className="settings-note" role="status" data-testid="t3-line">
          {line.text}
          {line.undo && (
            <>
              {" · "}
              <button
                type="button"
                className="link-button"
                disabled={busy || !admin}
                onClick={line.undo.run}
              >
                {line.undo.label}
              </button>
            </>
          )}
        </p>
      )}
    </section>
  );
}

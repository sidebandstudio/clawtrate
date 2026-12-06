// A pasted setup code on the desktop (docs/design/setup.md §13, F-508): the field, what the host
// found in it before anything is sent, Connect, and how a connect ended. The text goes to the
// host, which reads it and holds the code; the host answers where it leads and when it expires,
// never its token. While the gateway's owner approves, the pairing screen shows, as for any
// pairing that waits. Every sentence here is fixed: the host answers kinds, never words.

import type { SetupCodeFailure, SetupCodeRead, SetupCodeUse } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import logoUrl from "../assets/logo-mark.png";
import { useBridge } from "../bridge.tsx";
import { BackIcon } from "../icons.tsx";

/** Back and the mark, as every setup screen has them (Setup.tsx). */
function Top({ onBack }: { onBack: () => void }) {
  return (
    <>
      <div className="s-top">
        <button
          type="button"
          className="button"
          data-variant="quiet"
          data-size="sm"
          onClick={onBack}
        >
          <BackIcon />
          Back
        </button>
      </div>
      <img className="s-mark" src={logoUrl} alt="" width={44} height={44} />
    </>
  );
}

/** How long after the last change the field's text goes to the host. */
export const READ_AFTER_MS = 300;

const clock = (ms: number) =>
  new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

/** A code that says it gives full access: Clawtrate takes only a limited one. */
export const FULL_ACCESS_LINE =
  "This code gives full access, which Clawtrate doesn't take. Ask for a limited code.";
/** The host couldn't read what was pasted. */
export const UNREAD_LINE = "Clawtrate couldn't read this code.";
/** Connect wasn't done: no code held, one already connecting, or the host failed. */
export const NOT_CONNECTED_LINE = "Clawtrate couldn't connect with this code.";

/** A read's answer, with the text it was made from. */
export type CodeReading = { text: string; answer: SetupCodeRead };

/**
 * What the field shows for `text`: the read made from exactly that text, or nothing. Editing the
 * field takes the line, and Connect, away at once, not when the next read answers.
 */
export const shownReading = (text: string, reading: CodeReading | null): SetupCodeRead | null =>
  reading && text.trim() && reading.text === text.trim() ? reading.answer : null;

/** The Connect that uses the code this read found, and no other; none for a read that can't. */
export const connectFor = (shown: SetupCodeRead | null) =>
  shown?.kind === "ready" ? ({ type: "setupConnectCode", readId: shown.readId } as const) : null;

/** What the host found, as the line under the field (§13's table). */
export function readLine(read: SetupCodeRead): string {
  switch (read.kind) {
    case "ready":
      return `Connects to ${read.host}, over an encrypted connection. Expires at ${clock(read.expiresAtMs)}.`;
    case "cleartext":
    case "unsafe-address":
      return "That address can't be used safely. Clawtrate needs an encrypted address that isn't this computer's own.";
    case "expired":
      return "This code has expired. Make a new one on the gateway's computer.";
    case "invalid":
      return "That isn't a setup code Clawtrate can use.";
    case "full-access":
      return FULL_ACCESS_LINE;
    case "elsewhere":
    case "gone":
    case "failed":
      return UNREAD_LINE;
  }
}

/** Why a connect with the code ended, in one sentence. */
export function failureLine(failure: SetupCodeFailure, host: string): string {
  switch (failure) {
    case "code-refused":
      return "This code didn't work. Ask for a fresh one.";
    case "used-here":
      return "This code was already used here. Ask for a fresh one.";
    case "other-address":
      return "You already tried this code at another address. Ask for a fresh one.";
    case "expired":
      return "This code has expired. Make a new one on the gateway's computer.";
    case "unreachable":
      return `Nothing answered at ${host}. You can try this code again.`;
    case "pairing-ended":
      return "This request is no longer pending.";
    case "too-old":
      return "This OpenClaw is too old for Clawtrate.";
    case "failed":
      return "Clawtrate couldn't connect with this code.";
  }
}

/**
 * A failure the same code can recover from: the gateway refused nothing, and a retry dials the
 * same address (§13).
 */
export const retryable = (failure: SetupCodeFailure | null) => failure === "unreachable";

/**
 * The field: Back, the title, the code, the line, and Connect. Its text is kept by the setup
 * screen, so Try again after a failure can send the same code.
 */
export function PasteCode({
  onBack,
  text,
  setText,
}: {
  onBack: () => void;
  text: string;
  setText: (text: string) => void;
}) {
  const bridge = useBridge();
  const [reading, setReading] = useState<CodeReading | null>(null);
  const [problem, setProblem] = useState(false);
  // Only the newest read's answer is shown.
  const asked = useRef(0);
  useEffect(() => {
    const value = text.trim();
    const ask = ++asked.current;
    if (!value) return;
    const timer = setTimeout(() => {
      bridge.invoke({ type: "setupReadCode", text: value }).then(
        (answer) => {
          if (ask === asked.current) setReading({ text: value, answer });
        },
        () => {
          if (ask === asked.current) setReading({ text: value, answer: { kind: "failed" } });
        },
      );
    }, READ_AFTER_MS);
    return () => clearTimeout(timer);
  }, [text, bridge]);
  // Only the read of exactly what the field holds: an empty or edited field says nothing.
  const shown = shownReading(text, reading);
  const ready = shown?.kind === "ready";
  const connect = () => {
    const command = connectFor(shown);
    if (!command) return;
    setProblem(false);
    // The screen follows the host's state; an answer that did nothing says one fixed sentence.
    bridge.invoke(command).then(
      (answer) =>
        setProblem(
          answer?.kind === "no-code" || answer?.kind === "busy" || answer?.kind === "failed",
        ),
      () => setProblem(true),
    );
  };
  return (
    <>
      <Top onBack={onBack} />
      <h2 className="s-title" id="setup-title" tabIndex={-1} data-s-title>
        Use a setup code
      </h2>
      <form
        className="s-code"
        onSubmit={(event) => {
          event.preventDefault();
          connect();
        }}
      >
        <label htmlFor="setup-code">Setup code</label>
        <textarea
          id="setup-code"
          className="input s-code-field"
          rows={3}
          spellCheck={false}
          autoComplete="off"
          autoCapitalize="off"
          placeholder="Paste a setup code"
          value={text}
          aria-describedby="setup-code-line"
          onChange={(event) => setText(event.target.value)}
        />
        <p
          id="setup-code-line"
          className="s-lede s-code-line"
          role="status"
          data-ready={ready || undefined}
          data-testid="setup-code-line"
        >
          {shown ? readLine(shown) : ""}
        </p>
        {problem && (
          <p className="form-error" role="alert" data-testid="setup-code-problem">
            {NOT_CONNECTED_LINE}
          </p>
        )}
        <div className="s-actions">
          <button
            type="submit"
            className="button"
            data-variant="primary"
            data-size="lg"
            aria-disabled={!ready || undefined}
          >
            Connect
          </button>
        </div>
      </form>
    </>
  );
}

/**
 * Try again with the code the field held: read and connected as Connect does, the failure left in
 * view until the connect starts. A read that can't connect returns to the field with the code, to
 * say why. One retry runs at a time: a second press while one is under way does nothing, and a
 * connect answered `busy` belongs to another attempt, which is left running.
 */
export async function retryCode(
  bridge: ReturnType<typeof useBridge>,
  text: string,
  running: { current: boolean },
) {
  if (running.current) return;
  running.current = true;
  try {
    const read = await bridge
      .invoke({ type: "setupReadCode", text: text.trim() })
      .catch(() => ({ kind: "failed" }) as const);
    // Only these say nothing was done and nothing holds the code; `busy` is another attempt.
    const answer =
      read.kind === "ready"
        ? await bridge.invoke({ type: "setupConnectCode", readId: read.readId }).then(
            (answer) => answer?.kind,
            () => "failed" as const,
          )
        : "failed";
    if (answer === "no-code" || answer === "failed")
      await bridge.invoke({ type: "setupCancelCode" }).catch(() => {});
  } finally {
    running.current = false;
  }
}

/** A connect with the code under way, or how it ended without a pairing. */
export function CodeProgress({
  code,
  text,
  onBack,
  onAnother,
}: {
  code: SetupCodeUse;
  /** The field's text, for Try again. */
  text: string;
  onBack: () => void;
  onAnother: () => void;
}) {
  const bridge = useBridge();
  const retrying = useRef(false);
  const again = retryable(code.failure) && text.trim() !== "";
  return (
    <>
      <Top onBack={onBack} />
      {code.phase === "failed" && code.failure ? (
        <>
          <h2 className="s-title" id="setup-title" tabIndex={-1} data-s-title>
            Use a setup code
          </h2>
          <p className="s-lede" role="alert" data-testid="setup-code-failure">
            {failureLine(code.failure, code.host)}
          </p>
          <div className="s-actions">
            {again && (
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-size="lg"
                onClick={() => void retryCode(bridge, text, retrying)}
              >
                Try again
              </button>
            )}
            <button
              type="button"
              className="button"
              data-variant={again ? undefined : "primary"}
              data-size="lg"
              onClick={onAnother}
            >
              Use another code
            </button>
          </div>
        </>
      ) : (
        <>
          <h2 className="s-title" id="setup-title" tabIndex={-1} data-s-title>
            Connecting to {code.host}
          </h2>
          <p className="s-lede" role="status">
            Sending the code to the gateway.
          </p>
        </>
      )}
    </>
  );
}

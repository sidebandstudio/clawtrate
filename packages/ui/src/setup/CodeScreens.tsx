// A pasted setup code on the desktop (docs/design/setup.md §13, F-508): the field, what the host
// found in it before anything is sent, Connect, and how a connect ended. The text goes to the
// host, which reads it and holds the code; the host answers where it leads and when it expires,
// never its token. While the gateway's owner approves, the pairing screen shows, as for any
// pairing that waits.

import type { SetupCodeFailure, SetupCodeRead, SetupCodeUse } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import logoUrl from "../assets/logo-mark.png";
import { useBridge, useCommand } from "../bridge.tsx";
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

/** What the host found, as the line under the field (§13's table). */
export function readLine(read: SetupCodeRead): string {
  switch (read.kind) {
    case "ready":
      return `Connects to ${read.host}, over an encrypted connection. Expires at ${clock(read.expiresAtMs)}.`;
    case "cleartext":
    case "unsafe-address":
      return "That address can't be used safely. Clawtrate needs an encrypted address that isn't this computer's own.";
    case "expired":
      return "This code has expired. Make a new code on the gateway's computer.";
    case "invalid":
      return "That isn't a setup code Clawtrate can use.";
  }
}

/** Why a connect with the code ended, in one sentence. */
export function failureLine(failure: SetupCodeFailure, host: string): string {
  switch (failure) {
    case "code-refused":
      return "This code didn't work. Ask for a fresh one.";
    case "used-here":
      return "This code was already used here. Ask for a fresh one.";
    case "expired":
      return "This code has expired. Make a new code on the gateway's computer.";
    case "unreachable":
      return `Nothing answered at ${host}.`;
    case "pairing-ended":
      return "This request is no longer pending.";
    case "too-old":
      return "This OpenClaw is too old for Clawtrate.";
    case "failed":
      return "Clawtrate couldn't connect with this code.";
  }
}

/** The field: Back, the title, the code, the line, and Connect. */
export function PasteCode({ onBack }: { onBack: () => void }) {
  const bridge = useBridge();
  const send = useCommand();
  const [text, setText] = useState("");
  const [read, setRead] = useState<SetupCodeRead | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  // Only the newest read's answer is shown.
  const asked = useRef(0);
  useEffect(() => {
    const value = text.trim();
    const ask = ++asked.current;
    if (!value) return;
    const timer = setTimeout(() => {
      bridge.invoke({ type: "setupReadCode", text: value }).then(
        (answer) => {
          if (ask === asked.current) setRead(answer);
        },
        () => {
          if (ask === asked.current) setRead({ kind: "invalid" });
        },
      );
    }, READ_AFTER_MS);
    return () => clearTimeout(timer);
  }, [text, bridge]);
  // An empty field says nothing, whatever an earlier read said.
  const shown = text.trim() ? read : null;
  const ready = shown?.kind === "ready";
  const connect = () => {
    if (!ready) return;
    setProblem(null);
    send({ type: "setupConnectCode" }).catch((error: unknown) =>
      setProblem(error instanceof Error ? error.message : String(error)),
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
          <p className="form-error" role="alert">
            {problem}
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

/** A connect with the code under way, or how it ended without a pairing. */
export function CodeProgress({
  code,
  onBack,
  onAnother,
}: {
  code: SetupCodeUse;
  onBack: () => void;
  onAnother: () => void;
}) {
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
            <button
              type="button"
              className="button"
              data-variant="primary"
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

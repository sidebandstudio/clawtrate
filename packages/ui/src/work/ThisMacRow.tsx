// The Computer row on the gateway's own computer (`this-mac.ts` in core): the bot's hands on this
// Mac. One state word, and one press: "Not set up" shows a few plain words and Continue, which
// asks macOS's two prompts and pairs; a missing permission shows the one press that fixes it.

import type { ClawtrateBridge, ThisMacPane } from "@clawtrate/core";
import { useState } from "react";
import "./desktop.css";

/** The row's one state word on this computer. */
export function thisMacWord(pane: ThisMacPane): string | null {
  switch (pane.status) {
    case "unavailable":
      return null;
    case "off":
      return "Not set up";
    case "setting-up":
      return "Setting up";
    case "needs-screen":
      return "Needs Screen Recording";
    case "needs-accessibility":
      return "Needs Accessibility";
    case "needs-admin":
      return "Needs full control";
    case "failed":
      return "Couldn't set up";
    case "awake":
      return "Awake";
    case "working":
      return "Working";
  }
}

export type ThisMacRowProps = {
  bridge: ClawtrateBridge;
  /** This computer's name: the gateway as this device names it. */
  name: string;
  pane: ThisMacPane;
};

export function ThisMacRow({ bridge, name, pane }: ThisMacRowProps) {
  const [asking, setAsking] = useState(false);
  const { status } = pane;
  if (asking && status !== "off") setAsking(false);
  const word = thisMacWord(pane);
  const press = () => void bridge.send({ type: "desktopSetUp" }).catch(() => {});
  const fix = status === "needs-screen" || status === "needs-accessibility";

  return (
    <div className="desktop-row" data-status={`this-mac-${status}`} data-testid="desktop-row">
      <button
        type="button"
        className="desktop-row-press"
        disabled={status !== "off" || asking}
        onClick={() => setAsking(true)}
        aria-label={word ? `${name}, ${word.toLowerCase()}` : name}
        aria-expanded={status === "off" ? asking : undefined}
      >
        <span className="desktop-name">{name}</span>
        {word && (
          <span className="desktop-word" key={word} data-testid="desktop-word">
            {word}
          </span>
        )}
      </button>
      {status === "needs-admin" && (
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => void bridge.send({ type: "requestAccess", tier: "admin" }).catch(() => {})}
        >
          Request admin access
        </button>
      )}
      {(fix || status === "failed") && (
        <button type="button" className="button" data-size="sm" onClick={press}>
          {fix ? "Allow" : "Retry"}
        </button>
      )}
      {asking && (
        <div className="this-mac-ask" role="group" aria-label={`Set up ${name}`}>
          <p>Your bot will see this Mac's screen and use its mouse and keyboard.</p>
          <div className="this-mac-ask-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => setAsking(false)}
            >
              Not now
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              data-variant="primary"
              autoFocus
              onClick={() => {
                setAsking(false);
                press();
              }}
            >
              Continue
            </button>
          </div>
        </div>
      )}
      {status === "needs-screen" && (
        <p className="this-mac-note">If macOS asks, reopen Clawtrate.</p>
      )}
    </div>
  );
}

import { TROUBLESHOOTING_URL } from "./help-prompt.ts";
import type { AvatarChoice, ConnectionError, ConnectionState } from "@clawtrate/core";
import { gatewayWords } from "@clawtrate/core";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import logoUrl from "./assets/logo-mark.png";
import { Creature } from "./Avatar.tsx";
import { useBridge, useCommand } from "./bridge.tsx";
import { selectContents } from "./clipboard.ts";
import { CopyFace, useCopied } from "./copied.tsx";
import { hereOf } from "./format.ts";
import { ChevronIcon, CopyIcon } from "./icons.tsx";
import { CommandText } from "./CommandText.tsx";
import { GetHelpButton } from "./help-context.tsx";
import { diskFullTitle, OTHER_WORDS, useWait } from "./OtherComputer.tsx";
import { shortcutKeys } from "./shortcut-keys.ts";
import { MACHINE_WORDS } from "./setup/machine-words.ts";

const PRODUCT_NAME = "Clawtrate";
const SLOGAN = "Your agents, orchestrated.";

/** A command with a copy button that works over plain http too, or says how to copy by hand. */
export function CommandLine({ command, label }: { command: string; label: string }) {
  const [manual, setManual] = useState(false);
  const { copied, copy: copyNow } = useCopied();
  const codeRef = useRef<HTMLElement>(null);
  const copy = async () => {
    const result = await copyNow(command);
    if (result === "manual" && codeRef.current) selectContents(codeRef.current);
    setManual(result === "manual");
  };
  const shortcut = shortcutKeys("⌘C");
  return (
    <>
      <div className="command">
        <code ref={codeRef}>
          <CommandText command={command} />
        </code>
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label={copied ? "Copied" : label}
          title={copied ? "Copied" : label}
          onClick={() => void copy()}
        >
          <CopyFace copied={copied}>
            <CopyIcon />
          </CopyFace>
        </button>
      </div>
      <p className="copy-status" role="status" aria-live="polite">
        {copied ? "Copied." : manual ? `Selected. Press ${shortcut} to copy.` : ""}
      </p>
    </>
  );
}

/** The creatures along the foot of the connection screens. Decoration only. */
const ENSEMBLE: Array<{
  choice: AvatarChoice;
  gaze: [number, number];
  size: number;
  sink: number;
  lean: number;
}> = [
  {
    choice: { family: "lantern", body: "round", lure: "hook", eyes: "two", color: "sky" },
    gaze: [0.3, 0.5],
    size: 132,
    sink: -0.3,
    lean: -8,
  },
  {
    choice: { family: "clawling", body: "dome", eyes: "pair", claws: "even", color: "blue" },
    gaze: [-0.7, 0.3],
    size: 176,
    sink: -0.26,
    lean: 5,
  },
  {
    choice: { family: "shellfolk", shell: "dome", color: "yellow" },
    gaze: [0.8, 0],
    size: 118,
    sink: -0.2,
    lean: -4,
  },
  {
    choice: { family: "clawling", body: "tall", eyes: "splayed", claws: "fiddler", color: "green" },
    gaze: [0.82, 0.2],
    size: 204,
    sink: -0.3,
    lean: 3,
  },
  {
    choice: { family: "lantern", body: "bell", lure: "flick", eyes: "one", color: "lime" },
    gaze: [0.6, -0.3],
    size: 160,
    sink: -0.24,
    lean: -6,
  },
  {
    choice: { family: "shellfolk", shell: "spotted", color: "pink" },
    gaze: [-0.8, 0.2],
    size: 124,
    sink: -0.26,
    lean: 7,
  },
  {
    choice: { family: "clawling", body: "round", eyes: "single", claws: "big", color: "violet" },
    gaze: [0, -0.5],
    size: 186,
    sink: -0.28,
    lean: -3,
  },
  {
    choice: { family: "clawling", body: "wide", eyes: "short", claws: "even", color: "orchid" },
    gaze: [-0.4, -0.4],
    size: 122,
    sink: -0.24,
    lean: 4,
  },
];

function Ensemble() {
  return (
    <div className="ensemble" aria-hidden="true">
      {ENSEMBLE.map(({ size, sink, lean, choice, gaze }, index) => (
        <span
          key={index}
          className="avatar"
          style={
            {
              "--size": `${size}px`,
              "--sink": sink,
              "--tilt": `${lean}deg`,
            } as CSSProperties
          }
        >
          <Creature choice={choice} variation={{ gaze, blink: index * 700 }} />
        </span>
      ))}
    </div>
  );
}

/**
 * The system a browser's user agent names, as a host's `process.platform` says it, for a host that
 * doesn't say its own (the web preview). None for any other system: that is "this computer".
 */
const agentPlatform = (agent: string): string | undefined =>
  /Windows/.test(agent) ? "win32" : /Macintosh/.test(agent) ? "darwin" : undefined;

/**
 * This computer, as the engine's screens say it before its engine has said it itself: by the
 * host's platform, else by the browser's. "this Mac", "this PC", or "this computer" on Linux.
 */
function hereFor(connection: ConnectionState, platform: string | undefined): string {
  const agent = typeof navigator === "undefined" ? "" : navigator.userAgent;
  return hereOf(connection, platform ?? agentPlatform(agent));
}

/**
 * The engine's words for how its connection is, before the first bots: this computer's engine
 * starting, not started, or of another version than the app; or another machine of another
 * version. Never an address, a token or a gateway. Another machine that can't be reached, or let
 * this one go, is the window's own card (`OtherComputerCover`).
 */
export function EngineConnect({
  connection,
  mismatch,
}: {
  connection: ConnectionState;
  mismatch: ConnectionError | null;
}) {
  const bridge = useBridge();
  const send = useCommand();
  const here = hereFor(connection, bridge.info.setup?.platform);
  const other = connection.otherComputer?.current === true ? connection.otherComputer : null;
  const failed =
    connection.status === "error" ||
    connection.status === "disconnected" ||
    connection.status === "idle";
  // This computer's engine, unanswered as long as the strip waits for it: Restart engine, the
  // strip's own, which starts it again at once and a new wait.
  const wait = useWait({ ...connection, engine: true });
  const stopped = other === null && !failed && wait.stage === "unreached";
  // The desktop can report a new target before the window draws the intervening wait.
  const [retryFrom, setRetryFrom] = useState<number | "waiting" | null>(null);
  if (retryFrom !== null) {
    if (other || mismatch || connection.status === "connected") setRetryFrom(null);
    else if (!failed && retryFrom !== "waiting") setRetryFrom("waiting");
  }
  const repeated = failed && retryFrom !== null && retryFrom !== connection.target;
  const tryAgain = (
    <div className="actions">
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size="lg"
        onClick={() => {
          if (!other && !mismatch) setRetryFrom(connection.target);
          void send({ type: "retry" });
        }}
      >
        Try again
      </button>
      {/* Get help's own checks (#1649), and the docs' troubleshooting beside them. */}
      {repeated && <GetHelpButton size="lg" quiet={false} />}
      {repeated && (
        <a
          className="button"
          data-size="lg"
          href={TROUBLESHOOTING_URL}
          target="_blank"
          rel="noreferrer noopener"
        >
          Troubleshooting
        </a>
      )}
    </div>
  );
  let body: ReactNode;
  if (mismatch && other)
    body = (
      <section className="panel" aria-labelledby="engine-title" data-testid="engine-version">
        <h2 id="engine-title">{MACHINE_WORDS.otherVersion(other.name)}</h2>
        <p className="panel-lede">{MACHINE_WORDS.otherVersionLine}</p>
        {tryAgain}
      </section>
    );
  else if (mismatch)
    body = (
      <section className="panel" aria-labelledby="engine-title" data-testid="engine-version">
        <h2 id="engine-title">Clawtrate&apos;s engine is from another version</h2>
        <p className="panel-lede">Quit Clawtrate and open it again.</p>
      </section>
    );
  else if (failed)
    body = (
      <section className="panel" aria-labelledby="engine-title" data-testid="engine-failed">
        <h2 id="engine-title">Couldn&apos;t start Clawtrate</h2>
        <p className="panel-lede" role="alert">
          {repeated ? "Quit Clawtrate and open it again." : "Press Try again."}
        </p>
        {repeated && (
          <details className="b-disclosure engine-details">
            <summary>
              <ChevronIcon />
              Details
            </summary>
            <p className="b-disclosure-body">
              {gatewayWords(connection.error?.message) ?? "No reason was reported."}
            </p>
          </details>
        )}
        {tryAgain}
      </section>
    );
  else if (stopped && connection.diskFull)
    body = (
      <section className="panel" aria-labelledby="engine-title" data-testid="engine-disk-full">
        <div role="status">
          <h2 id="engine-title">{diskFullTitle(bridge.getState?.()?.botHomes)}</h2>
          <p className="panel-lede">{OTHER_WORDS.diskFullLine}</p>
        </div>
        <div className="actions">
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="lg"
            onClick={wait.tryNow}
          >
            {OTHER_WORDS.tryAgain}
          </button>
        </div>
      </section>
    );
  else if (stopped)
    body = (
      <section className="panel" aria-labelledby="engine-title" data-testid="engine-stopped">
        <h2 id="engine-title" role="status">
          <span className="strip-long">{OTHER_WORDS.engineStopped}</span>
          <span className="strip-short">{OTHER_WORDS.engineStoppedShort}</span>
        </h2>
        <div className="actions">
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-size="lg"
            onClick={wait.tryNow}
          >
            {OTHER_WORDS.restartEngine}
          </button>
        </div>
      </section>
    );
  else
    body = (
      <section className="panel" data-testid="engine-starting">
        <h2 role="status">Starting Clawtrate on {here}…</h2>
      </section>
    );
  return (
    <>
      <header className="connect-brand">
        <img src={logoUrl} alt="" width={56} height={56} />
        <h1>{PRODUCT_NAME}</h1>
        <p>{SLOGAN}</p>
      </header>
      {body}
    </>
  );
}

export function ConnectScreen({
  connection,
  mismatch = null,
  inert = false,
}: {
  connection: ConnectionState;
  /** The latest protocol mismatch, kept while a retry repeats the handshake. */
  mismatch?: ConnectionError | null;
  /** Set while Settings covers the screen. */
  inert?: boolean;
}) {
  return (
    <main className="connect" inert={inert}>
      <div className="connect-drag" />
      <div className="connect-card">
        <EngineConnect connection={connection} mismatch={mismatch} />
      </div>
      <Ensemble />
    </main>
  );
}

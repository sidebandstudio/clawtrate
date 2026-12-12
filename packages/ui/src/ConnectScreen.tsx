import { GetHelpButton } from "./GetHelp.tsx";
import type {
  AvatarChoice,
  ConnectErrorSurface,
  ConnectionError,
  ConnectionState,
  DiscoveryState,
  HostInfo,
  SetupState,
} from "@clawtrate/core";
import {
  CONNECT_REFUSED,
  CONNECTION_STOPPED_LINE,
  connectRefusalLine,
  gatewayWords,
  GENERIC_CONNECT_REFUSAL,
  LOCAL_ROUTE_ONLY,
  NAMED_CONNECT_CODES,
  plainRemoteGatewayUrl,
  protectedGatewayUrl,
  SETUP_PAIRING_APPEARED,
  SETUP_PAIRING_GONE,
  spokenCode,
  validateGatewayUrl,
} from "@clawtrate/core";
import {
  useEffect,
  useRef,
  useId,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from "react";
import logoUrl from "./assets/logo-mark.png";
import { Creature } from "./Avatar.tsx";
import { useCommand } from "./bridge.tsx";
import { selectContents } from "./clipboard.ts";
import { CopyFace, useCopied } from "./copied.tsx";
import { useForget } from "./forget.ts";
import { FullControlConsent } from "./FullControl.tsx";
import { gatewayLabel, gatewayTitle } from "./format.ts";
import { BackIcon, ChevronIcon, CopyIcon } from "./icons.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";
import { SetupFlow, type SetupView } from "./setup/Setup.tsx";
import { PROFILE_LINE, TAILSCALE_COMMAND, tailscaleAddress } from "./tailscale.ts";
import { thisComputer, type StageThisComputer } from "./this-computer.ts";
import { CommandText } from "./CommandText.tsx";

export const PRODUCT_NAME = "Clawtrate";
/**
 * What Clawtrate asks for at a plain ws:// address (#1880), as one grey line: connected, what the
 * connection asked for; in the address form, what a new pairing asks for. Never the gateway's
 * grant, nor why it granted what it did.
 */
export const ASKS_READ_LINE = "Clawtrate asks this gateway for read access only.";
export const NEW_ASKS_READ_LINE = "A new pairing at this address asks for read access only.";
/** Behind the "i": what read access means. */
export const READ_MEANS =
  "With read access this device can follow your bots. It can't send without another approval on the gateway, and can't make bots or connect accounts.";
/**
 * On a host that pairs with full control at a secure address: the rule, as Clawtrate applies it to
 * a new pairing. A saved pairing can ask again for the scopes it holds.
 */
export const PLAIN_ASKS_WHY =
  "For a new pairing over plain ws://, Clawtrate asks only for read access, because the connection isn't protected. At a secure address (wss://) it can ask for full control.";
/** From a Tailscale address, on such a host: the way to a secure address. */
export const TAILSCALE_FULL_LINE =
  "For full control, turn on Tailscale Serve for OpenClaw on the gateway's computer, then connect with its wss:// address:";
export const SLOGAN = "Your agents, orchestrated.";

/**
 * The longer explanation behind the "i" of an asks-read line (`ASKS_READ_LINE`): what read access
 * means, and on a host that pairs with full control, why, with Tailscale Serve's command from a
 * Tailscale address.
 */
export function AsksReadCard({
  id,
  url,
  fullControl,
}: {
  id: string;
  url: string;
  fullControl: boolean;
}) {
  return (
    <InfoCard id={id} block>
      <p>{READ_MEANS}</p>
      {fullControl && <p>{PLAIN_ASKS_WHY}</p>}
      {fullControl && tailscaleAddress(url) && (
        <div className="tailscale-way" data-testid="tailscale-way">
          <p>{TAILSCALE_FULL_LINE}</p>
          <CommandLine command={TAILSCALE_COMMAND} label="Copy command" />
          <p>{PROFILE_LINE}</p>
        </div>
      )}
    </InfoCard>
  );
}

/** An asks-read line with its "i", and the card after it. */
export function AsksReadNote({
  id,
  line,
  url,
  fullControl,
}: {
  id: string;
  line: string;
  url: string;
  fullControl: boolean;
}) {
  return (
    <div className="asks-read" data-testid="asks-read">
      <p>
        {line} <InfoTip id={id} about="read access" describes={false} />
      </p>
      <AsksReadCard id={id} url={url} fullControl={fullControl} />
    </div>
  );
}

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
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘C" : "Ctrl+C";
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

export function ApprovalNote({ note, command }: { note: string | null; command: string | null }) {
  const id = useId();
  if (!note) return null;
  const profile = command?.startsWith("openclaw devices ");
  const [before, after] = PROFILE_LINE.split("--profile <name>");
  return (
    <>
      <p className="approve-note">
        {note}
        {profile && (
          <>
            {" "}
            <InfoTip id={id} about="OpenClaw profiles" describes={false} />
          </>
        )}
      </p>
      {profile && (
        <InfoCard id={id}>
          {before}
          <span style={{ whiteSpace: "nowrap" }}>{"--profile <name>"}</span>
          {after}
        </InfoCard>
      )}
    </>
  );
}

function Countdown({ until }: { until: number | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  // No retry waiting means an attempt is under way.
  if (until === null) return <> now</>;
  const seconds = Math.max(0, Math.ceil((until - now) / 1000));
  return <>{seconds > 0 ? ` in ${seconds}s` : " now"}</>;
}

type StepState = "done" | "current" | "pending";

/**
 * Setting up a gateway, one step at a time: connecting, pairing this device,
 * loading its bots. The app opens as soon as the bots have loaded.
 */
function SetupSteps({
  connection,
  loadingBots,
  pairingText,
}: {
  connection: ConnectionState;
  loadingBots: boolean;
  /** While pairing, the step says what it is waiting for. */
  pairingText?: ReactNode;
}) {
  // Pairing is a trust decision, and a name is kept by address alone: a different gateway at a
  // remembered address would carry it. The address stays beside the name.
  const address = gatewayLabel(connection.gatewayUrl);
  const gateway = connection.gatewayName ? `${connection.gatewayName} (${address})` : address;
  const pairing = connection.status === "pairing";
  const reached = pairing || loadingBots;
  const steps: Array<{ state: StepState; label: ReactNode; waiting?: boolean }> = [
    reached
      ? { state: "done", label: `Connected to ${gateway}` }
      : { state: "current", label: `Connecting to ${gateway}` },
    loadingBots || (connection.paired && !pairing)
      ? { state: "done", label: "This device is paired" }
      : pairing
        ? { state: "current", label: pairingText ?? "Waiting for approval", waiting: true }
        : { state: "pending", label: "Pair this device" },
    loadingBots
      ? { state: "current", label: "Loading bots" }
      : { state: "pending", label: "Load bots" },
  ];
  return (
    <ol className="setup-steps" aria-label="Setting up" data-testid="setup-steps">
      {steps.map((step, index) => (
        <li
          key={index}
          data-state={step.state}
          aria-current={step.state === "current" ? "step" : undefined}
        >
          {step.waiting ? (
            <span className="status-dot" data-status="pairing" aria-hidden="true" />
          ) : (
            <span
              className="glyph"
              data-state={
                step.state === "done" ? "done" : step.state === "current" ? "working" : "queued"
              }
              aria-hidden="true"
            />
          )}
          <span role={step.state === "current" ? "status" : undefined}>{step.label}</span>
        </li>
      ))}
    </ol>
  );
}

/** A connection failure's title. */
export function failureTitle(code: string | null | undefined): string {
  switch (code) {
    case "PAIRING_ENDED":
      return "The pairing request is no longer pending";
    default:
      return "Could not connect";
  }
}

export type ConnectErrorDetail =
  | {
      source: "gateway";
      code: string | null;
      message: string | null;
      hint: string | null;
    }
  | {
      source: "local";
      message: string;
    };

export type ConnectErrorView = {
  title: string;
  /** Clawtrate's visible text; never the gateway's own words for a refusal. */
  line: string;
  code: string | null;
  /** Whether `code` may show on the first level; never for gateway refusals or `STOPPED`. */
  firstLevelCode: boolean;
  /** Scrubbed detail placed behind the info button: gateway refusal words/code, or local stop. */
  detail: ConnectErrorDetail | null;
};

/**
 * How Connect shows a `ConnectionError`: client-authored errors keep Clawtrate's own message and
 * hint; any gateway refusal gets a fixed Clawtrate sentence (`connectRefusalLine`) with the
 * gateway's code and scrubbed words behind the info button (#1738); a local stop (`STOPPED`, from
 * `onReconnectStopped`) gets a fixed sentence with its scrubbed local detail behind an info button
 * labelled as from this device, never the gateway.
 */
export function connectErrorView(
  error: ConnectionError,
  secrets: readonly string[] = [],
  surface: ConnectErrorSurface = "form",
): ConnectErrorView {
  const title = failureTitle(error.code);
  if (error.code === "STOPPED") {
    const line = CONNECTION_STOPPED_LINE;
    const rawMessage = gatewayWords(error.message, secrets);
    const message =
      rawMessage !== null && rawMessage !== line && rawMessage !== "The connection stopped."
        ? rawMessage
        : null;
    return {
      title,
      line,
      code: error.code,
      firstLevelCode: false,
      detail: message ? { source: "local", message } : null,
    };
  }
  // Only a refusal (a code the pinned protocol names, or core's own for any other) carries the
  // gateway's words; every other code is Clawtrate's. A protocol mismatch has its own notice.
  const gatewayRefusal =
    error.code === CONNECT_REFUSED ||
    (NAMED_CONNECT_CODES.has(error.code) && error.code !== "PROTOCOL_MISMATCH");
  if (!gatewayRefusal) {
    return {
      title,
      line: [error.message, error.hint].filter(Boolean).join(" "),
      code: error.code,
      firstLevelCode: true,
      detail: null,
    };
  }
  const line = connectRefusalLine(error.code, surface);
  const gatewayCode = NAMED_CONNECT_CODES.has(error.code) ? error.code : null;
  const rawMessage = gatewayWords(error.message, secrets);
  const rawHint = gatewayWords(error.hint, secrets);
  const message =
    rawMessage !== null && rawMessage !== line && rawMessage !== GENERIC_CONNECT_REFUSAL
      ? rawMessage
      : null;
  const hint = rawHint !== null && rawHint !== line && rawHint !== message ? rawHint : null;
  return {
    title,
    line,
    code: error.code,
    firstLevelCode: false,
    detail:
      gatewayCode || message || hint
        ? { source: "gateway", code: gatewayCode, message, hint }
        : null,
  };
}

function ConnectErrorBlock({
  id,
  error,
  showCode,
  onTryAgain,
  onThisComputer,
}: {
  id: string;
  error: ConnectErrorView;
  showCode: boolean;
  onTryAgain: () => void;
  onThisComputer?: (() => void) | undefined;
}) {
  const about =
    error.detail?.source === "local" ? "why the connection stopped" : "the gateway's refusal";
  return (
    <>
      <div className="form-error" role="alert">
        <strong>{error.title}</strong>
        <span className="form-error-line">
          {error.line}
          {error.detail && (
            <>
              {" "}
              <InfoTip id={id} about={about} describes={false} />
            </>
          )}
        </span>
        {showCode && error.firstLevelCode && error.code && (
          <span className="form-error-code">{error.code}</span>
        )}
        <button type="button" className="button" data-size="sm" onClick={onTryAgain}>
          Try again
        </button>
        <GetHelpButton />
        {onThisComputer && error.code !== null && LOCAL_CODES.has(error.code) && (
          <button type="button" className="button" data-size="sm" onClick={onThisComputer}>
            Use This computer
          </button>
        )}
      </div>
      {error.detail && (
        <InfoCard id={id} block>
          {error.detail.source === "gateway" ? (
            <>
              {error.detail.message && <p>What the gateway said: “{error.detail.message}”</p>}
              {error.detail.hint && <p>The gateway&apos;s hint: “{error.detail.hint}”</p>}
              {error.detail.code && (
                <p>
                  The gateway&apos;s code: <code>{error.detail.code}</code>
                </p>
              )}
            </>
          ) : (
            <p>This device reported: “{error.detail.message}”</p>
          )}
        </InfoCard>
      )}
    </>
  );
}

/** What a requested scope lets this device do, in plain words: the six a first pairing asks for. */
const SCOPE_WORDS: Record<string, string> = {
  "operator.read": "Read bots, tasks and conversations",
  "operator.write": "Send messages and stop runs",
  "operator.approvals": "Decide what a bot asks to run",
  "operator.questions": "Answer a bot's questions",
  "operator.admin":
    "Change the gateway's settings and accounts, install plugins, and run commands on its computer",
  "operator.pairing": "Approve and remove other devices",
};

function PairingPanel({
  connection,
  onForgot,
  codeAttempt = false,
}: {
  connection: ConnectionState;
  onForgot: () => void;
  /** A pasted setup code's request waits (setup.md §13): leaving ends that attempt, undone. */
  codeAttempt?: boolean;
}) {
  const send = useCommand();
  const { forget, failure } = useForget();
  const gatewayUrl = connection.gatewayUrl;
  const pairing = connection.pairing!;
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  // While it checks, the button stays focusable (aria-disabled, not disabled),
  // so keyboard focus is still on it when a check finds nothing.
  const check = async () => {
    if (checking) return;
    setChecking(true);
    try {
      await send({ type: "retry" });
    } finally {
      setChecking(false);
      setChecked(true);
    }
  };
  return (
    <section className="panel" aria-labelledby="pair-title">
      <h2 id="pair-title">Approve this device</h2>
      <p className="panel-lede">
        {gatewayLabel(connection.gatewayUrl)} has not seen this device before. Approve it once on
        the gateway's machine and {PRODUCT_NAME} connects by itself.
      </p>
      {pairing.code && (
        <div className="pair-code" data-testid="pairing-code">
          <p className="pair-code-value">
            <span className="visually-hidden">This device's code: {spokenCode(pairing.code)}</span>
            <span aria-hidden="true">{pairing.code}</span>
          </p>
          <p className="pair-code-note">
            Or approve it with one click: open {PRODUCT_NAME} on a device that already has full
            control of this gateway and pick this code there.
          </p>
        </div>
      )}
      <ApprovalNote note={pairing.approveNote} command={pairing.approveCommand} />
      <CommandLine command={pairing.approveCommand} label="Copy approve command" />
      <SetupSteps
        connection={connection}
        loadingBots={false}
        pairingText={
          <>
            {checked ? "Not approved yet, checking again" : "Waiting for approval, checking again"}
            <Countdown until={connection.retryAt} />
          </>
        }
      />
      <ul className="scopes" aria-label="This device asks to">
        {pairing.requestedScopes.map((scope) => (
          <li key={scope} data-scope={scope}>
            {SCOPE_WORDS[scope] ?? scope}
          </li>
        ))}
      </ul>
      <div className="actions">
        <button
          type="button"
          className="button"
          data-size="lg"
          aria-disabled={checking || undefined}
          onClick={() => void check()}
        >
          {checking ? "Checking…" : "Check now"}
        </button>
        {gatewayUrl && (
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="lg"
            onClick={() =>
              // A code's attempt ends through its own Cancel, which keeps none of it.
              codeAttempt
                ? void send({ type: "setupCancelCode" }).then(onForgot, onForgot)
                : void forget(gatewayUrl).then((forgot) => {
                    if (forgot) onForgot();
                  })
            }
          >
            Use another gateway
          </button>
        )}
      </div>
      {failure && (
        <div className="form-error" role="alert" data-testid="forget-problem">
          {failure}
        </div>
      )}
    </section>
  );
}

/** The errors whose way on is This computer: a route's own pairing, a refused proof. */
const LOCAL_CODES: ReadonlySet<string> = new Set([LOCAL_ROUTE_ONLY, "LOCAL_UNVERIFIED"]);

/** The form's address and token. `sent` while they are what this form last submitted. */
type ConnectDraft = { address: string; token: string | null; sent?: true };

export function ConnectForm({
  connection,
  info,
  initialAddress,
  draft,
  setDraft,
  onThisComputer,
}: {
  connection: ConnectionState;
  info: HostInfo;
  initialAddress?: string | undefined;
  draft: ConnectDraft | null;
  setDraft: (draft: ConnectDraft) => void;
  /**
   * Where This computer (local connect) is offered: its way in, for an address whose pairing
   * belongs to it, or whose socket its proof refused.
   */
  onThisComputer?: (() => void) | undefined;
}) {
  const send = useCommand();
  const [seed] = useState(initialAddress ?? connection.gatewayUrl ?? info.devGateway?.url ?? "");
  const url = draft?.address ?? seed;
  const token = draft?.token ?? null;
  const [submitError, setSubmitError] = useState<{ title: string; message: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const busy = connection.status === "connecting";
  // On a host that pairs with full control, a protected address asks for it (§2, §4).
  const full = info.fullControl === true && protectedGatewayUrl(url);
  // Plain ws:// to another computer: said before Connect, so before any token goes.
  const plain = plainRemoteGatewayUrl(url);
  const warningId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!url.trim()) {
      setSubmitError({
        title: "Enter the gateway's address",
        message: "It looks like ws://host:port or wss://host.",
      });
      return;
    }
    setSubmitError(null);
    const address = url.trim();
    setDraft({ address, token, sent: true });
    send({ type: "connect", url: address, token }).catch((error: unknown) =>
      setSubmitError({
        title: "Could not connect",
        message: error instanceof Error ? error.message : String(error),
      }),
    );
  };

  let gatewayError = connection.error;
  if (initialAddress !== undefined && gatewayError && url !== connection.gatewayUrl) {
    try {
      if (validateGatewayUrl(url) !== connection.gatewayUrl) gatewayError = null;
    } catch {
      gatewayError = null;
    }
  }
  const error: ConnectErrorView | null = submitError
    ? {
        title: submitError.title,
        line: submitError.message,
        code: null,
        firstLevelCode: false,
        detail: null,
      }
    : gatewayError
      ? connectErrorView(gatewayError, token ? [token] : [], "form")
      : null;
  // Try again repeats what failed: the saved gateway's connection, or this form. A form edited
  // since then is submitted as it is now, so a new token is the one sent.
  const edited = draft !== null && !draft.sent;
  const tryAgain = () => {
    if (!submitError && gatewayError && connection.gatewayUrl && !edited)
      void send({ type: "retry" });
    else formRef.current?.requestSubmit();
  };

  return (
    <section className="panel" aria-labelledby="connect-title">
      <h2 id="connect-title" className="visually-hidden">
        Connect to your gateway
      </h2>
      <form onSubmit={submit} noValidate ref={formRef}>
        <label className="field">
          <span className="visually-hidden">Gateway address</span>
          <input
            className="input"
            name="url"
            value={url}
            onChange={(event) => {
              const address = event.target.value;
              if (address !== url) {
                setDraft({ address, token: null });
                setSubmitError(null);
              }
            }}
            placeholder="Gateway address"
            autoComplete="off"
            spellCheck={false}
            aria-describedby={plain ? warningId : undefined}
          />
        </label>
        <label className="field">
          <span className="visually-hidden">Gateway token, for pairing</span>
          <input
            className="input"
            name="token"
            type="password"
            value={token ?? ""}
            onChange={(event) => setDraft({ address: url, token: event.target.value || null })}
            placeholder="Gateway token, for pairing"
            autoComplete="off"
          />
        </label>
        {error && (
          <ConnectErrorBlock
            id="connect-error-words"
            error={error}
            showCode
            onTryAgain={tryAgain}
            onThisComputer={onThisComputer}
          />
        )}
        {/* Always there, so a screen reader announces the warning when it appears. */}
        <div aria-live="polite">
          {plain && (
            <p className="form-warning" id={warningId} data-testid="plain-address-warning">
              This connection isn't protected: unless the network between the two computers protects
              it, anyone on the path can read it, the gateway token included, and take over the
              session. Use a secure address (wss://) if the gateway has one.
            </p>
          )}
        </div>
        {/* Only what a new pairing asks for: one saved on this device asks for what it holds now,
            which the form can't read, and what the connection last asked for may have changed. */}
        {plain && (
          <AsksReadNote
            id="asks-read-form"
            line={NEW_ASKS_READ_LINE}
            url={url}
            fullControl={info.fullControl === true}
          />
        )}
        {full && <FullControlConsent />}
        <div className="actions">
          <button
            type="submit"
            className="button"
            data-variant="primary"
            data-size="lg"
            disabled={busy}
            aria-describedby={plain ? warningId : undefined}
          >
            {busy ? "Connecting…" : "Connect a gateway"}
          </button>
          {info.devGateway && (
            <button
              type="button"
              className="button"
              data-variant="quiet"
              data-size="lg"
              disabled={busy}
              title={`${gatewayLabel(info.devGateway.url)}, started with pnpm dev-gateway up`}
              onClick={() => void send({ type: "connectDevGateway" })}
            >
              Use the development gateway
            </button>
          )}
        </div>
        <p className="field-hint">
          {PRODUCT_NAME} works with an OpenClaw gateway you already run.{" "}
          {info.fullControl
            ? "At a secure address (wss://) that isn't localhost, it asks once for full control; at any other address it asks for read access only."
            : info.readOnly
              ? "It asks for read access only."
              : // Why there is no single ask here: full control's token is kept only in secure storage.
                "This build of Clawtrate doesn't keep its credentials in the system's secure storage, so it asks for read access only."}
        </p>
      </form>
    </section>
  );
}

/** Connecting for the first time, and loading the bots once connected. */
function SetupPanel({
  connection,
  loadingBots,
  token,
  onForgot,
}: {
  connection: ConnectionState;
  loadingBots: boolean;
  token?: string | null;
  onForgot: () => void;
}) {
  const send = useCommand();
  const { forget, failure } = useForget();
  const gatewayUrl = connection.gatewayUrl;
  const error = connection.error;
  return (
    <section className="panel" aria-labelledby="setup-title">
      <h2 id="setup-title" className="visually-hidden">
        Setting up {gatewayLabel(connection.gatewayUrl)}
      </h2>
      <SetupSteps connection={connection} loadingBots={loadingBots} />
      {error && !loadingBots && (
        <ConnectErrorBlock
          id="setup-error-words"
          error={connectErrorView(error, token ? [token] : [], "setup")}
          showCode={false}
          onTryAgain={() => void send({ type: "retry" })}
        />
      )}
      {gatewayUrl && (
        <div className="actions">
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="lg"
            onClick={() =>
              void forget(gatewayUrl).then((forgot) => {
                if (forgot) onForgot();
              })
            }
          >
            Use another gateway
          </button>
        </div>
      )}
      {failure && (
        <div className="form-error" role="alert" data-testid="forget-problem">
          {failure}
        </div>
      )}
    </section>
  );
}

/** The gateway speaks a protocol this client does not: nothing is asked of it. */
function ProtocolNotice({
  connection,
  error,
  onForgot,
}: {
  connection: ConnectionState;
  error: ConnectionError;
  onForgot: () => void;
}) {
  const send = useCommand();
  const { forget, failure } = useForget();
  const gatewayUrl = connection.gatewayUrl;
  const protocol = error.protocol;
  const retrying = connection.status === "connecting" || connection.status === "reconnecting";
  const gateway = gatewayTitle(connection);
  return (
    <section className="panel" aria-labelledby="protocol-title" data-testid="protocol-notice">
      <h2 id="protocol-title">This gateway speaks another protocol</h2>
      <p className="panel-lede">
        {protocol?.gateway === null || protocol?.gateway === undefined
          ? `${gateway} does not speak protocol ${protocol?.client ?? ""}, the one this version of ${PRODUCT_NAME} speaks.`
          : `${gateway} speaks protocol ${protocol.gateway}. This version of ${PRODUCT_NAME} speaks protocol ${protocol.client}.`}{" "}
        Update the one that is older, then retry.
      </p>
      <div className="actions">
        <button
          type="button"
          className="button"
          data-size="lg"
          aria-disabled={retrying || undefined}
          onClick={() => {
            if (!retrying) void send({ type: "retry" });
          }}
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
        {gatewayUrl && (
          <button
            type="button"
            className="button"
            data-variant="quiet"
            data-size="lg"
            onClick={() =>
              void forget(gatewayUrl).then((forgot) => {
                if (forgot) onForgot();
              })
            }
          >
            Choose another gateway
          </button>
        )}
      </div>
      {failure && (
        <div className="form-error" role="alert" data-testid="forget-problem">
          {failure}
        </div>
      )}
    </section>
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

/** This computer, as the engine's screens say it before its engine has said it itself. */
function hereOf(connection: ConnectionState): string {
  const said = connection.otherComputer?.here ?? connection.computer;
  if (said !== undefined && said !== "this computer") return said;
  return typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent)
    ? "this PC"
    : "this Mac";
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
  const send = useCommand();
  const here = hereOf(connection);
  const other = connection.otherComputer?.current === true ? connection.otherComputer : null;
  const failed =
    connection.status === "error" ||
    connection.status === "disconnected" ||
    connection.status === "idle";
  const tryAgain = (
    <div className="actions">
      {/* The only way forward on the screen: the main button, as panel 7's Try now. */}
      <button
        type="button"
        className="button"
        data-variant="primary"
        data-size="lg"
        onClick={() => void send({ type: "retry" })}
      >
        Try again
      </button>
    </div>
  );
  let body: ReactNode;
  if (mismatch && other)
    body = (
      <section className="panel" aria-labelledby="engine-title" data-testid="engine-version">
        <h2 id="engine-title">{other.name} runs another version</h2>
        <p className="panel-lede">Update Clawtrate there, then press Try again.</p>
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
        <p className="panel-lede">Press Try again.</p>
        {tryAgain}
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
  discovery,
  info,
  setup,
  mismatch = null,
  inert = false,
  staged,
  onStage,
}: {
  connection: ConnectionState;
  discovery: DiscoveryState;
  info: HostInfo;
  /** Setting up on the host's computer, where the host offers it (`info.setup`). */
  setup?: SetupState | undefined;
  /** The latest protocol mismatch, kept while a retry repeats the handshake. */
  mismatch?: ConnectionError | null;
  /** Set while Settings covers the screen. */
  inert?: boolean;
  /** The app's staged look on this computer (`this-computer.ts`): shown here, bots or not. */
  staged?: boolean;
  onStage?: StageThisComputer;
}) {
  const pairing = connection.status === "pairing" && connection.pairing;
  const pairingDeviceId = pairing && (connection.deviceId ?? pairing.deviceId).slice(0, 8);
  const host = `${info.kind === "web" ? "Web preview" : "Desktop"} ${info.version}`;
  const loadingBots = connection.status === "connected" && discovery.status === "loading";
  const settingUp = loadingBots || connection.status === "connecting";
  // The first question, when the host offers setup and no gateway is saved (docs/design/setup.md §3).
  // A setup the host has under way (another window, or a reload) opens where it stands; a look the
  // host started by itself (local connect, at start) opens on the first screen, which offers a
  // gateway it found and proved.
  const [ownStage, setOwnStage] = useState(false);
  const isStaged = staged ?? ownStage;
  const stage = onStage ?? setOwnStage;
  const [view, setView] = useState<SetupView>(() =>
    isStaged || (setup && setup.phase !== "idle" && !setup.unasked) ? "here" : "first",
  );
  // A look staged from elsewhere while this screen is open (Settings, over the address form)
  // shows here, whichever view was open; where the person goes from it is theirs.
  const [advancedAddress, setAdvancedAddress] = useState<string>();
  // The progress screen replaces the form. Keep its address and token together above it.
  const [draft, setDraft] = useState<ConnectDraft | null>(null);
  const clearDraft = () => setDraft(null);
  const [stagedSeen, setStagedSeen] = useState(isStaged);
  if (stagedSeen !== isStaged) {
    setStagedSeen(isStaged);
    if (isStaged) {
      setDraft(null);
      setView("here");
    }
  }
  const command = useCommand();
  // This computer, from the address form: a staged look. The saved gateway stays selected, with
  // this form, until a Connect on the new offer replaces it; Back returns here.
  const stageLook = () => {
    setDraft(null);
    setView("here");
    void thisComputer(command, stage);
  };
  // Leaving the staged look, by Back or Advanced, returns to the saved gateway's form.
  const onView = (next: SetupView, address?: string) => {
    setDraft(null);
    setAdvancedAddress(next === "advanced" ? address : undefined);
    if (isStaged && (next === "first" || next === "advanced")) stage(false);
    setView(next);
  };
  const setupOwns =
    setup !== undefined &&
    // A pasted code's connect (setup.md §13); a pairing it waits on shows the pairing screen first.
    ((setup.code !== undefined && setup.code !== null) ||
      setup.phase === "installing" ||
      setup.phase === "install-failed" ||
      setup.phase === "confirming" ||
      setup.phase === "connecting" ||
      setup.phase === "failed" ||
      // A setup that finished stops speaking for the connection once it ends in an error: a
      // refused reconnect says why, with its ways on, on the form below.
      (setup.phase === "done" &&
        connection.status !== "connected" &&
        connection.status !== "error") ||
      // A saved pairing gone or appeared under setup's connection: its card asks again.
      (setup.phase === "found" &&
        (connection.error?.code === SETUP_PAIRING_GONE ||
          connection.error?.code === SETUP_PAIRING_APPEARED)));
  const localProtocolFailure = info.setup?.local === true && setup?.failure?.kind === "protocol";
  const noGateway = connection.status === "idle" && connection.gatewayUrl === null;
  const showSetup =
    info.setup !== undefined &&
    setup !== undefined &&
    (setupOwns || ((noGateway || isStaged) && view !== "advanced"));
  // Advanced: the address-and-token form as it was, with Back to the first question.
  const advancedBack =
    info.setup !== undefined && view === "advanced" && noGateway ? () => onView("first") : null;
  // Advanced replaces the setup screens on the same screen, so focus moves here: to the
  // address field going in, to the question's title coming back. Not on launch.
  const card = useRef<HTMLDivElement>(null);
  const lastView = useRef(view);
  useEffect(() => {
    const from = lastView.current;
    lastView.current = view;
    if (from === view) return;
    if (view === "advanced") card.current?.querySelector<HTMLElement>("input")?.focus();
    else if (from === "advanced")
      card.current?.querySelector<HTMLElement>("[data-s-title]")?.focus();
  }, [view]);
  return (
    <main className="connect" inert={inert}>
      <div className="connect-drag" />
      <div className="connect-card" ref={card}>
        {/* On the engine the gateway's form, steps and buttons are never drawn. */}
        {info.engine === true ? (
          <EngineConnect connection={connection} mismatch={mismatch} />
        ) : mismatch && !localProtocolFailure ? (
          <>
            <header className="connect-brand">
              <img src={logoUrl} alt={PRODUCT_NAME} width={56} height={56} />
            </header>
            <ProtocolNotice connection={connection} error={mismatch} onForgot={clearDraft} />
            <p className="connect-foot">
              {gatewayLabel(connection.gatewayUrl)}
              {connection.serverVersion ? ` · OpenClaw ${connection.serverVersion}` : ""} · {host}
            </p>
          </>
        ) : pairing ? (
          <>
            <header className="connect-brand">
              <img src={logoUrl} alt={PRODUCT_NAME} width={56} height={56} />
            </header>
            <PairingPanel
              connection={connection}
              onForgot={clearDraft}
              codeAttempt={!!setup?.code}
            />
            <ConnectFoot
              // Without a request id, the device id identifies the entry in the pending list.
              lead={pairing.requestId ? host : `This device ${pairingDeviceId} · ${host}`}
              ids={
                pairing.requestId
                  ? `Request ${pairing.requestId.slice(0, 8)} · this device ${pairingDeviceId}`
                  : null
              }
            />
          </>
        ) : showSetup ? (
          <SetupFlow
            view={view === "advanced" ? "here" : view}
            onView={onView}
            setup={setup!}
            connection={connection}
            info={info}
          />
        ) : (
          <>
            {advancedBack && (
              <div className="s-top">
                <button
                  type="button"
                  className="button"
                  data-variant="quiet"
                  data-size="sm"
                  onClick={advancedBack}
                >
                  <BackIcon />
                  Back
                </button>
              </div>
            )}
            <header className="connect-brand">
              <img src={logoUrl} alt="" width={56} height={56} />
              <h1>{PRODUCT_NAME}</h1>
              <p>{SLOGAN}</p>
            </header>
            {settingUp ? (
              <SetupPanel
                connection={connection}
                loadingBots={loadingBots}
                token={draft?.token ?? null}
                onForgot={clearDraft}
              />
            ) : (
              <ConnectForm
                key={advancedAddress ?? "saved"}
                connection={connection}
                info={info}
                initialAddress={advancedAddress}
                draft={draft}
                setDraft={setDraft}
                onThisComputer={info.setup?.local === true ? stageLook : undefined}
              />
            )}
            <ConnectFoot
              lead={connection.deviceId ? host : `Preparing device identity… · ${host}`}
              ids={connection.deviceId ? `This device ${connection.deviceId.slice(0, 8)}` : null}
            />
          </>
        )}
      </div>
      <Ensemble />
    </main>
  );
}

/**
 * The connection screens' foot (section 10). Ids used only for support sit behind Details.
 */
function ConnectFoot({ lead, ids }: { lead: string; ids: string | null }) {
  return (
    <div className="connect-foot">
      <p>{lead}</p>
      {ids && (
        <details className="b-disclosure connect-ids">
          <summary>
            <ChevronIcon />
            Details
          </summary>
          <p className="b-disclosure-body">{ids}</p>
        </details>
      )}
    </div>
  );
}

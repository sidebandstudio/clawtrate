// Setting up (docs/design/setup.md §3, §4, §6, §7): the first question,
// the look on this computer and what it found, and Connect. What the look
// found comes from the host (`state.setup`); every sentence here is fixed
// copy, and the only values in it are the facts the host checked.

import { GetHelpButton } from "../GetHelp.tsx";
import type {
  ConnectionState,
  HostInfo,
  InstallAction,
  InstallLocation,
  InstallFailure,
  OnboardClassification,
  LookService,
  SetupFailureKind,
  SetupLook,
  SetupRefusal,
  SetupState,
} from "@clawtrate/core";
import {
  INSTALL_MACOS_MINIMUM,
  INSTALL_NODE_VERSION,
  INSTALL_OPENCLAW_VERSION,
  OLDEST_OPENCLAW_VERSION,
  PROOF_REFUSAL_LINES,
  TESTED_OPENCLAW_VERSION,
  type ProofRefusalKind,
} from "@clawtrate/core";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import logoUrl from "../assets/logo-mark.png";
import { useCommand } from "../bridge.tsx";
import { PRODUCT_NAME, SLOGAN } from "../ConnectScreen.tsx";
import { FullControlConsent } from "../FullControl.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { leaveLook } from "../this-computer.ts";
import { CodeProgress, PasteCode } from "./CodeScreens.tsx";
import {
  BackIcon,
  CheckIcon,
  ChevronIcon,
  ClockIcon,
  CloseIcon,
  InfoIcon,
  PauseIcon,
  PlusIcon,
  WarnIcon,
} from "../icons.tsx";
// The `b-` rows and notes come with bots.css, which Shell and Settings load; importing it
// here too would move it ahead in the cascade and change other screens.
import "./setup.css";

/** The screens the person moves between here; the look's own come from the host. */
export type SetupView = "first" | "here" | "another" | "advanced" | "code";

const INSTALL_DOCS = "https://docs.openclaw.ai/install";

/** A screen's title: its heading, focused when the screen appears, and announced. */
function Title({ children, id }: { children: ReactNode; id: string }) {
  return (
    <h2 className="s-title" id={id} tabIndex={-1} data-s-title>
      {children}
    </h2>
  );
}

function Back({ onBack }: { onBack: () => void }) {
  return (
    <div className="s-top">
      <button type="button" className="button" data-variant="quiet" data-size="sm" onClick={onBack}>
        <BackIcon />
        Back
      </button>
    </div>
  );
}

const Mark = () => <img className="s-mark" src={logoUrl} alt="" width={44} height={44} />;

type StepState = "waiting" | "running" | "done" | "failed";

/** The step list (§2 "New components"), with the elapsed time on a step running past 10 s. */
function Steps({
  steps,
  current,
  failed,
  paused,
  details,
}: {
  steps: string[];
  current: number;
  failed?: boolean;
  paused?: boolean;
  /** A line under a step, such as what the installer reported. */
  details?: Array<string | null>;
}) {
  // Seconds on the running step, measured from when it started: time the window spent
  // suspended counts too, which counting the timer's calls would miss.
  const [timed, setTimed] = useState({ step: current, seconds: 0 });
  if (timed.step !== current) setTimed({ step: current, seconds: 0 });
  useEffect(() => {
    if (failed || paused) return;
    const at = Date.now();
    const timer = setInterval(
      () => setTimed({ step: current, seconds: Math.floor((Date.now() - at) / 1000) }),
      1000,
    );
    return () => clearInterval(timer);
  }, [current, failed, paused]);
  const elapsed = timed.step === current ? timed.seconds : 0;
  return (
    <>
      {/* The step under way, said when it changes; never its seconds. */}
      <p className="visually-hidden" aria-live="polite" data-testid="setup-step-live">
        {failed || paused ? "" : (steps[current] ?? "")}
      </p>
      <ol className="s-steps" aria-label="Steps" data-testid="setup-step-list">
        {steps.map((text, index) => {
          const state: StepState =
            index < current
              ? "done"
              : index > current || paused
                ? "waiting"
                : failed
                  ? "failed"
                  : "running";
          return (
            <li
              key={text}
              data-state={state}
              aria-current={state === "running" ? "step" : undefined}
              aria-label={`${text}, ${state}`}
            >
              <span className="s-step-mark" aria-hidden="true">
                {state === "done" ? <CheckIcon /> : state === "failed" ? <CloseIcon /> : null}
              </span>
              <span>
                {text}
                {details?.[index] && <span className="s-step-detail">{details[index]}</span>}
              </span>
              <span className="s-step-time">
                {state === "running" && elapsed >= 10 ? `${elapsed} s` : ""}
              </span>
            </li>
          );
        })}
      </ol>
    </>
  );
}

function Note({
  tone,
  lead,
  children,
}: {
  tone?: "warn" | "danger";
  lead?: string;
  children?: ReactNode;
}) {
  return (
    <div
      className="b-note"
      data-tone={tone}
      role={tone === "danger" ? "alert" : "status"}
      data-testid="setup-note"
    >
      {tone ? <WarnIcon /> : <ClockIcon />}
      <div>
        <p>
          {lead && <b>{lead}</b>}
          {lead && children ? " " : null}
          {children}
        </p>
      </div>
    </div>
  );
}

type Tone = "ok" | "warn" | "danger" | undefined;

/** What the look found: a mark, a title, at most five facts. */
function Found({
  mark,
  tone,
  heading,
  facts,
  children,
}: {
  mark: ReactNode;
  tone?: Tone;
  heading: string;
  facts?: Array<[string, string]>;
  children?: ReactNode;
}) {
  return (
    <>
      <div className="s-found" data-testid="setup-found">
        <span className="empty-mark" data-tone={tone} aria-hidden="true">
          {mark}
        </span>
        <h3>{heading}</h3>
        {facts && (
          <dl className="facts">
            {facts.map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
      {children}
    </>
  );
}

function Lede({ children }: { children: ReactNode }) {
  return <p className="s-lede">{children}</p>;
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="s-hint">{children}</p>;
}

function Actions({ children }: { children: ReactNode }) {
  return <div className="s-actions">{children}</div>;
}

function Primary({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      className="button"
      data-variant="primary"
      data-size="lg"
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function Quiet({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="button" data-variant="quiet" data-size="lg" onClick={onClick}>
      {children}
    </button>
  );
}

function SmallLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className="button" data-variant="quiet" data-size="sm" onClick={onClick}>
      {children}
    </button>
  );
}

function ExternalLink({ children, href }: { children: ReactNode; href: string }) {
  return (
    <a
      className="button"
      data-variant="quiet"
      data-size="sm"
      href={href}
      target="_blank"
      rel="noreferrer noopener"
    >
      {children}
    </a>
  );
}

const SERVICE_WORDS: Record<LookService, string> = {
  launchagent: "LaunchAgent",
  "launchagent-stopped": "LaunchAgent, stopped",
  systemd: "systemd user service",
  "systemd-stopped": "systemd user service, stopped",
  none: "No matching service reported",
};

/** A fact the look established, or "Not reported". */
const NOT_REPORTED = "Not reported";
const serviceWords = (service: LookService | null) =>
  service ? SERVICE_WORDS[service] : NOT_REPORTED;

function runningFacts(look: SetupLook): Array<[string, string]> {
  return [
    ["Version", look.version ?? NOT_REPORTED],
    ["Profile", look.profile ?? NOT_REPORTED],
    [
      "Listens",
      look.listens === "loopback"
        ? "Configured for loopback"
        : look.listens === "lan"
          ? "Configured for LAN"
          : NOT_REPORTED,
    ],
    ["Service", serviceWords(look.service)],
  ];
}

/** What Connect does, said only as far as it is true for this device. */
const CONNECT_HINT: Record<NonNullable<SetupLook["access"]>, string> = {
  new: "Clawtrate asks for read access. The gateway may ask its owner to approve this device.",
  paired: "This device has a saved pairing for this address. Clawtrate asks for read access.",
};

/**
 * With local connect: what Connect does, where this device can't hold full control, or is
 * already paired there. Where it can, the consent line above Connect says it instead.
 */
const LOCAL_HINT: Record<NonNullable<SetupLook["access"]>, string> = {
  new: "Clawtrate asks for read access. OpenClaw may ask its owner to approve this device.",
  paired: "This device is already paired with it. Clawtrate connects with that pairing.",
};

/** The heading of the offer local connect makes, and the line under it: what its check found. */
export const LOCAL_FOUND_HEADING = "Found your OpenClaw settings on this Mac";
export const LOCAL_FOUND_LINE = "What is listening at the port they name matches them.";

/**
 * This computer's gateway, its socket matched to this account's OpenClaw profile by the host
 * (local connect): Connect is the one step, with the consent line above it where this device
 * asks for full control.
 */
function LocalConnect({
  look,
  full,
  onConnect,
}: {
  look: SetupLook;
  full: boolean;
  /** Called as Connect is pressed, before the host is asked. */
  onConnect?: () => void;
}) {
  const send = useCommand();
  const asksFull = full && look.access !== "paired";
  // A press that lands as Connect appears was aimed at what was there before: nothing happens.
  const shownAt = useRef<number | null>(null);
  useEffect(() => {
    shownAt.current = performance.now();
  }, []);
  const connect = () => {
    if (shownAt.current === null || performance.now() - shownAt.current < CONNECT_ARM_MS) return;
    onConnect?.();
    void send({ type: "setupConnect" });
  };
  return (
    <>
      <Lede>{LOCAL_FOUND_LINE}</Lede>
      {look.profile && look.others.length > 0 && <Hint>Using the {look.profile} profile.</Hint>}
      {asksFull && <FullControlConsent />}
      <Actions>
        <Primary onClick={connect}>Connect</Primary>
      </Actions>
      {!asksFull && <Hint>{LOCAL_HINT[look.access ?? "new"]}</Hint>}
    </>
  );
}

/** Other services and profiles the look saw: named, never used. */
function Others({ others, onAdvanced }: { others: string[]; onAdvanced: () => void }) {
  if (others.length === 0) return null;
  return (
    <>
      <Note>{`Other OpenClaw services or profile folders reported here: ${others.join(", ")}.`}</Note>
      <p className="s-links">
        <SmallLink onClick={onAdvanced}>Advanced</SmallLink>
      </p>
    </>
  );
}

const CANT_TELL: Record<string, string> = {
  timeout: "The look didn't finish in time.",
  shape: "Clawtrate couldn't read the OpenClaw result.",
  "no-answer": "The gateway didn't answer in time.",
  "not-set-up": "OpenClaw didn't report a config file for this profile.",
  endpoint:
    "Clawtrate couldn't confirm where this gateway answers, so it doesn't connect to it by itself. Use Advanced.",
  "read-only":
    "This version of OpenClaw can change its own installation whenever one of its commands runs, so Clawtrate doesn't run it to look. Use Advanced with the gateway's address and token.",
  settings: "Clawtrate couldn't read usable OpenClaw settings for this Mac.",
  "settings-unfinished": "Clawtrate couldn't finish reading OpenClaw's settings.",
  tls: "These settings may require a secure address. Use Advanced to connect with the gateway's address.",
};

/** Which fact local connect's proof refused, when the host said (`ProofRefusalKind`). */
const proofKind = (reason: string | null): ProofRefusalKind | null =>
  reason !== null && Object.hasOwn(PROOF_REFUSAL_LINES, reason)
    ? (reason as ProofRefusalKind)
    : null;

/** What local connect's proof refused, in its own words, at this port. */
function refusalWords(reason: string | null, port: number | null): string {
  const kind = proofKind(reason);
  return kind
    ? PROOF_REFUSAL_LINES[kind](port)
    : `Clawtrate couldn't verify what is listening at port ${port}.`;
}

/** The found card and actions for each result of the look (§6). */
function LookResult({
  look,
  offer,
  onAdvanced,
  onAnother,
  onInstall,
  onLookAgain: lookAgain,
  confirming,
  full,
}: {
  look: SetupLook;
  offer: NonNullable<HostInfo["setup"]>;
  onAdvanced: () => void;
  onAnother: () => void;
  onInstall: () => void;
  onLookAgain: () => void;
  confirming: boolean;
  /** This device asks for full control at a new pairing (`HostInfo.fullControl`). */
  full: boolean;
}) {
  const send = useCommand();
  const advanced = <Primary onClick={onAdvanced}>Use Advanced</Primary>;
  switch (look.outcome) {
    case "running":
      if (offer.local)
        return (
          <Found mark={<CheckIcon />} tone="ok" heading={LOCAL_FOUND_HEADING}>
            <LocalConnect look={look} full={full} />
          </Found>
        );
      return (
        <Found
          mark={<CheckIcon />}
          tone="ok"
          heading="OpenClaw is running"
          facts={runningFacts(look)}
        >
          {offer.pair ? (
            <>
              <Actions>
                <button
                  type="button"
                  className="button"
                  data-variant="primary"
                  data-size="lg"
                  aria-disabled={confirming || undefined}
                  onClick={() => {
                    if (!confirming) void send({ type: "setupConnect" });
                  }}
                >
                  Connect read-only
                </button>
              </Actions>
              <Hint>{CONNECT_HINT[look.access ?? "new"]}</Hint>
            </>
          ) : (
            <>
              <Note>
                Pairing needs the desktop app, which asks you first. In this web preview, use
                Advanced.
              </Note>
              <Actions>{advanced}</Actions>
            </>
          )}
        </Found>
      );
    case "untested":
      return (
        <Found
          mark={<CheckIcon />}
          tone="ok"
          heading="OpenClaw is running"
          facts={runningFacts(look)}
        >
          {/* A plain line, said with the screen's title: it is why Advanced is the way on. */}
          <p className="s-lede s-after-facts" data-s-announce="">
            {`OpenClaw ${look.version} isn't the version this ${PRODUCT_NAME} is tested with (${TESTED_OPENCLAW_VERSION}). Use Advanced to try connecting.`}
          </p>
          <Actions>{advanced}</Actions>
        </Found>
      );
    case "too-old":
      return (
        <Found
          mark={<CloseIcon />}
          tone="danger"
          heading="This OpenClaw is too old for automatic setup"
        >
          <Lede>{`Automatic setup requires OpenClaw ${OLDEST_OPENCLAW_VERSION} or later. Clawtrate found ${look.version}.`}</Lede>
          <Actions>
            <Primary onClick={lookAgain}>Look again</Primary>
            <Quiet onClick={onAdvanced}>Use Advanced</Quiet>
          </Actions>
        </Found>
      );
    case "unverified":
      return (
        <Found mark={<WarnIcon />} tone="warn" heading="OpenClaw settings found">
          <Lede>{refusalWords(look.reason, look.port)}</Lede>
          <Actions>
            {advanced}
            <Quiet onClick={lookAgain}>Look again</Quiet>
          </Actions>
        </Found>
      );
    case "stopped": {
      const canStart = offer.local && look.canStart;
      return (
        <Found
          mark={<PauseIcon />}
          heading={
            offer.local
              ? "OpenClaw's gateway isn't running"
              : "OpenClaw is installed but not running"
          }
          facts={[
            // Local connect reads settings, not the program or its service.
            ...(offer.local
              ? []
              : ([
                  ["Installed program", look.version ?? NOT_REPORTED],
                  ["Service", serviceWords(look.service)],
                ] as Array<[string, string]>)),
            ...(offer.local && look.profile && look.others.length > 0
              ? ([["Profile", look.profile]] as Array<[string, string]>)
              : []),
            ["Port", `No gateway answered on port ${look.port}`],
          ]}
        >
          <Lede>
            {canStart
              ? "OpenClaw will keep running after Clawtrate closes."
              : "Clawtrate couldn't find a service it can start for this gateway."}
          </Lede>
          <Actions>
            {canStart ? (
              <>
                <Primary onClick={() => void send({ type: "setupStart" })}>Start OpenClaw</Primary>
                <Quiet onClick={lookAgain}>Look again</Quiet>
              </>
            ) : (
              <Primary onClick={lookAgain}>Look again</Primary>
            )}
          </Actions>
          <p className="s-links">
            <SmallLink onClick={onAdvanced}>Advanced</SmallLink>
          </p>
        </Found>
      );
    }
    case "program-missing":
      return (
        <Found
          mark={<WarnIcon />}
          tone="warn"
          heading="OpenClaw seems to be set up here, but Clawtrate can't find its program"
        >
          <Lede>Clawtrate can't check this gateway without finding its OpenClaw program.</Lede>
          <p className="s-links">
            <SmallLink onClick={onAdvanced}>Advanced</SmallLink>
          </p>
        </Found>
      );
    case "cant-tell": {
      const skipped = look.reason === "read-only" || look.reason === "tls";
      return (
        <Found
          // A check skipped on purpose, or settings that ask for a secure address, is no failure.
          mark={skipped ? <InfoIcon /> : <WarnIcon />}
          tone={skipped ? undefined : "warn"}
          heading={
            // TLS on: the settings were read, and local connect has no Connect for them.
            look.reason === "tls"
              ? "OpenClaw settings found"
              : "Clawtrate couldn't tell what is on this computer"
          }
        >
          <Lede>{CANT_TELL[look.reason ?? "shape"]}</Lede>
          {look.reason === "settings-unfinished" ? (
            // The host already read again by itself: looking again is the likely way on.
            <Actions>
              <Primary onClick={lookAgain}>Look again</Primary>
              <Quiet onClick={onAdvanced}>Use Advanced</Quiet>
            </Actions>
          ) : (
            <Actions>
              {advanced}
              <Quiet onClick={lookAgain}>Look again</Quiet>
            </Actions>
          )}
        </Found>
      );
    }
    case "cant-run":
      return (
        <Found mark={<WarnIcon />} tone="warn" heading="Clawtrate couldn't run OpenClaw here">
          <Lede>
            Clawtrate found OpenClaw's program, but it didn't start. Check that OpenClaw runs here,
            or use Advanced.
          </Lede>
          <Actions>
            {advanced}
            <Quiet onClick={lookAgain}>Look again</Quiet>
          </Actions>
        </Found>
      );
    case "not-token":
      return (
        <Found mark={<InfoIcon />} heading="This gateway uses another way to sign in">
          <Lede>Clawtrate connects by itself only to gateways that use a token. Use Advanced.</Lede>
          <p className="s-links">
            <SmallLink onClick={onAdvanced}>Advanced</SmallLink>
          </p>
        </Found>
      );
    case "named-profile":
      return (
        <Found mark={<InfoIcon />} heading={`OpenClaw settings found for ${look.profile}`}>
          <Lede>Clawtrate needs this profile's gateway address to connect.</Lede>
          <Actions>
            {advanced}
            <Quiet onClick={lookAgain}>Look again</Quiet>
          </Actions>
        </Found>
      );
    case "not-found":
      if (offer.install)
        return (
          <Found mark={<PlusIcon />} heading="Clawtrate didn't find OpenClaw here">
            {look.leftover && (
              <Hint>
                An earlier setup attempt didn't finish. Clawtrate checks its files before trying
                again.
              </Hint>
            )}
            <div className="s-actions s-install-actions">
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-size="lg"
                aria-disabled={confirming || undefined}
                onClick={() => {
                  if (!confirming) onInstall();
                }}
              >
                Set up OpenClaw here
              </button>
              <InfoTip id="setup-install-info" about="setting up OpenClaw" />
            </div>
            <InfoCard id="setup-install-info">
              Clawtrate downloads OpenClaw {INSTALL_OPENCLAW_VERSION} from npm and Node.js{" "}
              {INSTALL_NODE_VERSION} from nodejs.org. It checks both against fingerprints built into
              this version. OpenClaw's installer then fetches dependencies from npm. Clawtrate
              doesn't verify those downloads. Their code runs with your account's permissions. The
              program goes in the openclaw folder in Clawtrate's app data. The gateway uses the
              clawtrate profile in your home folder and starts when you log in. Clawtrate connects
              this Mac with full control. The gateway listens only on this Mac, with network
              discovery and Tailscale access off. Other devices won't find it automatically unless
              you enable discovery. To remove OpenClaw, run{" "}
              <code>bin/openclaw --profile clawtrate uninstall</code> from the openclaw folder in
              Clawtrate's app data. By default, the command removes only the gateway service. Your
              bots' files stay in the .openclaw-clawtrate folder in your home folder, and the
              program stays in the openclaw folder in Clawtrate's app data. You can move those
              folders and the openclaw-install.json file in Clawtrate's app data to the Trash
              yourself.
            </InfoCard>
            <p className="s-links">
              <SmallLink onClick={onAdvanced}>Advanced</SmallLink>
            </p>
          </Found>
        );
      if (offer.macOSTooOld)
        return (
          <Found mark={<PlusIcon />} heading="Clawtrate didn't find OpenClaw here">
            <Lede>
              Setting OpenClaw up on this Mac needs macOS {INSTALL_MACOS_MINIMUM} or later, so
              update macOS or use OpenClaw on another computer.{" "}
              <InfoTip id="setup-macos-info" about="the macOS setup needs" />
            </Lede>
            <InfoCard id="setup-macos-info">
              Clawtrate sets OpenClaw up with Node.js {INSTALL_NODE_VERSION}, whose macOS builds
              need macOS {INSTALL_MACOS_MINIMUM} or later. Clawtrate itself runs on this Mac and
              connects to OpenClaw on another computer.
            </InfoCard>
            <Actions>
              <Primary onClick={onAnother}>Use another computer</Primary>
              <button type="button" className="button" data-size="lg" onClick={lookAgain}>
                Look again
              </button>
            </Actions>
            <p className="s-links">
              <SmallLink onClick={onAdvanced}>Advanced</SmallLink>
            </p>
          </Found>
        );
      return (
        <Found mark={<PlusIcon />} heading="Clawtrate didn't find OpenClaw here">
          <Lede>
            Setting OpenClaw up from Clawtrate isn't in this version. Install it with OpenClaw's own
            instructions, then look again.
          </Lede>
          <Actions>
            <Primary onClick={lookAgain}>Look again</Primary>
            <Quiet onClick={onAnother}>It runs on another computer</Quiet>
          </Actions>
          <p className="s-links">
            <ExternalLink href={INSTALL_DOCS}>OpenClaw's own install instructions</ExternalLink>
          </p>
        </Found>
      );
    case "windows":
      return (
        <Found mark={<PlusIcon />} heading="Use Advanced on Windows">
          <Lede>
            Clawtrate can't yet look for OpenClaw on Windows. It doesn't set OpenClaw up on Windows
            either: OpenClaw's Windows installer can change Node.js or PATH and installs OpenClaw
            globally.
          </Lede>
          <Actions>
            {advanced}
            <button type="button" className="button" data-size="lg" onClick={onAnother}>
              Use another computer
            </button>
          </Actions>
          <p className="s-links">
            <ExternalLink href={INSTALL_DOCS}>OpenClaw's own install instructions</ExternalLink>
          </p>
        </Found>
      );
  }
}

/** Connect's failures (§7), in fixed copy. */
const FAILURES: Record<
  SetupFailureKind,
  {
    lead: string;
    text?: (port: number | null, exit: number | null) => string;
    next: "retry" | "look" | "back" | "advanced" | "bots";
    step: number;
  }
> = {
  "code-failed": {
    lead: "Couldn't make a one-time code.",
    text: (_port, exit) =>
      exit === null
        ? ""
        : exit === 0
          ? "OpenClaw didn't return a usable setup code."
          : `OpenClaw exited with code ${exit}.`,
    next: "retry",
    step: 0,
  },
  "code-refused": {
    lead: "The one-time code didn't work.",
    text: () => "Clawtrate makes a new one when you try again.",
    next: "retry",
    step: 1,
  },
  grant: {
    lead: "The gateway granted something other than read access, so Clawtrate disconnected.",
    next: "back",
    step: 1,
  },
  unreachable: {
    lead: "",
    text: () => "The gateway may have just stopped.",
    next: "look",
    step: 1,
  },
  changed: {
    lead: "This changed since you looked.",
    text: () => "Look again.",
    next: "look",
    step: 0,
  },
  unverified: {
    lead: "",
    text: () => "No credential was sent to it. Use Advanced, or look again.",
    next: "advanced",
    step: 0,
  },
  unanswered: {
    lead: "",
    text: () => "It may have stopped or started with different settings.",
    next: "advanced",
    step: 1,
  },
  "no-dialog": {
    lead: "Pairing needs the desktop app, which asks you first.",
    text: () => "In this web preview, use Advanced.",
    next: "advanced",
    step: 0,
  },
  refused: { lead: "", next: "advanced", step: 0 },
  bots: {
    lead: "Connected, but Clawtrate couldn't read your bots.",
    text: () => "Try again, or go back.",
    next: "bots",
    step: 2,
  },
  cleanup: {
    lead: "Clawtrate couldn't close the connection it started.",
    text: () => "Go back to try again.",
    next: "back",
    step: 1,
  },
  "not-started": { lead: "OpenClaw didn't start.", next: "retry", step: 0 },
  protocol: { lead: "", next: "look", step: 1 },
  "token-refused": {
    lead: "OpenClaw refused the token from its settings.",
    text: () => "If you have a different token, you can enter it in Advanced.",
    next: "advanced",
    step: 1,
  },
  other: {
    lead: "Clawtrate couldn't connect to the gateway.",
    next: "retry",
    step: 1,
  },
};

/** Connect's steps: a new pairing, or a device that is already paired there. */
const CONNECT_STEPS: Record<NonNullable<SetupLook["access"]>, string[]> = {
  new: ["Making a one-time code", "Requesting read access", "Loading your bots"],
  paired: ["Checking the gateway", "Requesting read access", "Loading your bots"],
};
/** And with local connect (setup-effortless.md §3). */
const LOCAL_CONNECT_STEPS: Record<NonNullable<SetupLook["access"]>, string[]> = {
  new: ["Checking it matches OpenClaw's settings", "Pairing this Mac", "Loading your bots"],
  paired: ["Checking it matches OpenClaw's settings", "Connecting this Mac", "Loading your bots"],
};

/** Why a run that must look in a sandbox couldn't use the one it was given, in words. */
const REFUSED: Record<SetupRefusal, string> = {
  missing: "none was given to this run.",
  file: "its description isn't in a private folder of yours under the system's temporary root, reached without links, or has the wrong shape.",
  home: "its home and working folder must be outside the account's home.",
  state: "its state folder or config didn't pass the run's checks.",
  pairing: "it pairs only in its pairing scenario.",
};
const START_STEPS = ["Starting OpenClaw", "Checking the gateway"];
const LOOK_STEPS = ["Finding OpenClaw", "Checking its version", "Asking the gateway"];
const LOCAL_LOOK_STEPS = ["Reading OpenClaw's settings", "Checking it matches OpenClaw's settings"];

/** How long Connect ignores presses after it appears: they were aimed at what was there. */
export const CONNECT_ARM_MS = 500;
/**
 * How long the first screen waits, with nothing on it to press, for the host's own look at
 * start. Then it asks its question, and a result that comes later doesn't take its place.
 */
export const START_WAIT_MS = 3_000;

/** The first look can lead with either a proved gateway or the local setup card. */
const offeredHere = (offer: NonNullable<HostInfo["setup"]>, setup: SetupState) => {
  if (offer.local !== true || !setup.unasked || setup.phase !== "found") return null;
  const outcome = setup.look?.outcome;
  return outcome === "running" || outcome === "not-found" || outcome === "named-profile"
    ? outcome
    : null;
};

/**
 * Setting OpenClaw up (§10): the steps, in the host's order, for the version the attempt
 * installs: the pin, or an earlier attempt's own.
 */
const installSteps = (version: string) => [
  `Download and check OpenClaw ${version}`,
  "Install Node.js and OpenClaw",
  "Set up the gateway",
  "Start and check",
];

/** Onboarding's failure classes in words (§6, "Start OpenClaw"; §10). */
const CLASSIFICATION: Record<OnboardClassification, string> = {
  "service-missing": "The service isn't installed.",
  "startup-blocked": "OpenClaw couldn't start the gateway.",
  "not-listening": "Nothing is listening yet.",
  "service-stopped": "The service is installed but stopped.",
  "auth-mismatch": "The gateway's sign-in settings don't match.",
  "module-missing": "Part of OpenClaw's program is missing.",
  "systemd-user-unavailable": "This session can't run a systemd user service.",
};

/** Each install failure's cause, in fixed copy. */
function installCause(failure: InstallFailure): string {
  switch (failure.kind) {
    case "exists":
      return "Clawtrate won't replace it.";
    case "write":
      return "Clawtrate couldn't read or write a file it needs. Check that there is space and that its app data can be written.";
    case "user-service":
      return "Setting OpenClaw up here needs a running systemd user manager, as a desktop login has.";
    case "download":
      return "The download didn't finish.";
    case "download-short":
      return "The download ended before all its bytes arrived.";
    case "download-space":
      return "Clawtrate ran out of space while saving a download.";
    case "fingerprint":
      return "A download didn't match its expected fingerprint. Setup stopped before extracting either archive.";
    case "unpack":
      return "Clawtrate couldn't unpack a checked download.";
    case "installer-changed":
      return "The checked installer isn't the one this version of Clawtrate expects.";
    case "installer":
      return "The installer didn't finish successfully.";
    case "no-program":
      return "Clawtrate couldn't find the installed OpenClaw program, or it isn't the checked one.";
    case "node-not-checked":
      return "Clawtrate couldn't confirm the installer would use the checked Node.js.";
    case "onboard":
      return failure.classification
        ? CLASSIFICATION[failure.classification]
        : failure.exitCode === null || failure.exitCode === 0
          ? "OpenClaw's setup didn't report a gateway Clawtrate can use."
          : `OpenClaw's setup stopped (exit ${failure.exitCode}).`;
    case "service":
      return "Clawtrate couldn't confirm the gateway's user service was installed.";
    case "service-appeared":
      return "A Clawtrate service appeared on this computer while setting up; Clawtrate left it as it is.";
    case "not-answering":
      return "Clawtrate couldn't confirm the new gateway was running on its chosen port.";
    case "expired":
      return "Try again.";
    case "trash":
    case "restore":
      return "";
    case "changed":
    case "unchecked":
      return "Look again.";
    case "running":
      return "Clawtrate left that attempt’s files where they are.";
  }
}

/** What a failed attempt left, said after its cause. */
const CLEANUP: Record<InstallFailure["cleanup"], string> = {
  none: "",
  removed: " Clawtrate removed this attempt's program files and install record.",
  unproven:
    " Check the clawtrate profile and Clawtrate’s app data. Some setup files may still be there.",
  kept: " Clawtrate kept the gateway files in the clawtrate profile and its app data.",
  running:
    " A program this step started is still running, so Clawtrate left this attempt’s files where they are.",
};

/** A failure before the first step: its own lead, and no step drawn as failed. */
const BEFORE: Partial<Record<InstallFailure["kind"], string>> = {
  exists: "A clawtrate folder, service or install record already exists.",
  write: "Clawtrate couldn't prepare the install.",
  "user-service": "This session can't run a systemd user service.",
  changed: "This changed since you looked.",
  unchecked: "Clawtrate couldn't check whether OpenClaw was already set up.",
  expired: "This setup confirmation expired.",
  trash: "Clawtrate couldn’t move the unfinished setup folders to the Trash.",
  restore: "Clawtrate couldn’t put the setup files back in their original folders.",
  running: "A program an earlier setup started is still running.",
};

/** The typed record of a failed step (§10): the step, the error category, the exit code. */
const CATEGORY: Record<InstallFailure["kind"], string> = {
  exists: "Already set up",
  write: "Write",
  "user-service": "User service manager",
  download: "Download",
  "download-short": "Download incomplete",
  "download-space": "No space",
  fingerprint: "Fingerprint",
  unpack: "Unpack",
  "installer-changed": "Installer not expected",
  installer: "Installer",
  "no-program": "Installed program",
  "node-not-checked": "Node.js not checked",
  onboard: "Gateway setup",
  service: "User service",
  "service-appeared": "Service appeared",
  "not-answering": "No answer",
  changed: "Changed",
  unchecked: "Not checked",
  expired: "Expired",
  trash: "Trash",
  restore: "Restore setup",
  running: "Still running",
};

const RECOVERY_LOCATION: Record<InstallLocation, string> = {
  profile: "the .openclaw-clawtrate folder in your home folder",
  program: "the openclaw folder in Clawtrate’s app data",
  record: "the openclaw-install.json file in Clawtrate’s app data",
  service: "the ai.openclaw.clawtrate service file in your Library/LaunchAgents folder",
  staging: "the hidden .openclaw-removing folder in Clawtrate’s app data",
};

/** "Setting up OpenClaw" (§10, F-502): the steps, and a failed step with its cause and record. */
function Installing({
  setup,
  onBack,
  onRecover,
  onAdvanced,
}: {
  setup: SetupState;
  onBack: () => void;
  onRecover: (action: InstallAction) => void;
  onAdvanced: () => void;
}) {
  const send = useCommand();
  const install = setup.install ?? { step: 0, nodeChecked: false, failure: null };
  const steps = installSteps(install.version ?? INSTALL_OPENCLAW_VERSION);
  const failure = setup.phase === "install-failed" ? install.failure : null;
  // A refusal before any step leaves a saved attempt's steps as that attempt left them.
  const stepped = !!failure && (failure.step >= 0 || !install.recovery);
  const current = stepped ? failure!.step : install.step;
  const details = [null, install.nodeChecked ? `Node.js ${INSTALL_NODE_VERSION}, checked` : null];
  let lead = "";
  if (failure && failure.step < 0) lead = BEFORE[failure.kind] ?? "Setup couldn't start.";
  else if (failure?.kind === "changed") lead = BEFORE.changed!;
  else if (failure) lead = `${steps[failure.step] ?? steps[0]} failed.`;
  const again = failure?.kind === "changed" || failure?.kind === "unchecked";
  const recovery = install.recovery;
  const location = install.recoveryLocation ? RECOVERY_LOCATION[install.recoveryLocation] : null;
  return (
    <>
      {(failure || install.recovery) && <Back onBack={onBack} />}
      <Mark />
      <Title id="setup-title">
        {install.recovery ? "Finish setting up OpenClaw" : "Setting up OpenClaw"}
      </Title>
      {install.recovery && (
        <Lede>
          {recovery === "inspect"
            ? `Clawtrate can't tell what an earlier setup left${location ? ` at ${location}` : ""}.`
            : recovery === "staged"
              ? `Removal stopped. Clawtrate saved setup files in ${RECOVERY_LOCATION.staging}.`
              : recovery === "finish"
                ? `Removal stopped before Clawtrate cleared its record in ${RECOVERY_LOCATION.staging}.`
                : "Clawtrate set up the gateway profile. Continue to finish setting up its service."}
        </Lede>
      )}
      {install.recovery === "replace" && (
        <Hint>Starting again moves the program and gateway folders to the Trash.</Hint>
      )}
      {install.foldersTrashed && <Hint>The unfinished setup folders are in the Trash.</Hint>}
      {recovery !== "inspect" && (
        <Steps
          steps={steps}
          current={current}
          failed={stepped}
          paused={!!install.recovery}
          details={details}
        />
      )}
      {failure && (
        <>
          <Note tone="danger" lead={lead}>
            {installCause(failure)}
            {CLEANUP[failure.cleanup]}
          </Note>
          {failure.step >= 0 && failure.kind !== "changed" && (
            <details className="b-disclosure s-disclosure" data-testid="setup-install-details">
              <summary>Show details</summary>
              <div className="b-disclosure-body">
                <dl className="facts">
                  <div>
                    <dt>Step</dt>
                    <dd>{steps[failure.step] ?? "Before the first step"}</dd>
                  </div>
                  <div>
                    <dt>Error</dt>
                    <dd>
                      {failure.classification
                        ? `${CATEGORY[failure.kind]}: ${failure.classification}`
                        : CATEGORY[failure.kind]}
                    </dd>
                  </div>
                  <div>
                    <dt>Exit code</dt>
                    <dd>{failure.exitCode === null ? "None" : String(failure.exitCode)}</dd>
                  </div>
                </dl>
              </div>
            </details>
          )}
          {!install.recovery && (
            <Actions>
              {failure.retry && (
                <Primary onClick={() => void send({ type: "setupInstall" })}>Try again</Primary>
              )}
              {again ? (
                <Primary onClick={() => void send({ type: "setupLook" })}>Look again</Primary>
              ) : (
                !failure.retry && (
                  <Primary onClick={() => void send({ type: "setupLook" })}>Try again</Primary>
                )
              )}
              <GetHelpButton size="lg" />
            </Actions>
          )}
        </>
      )}
      {install.recovery && (
        <Actions>
          {recovery === "inspect" ? (
            <>
              <Primary onClick={() => void send({ type: "setupLook" })}>Look again</Primary>
              <Quiet onClick={onAdvanced}>Advanced</Quiet>
            </>
          ) : recovery === "finish" ? (
            <Primary onClick={() => onRecover("replace")}>Finish and start again</Primary>
          ) : (
            <Primary onClick={() => onRecover("continue")}>Continue</Primary>
          )}
          {recovery === "replace" && (
            <Quiet onClick={() => onRecover("replace")}>Remove and start again</Quiet>
          )}
          {recovery === "staged" && (
            <Quiet onClick={() => onRecover("replace")}>Finish moving to Trash</Quiet>
          )}
        </Actions>
      )}
    </>
  );
}

/** A screen's identity, so that a new one takes focus and is announced. */
function screenKey(view: SetupView, setup: SetupState): string {
  if (setup.code) return `code:${setup.code.phase}:${setup.code.failure ?? ""}`;
  if (setup.phase === "install-failed" && setup.install?.recovery)
    return `install-recovery:${setup.install.recovery}`;
  if (view !== "here") return view;
  return `${setup.phase}:${setup.look?.outcome ?? ""}:${setup.failure?.kind ?? setup.install?.failure?.kind ?? ""}`;
}

export function SetupFlow({
  view,
  onView,
  setup,
  connection,
  info,
}: {
  view: SetupView;
  onView: (view: SetupView, advancedAddress?: string) => void;
  setup: SetupState;
  connection: ConnectionState;
  info: HostInfo;
}) {
  const send = useCommand();
  const offer = info.setup!;
  const root = useRef<HTMLDivElement>(null);
  const [announced, setAnnounced] = useState("");
  // The host's own look at start: the first screen waits for it, with nothing to press, for at
  // most START_WAIT_MS. Once the question is on screen, the look's result can be
  // reached through This computer. It never takes the place of the question.
  const [initial, setInitial] = useState<"waiting" | "offer" | "question">(() =>
    offer.local === true && setup.unasked && setup.phase === "looking"
      ? "waiting"
      : offeredHere(offer, setup)
        ? "offer"
        : "question",
  );
  if (initial === "waiting" && !(setup.unasked && setup.phase === "looking"))
    setInitial(offeredHere(offer, setup) ? "offer" : "question");
  useEffect(() => {
    if (initial !== "waiting") return;
    const timer = setTimeout(
      () => setInitial((now) => (now === "waiting" ? "question" : now)),
      START_WAIT_MS,
    );
    return () => clearTimeout(timer);
  }, [initial]);
  const holding = view === "first" && initial === "waiting";
  const firstOutcome = view === "first" && initial === "offer" ? offeredHere(offer, setup) : null;
  const firstCard = firstOutcome === "not-found" || firstOutcome === "named-profile";
  const key = holding
    ? "first:waiting"
    : firstOutcome === "running"
      ? "first:found"
      : firstCard
        ? `first:${firstOutcome}`
        : screenKey(view, setup);
  const shown = useRef<string | null>(null);
  useEffect(() => {
    const first = shown.current === null;
    shown.current = key;
    const title = root.current?.querySelector<HTMLElement>("[data-s-title]");
    if (!title) return;
    // The title, and a line the screen says with it (`data-s-announce`).
    const line = root.current?.querySelector<HTMLElement>("[data-s-announce]")?.textContent;
    setAnnounced([title.textContent ?? "", line].filter(Boolean).join(". "));
    // Not on launch: nothing had focus to lose.
    if (!first) title.focus();
  }, [key]);

  const installHere = (action?: InstallAction) => {
    onView("here");
    void send(action ? { type: "setupInstall", action } : { type: "setupInstall" });
  };
  const toFirst = () => {
    if (view === "here") void send(leaveLook(setup));
    onView("first");
  };
  const lookHere = () => {
    onView("here");
    // A look the host never started (this window's commands refused) shows no progress.
    send({ type: "setupLook" }).catch(() => onView("first"));
  };
  const advanced = () => {
    // Resetting a failed local attempt may select the earlier gateway. Take the local
    // text field's address from the refusal, before that selection is restored.
    const local = offer.local === true && view === "here";
    const port = local && setup.failure?.kind === "token-refused" ? setup.failure.port : null;
    const address =
      port !== null && Number.isInteger(port) && port > 0 && port <= 65_535
        ? `ws://127.0.0.1:${port}`
        : local
          ? ""
          : undefined;
    onView("advanced", address);
    if (view === "here") void send({ type: "setupReset" });
  };
  const another = () => {
    if (view === "here") void send({ type: "setupReset" });
    onView("another");
  };
  // A pasted setup code (§13): the field, and back to it after a connect that ended.
  const [codeText, setCodeText] = useState("");
  const pasteCode = () => {
    setCodeText("");
    if (view === "here") void send({ type: "setupReset" });
    onView("code");
  };
  const leaveCode = () => {
    setCodeText("");
    void send({ type: "setupCancelCode" });
    onView("first");
  };
  const anotherCode = () => {
    setCodeText("");
    void send({ type: "setupCancelCode" });
    onView("code");
  };
  // Back from a wait or a failure of Connect returns to what the look found.
  const backFromConnect = () => void send({ type: "setupCancel" });
  const startFailed = setup.phase === "failed" && setup.failure?.kind === "not-started";
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape") return;
    if (setup.code || view === "code") {
      event.preventDefault();
      return leaveCode();
    }
    if (view === "first" || setup.phase === "installing") return;
    event.preventDefault();
    // As each screen's Back: a refused sandbox's goes to the first question.
    if (setup.install?.recovery) return toFirst();
    if (
      view === "here" &&
      (setup.phase === "connecting" ||
        setup.phase === "install-failed" ||
        setup.phase === "starting" ||
        (setup.phase === "failed" && setup.failure?.kind !== "refused"))
    )
      backFromConnect();
    else toFirst();
  };

  let body: ReactNode;
  if (setup.code) {
    body = (
      <CodeProgress code={setup.code} text={codeText} onBack={leaveCode} onAnother={anotherCode} />
    );
  } else if (view === "code") {
    body = <PasteCode onBack={leaveCode} text={codeText} setText={setCodeText} />;
  } else if (setup.phase === "install-failed" && setup.install?.recovery && view === "first") {
    body = (
      <Installing setup={setup} onBack={toFirst} onRecover={installHere} onAdvanced={advanced} />
    );
  } else if (holding) {
    body = <WaitingHere />;
  } else if (view === "first" && !firstCard) {
    body =
      firstOutcome === "running" ? (
        <FoundHere
          look={setup.look!}
          full={info.fullControl === true}
          onConnect={() => onView("here")}
          onAnother={another}
          onAdvanced={advanced}
        />
      ) : (
        <FirstScreen
          offer={offer}
          onThis={lookHere}
          onAnother={another}
          onAdvanced={advanced}
          onCode={pasteCode}
        />
      );
  } else if (view === "another") {
    body = (
      <>
        <Back onBack={toFirst} />
        <Mark />
        <Title id="setup-title">Another computer</Title>
        <Lede>
          Reaching another computer with SSH isn't in this version of Clawtrate yet. Use Advanced
          with that gateway's address and a token.
        </Lede>
        <Actions>
          <Primary onClick={advanced}>Use Advanced</Primary>
        </Actions>
      </>
    );
  } else if (setup.phase === "installing" || setup.phase === "install-failed") {
    body = (
      <Installing
        setup={setup}
        onBack={setup.install?.recovery ? toFirst : backFromConnect}
        onRecover={installHere}
        onAdvanced={advanced}
      />
    );
  } else if (setup.phase === "looking" || setup.phase === "idle") {
    body = (
      <>
        <Back onBack={toFirst} />
        <Mark />
        <Title id="setup-title">Looking on this computer</Title>
        <Steps steps={offer.local ? LOCAL_LOOK_STEPS : LOOK_STEPS} current={setup.step} />
        {setup.slow && (
          <p className="s-slow" role="status">
            Still looking. A gateway that has just started can take a while to answer.
          </p>
        )}
      </>
    );
  } else if (setup.phase === "starting" || startFailed) {
    const noAnswer = setup.failure?.reason === "no-answer";
    body = (
      <>
        <Back onBack={backFromConnect} />
        <Mark />
        <Title id="setup-title">Starting OpenClaw</Title>
        <Steps
          steps={START_STEPS}
          current={startFailed ? Number(noAnswer) : setup.step}
          failed={startFailed}
        />
        {startFailed && (
          <>
            <Note
              tone="danger"
              lead={
                noAnswer
                  ? "The gateway didn't answer in time."
                  : "macOS couldn't start the OpenClaw service."
              }
            />
            <Actions>
              <Primary onClick={() => void send({ type: "setupStart" })}>Try again</Primary>
              <Quiet onClick={() => void send({ type: "setupLook" })}>Look again</Quiet>
              <GetHelpButton size="lg" />
            </Actions>
          </>
        )}
      </>
    );
  } else if (setup.phase === "failed" && setup.failure?.kind === "refused") {
    body = (
      <>
        <Back onBack={toFirst} />
        <Mark />
        <Title id="setup-title">On this computer</Title>
        <Found mark={<WarnIcon />} tone="warn" heading="Looking on this computer is off here">
          <Lede>
            {`This run can only look in a sandbox. ${PRODUCT_NAME} couldn't use this sandbox because ${REFUSED[(setup.failure.reason as SetupRefusal | null) ?? "file"]} Use Advanced.`}
          </Lede>
          <Actions>
            <Primary onClick={advanced}>Use Advanced</Primary>
          </Actions>
        </Found>
      </>
    );
  } else if (
    (setup.phase === "connecting" || setup.phase === "failed" || setup.phase === "done") &&
    connection.status !== "pairing"
  ) {
    const failure = setup.phase === "failed" ? setup.failure : null;
    const copy = failure ? FAILURES[failure.kind] : null;
    const lead =
      failure?.kind === "unreachable"
        ? `Nothing answered on port ${failure.port}.`
        : failure?.kind === "unanswered"
          ? `The gateway at port ${failure.port} didn't finish connecting.`
          : failure?.kind === "unverified"
            ? refusalWords(failure.reason, failure.port)
            : (copy?.lead ?? "");
    body = (
      <>
        <Back onBack={backFromConnect} />
        <Mark />
        <Title id="setup-title">Connecting</Title>
        <Steps
          steps={(offer.local ? LOCAL_CONNECT_STEPS : CONNECT_STEPS)[setup.look?.access ?? "new"]}
          current={failure ? copy!.step : setup.step}
          failed={!!failure}
        />
        {failure && copy && (
          <>
            <Note tone="danger" lead={lead}>
              {failure.kind === "protocol"
                ? failure.reason === "gateway-older"
                  ? "This gateway speaks an older protocol than Clawtrate supports."
                  : failure.reason === "client-older"
                    ? "This gateway needs a newer version of Clawtrate."
                    : "Clawtrate needs a compatible OpenClaw version to connect."
                : copy.text?.(failure.port, failure.exitCode)}
            </Note>
            <Actions>
              {copy.next === "retry" && (
                <Primary onClick={() => void send({ type: "setupConnect" })}>Try again</Primary>
              )}
              {copy.next === "look" && (
                <Primary onClick={() => void send({ type: "setupLook" })}>Look again</Primary>
              )}
              {copy.next === "advanced" && <Primary onClick={advanced}>Use Advanced</Primary>}
              {(failure.kind === "other" || failure.kind === "protocol") && (
                <Quiet onClick={advanced}>Use Advanced</Quiet>
              )}
              {(failure.kind === "unverified" ||
                failure.kind === "unanswered" ||
                failure.kind === "token-refused") && (
                <Quiet onClick={() => void send({ type: "setupLook" })}>Look again</Quiet>
              )}
              {copy.next === "back" && <Primary onClick={backFromConnect}>Back</Primary>}
              {copy.next === "bots" && (
                <Primary onClick={() => void send({ type: "retry" })}>Try again</Primary>
              )}
              <GetHelpButton size="lg" />
            </Actions>
          </>
        )}
      </>
    );
  } else {
    const look = setup.look!;
    body = (
      <>
        {!firstCard && <Back onBack={toFirst} />}
        <Mark />
        <Title id="setup-title">On this computer</Title>
        <LookResult
          look={look}
          offer={offer}
          onAdvanced={advanced}
          onAnother={another}
          onInstall={installHere}
          onLookAgain={lookHere}
          confirming={setup.phase === "confirming"}
          full={info.fullControl === true}
        />
        {firstOutcome === "not-found" && !offer.install && !offer.macOSTooOld && (
          <p className="s-links">
            <SmallLink onClick={advanced}>Advanced</SmallLink>
          </p>
        )}
        {!offer.local && <Others others={look.others} onAdvanced={advanced} />}
      </>
    );
  }
  return (
    <div className="setup" ref={root} onKeyDown={onKeyDown} data-testid="setup" data-screen={key}>
      {body}
      <p className="visually-hidden" aria-live="polite" data-testid="setup-announced">
        {announced}
      </p>
    </div>
  );
}

/** The first screen while the host's own look at start runs: nothing to press yet. */
function WaitingHere() {
  return (
    <>
      <header className="connect-brand">
        <img src={logoUrl} alt="" width={56} height={56} />
        <h1>{PRODUCT_NAME}</h1>
        <p>{SLOGAN}</p>
      </header>
      <h2 className="s-title s-question" id="setup-title" tabIndex={-1} data-s-title>
        Looking for OpenClaw on this Mac
      </h2>
    </>
  );
}

/**
 * The first screen when the host's own look found OpenClaw's settings on this Mac and matched
 * what listens at their port to that profile (local connect): that gateway first, with Connect,
 * and the other ways below it.
 */
function FoundHere({
  look,
  full,
  onConnect,
  onAnother,
  onAdvanced,
}: {
  look: SetupLook;
  full: boolean;
  onConnect: () => void;
  onAnother: () => void;
  onAdvanced: () => void;
}) {
  return (
    <>
      <header className="connect-brand">
        <img src={logoUrl} alt="" width={56} height={56} />
        <h1>{PRODUCT_NAME}</h1>
        <p>{SLOGAN}</p>
      </header>
      <h2 className="s-title s-question" id="setup-title" tabIndex={-1} data-s-title>
        {LOCAL_FOUND_HEADING}
      </h2>
      {/* Connect goes on to its steps on the screen for this computer. */}
      <LocalConnect look={look} full={full} onConnect={onConnect} />
      <p className="s-links">
        <SmallLink onClick={onAnother}>Another computer</SmallLink>
        <SmallLink onClick={onAdvanced}>Advanced</SmallLink>
      </p>
    </>
  );
}

function FirstScreen({
  offer,
  onThis,
  onAnother,
  onAdvanced,
  onCode,
}: {
  offer: NonNullable<HostInfo["setup"]>;
  onThis: () => void;
  onAnother: () => void;
  onAdvanced: () => void;
  /** A pasted setup code (§13), where the host takes one. */
  onCode: () => void;
}) {
  // Up and Down move between the two rows, Home and End go to the ends (§2 "Input").
  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("button.b-choice")];
    const at = rows.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "ArrowDown"
        ? Math.min(at + 1, rows.length - 1)
        : event.key === "ArrowUp"
          ? Math.max(at - 1, 0)
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? rows.length - 1
              : null;
    if (next === null) return;
    event.preventDefault();
    rows[next]?.focus();
  };
  const row = (title: string, sub: string, onClick: () => void) => (
    <li>
      <button type="button" className="b-choice" onClick={onClick}>
        <span className="b-choice-text">
          <span className="b-choice-title">{title}</span>
          <span className="b-choice-sub">{sub}</span>
        </span>
        <ChevronIcon />
      </button>
    </li>
  );
  return (
    <>
      <header className="connect-brand">
        <img src={logoUrl} alt="" width={56} height={56} />
        <h1>{PRODUCT_NAME}</h1>
        <p>{SLOGAN}</p>
      </header>
      <h2 className="s-title s-question" id="setup-title" tabIndex={-1} data-s-title>
        Where does OpenClaw run?
      </h2>
      <ul className="b-choices" aria-labelledby="setup-title" onKeyDown={onKeyDown}>
        {row("This computer", "Clawtrate looks for OpenClaw here.", onThis)}
        {row(
          "Another computer",
          "A computer you reach with SSH, such as a server or a desktop at home.",
          onAnother,
        )}
      </ul>
      <p className="s-links">
        {offer.code && <SmallLink onClick={onCode}>Have a setup code?</SmallLink>}
        <SmallLink onClick={onAdvanced}>Advanced</SmallLink>
      </p>
      <Hint>
        {offer.platform === "win32"
          ? "New to OpenClaw? Clawtrate doesn't set it up on Windows. Use Advanced with a gateway on a Mac or a Linux computer."
          : "New to OpenClaw? Choose where it should run, and Clawtrate says what it finds there."}
      </Hint>
    </>
  );
}

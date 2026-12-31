// Settings › Computers: the computers that joined the engine in use to run its bots, as its shell
// carries them (`workMachines`). Each row names the bots that work there and says Connected, when
// the engine last heard from it, or that two computers have connected as it; its page lists those
// bots and ends in Remove, whose sheet says which bots need a subscription chosen on the engine's
// computer. Add a computer makes the code another computer joins with.
import type { WorkCode, WorkMachine } from "@clawtrate/core";
import { useRef, useState } from "react";
import { runsComputer } from "../access.ts";
import { decidesItself } from "../bots/decides-itself.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { hasAskRule } from "../bots/rule-words.ts";
import { requestBotSettings } from "../bots/settings-request.ts";
import { agentWord } from "../bots/works-on-words.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { CopyFace, useCopied } from "../copied.tsx";
import { clockTime, hereOf } from "../format.ts";
import {
  askedAgain,
  KEY_WORDS,
  keyLine,
  keyUnreadable,
  MakeNewKey,
  makesKeyHere,
} from "../EngineKey.tsx";
import { ChevronIcon } from "../icons.tsx";
import { useExpired } from "../PhoneCodeSheet.tsx";
import { Code } from "./FirstRun.tsx";
import { FIRST_RUN_WORDS } from "./first-run-words.ts";
import { PAGE_TITLE } from "../settings/parts.tsx";
import { ServerIcon } from "./machine-icons.tsx";
import { ENGINE_PROGRAM, MACHINES_WORDS as W } from "./machine-words.ts";
import { lastSeen } from "./paired-devices.ts";
import { runWarning } from "./work-runs.ts";

/** What the row's end, and its grey line at phone width, say of it. */
export const workState = (machine: WorkMachine): { tone?: "ok"; word: string } =>
  machine.twoConnected
    ? { word: `${W.twoConnected(machine.name)}.` }
    : machine.connected
      ? { tone: "ok", word: W.connectedWord }
      : { word: lastSeen(machine.lastSeenAt) };

/** The bots that work on `machine`, in the app's order. */
function useBotsOn(machine: WorkMachine) {
  const { bots } = useClawtrateState();
  return bots.filter((bot) => bot.worksOn === machine.id);
}

function State({ tone, word }: { tone?: "ok"; word: string }) {
  return (
    <span className="settings-card-state" data-testid="machine-state">
      <span className="settings-card-dot" data-tone={tone} aria-hidden="true" />
      {word}
    </span>
  );
}

/** A computer that runs the bots, as the list shows it after the computer they live on. */
export function WorkRow({ machine, onOpen }: { machine: WorkMachine; onOpen: () => void }) {
  const state = workState(machine);
  const { botsElsewhere } = useClawtrateState();
  const names = useBotsOn(machine).map((bot) => bot.name);
  // "No bots work here yet" is said only where one could.
  const bots = names.length > 0 || botsElsewhere === true;
  return (
    <div className="settings-card-row mh-row" data-machine="work">
      <span className="other-mark" aria-hidden="true">
        <ServerIcon />
      </span>
      <button type="button" className="mh-open" onClick={onOpen}>
        <span className="settings-card-title">{machine.name}</span>
        <small>
          {bots && W.workHere(names)}
          <span className={machine.twoConnected ? "mh-sub mh-sub-own" : "mh-sub"}>
            {bots && " "}
            <span className="mh-sub-word">
              {bots && !machine.twoConnected && "· "}
              <span className="settings-card-dot" data-tone={state.tone} aria-hidden="true" />
              {state.word}
            </span>
          </span>
        </small>
      </button>
      {/* A sentence stands under the name at every width, whole. */}
      {!machine.twoConnected && (
        <span className="mh-end">
          <State {...state} />
        </span>
      )}
      <ChevronIcon className="mh-chev" aria-hidden="true" />
    </div>
  );
}

/** Its page: its state, the bots that work there, each opening its own settings, and Remove. */
export function WorkPage({
  machine,
  home,
  onRemove,
  onClose,
}: {
  machine: WorkMachine;
  home: string;
  onRemove: () => void;
  /** Leaves Settings, for a bot's own. */
  onClose: () => void;
}) {
  const bridge = useBridge();
  const bots = useBotsOn(machine);
  const { botsElsewhere, connection, engineAgents, accounts } = useClawtrateState();
  const decides = (botId: string) => {
    const agent = accounts.bindings.find((each) => each.botId === botId)?.provider;
    return agent && decidesItself(engineAgents, agent) ? agentWord(agent) : undefined;
  };
  return (
    <div className="settings-cards mh-cards" data-testid="work-machine-page">
      <div className="facts settings-card">
        <div className="settings-card-row">
          {machine.twoConnected ? (
            <span className="settings-card-text">
              <span className="settings-card-title other-wrap">
                {W.twoConnected(machine.name)}.
              </span>
              <small>
                {W.twoConnectedLine(machine.name, hereOf(connection, bridge.info.setup?.platform))}
              </small>
            </span>
          ) : machine.connected ? (
            <State tone="ok" word={W.connectedWord} />
          ) : (
            <span className="settings-card-text">
              <span className="settings-card-title">{W.notConnected}</span>
              <small>{lastSeen(machine.lastSeenAt)}</small>
            </span>
          )}
        </div>
      </div>
      {(bots.length > 0 || botsElsewhere) && (
        <>
          <h4 className="b-group">{W.botsHere}</h4>
          <div className="facts settings-card" data-testid="work-machine-bots">
            {bots.length === 0 ? (
              <div className="settings-card-row">
                <small>{W.noBotsHere}</small>
              </div>
            ) : (
              bots.map((bot) => {
                const line = W.botLine(
                  bot.permissions,
                  bot.routinesOn,
                  decides(bot.id),
                  hasAskRule(bot),
                );
                return (
                  <div key={bot.id} className="settings-card-row mh-row">
                    <button
                      type="button"
                      className="mh-open"
                      onClick={() => {
                        onClose();
                        requestBotSettings(bot.id, "settings");
                      }}
                    >
                      <span className="settings-card-title">{bot.name}</span>
                      {line && <small>{line}</small>}
                    </button>
                  </div>
                );
              })
            )}
          </div>
        </>
      )}
      {runsComputer(connection) && (
        <button
          type="button"
          className="button mh-remove"
          data-tone="danger"
          data-size="sm"
          onClick={onRemove}
        >
          {W.removeCode(machine.name, home)}
        </button>
      )}
    </div>
  );
}

/**
 * What Remove's sheet says of a run it can interrupt. What it opened with is read out as the sheet's
 * description; once that changes, what comes is read out by itself, the same words again included.
 */
export function RunWarning({ lineId, warning }: { lineId: string; warning: string | undefined }) {
  const [described, setDescribed] = useState(warning);
  if (described !== undefined && described !== warning) setDescribed(undefined);
  if (warning === undefined) return null;
  return (
    <p id={lineId} className="mh-remove-warning" role={warning === described ? undefined : "alert"}>
      {warning}
    </p>
  );
}

/**
 * Remove: it takes effect at once, while the computer is away too, and chooses no subscription.
 * Every bot that works there needs one chosen on the engine's computer: nothing chosen before
 * counts (`machine.gone`). A run in progress there can be interrupted, so that is said first.
 */
export function WorkRemoveSheet({
  machine,
  home,
  onRemoved,
  onClose,
}: {
  machine: WorkMachine;
  home: string;
  onRemoved: () => void;
  onClose: () => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const { botsElsewhere } = state;
  const warning = runWarning(state, machine);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const rows = useBotsOn(machine);
  // With no bot there and none that could be, it stops nothing: the title says it all.
  const line =
    rows.length === 0
      ? botsElsewhere && W.noBotsThere(machine.name, home)
      : `${W.needSubscription(
          rows.map((row) => row.name),
          home,
        )} ${
          machine.twoConnected
            ? W.foldersOnBoth(rows.length)
            : W.foldersStay(rows.length, machine.name)
        }`;
  const remove = () => {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    bridge
      .invoke({ type: "workMachineRemove", machineId: machine.id })
      .catch(() => ({ kind: "failed" }) as const)
      .then((answer) => {
        setBusy(false);
        if (answer.kind === "removed") onRemoved();
        else setFailed(true);
      });
  };
  return (
    <Dialog
      kind="confirm"
      labelledBy="work-remove-title"
      describedBy={
        [warning && "work-remove-run", line && "work-remove-line"].filter(Boolean).join(" ") ||
        undefined
      }
      onClose={() => {
        if (!busy) onClose();
      }}
      testId="work-machine-remove"
      fallbackFocus={PAGE_TITLE}
      role="alertdialog"
    >
      <div className="b-confirm">
        <h2 id="work-remove-title" tabIndex={-1}>
          {W.removeCodeTitle(machine.name, home)}
        </h2>
        <RunWarning lineId="work-remove-run" warning={warning} />
        {line && <p id="work-remove-line">{line}</p>}
        {rows.length > 0 && (
          <div className="facts settings-card mh-work-bots" data-testid="work-remove-bots">
            {rows.map((row) => (
              <div key={row.id} className="settings-card-row">
                <span className="settings-card-text">
                  <span className="settings-card-title">{row.name}</span>
                  <small>{W.noSubscription}</small>
                </span>
              </div>
            ))}
          </div>
        )}
        {failed && (
          <p className="form-error" role="alert">
            {W.removeWorkFailed(machine.name)}
          </p>
        )}
        <div className="b-actions">
          <button type="button" className="button" data-b-focus disabled={busy} onClick={onClose}>
            {W.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-tone="danger"
            aria-disabled={busy || undefined}
            onClick={remove}
          >
            {busy ? W.removing : failed ? W.tryAgain : W.remove}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

/**
 * The command the joining computer runs, with what the code came with; null with no address. The
 * engine's key goes with the address, which an earlier `work join` reads without it; in quotes, as a
 * shell may read `#` as its own.
 */
const joinCommand = ({ host, engineId, pin, key }: Extract<WorkCode, { kind: "made" }>) =>
  host === null
    ? null
    : `${ENGINE_PROGRAM} work on && ${ENGINE_PROGRAM} work join --address ${key && !pin ? `'wss://${host}#key=${key}'` : `wss://${host}`} --engine ${engineId}${pin ? ` --pin ${pin}` : ""}`;

/**
 * Add a computer: a code another computer joins with, good once for 5 minutes, and where to use
 * it there; then setting one up over SSH, as before. `homeAtStart` is `home` at the head of a sentence.
 */
export function AddPage({
  home,
  homeAtStart,
  onSsh,
}: {
  home: string;
  homeAtStart: string;
  onSsh: () => void;
}) {
  const bridge = useBridge();
  const { connection, botHomes } = useClawtrateState();
  const [code, setCode] = useState<WorkCode | null>(null);
  const [asking, setAsking] = useState(false);
  const [askingKey, setAskingKey] = useState(false);
  const make = () => {
    if (asking) return;
    setAsking(true);
    // What stopped the last ask goes while this one runs, so the same answer is said again.
    setCode(null);
    bridge
      .invoke({ type: "workCode" })
      .catch(() => ({ kind: "failed" }) as const)
      .then((answer) => {
        setAsking(false);
        setCode(askedAgain(code, answer));
      });
  };
  const issued = code?.kind === "made" ? code : null;
  const expired = useExpired(issued?.expiresAt ?? 0) && issued !== null;
  const made = expired ? null : issued;
  const command = made && joinCommand(made);
  const noKey = code?.kind === "no-key" ? code : null;
  // Only the person at the engine's own computer makes its key again.
  const makesKey = noKey !== null && makesKeyHere(bridge.info, connection, botHomes);
  const unreadable = makesKey && keyUnreadable(noKey);
  const main = useRef<HTMLButtonElement>(null);
  return (
    <div className="settings-cards mh-cards" data-testid="add-computer">
      <div className="facts settings-card" data-testid="work-code">
        <div className="settings-card-row">
          <span className="settings-card-text">
            <span className="settings-card-title other-wrap">{W.workTitle}</span>
            {code?.kind === "failed" ? (
              <small role="alert">{W.codeFailed}</small>
            ) : noKey ? (
              <small role="alert">
                {makesKey
                  ? keyLine(noKey)
                  : KEY_WORDS.there[noKey.why](noKey.why === "gone" ? homeAtStart : home)}
              </small>
            ) : expired ? (
              <small role="status">{FIRST_RUN_WORDS.expired}</small>
            ) : made ? (
              <small>{W.goodOnce(clockTime(made.expiresAt))}</small>
            ) : (
              <small>{W.workLine(home)}</small>
            )}
          </span>
          {!made && (
            <button
              type="button"
              className="button"
              data-variant="primary"
              ref={main}
              aria-disabled={asking || undefined}
              onClick={makesKey && !unreadable ? () => setAskingKey(true) : make}
            >
              {asking
                ? W.making
                : makesKey && !unreadable
                  ? KEY_WORDS.make
                  : code && !expired
                    ? W.tryAgain
                    : W.makeCode}
            </button>
          )}
        </div>
        {unreadable && (
          <div className="settings-card-row other-actions">
            <button type="button" className="button" onClick={() => setAskingKey(true)}>
              {KEY_WORDS.make}
            </button>
          </div>
        )}
        {made && (
          <div className="settings-card-row mh-work-code">
            <div className="fr-code" data-face="code">
              <code data-testid="work-code-text">{made.code}</code>
              <CopyWorkCode code={made.code} />
            </div>
            {command === null ? (
              <small>{W.noAddress(homeAtStart)}</small>
            ) : (
              <>
                <small>{W.controls(home)}</small>
                <small>{W.joinThere}</small>
                <Code line={command} />
              </>
            )}
          </div>
        )}
      </div>
      <div className="facts settings-card">
        <div className="settings-card-row mh-row">
          <button type="button" className="mh-open" onClick={onSsh}>
            <span className="settings-card-title">{W.sshTitle}</span>
            <small>{W.sshLine}</small>
          </button>
          <ChevronIcon className="mh-chev" aria-hidden="true" />
        </div>
      </div>
      {askingKey && (
        <MakeNewKey
          here={connection.computer ?? "this Mac"}
          after={main}
          onMade={make}
          onClose={() => setAskingKey(false)}
        />
      )}
    </div>
  );
}

function CopyWorkCode({ code }: { code: string }) {
  const { copied, copy } = useCopied();
  return (
    <button type="button" className="button" data-variant="primary" onClick={() => void copy(code)}>
      <CopyFace copied={copied}>{FIRST_RUN_WORDS.copy}</CopyFace>
    </button>
  );
}

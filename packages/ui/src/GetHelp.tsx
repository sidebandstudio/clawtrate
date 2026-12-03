// Get help with no model (#1649, F-653): one press from a connection or setup failure, or from
// the gateway menu, to checks that need no bot and no account. Each check is one line of fixed
// words; its reason, where it came from and what the gateway said are behind its "i". The one
// repair reconnects on the route already chosen and reads again. Nothing here reaches a provider.

import type { HelpCheck, HelpRepair, HelpState } from "@clawtrate/core";
import { createContext, useContext, useEffect, type ReactNode } from "react";
import { useClawtrateState, useCommand } from "./bridge.tsx";
import { Dialog } from "./bots/Dialog.tsx";
import { CloseIcon } from "./icons.tsx";
import { InfoCard, InfoTip } from "./InfoTip.tsx";

/** Opens Get help, where the app offers it; null outside the app (a page that can't). */
const OpenHelp = createContext<(() => void) | null>(null);

export function HelpProvider({ open, children }: { open: () => void; children: ReactNode }) {
  return <OpenHelp.Provider value={open}>{children}</OpenHelp.Provider>;
}

/** The function that opens Get help, or null where the app offers none. */
export const useOpenHelp = () => useContext(OpenHelp);

/** "Get help", beside a failure's own Try again. Nothing where the app offers no Help. */
export function GetHelpButton({ size = "sm" }: { size?: "sm" | "lg" }) {
  const open = useOpenHelp();
  if (!open) return null;
  return (
    <button
      type="button"
      className="button"
      data-size={size}
      data-variant="quiet"
      data-testid="get-help"
      onClick={open}
    >
      Get help
    </button>
  );
}

/** How each outcome is said to a screen reader, before its line. */
const OUTCOME_WORDS: Record<HelpCheck["outcome"], string> = {
  ok: "Fine",
  note: "Note",
  problem: "Problem",
  waiting: "In progress",
  unknown: "Not known",
};

const REPAIR_WORDS: Record<HelpRepair, string> = {
  restored: "Your gateway answers again.",
  "not-restored": "Clawtrate couldn't reach your gateway again.",
  "other-gateway": "A different gateway answered, so Clawtrate doesn't count this as fixed.",
  unconfirmed:
    "A gateway answers, but Clawtrate couldn't tell whether it's the one you asked about.",
  disconnected:
    "You disconnected from this gateway, so Help didn't reconnect. Choose Reconnect in Settings to connect again.",
};

/** Whether the repair has something to do: the connection, or a restart, isn't fine. */
export function repairOffered(help: HelpState): boolean {
  return help.checks.some(
    (each) =>
      (each.id === "connection" && each.outcome !== "ok") ||
      (each.id === "restart" && (each.outcome === "problem" || each.outcome === "waiting")),
  );
}

/** What the panel says it is doing, or how the repair ended. */
function statusWords(help: HelpState | null): string {
  if (!help || help.status === "checking") return "Checking…";
  if (help.status === "repairing") return "Reconnecting to your gateway…";
  return help.repair ? REPAIR_WORDS[help.repair] : "";
}

function CheckRow({ check }: { check: HelpCheck }) {
  const id = `help-${check.id}`;
  return (
    <li className="help-check" data-outcome={check.outcome} data-testid={id}>
      <span className="help-mark" aria-hidden="true" />
      <span className="help-line">
        <span className="visually-hidden">{OUTCOME_WORDS[check.outcome]}: </span>
        {check.line}
        <InfoTip id={`${id}-why`} about={check.line} describes={false} />
      </span>
      <InfoCard id={`${id}-why`} block>
        <p>{check.reason}</p>
        <p className="help-source">From: {check.source}</p>
        {check.words !== null && (
          <p className="help-words" data-testid={`${id}-words`}>
            What the gateway said: “{check.words}”
          </p>
        )}
      </InfoCard>
    </li>
  );
}

/** The panel itself, over either screen. Opening it checks; closing it drops what it found. */
export function GetHelp({ onClose }: { onClose: () => void }) {
  const send = useCommand();
  useEffect(() => {
    void send({ type: "helpCheck" }).catch(() => {});
  }, [send]);
  const close = () => {
    void send({ type: "helpClose" }).catch(() => {});
    onClose();
  };
  return (
    <Dialog kind="confirm" labelledBy="help-title" onClose={close} testId="get-help-panel">
      <HelpSheet onClose={close} />
    </Dialog>
  );
}

/** What the panel shows: its checks, what it is doing, and its two buttons. */
export function HelpSheet({ onClose }: { onClose: () => void }) {
  const send = useCommand();
  const help = useClawtrateState().help ?? null;
  const busy = !help || help.status !== "ready";
  const said = statusWords(help);
  return (
    <div className="b-sheet get-help" aria-busy={busy}>
      <header className="b-head">
        <span />
        <h2 id="help-title" tabIndex={-1}>
          Get help
        </h2>
        <button
          type="button"
          className="icon-button b-close"
          aria-label="Close"
          title="Close (Esc)"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </header>
      <div className="b-body">
        <p className="help-lead">
          These checks look at this device and your gateway. They use no bot and no account, and
          send nothing anywhere else.
        </p>
        {help && help.checks.length > 0 && (
          <ul className="help-checks" data-testid="help-checks">
            {help.checks.map((check) => (
              <CheckRow key={check.id} check={check} />
            ))}
          </ul>
        )}
        <p className="help-status" role="status" aria-live="polite" data-testid="help-status">
          {said}
        </p>
      </div>
      <footer className="b-foot b-actions">
        {help && repairOffered(help) && (
          <button
            type="button"
            className="button"
            data-variant="primary"
            data-b-focus
            aria-disabled={busy || undefined}
            data-testid="help-repair"
            onClick={() => {
              if (!busy) void send({ type: "helpRepair" }).catch(() => {});
            }}
          >
            Reconnect and check again
          </button>
        )}
        <button
          type="button"
          className="button"
          aria-disabled={busy || undefined}
          data-testid="help-check"
          onClick={() => {
            if (!busy) void send({ type: "helpCheck" }).catch(() => {});
          }}
        >
          Check again
        </button>
      </footer>
    </div>
  );
}

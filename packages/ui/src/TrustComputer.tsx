// The question before Clawtrate signs in to a computer whose key isn't known here (`shownKeyOf`):
// asked once for each run this window pressed that stopped at one, wherever the window is by then.
// Connect starts that run again with a yes to the very key it shows; anything else keeps nothing.

import { type ConnectionState, shownKeyOf } from "@clawtrate/core";
import { useRef, useState } from "react";
import { Dialog } from "./bots/Dialog.tsx";
import { useBridge } from "./bridge.tsx";
import { hereOf } from "./format.ts";
import { ChevronIcon } from "./icons.tsx";
import { THIS_WINDOW, useTurnedAway } from "./OtherComputer.tsx";
import { MACHINE_WORDS as W } from "./setup/machine-words.ts";

export function TrustComputer({ connection }: { connection: ConnectionState }) {
  const bridge = useBridge();
  const { why, turnAway, clear } = useTurnedAway();
  const run = connection.machine?.run ?? null;
  const key = run?.by === THIS_WINDOW ? shownKeyOf(run) : null;
  const [answered, setAnswered] = useState<"no" | "yes" | null>(null);
  // State lags a render: a second press in the same one is no second yes.
  const sending = useRef(false);
  // Each run asks anew: it was under way in between.
  if (key === null && answered !== null) setAnswered(null);
  if (run === null || key === null || answered === "no") return null;
  const kept = run.again && connection.machine?.list?.find((each) => each.target === run.name);
  const name = kept ? kept.name : run.name;
  const here = hereOf(connection, bridge.info.setup?.platform);
  const connect = () => {
    if (sending.current || answered === "yes") return;
    sending.current = true;
    clear();
    setAnswered("yes");
    const said = { by: THIS_WINDOW, trust: key.fingerprint };
    const stays = () => setAnswered((now) => (now === "yes" ? null : now));
    bridge
      .invoke(
        kept
          ? { type: "machineConnectAgain", homeId: kept.id, ...said }
          : { type: "machineAdd", name: run.name, ...said },
      )
      .then((answer) => {
        if (answer?.state === "started") return;
        if (answer?.state === "busy") turnAway();
        stays();
      }, stays)
      .finally(() => (sending.current = false));
  };
  return (
    <Dialog
      kind="confirm"
      labelledBy="trust-computer-title"
      describedBy="trust-computer-text"
      onClose={() => setAnswered("no")}
      testId="trust-computer"
      // It opens by itself, seconds after the press: no key on its way answers it.
      focusSelf
    >
      <div className="b-confirm">
        <h2 id="trust-computer-title">{kept ? W.trustAgain(name) : W.trust(name)}</h2>
        <p id="trust-computer-text">
          {kept ? W.trustAgainLine(here, name) : W.trustLine(here, name)}
        </p>
        <details className="b-disclosure trust-key">
          <summary>
            <ChevronIcon />
            {W.showKey}
          </summary>
          <p className="b-disclosure-body">
            {key.type}
            <br />
            {key.fingerprint}
          </p>
        </details>
        {why !== null && (
          <p className="form-error" role="alert" data-testid="setup-elsewhere">
            {why}
          </p>
        )}
        <div className="b-actions">
          <button type="button" className="button" onClick={() => setAnswered("no")}>
            {W.cancel}
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            aria-disabled={answered === "yes" || undefined}
            onClick={connect}
          >
            {W.connect}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// Full control, asked for from Settings with its consent line (docs/design/setup-effortless.md
// §2). Every sentence is the design's fixed copy.

import {
  FULL_SCOPES,
  gatewayStamp,
  type ConnectionState,
  type GatewayStamp,
} from "@clawtrate/core";
import { useId, useState } from "react";
import { useCommand } from "./bridge.tsx";

const CONSENT_LINE =
  "Full control lets Clawtrate change gateway settings, approve devices and, when the gateway allows it, open a terminal on the computer running OpenClaw.";

/** What "What this means" opens: the five points of §2. */
const WHAT_IT_MEANS = [
  "The terminal runs as the gateway's user and inherits that process's environment. It is on by default, within the gateway's and the sandbox's limits.",
  "Disconnecting this device leaves its pairing on the gateway. Removing it from another admin device ends that pairing.",
  "If this device is lost, remove it from another admin connection.",
  "If the shared token leaked, rotate it on the gateway and review the other paired devices.",
  "Protecting this app's data limits copies made from backups and app files. It doesn't protect a computer that is already compromised.",
];

/** The consent line, directly above the button that asks, with its "What this means". */
function FullControlConsent() {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="consent" data-testid="full-control-consent">
      <p className="consent-line">
        {CONSENT_LINE}{" "}
        <button
          type="button"
          className="consent-more"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen(!open)}
        >
          What this means
        </button>
      </p>
      <ul id={id} className="consent-points" hidden={!open}>
        {WHAT_IT_MEANS.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
    </div>
  );
}

/** Whether the access request under way, or last ended, is the offer's: the six, in order. */
function isFullRequest(connection: ConnectionState): boolean {
  const asked = connection.upgrade.scopes;
  return asked.length === FULL_SCOPES.length && FULL_SCOPES.every((scope, i) => asked[i] === scope);
}

/** What an offer is bound to: its gateway, this device and its stamp; null until all are known. */
type Binding = { gatewayUrl: string; deviceId: string; stamp: GatewayStamp };
function offerBinding(connection: ConnectionState): Binding | null {
  if (!connection.gatewayUrl || !connection.deviceId || connection.gatewayId === null) return null;
  return {
    gatewayUrl: connection.gatewayUrl,
    deviceId: connection.deviceId,
    stamp: gatewayStamp(connection),
  };
}

/** Accept the offer for what it was shown for (`offerBinding`); a refusal is the message. */
function useAskFull(binding: Binding | null) {
  const send = useCommand();
  const [failure, setFailure] = useState<string | null>(null);
  const ask = () => {
    if (!binding) return;
    setFailure(null);
    send({ type: "requestFullControl", ...binding }).catch((error: unknown) =>
      setFailure(error instanceof Error ? error.message : String(error)),
    );
  };
  return { ask, failure };
}

/**
 * The offer in Settings, Gateway, Access, whenever it applies, answered or not: the consent
 * line directly above "Give this device full control".
 */
export function FullControlAsk({ connection }: { connection: ConnectionState }) {
  // As this screen shows the gateway now.
  const { ask, failure } = useAskFull(offerBinding(connection));
  // While it waits, and once approved until the next hello, Settings' own lines say where it stands.
  const waiting =
    isFullRequest(connection) &&
    (connection.upgrade.status === "requesting" ||
      connection.upgrade.status === "pending" ||
      connection.upgrade.status === "approved");
  return (
    <div className="settings-full" data-testid="full-control-ask">
      {failure && (
        <div className="form-error" role="alert">
          {failure}
        </div>
      )}
      {!waiting && (
        <>
          <FullControlConsent />
          <div className="settings-repair-actions">
            <button type="button" className="button" data-size="sm" onClick={ask}>
              Give this device full control
            </button>
          </div>
        </>
      )}
    </div>
  );
}

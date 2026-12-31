import { SKILL_NEEDS_CHECK, type ClawtrateState } from "@clawtrate/core";
import { createContext, useContext } from "react";
import { featureUpdateWords, type UpdateFeature } from "./feature-update-words.ts";
import { runsComputer } from "./access.ts";
import { useBridgeIfAny } from "./bridge.tsx";
import { engineCard, engineCheckDue } from "./engine-update.ts";
import { OpenSettings } from "./settings-close.ts";
import { sameShown } from "./stamp.ts";

export type FeatureUpdateReading = {
  app: boolean;
  engine: Parameters<typeof engineCard>[0];
  connection: ClawtrateState["connection"];
};
export const FeatureUpdates = createContext<FeatureUpdateReading | null>(null);

type Target = "app" | "engine";

// Only the active engine belongs here. An old work computer or the other end of a move
// cannot be updated by opening this engine's card.
export function updateFor(
  target: Target,
  reading: FeatureUpdateReading,
  state: ClawtrateState,
): Target | null {
  const { connection, engineUpdate } = state;
  if (
    !sameShown(reading.connection, connection) ||
    reading.connection.pairingId !== connection.pairingId ||
    !connection.engine ||
    !connection.gatewayId ||
    connection.status !== "connected" ||
    connection.saved ||
    !connection.canManage ||
    !runsComputer(connection)
  )
    return null;
  if (target === "app" || connection.bundledEngine) return reading.app ? "app" : null;
  if (!connection.serverVersion || engineUpdate?.phase === "current") return null;
  if (
    reading.engine &&
    (reading.engine.version !== connection.serverVersion ||
      reading.engine.computer !== connection.computer)
  )
    return null;
  if (engineUpdate?.phase === "available" && engineUpdate.current !== connection.serverVersion)
    return null;
  if (engineCheckDue(reading.engine, state)) return "engine";
  const card = engineCard(reading.engine, state);
  return card?.actions.some(({ send }) => send !== "dismiss") ? "engine" : null;
}

function Shortcut({ target, onUpdates }: { target: Target; onUpdates: (() => void) | undefined }) {
  const open = useContext(OpenSettings);
  const reading = useContext(FeatureUpdates);
  const bridge = useBridgeIfAny();
  if (!reading || !bridge || (!onUpdates && !open)) return null;
  const state = bridge.getState();
  const action = updateFor(target, reading, state);
  if (!action) return null;
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      onClick={() => {
        if (updateFor(target, reading, bridge.getState()) !== action) return;
        if (onUpdates) onUpdates();
        else open?.("updates");
      }}
    >
      {action === "app" ? "View app updates" : "View engine updates"}
    </button>
  );
}

export const skillRemovalUpdate = (
  reason: string | null | undefined,
  computer?: string,
  onUpdates?: () => void,
) => (reason?.endsWith(SKILL_NEEDS_CHECK) ? featureUpdate("skill", computer, onUpdates) : null);

// The caller already knows which capability was refused. Never infer it from arbitrary error text.
export function featureUpdate(feature: UpdateFeature, computer?: string, onUpdates?: () => void) {
  const { target, line } = featureUpdateWords(feature, computer);
  return {
    line,
    button: <Shortcut target={target} onUpdates={onUpdates} />,
  };
}

import type { BridgeCommand, ClawtrateBridge, ClawtrateState } from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { engineMachine } from "./format.ts";
import { hapticsFrom } from "./haptics.ts";

const BridgeContext = createContext<ClawtrateBridge | null>(null);

export function BridgeProvider({
  bridge,
  children,
}: {
  bridge: ClawtrateBridge;
  children: ReactNode;
}) {
  // The host's trackpad feedback, where it has any, for every moment the views name.
  useEffect(
    () => (bridge.haptic ? hapticsFrom((kind) => bridge.haptic?.(kind)) : undefined),
    [bridge],
  );
  return <BridgeContext.Provider value={bridge}>{children}</BridgeContext.Provider>;
}

export function useBridge(): ClawtrateBridge {
  const bridge = useContext(BridgeContext);
  if (!bridge) throw new Error("useBridge needs a BridgeProvider");
  return bridge;
}

/** The host's bridge, or null where a view is drawn without one (markup alone). */
export function useBridgeIfAny(): ClawtrateBridge | null {
  return useContext(BridgeContext);
}

/** On the engine, the machine its bots live on, for words that name it; otherwise undefined. */
export function useEngineMachine(): string | undefined {
  // A view drawn without a host's state (markup alone) is on no engine.
  const state = useBridgeIfAny()?.getState?.();
  return state ? engineMachine(state.connection) : undefined;
}

/** The latest state snapshot from the host. */
export function useClawtrateState(): ClawtrateState {
  const bridge = useBridge();
  const snapshot = () => bridge.getState();
  // The same snapshot when rendered to markup (the UI tests), as in the window.
  return useSyncExternalStore(
    useCallback((listener) => bridge.subscribe(listener), [bridge]),
    snapshot,
    snapshot,
  );
}

export function useCommand(): (command: BridgeCommand) => Promise<void> {
  const bridge = useBridge();
  return useCallback((command) => bridge.send(command), [bridge]);
}

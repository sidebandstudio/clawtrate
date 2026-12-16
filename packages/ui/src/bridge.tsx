import type { BridgeCommand, ClawtrateBridge, ClawtrateState } from "@clawtrate/core";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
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

/**
 * Subscribe to a slice derived from the host's state, re-rendering only when the selected value
 * changes according to `equal` (default `Object.is`).
 */
export function useClawtrateSelector<T>(
  select: (state: ClawtrateState) => T,
  equal: (a: T, b: T) => boolean = Object.is,
): T {
  const bridge = useBridge();
  const cache = useRef<{ state: ClawtrateState; value: T } | null>(null);
  const snapshot = () => {
    const state = bridge.getState();
    const prev = cache.current;
    if (prev && prev.state === state) return prev.value;
    const next = select(state);
    if (prev && equal(prev.value, next)) {
      cache.current = { state, value: prev.value };
      return prev.value;
    }
    cache.current = { state, value: next };
    return next;
  };
  return useSyncExternalStore(
    useCallback((listener) => bridge.subscribe(listener), [bridge]),
    snapshot,
    snapshot,
  );
}

/** Shallow equality for flat selector result objects. */
export function shallowEqual<T extends Record<string, unknown>>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) return false;
  }
  return true;
}

export function useCommand(): (command: BridgeCommand) => Promise<void> {
  const bridge = useBridge();
  return useCallback((command) => bridge.send(command), [bridge]);
}

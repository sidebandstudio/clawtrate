import { createContext, useCallback, useLayoutEffect, useRef } from "react";
import { useBridge } from "./bridge.tsx";

type Capture = () => () => boolean;
export const ChatOrigin = createContext<Capture>(() => () => true);

/**
 * Remember the chat at the press (Undo can be offered for a while before then). A new list
 * or a trip away and back leaves the same chat open. Keep this in the shell so the check
 * survives the transcript being replaced, even when the person comes back to it.
 */
export function useChatOrigin(
  botId: string | undefined,
  key: string | undefined,
  place: string,
): Capture {
  const bridge = useBridge();
  const shown = useRef<{ botId: typeof botId; key: typeof key; place: string } | null>(null);
  useLayoutEffect(() => {
    shown.current = { botId, key, place };
    return () => {
      shown.current = null;
    };
  }, [botId, key, place]);

  return useCallback(() => {
    const from = shown.current;
    const { botHomeId, connection } = bridge.getState();
    return () => {
      const now = shown.current;
      const state = bridge.getState();
      return (
        from !== null &&
        now !== null &&
        state.botHomeId === botHomeId &&
        state.connection.gatewayId === connection.gatewayId &&
        now.botId === from.botId &&
        now.key === from.key &&
        now.place === from.place
      );
    };
  }, [bridge]);
}

import { useEffect } from "react";

/** Only a Simulator launch can supply this prop, through the scene delegate. */
export function useSwitcherProbe(port: number | undefined) {
  useEffect(() => (port === undefined ? undefined : openSwitcherProbe(port)), [port]);
}

/** The longest the probe blocks JavaScript, whatever the check asks for. */
export const LONGEST_BLOCK_MS = 10 * 60_000;

/** How long a message asks the probe to block for: "block <ms>", at most the longest. */
function blockFor(data: unknown): number | null {
  const ms = typeof data === "string" ? /^block (\d+)$/.exec(data)?.[1] : undefined;
  return ms === undefined ? null : Math.min(Number(ms), LONGEST_BLOCK_MS);
}

/**
 * Keep a socket open to the Simulator check's probe server. A socket that
 * closes is opened again, so the check still finds the app after the app was
 * away from the front. Returns what closes it for good.
 */
export function openSwitcherProbe(port: number): () => void {
  let socket: WebSocket;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  const open = () => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    socket = ws;
    ws.onclose = () => {
      if (!stopped) retry = setTimeout(open, 1_000);
    };
    ws.onmessage = ({ data }) => {
      const holdMs = blockFor(data);
      if (holdMs === null) return;
      const startedAt = Date.now();
      // The check chooses how long, to leave time for the Simulator to switch apps on a loaded
      // CI runner (simulator/switcher-block.ts).
      const unblockAt = startedAt + holdMs;
      ws.send(JSON.stringify({ startedAt, unblockAt }));
      // Keep a single JS callback on the stack so it cannot handle AppState
      // events or update the React tree while UIKit takes the snapshot.
      while (Date.now() < unblockAt) {
        // The loop is bounded even if the test driver exits.
      }
      ws.send("resumed");
    };
  };
  open();
  return () => {
    stopped = true;
    clearTimeout(retry);
    socket.close();
  };
}

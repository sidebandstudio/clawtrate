import type { ConnectionState } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "../bridge.tsx";

/** Whether this device can show the code it is marked as the owner's with: asked while `asked`. */
export function useMarkOffered(asked: boolean, connection: ConnectionState): boolean {
  const bridge = useBridge();
  const { gatewayId, target, hello, marksTold } = connection;
  const asks = asked && connection.status === "connected";
  const [offered, setOffered] = useState(false);
  useEffect(() => {
    if (!asks) return;
    let current = true;
    bridge.invoke({ type: "ownMark" }).then(
      (mark) => current && setOffered(mark.kind === "offered"),
      () => current && setOffered(false),
    );
    return () => {
      current = false;
    };
  }, [bridge, asks, gatewayId, target, hello, marksTold]);
  return asked && offered;
}

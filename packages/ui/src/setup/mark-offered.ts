import type { ConnectionState } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "../bridge.tsx";

/** Whether this device can show the code it is marked as the owner's with: asked while `asked`. */
export function useMarkOffered(asked: boolean, connection: ConnectionState): boolean {
  const bridge = useBridge();
  const { gatewayId, target, hello, marksTold, noDeviceMark } = connection;
  const asks = asked && connection.status === "connected";
  // Kept with the engine that said it: the next one's rows never show the last one's answer.
  const of = JSON.stringify([gatewayId, target]);
  const [offeredOn, setOfferedOn] = useState<string | null>(null);
  useEffect(() => {
    if (noDeviceMark) {
      setOfferedOn(null);
      return;
    }
    if (!asks) return;
    let current = true;
    bridge.invoke({ type: "ownMark" }).then(
      (mark) => current && setOfferedOn(mark.kind === "offered" ? of : null),
      () => current && setOfferedOn(null),
    );
    return () => {
      current = false;
    };
  }, [bridge, asks, of, hello, marksTold, noDeviceMark]);
  return asked && !noDeviceMark && offeredOn === of;
}

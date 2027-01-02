// Whether the machine in use has an iPhone to tell: for the notifications page and a brief's card.

import type { ConnectionState, ListedDevice, PairedDevicesRead } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridge } from "./bridge.tsx";

/**
 * An iPhone, as the engine says, whatever it is called. Where it doesn't say, by its name: a phone
 * pairs by its model's, such as "iPhone 17 Pro" or "iPhone"; a computer by its own.
 */
const isPhone = ({ iphone, name }: ListedDevice) => iphone === true || /iphone/i.test(name);

/**
 * Whether the engine in use has an iPhone paired, as its paired devices list says, read each time a
 * page or a card opens or the connection changes. Null while it isn't known: not an engine, not
 * allowed to read the list, an older engine, or no answer yet.
 */
export function usePairedPhone(connection: ConnectionState): boolean | null {
  const bridge = useBridge();
  const asks =
    connection.engine === true && connection.status === "connected" && connection.canManage;
  const bound = asks ? `${connection.gatewayId}:${connection.hello}` : null;
  const [read, setRead] = useState<{ bound: string; paired: boolean } | null>(null);
  useEffect(() => {
    if (bound === null) return;
    let live = true;
    bridge.invoke({ type: "pairedDevices" }).then(
      (answer: PairedDevicesRead) => {
        if (!live || answer.kind !== "listed") return;
        setRead({ bound, paired: answer.devices.some(isPhone) });
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bridge, bound]);
  return read !== null && read.bound === bound ? read.paired : null;
}

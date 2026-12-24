import { shownComputer } from "./computer-name.ts";
import { isMachine } from "./devices/devices.ts";
import type { DeviceRows } from "./devices/rows.ts";

/** How the engine's sentences name its own computer and the ones that joined to run its bots. */
export function computerNames(rows: DeviceRows, host: string | undefined) {
  const machines = () => rows.all().filter(isMachine);
  const shown = (name: string | undefined) =>
    name === undefined
      ? undefined
      : shownComputer(name, [
          ...(host === undefined ? [] : [host]),
          ...machines().map((each) => each.name),
        ]);
  return {
    /** The engine's own computer; none when it wasn't told its name. */
    own: () => shown(host),
    /** A machine bots work on, by its name now; none once it is gone. */
    machine: (id: string) => shown(machines().find((each) => each.id === id)?.name),
    /** One that is gone, by the name it had. */
    gone: (name: string | undefined) => shown(name),
  };
}

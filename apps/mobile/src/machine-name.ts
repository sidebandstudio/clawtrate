// What an engine's machine is called on the phone, apart from the others it is paired with.

import { WHILE_OPEN } from "@clawtrate/core";
import { phoneMachine } from "./presentation/gateway-state.ts";
import type { Runtime } from "./runtime.ts";

/** What of a runtime its machine's name takes. */
type Named = Pick<Runtime, "client" | "redact" | "engineSession" | "machines">;

const nameOf = (each: Named) => {
  const session = each.engineSession!;
  return session.named
    ? each.redact(phoneMachine(each.client.state.connection, session))
    : "Machine";
};
const withApp = (each: Named) => each.engineSession!.withApp === true;

/**
 * A machine's name in the list, apart from the others': two of one name are numbered. A Mac's own
 * two engines both say its name, so the one that runs only while Clawtrate is open there is told
 * by that (`open`), as the Mac tells them; only beside one that doesn't say so.
 */
function listedAs(runtime: Named): { name: string; open: boolean } {
  const name = nameOf(runtime);
  // The Keychain keeps pairing order across launches, even as focus or reachability changes.
  const alike = runtime.machines!.get().filter((each) => nameOf(each) === name);
  const told = alike.some(withApp) && !alike.every(withApp);
  const same = told ? alike.filter((each) => withApp(each) === withApp(runtime)) : alike;
  return {
    name: same.length > 1 ? `${name} ${same.findIndex((each) => each === runtime) + 1}` : name,
    open: told && withApp(runtime),
  };
}

/** Its name for a sentence about the computer or the app there, not about which engine this is. */
export const computerName = (runtime: Named): string => listedAs(runtime).name;

const inside = (name: string, open: boolean) => (open ? `${name} (${WHILE_OPEN})` : name);

/** A machine's name where it stands alone or beside a bot's: "Forge, while Clawtrate is open". */
export function machineLabel(runtime: Runtime): string {
  const { name, open } = listedAs(runtime);
  return open ? `${name}, ${WHILE_OPEN}` : name;
}

/** The same inside a sentence: "Forget Forge (while Clawtrate is open)?". */
export function machineInside(runtime: Named): string {
  const { name, open } = listedAs(runtime);
  return inside(name, open);
}

const shared = (runtime: Named) => (runtime.machines?.get().length ?? 0) > 1;

export function sharedMachineLabel(runtime: Runtime) {
  return shared(runtime) ? machineLabel(runtime) : undefined;
}

export function sharedMachineInside(runtime: Named) {
  return shared(runtime) ? machineInside(runtime) : undefined;
}

/** The same for one whose session ended, which may have left the list: it has no number there. */
export function endedMachineInside(ended: Named): string {
  const name = ended.redact(phoneMachine(ended.client.state.connection, ended.engineSession));
  const beside = ended.machines?.get().some((each) => nameOf(each) === name && !withApp(each));
  return inside(name, withApp(ended) && beside === true);
}

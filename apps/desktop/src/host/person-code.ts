// A code for a person of the engine in use, on the desktop host: someone new with their name and
// role, or another device of someone here. The engine says whether the person who asks may, and in
// its own words why not. On this app's own engine the code is for the local network, which it turns
// on when it isn't; anywhere else it leads where this app's engine can be reached.
import type { CodeFor, PersonCode } from "@clawtrate/core";
import { EngineRefusal, engineLink, keyMissing, parseEngineLink } from "@clawtrate/engine-client";
import { LAN_NO_ADDRESS } from "@clawtrate/engine/wire";
import type { DevicesOn } from "./paired-devices.ts";
import { takenPort, wifiOn, type OwnerCalls } from "./phone-wifi.ts";

const FAILED = { kind: "failed" } as const;

/** What the engine made, as a link a device reads back, or failed. */
function madeCode(made: unknown): PersonCode {
  const { code, host, pin, key, expiresAt, codeId, personId } = (made ?? {}) as Record<
    string,
    unknown
  >;
  if (typeof code !== "string" || typeof host !== "string" || typeof expiresAt !== "number")
    return FAILED;
  if (typeof codeId !== "string" || typeof personId !== "string") return FAILED;
  const pinned = typeof pin === "string" ? pin : undefined;
  const link = engineLink(host, code, pinned, typeof key === "string" ? key : undefined);
  const read = parseEngineLink(link);
  if (read === null || read.pin !== pinned) return FAILED;
  return {
    kind: "made",
    link,
    expiresAtMs: expiresAt,
    codeId,
    personId,
    ...(pinned === undefined && { host }),
  };
}

/**
 * Why no code was made: the port another program holds, the key's own answer, the engine's words for
 * any other refusal, else failed.
 */
const whyNot = (error: unknown): PersonCode => {
  const port = takenPort(error);
  if (port !== undefined) return { kind: "port-taken", port };
  return (
    keyMissing(error) ??
    (error instanceof EngineRefusal ? { kind: "refused", reason: error.reason } : FAILED)
  );
};

/**
 * A code for `person`, in place of the open code `instead`, while `caller` is still the page that
 * asked. The local network is turned on only once the engine refused nothing else.
 */
export async function personCode(
  on: DevicesOn | null,
  person: CodeFor,
  instead: string | undefined,
  caller: () => boolean,
): Promise<PersonCode> {
  if (on === null || !caller()) return FAILED;
  const { client, self, ssh, thisMac } = on;
  const engine: OwnerCalls = client;
  const kind = "personId" in person ? "person.device.code" : "person.invite";
  const make = (where: Record<string, unknown>) =>
    engine.call(kind, { ...person, ...where }).then(madeCode);
  // One that was used or ended meanwhile can't be taken back, and needn't be.
  if (instead !== undefined)
    await engine.call("person.invite.cancel", { codeId: instead }).catch(() => {});
  if (!caller()) return FAILED;
  if (self !== null) {
    // This app reaches such an engine at an address no other computer can use.
    const here = ssh !== undefined || thisMac !== undefined;
    if (here && client.state.connection.phoneCodes !== true) return { kind: "no-way-in" };
    return make(here ? { phone: true } : {}).catch(whyNot);
  }
  try {
    return await make({ lan: true });
  } catch (error) {
    if (!(error instanceof EngineRefusal) || error.reason !== LAN_NO_ADDRESS) return whyNot(error);
  }
  const listens = await wifiOn(engine, caller);
  if (listens.kind !== "on") return listens;
  return caller() ? make({ lan: true }).catch(whyNot) : FAILED;
}

// Update: the box's engine brought to the app's own version, when it is older. The engine's own
// `update` command is not used: the app keeps a box on the app's version.
import { compareVersions } from "@clawtrate/engine/version";
import { boxNamed } from "./box.ts";
import { checkPackage } from "./package.ts";
import { install, lookUsable } from "./install.ts";
import { serviceInstall } from "./keep.ts";
import type { Looked, StopSignal, Transport, UpdateResult } from "./transport.ts";

export async function update(
  transport: Transport<unknown>,
  name: string,
  looked: Looked,
  pkg: unknown,
  options: { signal?: StopSignal } = {},
): Promise<UpdateResult> {
  const box = boxNamed(transport, name);
  if (box === null) return { state: "bad-name" };
  const checked = checkPackage(pkg);
  if (checked === null) return { state: "no-package" };
  if (!lookUsable(looked)) return { state: "install-failed", at: "look" };
  const there = looked.engine?.version ?? null;
  // A version the box reports is only compared: one it can't say is treated as older.
  if (there !== null && compareVersions(there, checked.version) >= 0) {
    return { state: "updated", version: there, changed: false };
  }
  // The look's claim is set aside: the install runs, whatever the box said.
  const installed = await install(transport, name, { ...looked, engine: null }, checked, options);
  if (installed.state !== "installed") return installed;
  const service = await serviceInstall(box, looked, options.signal);
  if (service.state !== "running") return service;
  return { state: "updated", version: installed.version, changed: true };
}

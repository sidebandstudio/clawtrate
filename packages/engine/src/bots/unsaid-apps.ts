// A delete that would take apps along waits until the person was told of them (#7342): nobody loses
// an app they weren't told about, on any device.
import type { Command, StateView } from "../types.ts";

/** The device said how many apps go, and another number does now: its dialog asks again. */
const APPS_CHANGED =
  "The apps that would go with it have changed. Check what goes, then delete again.";

/**
 * Why a delete waits that takes `apps` apps along and said nothing of them, as from an app before
 * the warning, or another number (`reviewedApps`). Undefined where it may go.
 */
export function unsaidApps(
  state: Pick<StateView, "team">,
  { from, iPhone, payload }: Pick<Command, "from" | "iPhone" | "payload">,
  what: "chat" | "bot",
  apps: number,
): string | undefined {
  if (from === undefined || apps === 0 || payload.reviewedApps === apps) return undefined;
  if (payload.reviewedApps !== undefined) return APPS_CHANGED;
  const loss =
    apps === 1 ? "1 unsaved app and its entries" : `${apps} unsaved apps and their entries`;
  const has = `This would delete ${loss}. Saved apps stay in Apps.`;
  // Of somebody else on a shared engine nobody knows that they have a Mac.
  const isTheirMac = process.platform === "darwin" && (from.owner || !state.team());
  const there = `the ${what} in Clawtrate on ${isTheirMac ? "your Mac" : "a computer"}.`;
  if (iPhone) return `${has} Delete ${there}`;
  const update = "Update Clawtrate on this device to see what will be deleted";
  // A paired device that isn't known as an iPhone can still be one, under another name.
  return `${has} ${update}${from.device === undefined ? "." : `, or delete ${there}`}`;
}

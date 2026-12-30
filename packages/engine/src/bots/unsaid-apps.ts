// A delete that would take apps along waits until the person was told of them (#7342): nobody loses
// an app they weren't told about, on any device.
import type { Command, StateView } from "../types.ts";

/** The device said which apps go, and others do now: its dialog asks again. */
const APPS_CHANGED =
  "The apps that would go with it have changed. Check what goes, then delete again.";

/**
 * Why a delete waits that takes `apps` along, by their ids, and said nothing of them, as from an app
 * before the warning, or another number (`reviewedApps`), or named others (`reviewedAppIds`, which
 * an app before it leaves out). Undefined where it may go.
 */
export function unsaidApps(
  state: Pick<StateView, "team">,
  { from, iPhone, payload }: Pick<Command, "from" | "iPhone" | "payload">,
  what: "chat" | "bot",
  apps: readonly string[],
): string | undefined {
  if (from === undefined || apps.length === 0) return undefined;
  const { reviewedApps, reviewedAppIds: ids } = payload;
  const isShown = ids === undefined || (Array.isArray(ids) && apps.every((id) => ids.includes(id)));
  if (reviewedApps === apps.length && isShown) return undefined;
  if (reviewedApps !== undefined) return APPS_CHANGED;
  const loss =
    apps.length === 1
      ? "1 unsaved app and its entries"
      : `${apps.length} unsaved apps and their entries`;
  const has = `This would delete ${loss}. Saved apps stay in Apps.`;
  // Of somebody else on a shared engine nobody knows that they have a Mac.
  const isTheirMac = process.platform === "darwin" && (from.owner || !state.team());
  const there = `the ${what} in Clawtrate on ${isTheirMac ? "your Mac" : "a computer"}.`;
  if (iPhone) return `${has} Delete ${there}`;
  const update = "Update Clawtrate on this device to see what will be deleted";
  // A paired device that isn't known as an iPhone can still be one, under another name.
  return `${has} ${update}${from.device === undefined ? "." : `, or delete ${there}`}`;
}

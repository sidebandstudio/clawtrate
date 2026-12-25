// This Mac's background engine's buttons, on the desktop host. Connect can turn that engine's
// sharing on and make a device's session there, Start, Update and Go back run its program, Let
// devices in opens it to phones, Remove all phones and apps lets every device there go, and each of
// the others restarts the app, so they are answered here and not by a window's session: only for the
// app's own page while it is still there (`caller`), only by a launch that looks for that engine at
// all, and always as a value.

import { BACKGROUND_ENGINE_SAYS, type BridgeCommand, type BridgeResultFor } from "@clawtrate/core";
import type { ThisMac } from "../host/this-mac.ts";

export type BackgroundEngineCommand = Extract<
  BridgeCommand,
  {
    type:
      | "backgroundEngineCheck"
      | "backgroundEngineCancel"
      | "backgroundEngineLook"
      | "backgroundEngineConnect"
      | "backgroundEngineWithout"
      | "backgroundEngineRemove"
      | "backgroundEngineStart"
      | "backgroundEngineUpdate"
      | "backgroundEngineLoginItems"
      | "backgroundEngineLetIn"
      | "backgroundEngineNewKey"
      | "backgroundEngineBack"
      | "backgroundEngineSharingOff";
  }
>;

/** The page of System Settings that lists what may run in the background. */
export const LOGIN_ITEMS = "x-apple.systempreferences:com.apple.LoginItems-Settings.extension";

export const isBackgroundEngineCommand = (
  command: BridgeCommand,
): command is BackgroundEngineCommand => command.type.startsWith("backgroundEngine");

/**
 * One of them, on `here`; refused when this launch doesn't look for it, or for another page, and
 * busy once the app quits.
 */
export async function answerBackgroundEngineCommand<C extends BackgroundEngineCommand>(
  command: C,
  here: Pick<ThisMac, "press" | "check" | "cancel"> | null,
  caller: () => boolean,
  quitting: () => boolean = () => false,
  /** Opens `LOGIN_ITEMS`. */
  openLoginItems: () => Promise<void> = async () => {},
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  // A screen's look answers nothing: what it found is on the state.
  if (command.type === "backgroundEngineCheck") {
    if (here !== null && caller() && !quitting()) await here.check().catch(() => {});
    return undefined as Answer;
  }
  if (command.type === "backgroundEngineLoginItems") {
    if (here !== null && caller()) await openLoginItems().catch(() => {});
    return undefined as Answer;
  }
  // Cancel answers whether it ended a wait: the press it ends says the rest.
  if (command.type === "backgroundEngineCancel")
    return (here !== null && caller() && (await here.cancel())) as Answer;
  if (here === null || !caller())
    return { kind: "refused", message: BACKGROUND_ENGINE_SAYS["not-here"] } as Answer;
  if (quitting()) return { kind: "busy", message: BACKGROUND_ENGINE_SAYS.quitting } as Answer;
  try {
    switch (command.type) {
      case "backgroundEngineLook":
        return (await here.press.look()) as Answer;
      case "backgroundEngineConnect":
        return (await here.press.connect(command.drawn, command.sharing)) as Answer;
      case "backgroundEngineWithout":
        return (await here.press.without(command.drawn)) as Answer;
      case "backgroundEngineStart":
        return (await here.press.start(command.drawn)) as Answer;
      case "backgroundEngineUpdate":
        return (await here.press.update(command.drawn)) as Answer;
      case "backgroundEngineLetIn":
        return (await here.press.letIn(command.drawn, command.way)) as Answer;
      case "backgroundEngineNewKey":
        return (await here.press.newKey(command.drawn)) as Answer;
      case "backgroundEngineBack":
        return (await here.press.back(command.drawn, command.to)) as Answer;
      case "backgroundEngineSharingOff":
        return (await here.press.sharingOff(command.drawn)) as Answer;
      default:
        return (await here.press.remove(command.drawn)) as Answer;
    }
  } catch {
    // Nothing of the error: its words may be the engine's.
    return { kind: "failed" } as Answer;
  }
}

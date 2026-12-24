// This Mac's background engine's buttons, on the desktop host. Connect can turn that engine's
// sharing on and make a device's session there, and each of the others restarts the app, so they
// are answered here and not by a window's session: only for the app's own page while it is still
// there (`caller`), only by a launch that looks for that engine at all, and always as a value.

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
      | "backgroundEngineRemove";
  }
>;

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
): Promise<BridgeResultFor<C>> {
  type Answer = BridgeResultFor<C>;
  // A screen's look answers nothing: what it found is on the state.
  if (command.type === "backgroundEngineCheck") {
    if (here !== null && caller() && !quitting()) await here.check().catch(() => {});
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
      default:
        return (await here.press.remove(command.drawn)) as Answer;
    }
  } catch {
    // Nothing of the error: its words may be the engine's.
    return { kind: "failed" } as Answer;
  }
}

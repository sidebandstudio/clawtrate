import { execFileSync } from "node:child_process";
import { displays, env, until } from "./harness.ts";

export const foldTool = process.env.CLAWTRATE_IOS_FOLDCTL;
export type DuoPosture = "folded" | "upright" | "wide";

/** The external tool is supplied by the owner of this local Simulator. */
export async function duoPosture(posture: DuoPosture) {
  const tool = foldTool;
  if (!tool) throw new Error("Set CLAWTRATE_IOS_FOLDCTL to drive the inner display.");
  const folded = posture === "folded";
  const id = folded ? 1 : 3;
  const set = (...args: string[]) => execFileSync(tool, [env.device, ...args], { timeout: 65_000 });
  const active = () => displays(5_000).find((d) => d.id === id && d.active && d.on);
  // The app can accept the inner display's orientations after the display turns on.
  set("--hinge", folded ? "closed" : "open");
  await until("the requested display is active and on", async () => active());
  const orientation = posture === "upright" ? "landscape-left" : "portrait";
  const rotation = posture === "wide" ? "rot90" : "rot0";
  const turned = async () => active()?.rotation === rotation;
  set("--orientation", orientation);
  try {
    await until(`the ${posture} display has turned`, turned, 8_000);
  } catch (error) {
    if (posture !== "upright") throw error;
    // An earlier orientation can remain in effect while the app's window expands.
    set("--orientation", "portrait");
    set("--orientation", orientation);
    await until(`the ${posture} display has turned`, turned);
  }
}

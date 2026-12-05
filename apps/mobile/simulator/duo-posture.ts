import { execFileSync } from "node:child_process";
import { displays, env, until } from "./harness.ts";

export const foldTool = process.env.CLAWTRATE_IOS_FOLDCTL;
export const duoTouchTool = process.env.CLAWTRATE_IOS_SIM_USE;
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

/** Maestro still sends gestures to the cover display when the Duo is open. */
export function scrollDuoUntilVisible(text: string, direction: "UP" | "DOWN") {
  const tool = duoTouchTool;
  if (!tool) throw new Error("Set CLAWTRATE_IOS_SIM_USE to scroll on the inner display.");
  const run = (...args: string[]) =>
    execFileSync(tool, [...args, "--device", env.device], { encoding: "utf8", timeout: 35_000 });
  for (let swipe = 0; swipe <= 8; swipe++) {
    const { data } = JSON.parse(run("ui", "--json", "--no-raw")) as {
      data: {
        screen: { width: number; height: number };
        display?: { id: number };
        entries: Array<{ label: string; frame: { y: number; height: number } }>;
      };
    };
    if (data.display?.id !== 3) throw new Error("Expected the Duo's inner display.");
    const { width, height } = data.screen;
    const top = height > width ? Math.round(height * 0.13) : 20;
    const bottom = Math.round(height * 0.95);
    if (
      data.entries.some(
        ({ label, frame }) => label === text && frame.y >= top && frame.y + frame.height <= bottom,
      )
    )
      return;
    if (swipe === 8) break;
    // Keep the drag in Task Details, to the right of the conversation list.
    const x = Math.round(width * 0.82);
    const near = `${x},${Math.round(height * 0.26)}`;
    const far = `${x},${Math.round(height * 0.76)}`;
    run(
      "swipe",
      "--from",
      direction === "DOWN" ? far : near,
      "--to",
      direction === "DOWN" ? near : far,
      "--duration",
      "0.45",
      "--post-delay",
      "0.35",
    );
  }
  throw new Error(`Could not scroll "${text}" into view on the Duo's inner display.`);
}

export function stopDuoTouch() {
  if (duoTouchTool)
    execFileSync(duoTouchTool, ["daemon", "stop", "--device", env.device], { timeout: 10_000 });
}

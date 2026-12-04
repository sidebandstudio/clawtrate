import { execFileSync } from "node:child_process";
import { displays, env, until } from "./harness.ts";

export const foldTool = process.env.CLAWTRATE_IOS_FOLDCTL;
export type DuoPosture = "folded" | "upright" | "wide";

/** The external tool is supplied by the owner of this local Simulator. */
export async function duoPosture(posture: DuoPosture) {
  if (!foldTool) throw new Error("Set CLAWTRATE_IOS_FOLDCTL to drive the inner display.");
  const folded = posture === "folded";
  execFileSync(
    foldTool,
    [
      env.device,
      "--hinge",
      folded ? "closed" : "open",
      "--orientation",
      posture === "upright" ? "landscape-left" : "portrait",
    ],
    { timeout: 65_000 },
  );
  const id = folded ? 1 : 3;
  const rotation = posture === "wide" ? "rot90" : "rot0";
  await until(
    `the ${posture} display is active and on`,
    async () =>
      displays(5_000).find((d) => d.id === id && d.active && d.on && d.rotation === rotation) ??
      null,
  );
}

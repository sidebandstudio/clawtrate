import { execFileSync } from "node:child_process";
import { displays, env, until } from "./harness.ts";

export const foldTool = process.env.CLAWTRATE_IOS_FOLDCTL;
export const duoTouchTool = process.env.CLAWTRATE_IOS_SIM_USE;
export type DuoPosture = "folded" | "upright" | "wide";

function duoTouch(...args: string[]) {
  if (!duoTouchTool) throw new Error("Set CLAWTRATE_IOS_SIM_USE to drive the inner display.");
  return execFileSync(duoTouchTool, [...args, "--device", env.device], {
    encoding: "utf8",
    timeout: 35_000,
  });
}

function innerDisplayUI() {
  const { data } = JSON.parse(duoTouch("ui", "--json", "--no-raw")) as {
    data: {
      screen: { width: number; height: number };
      display?: { id: number };
      entries: Array<{
        uniqueId?: string;
        label: string;
        value?: string;
        frame: { x: number; y: number; width: number; height: number };
      }>;
    };
  };
  if (data.display?.id !== 3) throw new Error("Expected the Duo's inner display.");
  return data;
}

/** Maestro's coordinates can be clipped to the cover display while the Duo is open. */
export function tapDuo(selector: { id: string } | { label: string }) {
  const target = "id" in selector ? ["--id", selector.id] : ["--label", selector.label];
  duoTouch("tap", ...target, "--wait-timeout", "20", "--post-delay", "0.35");
}

export function typeDuo(text: string) {
  duoTouch("ios", "key-combo", "--modifiers", "227", "--key", "4"); // Command+A
  duoTouch("type", text);
}

export function duoEntry(id: string, label?: string) {
  return innerDisplayUI().entries.find(
    (entry) => entry.uniqueId === id && (label === undefined || entry.label === label),
  );
}

export async function waitForDuoLabels(...patterns: RegExp[]) {
  await until("the menu rows on the Duo's inner display", async () => {
    const { entries } = innerDisplayUI();
    return patterns.every((pattern) => entries.some(({ label }) => pattern.test(label)));
  });
}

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
export function scrollDuoUntilVisible(text: string, direction: "UP" | "DOWN", id?: string) {
  for (let swipe = 0; swipe <= 8; swipe++) {
    const {
      screen: { width, height },
      entries,
    } = innerDisplayUI();
    const top = height > width ? Math.round(height * 0.13) : 20;
    const bottom = Math.round(height * 0.95);
    if (
      entries.some(
        ({ label, uniqueId, frame }) =>
          label === text &&
          (id === undefined || uniqueId === id) &&
          frame.y >= top &&
          frame.y + frame.height <= bottom,
      )
    )
      return;
    if (swipe === 8) break;
    // Keep the drag in the right pane, away from the conversation list.
    const x = Math.round(width * 0.82);
    const near = `${x},${Math.round(height * 0.26)}`;
    const far = `${x},${Math.round(height * 0.76)}`;
    duoTouch(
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

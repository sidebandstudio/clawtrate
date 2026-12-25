import { execFileSync } from "node:child_process";
import { displays, env, until } from "./harness.ts";

export const foldTool = process.env.CLAWTRATE_IOS_FOLDCTL;
export const duoTouchTool = process.env.CLAWTRATE_IOS_SIM_USE;
export type DuoPosture = "folded" | "upright" | "wide";

function duoTouch(...args: string[]): string {
  if (!duoTouchTool) throw new Error("Set CLAWTRATE_IOS_SIM_USE to drive the inner display.");
  const run = () =>
    execFileSync(duoTouchTool!, [...args, "--device", env.device], {
      encoding: "utf8",
      timeout: 35_000,
    });
  try {
    return run();
  } catch (error) {
    // On a loaded machine the tool's first call can give up before its daemon is listening.
    if (!String((error as { stdout?: unknown }).stdout).includes("DaemonSocketError")) throw error;
    return run();
  }
}

function innerDisplayUI() {
  const { data } = JSON.parse(duoTouch("ui", "--json", "--no-raw")) as {
    data: {
      screen: { width: number; height: number };
      display?: { id: number };
      entries: Array<{
        label: string;
        uniqueId?: string;
        role: string;
        states: string[];
        frame: { x: number; y: number; width: number; height: number };
      }>;
    };
  };
  if (data.display?.id !== 3) throw new Error("Expected the Duo's inner display.");
  return data;
}

/** A system tab, which carries no test id. */
type DuoTab = { tab: string };

/** Maestro's coordinates can be clipped to the cover display while the Duo is open. */
export function tapDuo(
  selector: { id: string } | { label: string } | DuoTab | { point: { x: number; y: number } },
) {
  if ("point" in selector) {
    duoTouch("tap", "--point", `${selector.point.x},${selector.point.y}`, "--post-delay", "0.35");
    return;
  }
  if ("tab" in selector) {
    const tab = innerDisplayUI().entries.find((entry) => isTarget(selector, entry));
    if (!tab) throw new Error(`The ${selector.tab} tab is not on the Duo's inner display.`);
    const { x, y, width, height } = tab.frame;
    duoTouch("tap", "--point", `${x + width / 2},${y + height / 2}`, "--post-delay", "0.35");
    return;
  }
  const target = "id" in selector ? ["--id", selector.id] : ["--label", selector.label];
  duoTouch("tap", ...target, "--wait-timeout", "20", "--post-delay", "0.35");
}

export function holdDuo(selector: { id: string }) {
  duoTouch("long-press", "--id", selector.id, "--wait-timeout", "20", "--post-delay", "0.35");
}

/** Opens a row's leading actions: a swipe right across part of it, short of a full swipe. */
export function swipeDuoRight(target: { id: string }) {
  const [entry] = duoEntries(target).entries;
  if (!entry) throw new Error(`${target.id} is not on the Duo's inner display.`);
  const { x, y, width, height } = entry.frame;
  const at = (share: number) => `${Math.round(x + width * share)},${Math.round(y + height / 2)}`;
  duoTouch(
    "swipe",
    "--from",
    at(0.25),
    "--to",
    at(0.55),
    "--duration",
    "0.3",
    "--post-delay",
    "0.35",
  );
}

/** An element on the inner display, by its accessibility label or its test id. */
export type DuoTarget = RegExp | { id: string } | (DuoTab & { selected?: boolean });
type Entry = { label: string; uniqueId?: string; role: string; states: string[] };
const isTarget = (target: DuoTarget, entry: Entry) =>
  target instanceof RegExp
    ? target.test(entry.label)
    : "tab" in target
      ? entry.role === "RadioButton" &&
        entry.label === target.tab &&
        (target.selected === undefined || entry.states.includes("selected") === target.selected)
      : entry.uniqueId === target.id;

export async function waitForDuoLabels(...targets: DuoTarget[]) {
  return until("the labels on the Duo's inner display", async () => {
    const { screen, entries } = innerDisplayUI();
    const found = targets.map((target) => entries.find((entry) => isTarget(target, entry)));
    return found.every((entry) => entry !== undefined) ? { screen, entries: found } : null;
  });
}

export function duoEntries(target: DuoTarget) {
  const { screen, entries } = innerDisplayUI();
  return { screen, entries: entries.filter((entry) => isTarget(target, entry)) };
}

export function hasDuoLabel(target: DuoTarget) {
  return duoEntries(target).entries.length > 0;
}

export async function waitForDuoGone(target: DuoTarget) {
  await until("an element to leave the Duo's inner display", async () => !hasDuoLabel(target));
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
export function scrollDuoUntilVisible(text: string, direction: "UP" | "DOWN") {
  for (let swipe = 0; swipe <= 8; swipe++) {
    const {
      screen: { width, height },
      entries,
    } = innerDisplayUI();
    const top = height > width ? Math.round(height * 0.13) : 20;
    const bottom = Math.round(height * 0.95);
    if (
      entries.some(
        ({ label, frame }) => label === text && frame.y >= top && frame.y + frame.height <= bottom,
      )
    )
      return;
    if (swipe === 8) break;
    // Keep the drag in Task Details, to the right of the conversation list.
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
    execFileSync(duoTouchTool, ["daemon", "stop", "--device", env.device], {
      timeout: 10_000,
    });
}

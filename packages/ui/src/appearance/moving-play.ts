// When a person's moving wallpaper plays (#3353): only while it is seen (`watchShown`: in view, in
// a visible window, its chat not covered) and motion is allowed: Motion isn't Off, and neither the
// system nor the app asks for less motion, and nothing asks for more contrast or forced colours.
// It holds too while the Mac runs hot (its thermal state serious or critical) or is in Low Power
// Mode (#3406), never merely on battery: what the host asks for (`watchHostHold`), which holds the
// built-in scenes' motion too. Otherwise it holds on one frame. Its speed is its own under both
// Gentle and Lively.

import type { ClawtrateBridge, ThermalState } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridgeIfAny } from "../bridge.tsx";
import { watchShown } from "./on-screen.ts";

/** Whether the Mac's thermal state holds a moving wallpaper: serious or critical, nothing less. */
export const thermalHolds = (state: ThermalState) => state === "serious" || state === "critical";

/** Whether the host asks for motion to hold: the Mac running hot, or in Low Power Mode. */
export const hostHolds = (thermal: ThermalState, lowPower: boolean) =>
  thermalHolds(thermal) || lowPower;

/**
 * What the host asks for, now and as it changes (`hostHolds`): the one rule both a moving
 * wallpaper and the scenes' motion hold by. A host that says nothing never holds. What it returns
 * stops the watch.
 */
export function watchHostHold(
  bridge: Pick<ClawtrateBridge, "onThermalState" | "onLowPower"> | null | undefined,
  onChange: (held: boolean) => void,
): () => void {
  let thermal: ThermalState = "unknown";
  let lowPower = false;
  let told: boolean | undefined;
  const tell = () => {
    const held = hostHolds(thermal, lowPower);
    if (held === told) return;
    told = held;
    onChange(held);
  };
  const stopThermal = bridge?.onThermalState?.((state) => {
    thermal = state;
    tell();
  });
  const stopLowPower = bridge?.onLowPower?.((on) => {
    lowPower = on;
    tell();
  });
  tell();
  return () => {
    stopThermal?.();
    stopLowPower?.();
  };
}

/** What the system asks for that holds a moving wallpaper still. */
const STILL_MEDIA =
  "(prefers-reduced-motion: reduce), (prefers-contrast: more), (forced-colors: active)";

/** The app's own marks that hold it: Reduce motion, and Motion Off for the theme's layout. */
const STILL_MARKS = ["data-motion", "data-scene-motion"];

/** Whether the app's marks on `root` allow motion. */
export function motionAllowed(root: Pick<HTMLElement, "dataset">): boolean {
  return root.dataset.motion !== "reduce" && root.dataset.sceneMotion !== "still";
}

/** Whether the moving wallpaper drawn in `element` plays now, followed as any of it changes. */
export function usePlaying(element: HTMLElement | null): boolean {
  const [playing, setPlaying] = useState(false);
  const bridge = useBridgeIfAny();
  useEffect(() => {
    if (!element) return;
    const root = document.documentElement;
    const still = matchMedia(STILL_MEDIA);
    let shown = false;
    let held = false;
    const update = () => setPlaying(shown && !held && !still.matches && motionAllowed(root));
    const stopWatching = watchShown(element, (now) => {
      shown = now;
      update();
    });
    const stopHolding = watchHostHold(bridge, (now) => {
      held = now;
      update();
    });
    const marks = new MutationObserver(update);
    marks.observe(root, { attributes: true, attributeFilter: STILL_MARKS });
    still.addEventListener("change", update);
    return () => {
      stopWatching();
      stopHolding();
      marks.disconnect();
      still.removeEventListener("change", update);
    };
  }, [element, bridge]);
  return playing;
}

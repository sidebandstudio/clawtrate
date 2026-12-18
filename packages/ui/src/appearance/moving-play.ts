// When a person's moving wallpaper plays (#3353): only while it is seen (`watchShown`: in view, in
// a visible window, its chat not covered) and motion is allowed: Motion isn't Off, and neither the
// system nor the app asks for less motion, and nothing asks for more contrast or forced colours.
// It holds too while the Mac runs hot (its thermal state serious or critical), never merely on
// battery. Otherwise it holds on one frame. Its speed is its own under both Gentle and Lively.

import type { ThermalState } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { useBridgeIfAny } from "../bridge.tsx";
import { watchShown } from "./on-screen.ts";

/** Whether the Mac's thermal state holds a moving wallpaper: serious or critical, nothing less. */
export const thermalHolds = (state: ThermalState) => state === "serious" || state === "critical";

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
    let hot = false;
    const update = () => setPlaying(shown && !hot && !still.matches && motionAllowed(root));
    const stopWatching = watchShown(element, (now) => {
      shown = now;
      update();
    });
    const stopThermal = bridge?.onThermalState?.((state) => {
      hot = thermalHolds(state);
      update();
    });
    const marks = new MutationObserver(update);
    marks.observe(root, { attributes: true, attributeFilter: STILL_MARKS });
    still.addEventListener("change", update);
    return () => {
      stopWatching();
      stopThermal?.();
      marks.disconnect();
      still.removeEventListener("change", update);
    };
  }, [element, bridge]);
  return playing;
}

// While the theme in use changes, the picture leaving the chat is held still over it until the
// next one is drawn, then fades out over it: the chat is never left with no picture between two.
// The still is the leaving picture itself, kept in a layer of its own beside the wallpaper, styled
// as the wallpaper was, and taken away when the fade ends.

/** The longest the leaving picture waits for the next one, in page time; then it fades anyway. */
export const HOLD_BOUND_MS = 1000;
/** How long the fade takes, as the wallpaper styles give it; and a little more, in case it never ends. */
const FADE_MS = 240;
const FADE_GIVE_UP_MS = FADE_MS + 200;

export type Hold = {
  /** The picture on screen is leaving: hold `still` until the next is drawn (`arrived`). */
  leave(still: HTMLElement, kind: "scene" | "photo", style: Record<string, string>): void;
  /** The next picture is drawn, or none is coming: the held picture fades out over it. */
  arrived(): void;
  /** Whether a picture is held or fading. */
  holding(): boolean;
  /** Its fade ended. */
  ended(): void;
  /** Gone with the chat: nothing held, no timer left. */
  dispose(): void;
};

/** Reduced motion, from the system setting or from the app's own: a straight swap. */
export const stillMotion = () =>
  globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true ||
  globalThis.document?.documentElement.dataset.motion === "reduce";

export function createHold(layer: () => HTMLElement | null): Hold {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (ms: number, then: () => void) => {
    clearTimeout(timer);
    timer = setTimeout(then, ms);
  };
  function empty() {
    clearTimeout(timer);
    timer = undefined;
    const element = layer();
    if (!element) return;
    element.replaceChildren();
    element.removeAttribute("style");
    delete element.dataset.kind;
    delete element.dataset.fading;
  }
  function fade() {
    const element = layer();
    if (!element?.firstChild || stillMotion()) return empty();
    element.dataset.fading = "";
    wait(FADE_GIVE_UP_MS, empty);
  }
  return {
    leave(still, kind, style) {
      const element = layer();
      if (!element) return;
      // At most two pictures: one held picture, and the one coming.
      empty();
      element.dataset.kind = kind;
      for (const [name, value] of Object.entries(style))
        if (value) element.style.setProperty(name, value);
      element.append(still);
      wait(HOLD_BOUND_MS, fade);
    },
    arrived() {
      const element = layer();
      if (element && element.dataset.fading === undefined) fade();
    },
    holding: () => !!layer()?.firstChild,
    ended() {
      if (layer()?.dataset.fading !== undefined) empty();
    },
    dispose: empty,
  };
}

import type { ArtContrast } from "./art-contrast.ts";
import type { Layout, Look } from "./theme-settings.ts";

// While the theme in use changes, the picture leaving the chat is held still over it until the
// next one is drawn, then fades out over it: the chat is never left with no picture between two.
// The still is the leaving picture itself, kept in a layer of its own beside the wallpaper, styled
// as the wallpaper was, and taken away when the fade ends.

/** The longest the leaving picture waits for the next one, in page time; then it fades anyway. */
export const HOLD_BOUND_MS = 1000;
/** How long the fade takes, as the wallpaper styles give it; and a little more, in case it never ends. */
const FADE_MS = 240;
const FADE_GIVE_UP_MS = FADE_MS + 200;

/** The chat uses a plain background for any of these system preferences. */
export const PLAIN_BACKGROUND =
  "(prefers-contrast: more), (forced-colors: active), (prefers-reduced-transparency: reduce)";

/** The chat and its outgoing frame can both need the same drawing. */
export type FramePicture = string | { css: string; keep(): () => void };

/** Only the still, with the framing and contrast that belonged to it. */
export type Still = { solid: boolean } & (
  | { kind: "scene"; canvas: HTMLCanvasElement; tint: string }
  | { kind: "photo"; url: string; strength: number }
  | {
      kind: "frame";
      picture: FramePicture;
      layout: Layout;
      look: Look | undefined;
      step: ArtContrast;
      ink: string;
    }
);
export type Held = { still: Still; fading: boolean };

export type Hold = {
  /** The picture on screen is leaving: hold `still` until the next is drawn (`arrived`). */
  leave(still: Still): void;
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

export function createHold(show: (picture: Held | null) => void): Hold {
  let held: Held | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let release: (() => void) | undefined;
  function put(picture: Held | null) {
    clearTimeout(timer);
    if (held === picture) return;
    // Starting the fade keeps the same still. Replacing it or leaving the chat lets it go.
    if (picture?.still !== held?.still) {
      const next = picture?.still;
      const previous = release;
      release =
        next?.kind === "frame" && typeof next.picture !== "string"
          ? next.picture.keep()
          : undefined;
      previous?.();
    }
    held = picture;
    show(picture);
  }
  const empty = () => put(null);
  function fade() {
    if (!held || held.fading) return;
    if (stillMotion()) return empty();
    put({ still: held.still, fading: true });
    timer = setTimeout(empty, FADE_GIVE_UP_MS);
  }
  return {
    leave(still) {
      put({ still, fading: false });
      timer = setTimeout(fade, HOLD_BOUND_MS);
    },
    arrived: fade,
    holding: () => held !== null,
    ended() {
      if (held?.fading) empty();
    },
    dispose: empty,
  };
}

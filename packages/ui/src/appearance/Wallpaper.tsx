import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { appearanceStore, useAppearance } from "./store.ts";
import { renderWallpaper, wallpaperColours, type Picture } from "./scene.ts";
import { SceneFrame, SceneWeather, useScenePicture } from "./SceneFrame.tsx";
import { PLAIN_BACKGROUND, stillMotion, type Hold } from "./wallpaper-hold.ts";
import type { Mode } from "./colour.ts";
import type { Theme } from "./themes.ts";

/**
 * The scene behind the chat. When the theme changes, the picture leaving is handed to `hold`
 * before anything is painted, and `hold` is told once the next one is drawn. `fadeIn`: it comes
 * where there was no picture, so it fades in.
 */
export function Wallpaper({ hold, fadeIn }: { hold: Hold; fadeIn: boolean }) {
  useAppearance();
  const store = appearanceStore();
  const theme = store.shownTheme();
  const mode = store.shownMode();
  const ref = useRef<HTMLDivElement>(null);
  // The drawing for this theme and side only: another's never shows while the next one draws.
  const [drawn, setDrawn] = useState<{ canvas: HTMLCanvasElement; theme: Theme; mode: Mode }>();
  const canvas = drawn?.theme === theme && drawn.mode === mode ? drawn.canvas : undefined;
  const framed = !!theme.layout;
  const picture = useScenePicture(framed ? canvas : undefined);
  // Cleanup needs the picture actually shown, even when the next drawing isn't encoded yet.
  const shownFrame = useRef<typeof picture>(undefined);
  useLayoutEffect(() => {
    shownFrame.current = picture;
  }, [picture]);
  const arriving = useRef(fadeIn);
  const arrive = () => {
    const layer = ref.current;
    if (arriving.current && layer) {
      arriving.current = false;
      if (!hold.holding() && !stillMotion()) layer.dataset.arriving = "";
    }
    hold.arrived();
  };
  useEffect(() => {
    if (framed && picture) arrive();
    // `arrive` reads only refs and `hold`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [framed, picture]);
  // A layout effect, so the picture leaving is handed over in the same commit as the change.
  useLayoutEffect(() => {
    const at = ref.current;
    if (!at) return;
    const layer: HTMLDivElement = at;
    const plain = matchMedia(PLAIN_BACKGROUND);
    let active = true;
    let visible = false;
    let rendered: Picture | undefined;
    let frame = 0;
    // The framed scene belongs to React; only the drawing itself comes and goes.
    const shown = () => layer.querySelector<HTMLCanvasElement>(":scope > canvas");
    const clear = () => shown()?.remove();
    function show() {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden || plain.matches) {
        // A fade-in cut short by Settings or a hidden window doesn't play again on its return.
        delete layer.dataset.arriving;
        clear();
        return;
      }
      // Leave a full paint for the transcript and input before the first canvas draw.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(draw);
      });
    }
    function draw() {
      if (!visible || document.hidden || plain.matches) {
        clear();
        return;
      }
      const picture = renderWallpaper(theme, mode);
      if ("line" in picture) {
        // Nothing to show: what was held fades to the theme's colours.
        clear();
        hold.arrived();
        return;
      }
      rendered = picture;
      layer.toggleAttribute("data-solid", picture.solid);
      layer.dataset.contrast = picture.step;
      layer.style.setProperty("--scene-tint", picture.tint * 100 + "%");
      if (picture.canvas.parentElement !== layer) {
        clear();
        layer.prepend(picture.canvas);
      }
      setDrawn({ canvas: picture.canvas, theme, mode });
      if (!framed) arrive();
    }
    const observer = new IntersectionObserver((entries) => {
      // Closing Settings just after Undo can deliver both visibility changes at once.
      if (!active) return;
      visible = !!entries.at(-1)?.isIntersecting;
      show();
    });
    observer.observe(layer);
    document.addEventListener("visibilitychange", show);
    plain.addEventListener("change", show);
    return () => {
      active = false;
      cancelAnimationFrame(frame);
      observer.disconnect();
      document.removeEventListener("visibilitychange", show);
      plain.removeEventListener("change", show);
      // The picture on screen stays, held still, until the next one is drawn.
      const canvas = shown();
      clear();
      if (!canvas || !visible || plain.matches || !rendered) return;
      const { solid, step, tint } = rendered;
      if (!theme.layout) {
        hold.leave({ kind: "scene", canvas, tint: tint * 100 + "%", solid });
      } else if (shownFrame.current) {
        hold.leave({
          kind: "frame",
          picture: shownFrame.current,
          layout: theme.layout,
          look: theme.look,
          ink: wallpaperColours(theme, mode)[0],
          step,
          solid,
        });
      }
    };
    // `framed` follows `theme`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [theme, mode, hold]);
  return (
    <div
      ref={ref}
      className="chat-landscape"
      aria-hidden="true"
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) delete event.currentTarget.dataset.arriving;
      }}
    >
      {framed ? (
        <SceneFrame picture={picture} layout={theme.layout} />
      ) : canvas && theme.alive?.[mode] ? (
        <SceneWeather />
      ) : null}
    </div>
  );
}

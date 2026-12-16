import { useEffect, useRef, useState } from "react";
import { appearanceStore, useAppearance } from "./store.ts";
import { sceneShown } from "./scene-notice.ts";
import { hasScene, renderWallpaper } from "./scene.ts";
import { SceneFrame, useScenePicture } from "./SceneFrame.tsx";
import type { Mode } from "./colour.ts";
import type { Theme } from "./themes.ts";

export function Wallpaper() {
  const { extended } = useAppearance();
  const store = appearanceStore();
  const theme = store.shownTheme();
  const mode = store.shownMode();
  const ref = useRef<HTMLDivElement>(null);
  // The drawing for this theme and side only: another's never shows while the next one draws.
  const [drawn, setDrawn] = useState<{ canvas: HTMLCanvasElement; theme: Theme; mode: Mode }>();
  const picture = useScenePicture(
    drawn?.theme === theme && drawn.mode === mode ? drawn.canvas : undefined,
  );
  useEffect(() => {
    const layer = ref.current;
    if (!layer) return;
    const plain = matchMedia(
      "(prefers-contrast: more), (forced-colors: active), (prefers-reduced-transparency: reduce)",
    );
    let active = true;
    let visible = false;
    let frame = 0;
    // The framed scene belongs to React; only the drawing itself comes and goes.
    const clear = () => layer?.querySelector(":scope > canvas")?.remove();
    function show() {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden || plain.matches) {
        clear();
        return;
      }
      // Leave a full paint for the transcript and input before the first canvas draw.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(draw);
      });
    }
    function draw() {
      if (!layer || !visible || document.hidden || plain.matches) {
        clear();
        return;
      }
      const picture = renderWallpaper(theme, mode);
      if ("line" in picture) return;
      layer.toggleAttribute("data-solid", picture.solid);
      layer.dataset.contrast = picture.step;
      layer.style.setProperty("--scene-tint", picture.tint * 100 + "%");
      if (picture.canvas.parentElement !== layer) {
        clear();
        layer.prepend(picture.canvas);
      }
      setDrawn({ canvas: picture.canvas, theme, mode });
      sceneShown(theme);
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
      clear();
    };
  }, [extended, theme, mode]);
  return extended && hasScene(theme) ? (
    <div ref={ref} className="chat-landscape" aria-hidden="true">
      <SceneFrame picture={picture} />
    </div>
  ) : null;
}

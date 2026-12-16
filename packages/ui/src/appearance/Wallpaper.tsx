import { useEffect, useRef } from "react";
import { appearanceStore, useAppearance } from "./store.ts";
import { sceneShown } from "./scene-notice.ts";
import { hasScene, renderWallpaper } from "./scene.ts";

export function Wallpaper() {
  const { extended } = useAppearance();
  const store = appearanceStore();
  const theme = store.shownTheme();
  const mode = store.shownMode();
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const layer = ref.current;
    if (!layer) return;
    const plain = matchMedia(
      "(prefers-contrast: more), (forced-colors: active), (prefers-reduced-transparency: reduce)",
    );
    let active = true;
    let visible = false;
    let frame = 0;
    function show() {
      cancelAnimationFrame(frame);
      if (!visible || document.hidden || plain.matches) {
        layer?.replaceChildren();
        return;
      }
      // Leave a full paint for the transcript and input before the first canvas draw.
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(draw);
      });
    }
    function draw() {
      if (!layer || !visible || document.hidden || plain.matches) {
        layer?.replaceChildren();
        return;
      }
      const picture = renderWallpaper(theme, mode);
      if ("line" in picture) return;
      layer.toggleAttribute("data-solid", picture.solid);
      layer.dataset.contrast = picture.step;
      layer.style.setProperty("--scene-tint", picture.tint * 100 + "%");
      layer.replaceChildren(picture.canvas);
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
      layer.replaceChildren();
    };
  }, [extended, theme, mode]);
  return extended && hasScene(theme) ? (
    <div ref={ref} className="chat-landscape" aria-hidden="true" />
  ) : null;
}

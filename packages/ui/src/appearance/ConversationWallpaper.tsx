import { useEffect, useState, type CSSProperties } from "react";
import { appearanceStore, useAppearance } from "./store.ts";
import type { Theme } from "./themes.ts";
import { artStrength, ART_CONTRAST, type ArtContrast } from "./art-contrast.ts";
import { loadWallpaper } from "./wallpaper.ts";
import { Wallpaper } from "./Wallpaper.tsx";
import { SceneFrame } from "./SceneFrame.tsx";
import "./wallpaper.css";

export function ConversationWallpaper({ sceneAllowed }: { sceneAllowed: boolean }) {
  const { extended } = useAppearance();
  const theme = appearanceStore().shownTheme();
  if (!extended) return null;
  if (theme.wallpaper) return <LocalPicture theme={theme} />;
  return sceneAllowed ? <Wallpaper /> : null;
}

function LocalPicture({ theme }: { theme: Theme }) {
  const [drawing, setDrawing] = useState<{ theme: Theme; url: string; step: ArtContrast }>();
  useEffect(() => {
    let current = true;
    setDrawing(undefined);
    if (theme.wallpaper) {
      void loadWallpaper(theme.wallpaper, theme)
        .then(({ url, wallpaperContrast }) => {
          // Honour a saved adjustment, but never let a stale record weaken the check.
          const saved = theme.wallpaperContrast ?? "original";
          const step =
            ART_CONTRAST.indexOf(saved) > ART_CONTRAST.indexOf(wallpaperContrast)
              ? saved
              : wallpaperContrast;
          if (current) setDrawing({ theme, url, step });
        })
        .catch(() => {}); // A missing asset always falls back to the theme's colours.
    }
    return () => {
      current = false;
    };
  }, [theme]);

  if (drawing?.theme !== theme) return null;
  return (
    <div
      className="conversation-wallpaper"
      aria-hidden="true"
      data-contrast={drawing.step}
      style={{ "--picture-strength": artStrength(theme.look, drawing.step) } as CSSProperties}
    >
      <img alt="" src={drawing.url} />
      <SceneFrame picture={drawing.url} />
    </div>
  );
}

import { useEffect, useState, type CSSProperties } from "react";
import { appearanceStore, useAppearance } from "./store.ts";
import type { Theme } from "./themes.ts";
import { loadWallpaper, strengthOf } from "./wallpaper.ts";
import "./wallpaper.css";

export function ConversationWallpaper() {
  useAppearance();
  const theme = appearanceStore().shownTheme();
  const [drawing, setDrawing] = useState<{ theme: Theme; url: string }>();
  useEffect(() => {
    let current = true;
    setDrawing(undefined);
    if (theme.wallpaper) {
      void loadWallpaper(theme.wallpaper, theme)
        .then((url) => {
          if (current) setDrawing({ theme, url });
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
      style={{ "--picture-strength": strengthOf(theme) } as CSSProperties}
    >
      <img alt="" src={drawing.url} />
    </div>
  );
}

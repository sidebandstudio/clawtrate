import { useEffect, useRef, useState, type CSSProperties } from "react";
import { appearanceStore, useAppearance } from "./store.ts";
import type { Theme } from "./themes.ts";
import { artStrength, ART_CONTRAST, type ArtContrast } from "./art-contrast.ts";
import { framingOf } from "./layout.ts";
import { loopContrast, storedClip } from "./moving-read.ts";
import { usePlaying } from "./moving-play.ts";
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

/** The stronger of two steps: a saved one never weakens what was measured. */
const stronger = (a: ArtContrast, b: ArtContrast) =>
  ART_CONTRAST.indexOf(a) > ART_CONTRAST.indexOf(b) ? a : b;

/** A moving wallpaper's file as an address to play, kept while the theme is shown. */
type Clip = { url: string; video: boolean };

function LocalPicture({ theme }: { theme: Theme }) {
  const [drawing, setDrawing] = useState<{ theme: Theme; url: string; step: ArtContrast }>();
  // A moving wallpaper (#3353): its file, once its loop's own step is known. Until then, and if it
  // can't be read, its still frame shows.
  const [clip, setClip] = useState<{ theme: Theme; clip: Clip }>();
  useEffect(() => {
    let current = true;
    setDrawing(undefined);
    setClip(undefined);
    let address: string | undefined;
    if (theme.wallpaper) {
      void loadWallpaper(theme.wallpaper, theme)
        .then(({ url, wallpaperContrast }) => {
          // Honour a saved adjustment, but never let a stale record weaken the check.
          const step = stronger(theme.wallpaperContrast ?? "original", wallpaperContrast);
          if (current) setDrawing({ theme, url, step });
          const id = theme.wallpaperMotion;
          if (!id) return;
          return storedClip(id).then(async (file) => {
            const loop = await loopContrast(id, file, theme);
            if (!current) return;
            address = URL.createObjectURL(file);
            setDrawing({ theme, url, step: stronger(step, loop) });
            setClip({ theme, clip: { url: address, video: file.type.startsWith("video/") } });
          });
        })
        .catch(() => {}); // A missing asset always falls back to the theme's colours.
    }
    return () => {
      current = false;
      if (address) URL.revokeObjectURL(address);
    };
  }, [theme]);

  const [holder, setHolder] = useState<HTMLDivElement | null>(null);
  const playing = usePlaying(holder);
  if (drawing?.theme !== theme) return null;
  const moving = clip?.theme === theme ? clip.clip : undefined;
  // A video moves with no framing and in Full; the side framings show its still frame.
  const framing = framingOf(theme.layout);
  const video = moving?.video && (framing === null || framing === "full") ? moving.url : undefined;
  // An animated picture moves wherever the still would show, and shows its still frame held.
  const animated = moving && !moving.video && playing ? moving.url : undefined;
  return (
    <div
      ref={setHolder}
      className="conversation-wallpaper"
      aria-hidden="true"
      data-contrast={drawing.step}
      data-motion-wallpaper={moving ? (moving.video ? "video" : "picture") : undefined}
      // Held while its file is still being read: its still frame shows until then.
      data-playing={
        theme.wallpaperMotion
          ? String(!!moving && playing && (moving.video ? !!video : true))
          : undefined
      }
      style={{ "--picture-strength": artStrength(theme.look, drawing.step) } as CSSProperties}
    >
      {video && framing === null ? (
        <MovingVideo src={video} playing={playing} />
      ) : (
        <img alt="" src={animated ?? drawing.url} />
      )}
      <SceneFrame
        picture={animated ?? drawing.url}
        motion={video && framing === "full" ? <MovingVideo src={video} playing={playing} /> : null}
      />
    </div>
  );
}

/** A muted, looping video that plays while `playing` and otherwise holds the frame it is on. */
function MovingVideo({ src, playing }: { src: string; playing: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    // Its own speed, whatever the theme's Motion pace.
    video.playbackRate = 1;
    if (playing) void video.play().catch(() => {});
    else video.pause();
  }, [playing, src]);
  return (
    <video
      ref={ref}
      className="moving-video"
      src={src}
      muted
      loop
      playsInline
      preload="auto"
      disablePictureInPicture
      tabIndex={-1}
    />
  );
}

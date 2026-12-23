import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type RefObject,
} from "react";
import { appearanceStore, useAppearance } from "./store.ts";
import type { Mode } from "./colour.ts";
import type { Theme } from "./themes.ts";
import { artStrength, ART_CONTRAST, type ArtContrast } from "./art-contrast.ts";
import { framingOf } from "./layout.ts";
import { loopContrast, storedClip } from "./moving-read.ts";
import { usePlaying } from "./moving-play.ts";
import { loadWallpaper } from "./wallpaper.ts";
import { Wallpaper } from "./Wallpaper.tsx";
import { SceneFrame } from "./SceneFrame.tsx";
import { hasScene, wallpaperColours } from "./scene.ts";
import {
  createHold,
  PLAIN_BACKGROUND,
  stillMotion,
  type Held,
  type Hold,
} from "./wallpaper-hold.ts";
import "./wallpaper.css";

export function ConversationWallpaper({ sceneAllowed }: { sceneAllowed: boolean }) {
  const { extended } = useAppearance();
  const theme = appearanceStore().shownTheme();
  const kind = !extended
    ? null
    : theme.wallpaper
      ? "photo"
      : sceneAllowed && hasScene(theme)
        ? "scene"
        : null;
  // The picture leaving, held over the chat until the next one is drawn.
  const [held, show] = useState<Held | null>(null);
  const [hold] = useState(() => createHold(show));
  useEffect(() => () => hold.dispose(), [hold]);
  // With no picture coming, what is held fades at once.
  useLayoutEffect(() => {
    if (kind === null) hold.arrived();
  }, [kind, hold]);
  // A picture where the last one shown had none fades in; the first one shown doesn't.
  const [last, setLast] = useState(kind);
  const [fadeIn, setFadeIn] = useState(false);
  if (last !== kind) {
    setLast(kind);
    setFadeIn(last === null);
  }
  return (
    <>
      {kind === "photo" && (
        // A different file leaves under its own framing before the next one starts loading.
        // An edit of the same file keeps its player and position (#3413).
        <LocalPicture
          key={theme.wallpaper}
          holding={held !== null}
          theme={theme}
          mode={appearanceStore().shownMode()}
          hold={hold}
          fadeIn={fadeIn}
        />
      )}
      {kind === "scene" && <Wallpaper hold={hold} fadeIn={fadeIn} />}
      <Leaving held={held} hold={hold} />
    </>
  );
}

/** A plain drawing can move here directly. A framed picture keeps its own still crops. */
function Leaving({ held, hold }: { held: Held | null; hold: Hold }) {
  const layer = useRef<HTMLDivElement>(null);
  const still = held?.still;
  const canvas = still?.kind === "scene" ? still.canvas : null;
  useLayoutEffect(() => {
    const target = layer.current;
    if (!canvas || !target) return;
    target.append(canvas);
    return () => {
      if (canvas.parentElement === target) canvas.remove();
    };
  }, [canvas]);
  const style =
    still?.kind === "scene"
      ? { "--scene-tint": still.tint }
      : still?.kind === "photo"
        ? { "--picture-strength": still.strength }
        : undefined;
  return (
    <div
      ref={layer}
      className="wallpaper-hold"
      aria-hidden="true"
      data-kind={still?.kind}
      data-solid={still?.solid ? "" : undefined}
      data-fading={held?.fading ? "" : undefined}
      style={style as CSSProperties}
      onAnimationEnd={hold.ended}
    >
      {still?.kind === "photo" && <img alt="" src={still.url} />}
      {still?.kind === "frame" && (
        <SceneFrame picture={still.picture} layout={still.layout} still={still} />
      )}
    </div>
  );
}

/** The stronger of two steps: a saved one never weakens what was measured. */
const stronger = (a: ArtContrast, b: ArtContrast) =>
  ART_CONTRAST.indexOf(a) > ART_CONTRAST.indexOf(b) ? a : b;

/** A moving wallpaper's file and the address it plays from, read once while it is shown. */
type Clip = { id: string; file: Blob; url: string; video: boolean };

/** How far a moving file's video had played when it left the page. */
type Position = { src: string; time: number };

/** What is on screen: the still frame and its step, and the moving file once its loop's is known. */
type Shown = { url: string; step: ArtContrast; clip?: Clip };

function LocalPicture({
  holding,
  theme,
  mode,
  hold,
  fadeIn,
}: {
  holding: boolean;
  theme: Theme;
  mode: Mode;
  hold: Hold;
  fadeIn: boolean;
}) {
  const [shown, setShown] = useState<Shown>();
  const [holder, setHolder] = useState<HTMLDivElement | null>(null);
  /** Only leave a still for a file that made it to the screen. */
  const leave = () => {
    if (!shown || !holder || matchMedia(PLAIN_BACKGROUND).matches) return;
    const { url, step } = shown;
    const solid = step === "opaque" || theme.look?.finish === "solid";
    if (theme.layout) {
      hold.leave({
        kind: "frame",
        picture: url,
        layout: theme.layout,
        look: theme.look,
        ink: wallpaperColours(theme, mode)[0],
        step,
        solid,
      });
    } else {
      hold.leave({ kind: "photo", url, strength: artStrength(theme.look, step), solid });
    }
  };
  // Coming where there was no picture: it fades in once it is shown.
  const arriving = useRef(fadeIn);
  const [fading, setFading] = useState(false);
  const arrive = () => {
    if (arriving.current) {
      arriving.current = false;
      if (!hold.holding() && !stillMotion()) setFading(true);
    }
    hold.arrived();
  };
  // A file can be reframed without being replaced. Leave the last view of it when it goes.
  const leaving = useRef(leave);
  useLayoutEffect(() => {
    leaving.current = leave;
  });
  useLayoutEffect(() => () => leaving.current(), []);
  const clips = useRef(new Map<string, Clip>());
  // Where the video was when it last left the page, for the next one to go on from.
  const at = useRef<Position>(undefined);
  useEffect(() => {
    let current = true;
    if (theme.wallpaper) {
      void loadWallpaper(theme.wallpaper, theme)
        .then(async ({ url, wallpaperContrast }) => {
          // A read that finished after its theme left starts nothing more.
          if (!current) return;
          // Honour a saved adjustment, but never let a stale record weaken the check.
          const step = stronger(theme.wallpaperContrast ?? "original", wallpaperContrast);
          const id = theme.wallpaperMotion;
          const kept = id ? clips.current.get(id) : undefined;
          // A moving wallpaper (#3353) shows its still frame until its loop's own step is known,
          // and keeps it if its file can't be read. One already playing keeps playing meanwhile.
          if (!kept) setShown({ url, step });
          if (!id) return;
          try {
            const clip = kept ?? (await readClip(id, clips.current, () => current));
            if (!clip || !current) return;
            const loop = await loopContrast(id, clip.file, theme);
            if (current) setShown({ url, step: stronger(step, loop), clip });
          } catch {
            if (current) setShown({ url, step });
          }
        })
        // A missing asset always falls back to the theme's colours.
        .catch(() => {
          if (!current) return;
          leaving.current();
          setShown(undefined);
          hold.arrived();
        });
    }
    return () => {
      current = false;
    };
  }, [theme, hold]);
  // A file's address lasts while it is shown or still the theme's.
  const motion = theme.wallpaperMotion;
  useEffect(() => {
    for (const [id, clip] of clips.current)
      if (id !== shown?.clip?.id && id !== motion) {
        URL.revokeObjectURL(clip.url);
        clips.current.delete(id);
      }
  }, [shown, motion]);
  useEffect(() => {
    const kept = clips.current;
    return () => {
      for (const clip of kept.values()) URL.revokeObjectURL(clip.url);
      kept.clear();
    };
  }, []);

  const playing = usePlaying(holder);
  // Keep the chat's surfaces and spacing while the replacement file is still being read.
  if (!shown) return holding ? <div className="conversation-wallpaper" aria-hidden="true" /> : null;
  const moving = shown.clip;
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
      data-contrast={shown.step}
      data-motion-wallpaper={moving ? (moving.video ? "video" : "picture") : undefined}
      // Held while its file is still being read: its still frame shows until then.
      data-playing={
        theme.wallpaperMotion
          ? String(!!moving && playing && (moving.video ? !!video : true))
          : undefined
      }
      style={{ "--picture-strength": artStrength(theme.look, shown.step) } as CSSProperties}
      data-arriving={fading ? "" : undefined}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) setFading(false);
      }}
    >
      {video && framing === null ? (
        <MovingVideo src={video} still={shown.url} playing={playing} at={at} onShown={arrive} />
      ) : (
        <img alt="" src={animated ?? shown.url} onLoad={arrive} />
      )}
      <SceneFrame
        layout={theme.layout}
        picture={animated ?? shown.url}
        motion={
          video && framing === "full" ? (
            <MovingVideo src={video} still={shown.url} playing={playing} at={at} />
          ) : null
        }
      />
    </div>
  );
}

/**
 * `id`'s stored file, and an address to play it from, kept in `clips` by its id; nothing when the
 * read is no longer `live` once the file is in, so no address is made for a wallpaper that left.
 */
async function readClip(
  id: string,
  clips: Map<string, Clip>,
  live: () => boolean,
): Promise<Clip | undefined> {
  const file = await storedClip(id, live);
  if (!live()) return undefined;
  const clip = clips.get(id) ?? {
    id,
    file,
    url: URL.createObjectURL(file),
    video: file.type.startsWith("video/"),
  };
  clips.set(id, clip);
  return clip;
}

/** A muted, looping video that plays while `playing` and otherwise holds the frame it is on. */
function MovingVideo({
  src,
  still,
  playing,
  at,
  onShown,
}: {
  src: string;
  still: string;
  playing: boolean;
  at: RefObject<Position | undefined>;
  onShown?: () => void;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  // A video drawn again, as after a side framing, goes on from where the last one of the same
  // file was, not from its start (#3413).
  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    if (at.current?.src === src) video.currentTime = at.current.time;
    return () => {
      at.current = { src, time: video.currentTime };
    };
  }, [at, src]);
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
      // Its still frame, until its own first frame is ready.
      poster={still}
      muted
      loop
      playsInline
      preload="auto"
      disablePictureInPicture
      tabIndex={-1}
      onLoadedData={onShown}
    />
  );
}

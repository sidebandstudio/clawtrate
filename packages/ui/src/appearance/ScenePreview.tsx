import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Mode } from "./colour.ts";
import type { ThemeColours } from "./designer/host.ts";
import {
  drawLight,
  seeded,
  sizeCanvas,
  STILL_MOMENT,
  STILL_SEED,
  themeLight,
  type LightColours,
} from "./designer/light.ts";
import { drawArt } from "./draw-art.ts";
import { drawLandscape, landscape } from "./landscape.ts";
import { ownPicture } from "./scene.ts";
import { coloursOf } from "./store.ts";
import type { Theme } from "./themes.ts";
import { previewPhoto } from "./wallpaper.ts";

type Preview = { theme: Theme; mode: Mode; small?: boolean };

/** The gallery can hold 200 saved themes. Mount drawings and decode pictures only
 * in the visible rows and just outside the scroll area. */
export const Postcard = memo(function Postcard({ theme, mode }: Preview) {
  const ref = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const observer = new IntersectionObserver(
      (entries) => {
        setNear(!!entries.at(-1)?.isIntersecting);
      },
      { rootMargin: "96px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  return (
    <span
      ref={ref}
      className="ap-postcard"
      aria-hidden="true"
      style={{ backgroundColor: theme[mode].canvas }}
    >
      {near &&
        // A theme with no picture of its own shows its own colours, never a picture guessed for it.
        (ownPicture(theme) ? (
          <ScenePreview theme={theme} mode={mode} small />
        ) : (
          <OwnColours six={coloursOf(theme[mode])} />
        ))}
    </span>
  );
});

/** Six colours' light, the same object while the colours are the same. */
export function useThemeLight(six: ThemeColours): LightColours {
  const key = JSON.stringify(six);
  return useMemo(() => themeLight(JSON.parse(key) as ThemeColours), [key]);
}

function OwnColours({ six }: { six: ThemeColours }) {
  return <StillLight colours={useThemeLight(six)} className="ap-print" />;
}

/** One frame of the light, drawn again only when its colours or its size change. */
export function StillLight({
  colours,
  className = "td-still",
}: {
  colours: LightColours;
  className?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const node = canvas.current;
    const g = node?.getContext("2d", { alpha: false });
    if (!node || !g) return;
    // ResizeObserver reports the first size too. New colours need a fresh frame.
    let painted = false;
    const draw = () => {
      if (!sizeCanvas(node, painted)) return;
      drawLight(g, node.width, node.height, STILL_MOMENT, colours, false, STILL_SEED);
      painted = true;
    };
    const watch = new ResizeObserver(draw);
    watch.observe(node);
    draw();
    return () => watch.disconnect();
  }, [colours]);
  return <canvas className={className} ref={canvas} aria-hidden="true" />;
}

export function usePreviewPhoto(id: string | undefined, small = false) {
  const [ready, setReady] = useState<{ id: string; url: string }>();
  useEffect(() => {
    setReady(undefined);
    if (!id) return;
    let current = true;
    void previewPhoto(id, small)
      .then((url) => {
        if (current) setReady({ id, url });
      })
      .catch(() => {}); // A missing or corrupt picture leaves the palette visible.
    return () => {
      current = false;
    };
  }, [id, small]);
  return ready?.id === id ? ready?.url : undefined;
}

function CardPicture({ id }: { id: string }) {
  const photo = usePreviewPhoto(id, true);
  return photo ? <img className="ap-print" src={photo} alt="" draggable={false} /> : null;
}

// Share the subtle print texture across cards without reading back any scene pixels.
let paper: HTMLCanvasElement | undefined;
function texture(ctx: CanvasRenderingContext2D, small: boolean) {
  if (!paper) {
    const tile = document.createElement("canvas");
    tile.width = 137;
    tile.height = 131;
    const brush = tile.getContext("2d");
    if (!brush) return;
    const noise = brush.createImageData(tile.width, tile.height);
    const random = seeded(4207);
    for (let i = 0; i < noise.data.length; i += 4) {
      if (random() >= 0.54) noise.data.fill(255, i, i + 3);
      noise.data[i + 3] = random() * 255;
    }
    brush.putImageData(noise, 0, 0);
    paper = tile;
  }
  const pattern = ctx.createPattern(paper, "repeat");
  if (!pattern) return;
  ctx.globalAlpha = small ? 0.052 : 0.085;
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, ctx.canvas.width, ctx.canvas.height);
}

export const ScenePreview = memo(function ScenePreview({ theme, mode, small = false }: Preview) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const art = theme.art ?? landscape(theme, mode);
    const scene = "scene" in art ? art.scene : "drawing";
    const draw = () => {
      const scale = Math.min(2.5, Math.max(1.25, devicePixelRatio || 1));
      const w = Math.round(node.clientWidth * scale),
        h = Math.round(node.clientHeight * scale);
      if (
        !w ||
        !h ||
        (node.width === w &&
          node.height === h &&
          node.dataset.scene === scene &&
          node.dataset.mode === mode)
      )
        return;
      node.width = w;
      node.height = h;
      try {
        const ctx = node.getContext("2d", { alpha: false });
        if (!ctx) return;
        if ("layers" in art) drawArt(ctx, art);
        else {
          drawLandscape(ctx, art, small ? "card" : "header");
          texture(ctx, small);
        }
        node.dataset.scene = scene;
        node.dataset.mode = mode;
      } catch {
        // Keep the theme usable when a canvas cannot be drawn.
        node.width = 0;
      }
    };
    const resize = new ResizeObserver(draw);
    resize.observe(node);
    draw();
    return () => {
      resize.disconnect();
      delete node.dataset.scene;
    };
  }, [theme, mode, small]);
  if (theme.wallpaper && small) return <CardPicture key={theme.wallpaper} id={theme.wallpaper} />;
  return <canvas ref={ref} className="ap-print" aria-hidden="true" />;
});

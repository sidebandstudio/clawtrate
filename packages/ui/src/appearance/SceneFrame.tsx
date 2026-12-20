import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { pictureUrl, styleFocus } from "./layout.ts";
import { artStrength, artHaze } from "./art-contrast.ts";
import type { Still } from "./wallpaper-hold.ts";
import type { Layout } from "./theme-settings.ts";
import { useBridgeIfAny } from "../bridge.tsx";
import { watchHostHold } from "./moving-play.ts";
import { watchRoom, watchShown } from "./on-screen.ts";
import "./scene-frame.css";

const encoded = new WeakMap<HTMLCanvasElement, Promise<string | undefined>>();

/** A drawn scene as a picture CSS can crop. Encoding runs off the page's own work. */
export function pictureOf(canvas: HTMLCanvasElement): Promise<string | undefined> {
  let data = encoded.get(canvas);
  if (!data) {
    data = new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.94))
      .then(
        (blob) =>
          blob &&
          new Promise<string | undefined>((resolve) => {
            const reader = new FileReader();
            reader.onload = () =>
              resolve(typeof reader.result === "string" ? reader.result : undefined);
            reader.onerror = () => resolve(undefined);
            reader.readAsDataURL(blob);
          }),
      )
      .then((url) => url ?? undefined)
      .catch(() => undefined);
    encoded.set(canvas, data);
  }
  return data;
}

/** The picture behind a framed scene, once it is ready. */
export function useScenePicture(source: HTMLCanvasElement | string | undefined) {
  const [shown, setShown] = useState<{ source: typeof source; url: string }>();
  useEffect(() => {
    if (!source) return;
    if (typeof source === "string") return setShown({ source, url: source });
    let current = true;
    void pictureOf(source).then((url) => {
      if (current && url) setShown({ source, url });
    });
    return () => {
      current = false;
    };
  }, [source]);
  return shown && shown.source === source ? shown.url : undefined;
}

// Twelve small pieces of weather per side, each with its own place, size, delay, pace and drift.
const PARTICLES = Array.from(
  { length: 12 },
  (_, n) =>
    ({
      "--sx": 8 + ((n * 37) % 83) + "%",
      "--sy": 4 + ((n * 67) % 91) + "%",
      "--size": 1.7 + ((n * 23) % 8) * 0.34 + "px",
      "--delay": -n * 0.91 + "s",
      "--rate": 1 + ((n * 13) % 9) * 0.105,
      "--drift": ((n * 23) % 40) - 16 + "px",
    }) as CSSProperties,
);

function Side({
  side,
  picture,
  still,
}: {
  side: "left" | "right";
  picture: CSSProperties;
  still: boolean;
}) {
  return (
    <div className={"scene-side scene-" + side}>
      <i className="scene-middle" style={picture} />
      <i className="scene-portrait" style={picture} />
      <i className="scene-ground" style={picture} />
      {/* Masked away from the chat's column, message box and header: it moves only beside them. */}
      {!still && (
        <div className="scene-motion">
          <i className="scene-light" />
          <div className="scene-weather">
            {PARTICLES.map((style, i) => (
              <i key={i} style={style} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * One still picture, cropped twice: a subject on each side of the chat, the quiet middle of the
 * same picture faintly behind them. Only the small light and weather layers move. It never takes a
 * click or a scroll. The chat around it gets the picture too, for a message box that shows it.
 */
export const SceneFrame = memo(function SceneFrame({
  picture,
  layout,
  still,
  motion = null,
}: {
  picture: string | undefined;
  layout: Layout | undefined;
  /** The outgoing frame owns its crops only. The incoming one owns the chat and motion. */
  still?: Extract<Still, { kind: "frame" }>;
  /** A moving wallpaper's video, drawn where the picture shows in Full framing (#3353). */
  motion?: ReactNode;
}) {
  const url = pictureUrl(picture);
  const ref = useRef<HTMLDivElement>(null);
  const water = "scene-water" + useId().replace(/[^a-zA-Z0-9-]/g, "");
  useLayoutEffect(() => {
    const frame = ref.current;
    if (still && frame) {
      styleFocus(frame.style, still.layout);
      return;
    }
    const holder = frame?.parentElement?.closest<HTMLElement>(".conversation, .ap-sample") ?? frame;
    if (!holder || !url) return;
    holder.style.setProperty("--scene-picture", url);
    return () => void holder.style.removeProperty("--scene-picture");
  }, [url, still]);
  // Weather and light move only while the frame is seen (in view, in a visible window, its chat
  // not covered by Settings or a pane over the whole window), they have room beside the column to
  // show in, and the host asks for no hold: the Mac running hot or in Low Power Mode (#3406), by
  // the moving wallpaper's own rule.
  const bridge = useBridgeIfAny();
  useEffect(() => {
    const frame = ref.current;
    if (!frame || still) return;
    let shown = false;
    let room = false;
    let held = false;
    const update = () => frame.toggleAttribute("data-moving", shown && room && !held);
    const stopWatching = watchShown(frame, (now) => {
      shown = now;
      update();
    });
    const stopRoom = watchRoom(frame, (now) => {
      room = now;
      update();
    });
    const stopHolding = watchHostHold(bridge, (now) => {
      held = now;
      update();
    });
    return () => {
      stopWatching();
      stopRoom();
      stopHolding();
    };
  }, [url, bridge, still]);
  if (!url) return null;
  // Parse the data URL once per layer. Substituting it into the background shorthand
  // alongside the changing crop makes the browser parse the whole picture on every move.
  const image = { backgroundImage: url };
  return (
    <div
      ref={ref}
      className={still ? "scene-still" : "scene-frame"}
      data-framing={layout?.frame}
      data-shot={layout?.shot}
      aria-hidden="true"
      inert
      style={
        {
          ...(still && {
            "--scene-ink": still.ink,
            "--scene-strength": artStrength(still.look, still.step),
            "--scene-haze": artHaze(still.look, still.step),
          }),
          "--scene-water": `url(#${water})`,
          "--scene-water-wide": `url(#${water}-wide)`,
        } as CSSProperties
      }
    >
      {/* Drawn out along the water only; the picture stays opaque to the crop's edge. */}
      <svg className="scene-filters" width="0" height="0" focusable="false">
        <filter id={water} x="0" y="0" width="1" height="1">
          <feGaussianBlur stdDeviation="5 0.6" edgeMode="duplicate" />
          <feComponentTransfer>
            <feFuncA type="linear" slope="8" />
          </feComponentTransfer>
        </filter>
        <filter id={water + "-wide"} x="0" y="0" width="1" height="1">
          <feGaussianBlur stdDeviation="16 1.2" edgeMode="duplicate" />
          <feComponentTransfer>
            <feFuncA type="linear" slope="8" />
          </feComponentTransfer>
        </filter>
      </svg>
      <div className="scene-periphery" style={image} />
      <div className="scene-horizon" style={motion ? undefined : image}>
        {motion}
      </div>
      <Side side="left" picture={image} still={!!still} />
      <Side side="right" picture={image} still={!!still} />
    </div>
  );
});

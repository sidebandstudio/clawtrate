import {
  memo,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { pictureUrl } from "./layout.ts";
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

function Side({ side }: { side: "left" | "right" }) {
  return (
    <div className={"scene-side scene-" + side}>
      <i className="scene-portrait" />
      <i className="scene-ground" />
      <i className="scene-light" />
      <div className="scene-weather">
        {PARTICLES.map((style, i) => (
          <i key={i} style={style} />
        ))}
      </div>
    </div>
  );
}

/**
 * One still picture, cropped twice: a subject on each side of the chat, the quiet middle of the
 * same picture faintly behind them. Only the small light and weather layers move. It never takes a
 * click or a scroll. The chat around it gets the picture too, for a message box that shows it.
 */
export const SceneFrame = memo(function SceneFrame({ picture }: { picture: string | undefined }) {
  const url = pictureUrl(picture);
  const ref = useRef<HTMLDivElement>(null);
  const water = "scene-water" + useId().replace(/[^a-zA-Z0-9-]/g, "");
  useLayoutEffect(() => {
    const frame = ref.current;
    const holder = frame?.parentElement?.closest<HTMLElement>(".conversation, .ap-sample") ?? frame;
    if (!holder || !url) return;
    holder.style.setProperty("--scene-picture", url);
    return () => void holder.style.removeProperty("--scene-picture");
  }, [url]);
  // Weather and light move only while the frame is on screen in a visible window.
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    let inside = false;
    const update = () => frame.toggleAttribute("data-moving", inside && !document.hidden);
    // A batch can hold several changes for the frame; the last is where it is now.
    const observer = new IntersectionObserver((entries) => {
      inside = !!entries.at(-1)?.isIntersecting;
      update();
    });
    observer.observe(frame);
    document.addEventListener("visibilitychange", update);
    return () => {
      observer.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, [url]);
  if (!url) return null;
  return (
    <div
      ref={ref}
      className="scene-frame"
      aria-hidden="true"
      inert
      style={
        {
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
      <div className="scene-periphery" />
      <div className="scene-horizon" />
      <Side side="left" />
      <Side side="right" />
    </div>
  );
});

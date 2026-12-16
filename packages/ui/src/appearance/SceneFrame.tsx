import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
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

function Side({ side }: { side: "left" | "right" }) {
  return (
    <div className={"scene-side scene-" + side}>
      <i className="scene-portrait" />
      <i className="scene-ground" />
    </div>
  );
}

/**
 * One still picture, cropped twice: a subject on each side of the chat, the quiet middle of the
 * same picture faintly behind them. It never takes a click or a scroll. The chat around it gets
 * the picture too, for a message box that shows the artwork.
 */
export const SceneFrame = memo(function SceneFrame({ picture }: { picture: string | undefined }) {
  const url = pictureUrl(picture);
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const frame = ref.current;
    const holder = frame?.parentElement?.closest<HTMLElement>(".conversation, .ap-sample") ?? frame;
    if (!holder || !url) return;
    holder.style.setProperty("--scene-picture", url);
    return () => void holder.style.removeProperty("--scene-picture");
  }, [url]);
  if (!url) return null;
  return (
    <div ref={ref} className="scene-frame" aria-hidden="true" inert>
      <div className="scene-periphery" />
      <div className="scene-horizon" />
      <Side side="left" />
      <Side side="right" />
    </div>
  );
});

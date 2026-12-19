// The theme designer's header: what the card is about, over a light in the theme's colours. At rest
// it names the theme in use ("Current theme"), or "New theme" after New. While a question is out it
// says what is being made, with the time waited, and the light moves; when the answer is in use the
// light turns to its colours and the header shows its name and six swatches for the reveal, then
// rests on the name. Under reduced motion every state is a still frame that says the same.
// The canvases are decoration; the words are real text.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { CloseIcon } from "../../icons.tsx";
import { ScenePreview, usePreviewPhoto } from "../ScenePreview.tsx";
import type { ThemeColours, ThemeDesignerHost } from "./host.ts";
import {
  blend,
  drawLight,
  ease,
  REVEAL_AFTER_SECONDS,
  REVEAL_SECONDS,
  SHIFT_SECONDS,
  sizeCanvas,
  startingLight,
  STILL_MOMENT,
  STILL_SEED,
  swatchesOf,
  themeLight,
  type LightColours,
} from "./light.ts";
import { elapsedText, statusOf, type DesignerProgress } from "./progress.ts";
import type { DesignerState } from "./session.ts";

/** Under New, before anything is asked. */
export const NEW_HINT = "Start with a prompt.";
export const CURRENT_THEME = "Current theme";
export const NEW_THEME = "New theme";

const REDUCED = "(prefers-reduced-motion: reduce)";
const NO_SUBSCRIBE = () => () => {};

function reducedMotion(): boolean {
  return globalThis.matchMedia?.(REDUCED).matches ?? false;
}

/** Whether the person asks for reduced motion, followed as it changes. */
function useReducedMotion(): boolean {
  const [quiet, setQuiet] = useState(reducedMotion);
  useEffect(() => {
    const media = globalThis.matchMedia?.(REDUCED);
    if (!media) return;
    const follow = () => setQuiet(media.matches);
    follow();
    media.addEventListener("change", follow);
    return () => media.removeEventListener("change", follow);
  }, []);
  return quiet;
}

/** Six colours' light, the same object while the colours are the same. */
function useThemeLight(six: ThemeColours): LightColours {
  const key = JSON.stringify(six);
  return useMemo(() => themeLight(JSON.parse(key) as ThemeColours), [key]);
}

const STARTING = startingLight();

/** One frame of the light, drawn again only when its colours or its size change. */
function StillLight({ colours }: { colours: LightColours }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const node = canvas.current;
    const g = node?.getContext("2d", { alpha: false });
    if (!node || !g) return;
    const draw = () => {
      if (sizeCanvas(node))
        drawLight(g, node.width, node.height, STILL_MOMENT, colours, false, STILL_SEED);
    };
    const watch = new ResizeObserver(draw);
    watch.observe(node);
    draw();
    return () => watch.disconnect();
  }, [colours]);
  return <canvas className="td-still" ref={canvas} aria-hidden="true" />;
}

/**
 * The moving light for one run: it fades in from `opening`, turns to `target` once that is given,
 * and ends (`onEnd`) when the reveal has run its length. It draws only while the page is shown and
 * the header is on screen, leans toward the pointer, and draws less often, and fewer fibres, on a
 * machine too slow for every frame. Only its canvas's drawing and opacity change.
 */
function MovingLight({
  seed,
  opening,
  target,
  onEnd,
}: {
  seed: number;
  opening: LightColours;
  target: LightColours | null;
  onEnd: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const latest = useRef({ target, onEnd });
  useLayoutEffect(() => {
    latest.current = { target, onEnd };
  });
  // The run is fixed when it starts: its seed and the colours it opens with.
  const start = useRef({ seed, opening });
  useLayoutEffect(() => {
    const node = canvas.current;
    if (!node) return;
    const g = node.getContext("2d", { alpha: false });
    const motion = globalThis.matchMedia?.(REDUCED);
    if (!g || motion?.matches) {
      latest.current.onEnd();
      return;
    }
    const header = node.closest<HTMLElement>(".td-header") ?? node;
    const { seed, opening } = start.current;
    let from = opening;
    let to = opening;
    let seen: LightColours | null = null;
    let stopAt = Infinity;
    let at = -10;
    let since: number | undefined;
    let elapsed = 0;
    let frame = 0;
    let visible = true;
    let lastDraw = -1;
    let slow = 0;
    let dx = 0;
    let dy = 0;
    let px = 0;
    let py = 0;
    const mark = (frames: "running" | "paused" | "ended") => {
      if (node.dataset.frames !== frames) node.dataset.frames = frames;
    };
    const pointer = (event: PointerEvent) => {
      const rect = header.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      dx = ((event.clientX - rect.left) * 2) / rect.width - 1;
      dy = ((event.clientY - rect.top) * 2) / rect.height - 1;
    };
    const leave = () => {
      dx = 0;
      dy = 0;
    };
    const resize = new ResizeObserver(() => {
      sizeCanvas(node);
      lastDraw = -1;
    });
    const sample = () => blend(from, to, ease((elapsed - at) / SHIFT_SECONDS));
    const board = node;
    function paint(now: number) {
      frame = 0;
      if (!g) return;
      const dt = since !== undefined ? Math.min(0.08, (now - since) / 1000) : 0;
      elapsed += dt;
      since = now;
      const next = latest.current.target;
      if (next !== null && next !== seen) {
        seen = next;
        from = sample();
        to = next;
        at = elapsed;
        stopAt = Math.max(elapsed + REVEAL_AFTER_SECONDS, REVEAL_SECONDS);
      }
      if (elapsed >= stopAt) {
        mark("ended");
        latest.current.onEnd();
        return;
      }
      const follow = 1 - Math.exp(-dt * 6.5);
      px += (dx - px) * follow;
      py += (dy - py) * follow;
      if (elapsed - lastDraw >= (slow > 3 ? 0.031 : 0.015)) {
        const strength = ease(elapsed / 0.26) * ease((stopAt - elapsed) / 0.58);
        const pulse = Math.sin(Math.PI * Math.min(1, (elapsed - at) / 1.21)) ** 2;
        const began = performance.now();
        drawLight(g, board.width, board.height, elapsed, sample(), slow > 3, seed, px, py, pulse);
        if (performance.now() - began > 14) slow += 1;
        board.style.opacity = String(strength);
        lastDraw = elapsed;
      }
      frame = requestAnimationFrame(paint);
    }
    function resume() {
      cancelAnimationFrame(frame);
      frame = 0;
      since = undefined;
      if (!motion?.matches && !document.hidden && visible) frame = requestAnimationFrame(paint);
      mark(frame ? "running" : "paused");
    }
    const onScreen = new IntersectionObserver((entries) => {
      visible = entries.at(-1)?.isIntersecting ?? true;
      resume();
    });
    sizeCanvas(node);
    onScreen.observe(node);
    resize.observe(node);
    header.addEventListener("pointermove", pointer, { passive: true });
    header.addEventListener("pointerleave", leave);
    motion?.addEventListener("change", resume);
    document.addEventListener("visibilitychange", resume);
    resume();
    return () => {
      cancelAnimationFrame(frame);
      onScreen.disconnect();
      resize.disconnect();
      header.removeEventListener("pointermove", pointer);
      header.removeEventListener("pointerleave", leave);
      motion?.removeEventListener("change", resume);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);
  return <canvas className="td-moving" ref={canvas} aria-hidden="true" />;
}

/** The time a question has been out, as m:ss: not announced as it counts. */
function Elapsed({ since, now }: { since: number; now: () => number }) {
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((count) => count + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <>
      <span className="td-dot" aria-hidden="true">
        {" · "}
      </span>
      <span role="timer" aria-live="off" className="td-duration">
        {elapsedText(since, now())}
      </span>
    </>
  );
}

function Artwork({ name, photo }: { name: string; photo: string }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const label = `${name} artwork`;
  return (
    <>
      <button
        type="button"
        title="View full artwork"
        aria-label="View full artwork"
        onClick={() => dialog.current?.showModal()}
      >
        <svg
          viewBox="0 0 24 24"
          aria-hidden="true"
          stroke="currentColor"
          strokeWidth="1.8"
          fill="none"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M4 9V5q0-1 1-1h4m6 0h4q1 0 1 1v4m0 6v4q0 1-1 1h-4m-6 0H5q-1 0-1-1v-4" />
        </svg>
      </button>
      <dialog
        className="td-artwork"
        aria-label={label}
        ref={dialog}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
      >
        <img alt={label} src={photo} />
        <button type="button" aria-label="Close artwork" onClick={() => dialog.current?.close()}>
          <CloseIcon />
        </button>
      </dialog>
    </>
  );
}

export function DesignerHeader({
  host,
  designer,
  record,
  images,
}: {
  host: ThemeDesignerHost;
  designer: DesignerState;
  record: DesignerProgress;
  images: boolean;
}) {
  const progress = useSyncExternalStore(record.subscribe, record.get, record.get);
  const shown = () => `${host.mode?.() ?? "dark"} ${host.mark()}`;
  const selection = useSyncExternalStore(host.subscribe ?? NO_SUBSCRIBE, shown, shown);
  useEffect(() => record.show(host), [record, host]);
  const quiet = useReducedMotion();
  const [ended, setEnded] = useState(-1);

  const mode = host.mode?.() ?? "dark";
  const theme = designer.artwork?.theme ?? host.current();
  const arrived = designer.asking ? null : progress.arrived;
  const phase = designer.asking ? "waiting" : arrived ? "arrived" : "rest";
  const refining = progress.making === "refine";
  const fresh = designer.asking ? !refining : designer.fresh;
  const inUse = useThemeLight(theme[mode]);
  const source = fresh ? undefined : host.source?.();
  const preview = designer.artwork ? undefined : source;
  const photo = usePreviewPhoto(preview?.wallpaper);
  // Replaying is local to this view. It never starts a question or revives an old answer.
  const [replay, setReplay] = useState<{ selection: string; fresh: boolean; seed: number }>();
  const playing =
    !quiet && phase === "rest" && replay?.selection === selection && replay.fresh === fresh;
  useEffect(() => {
    if (replay && !playing) setReplay(undefined);
  }, [replay, playing]);
  const moving = playing || (!quiet && phase !== "rest" && ended !== progress.run);

  // With no moving light (reduced motion), the reveal lasts as long as it would have moved.
  useEffect(() => {
    if (arrived === null || moving) return;
    const stretch = Math.max(REVEAL_AFTER_SECONDS * 1000, REVEAL_SECONDS * 1000 - arrived.waited);
    const timer = setTimeout(
      () => record.revealed(arrived.run),
      Math.max(0, arrived.at + stretch - record.now()),
    );
    return () => clearTimeout(timer);
  }, [arrived, moving, record]);

  const scope = designer.asking
    ? (designer.artwork?.line ?? statusOf(progress.making, host.extended?.()))
    : fresh
      ? null
      : CURRENT_THEME;
  const title = fresh && !designer.artwork ? NEW_THEME : theme.name;
  const swatches = arrived || designer.artwork ? swatchesOf(theme, mode) : null;
  const run = progress.run;
  const action = moving ? "Stop animation" : "Play animation";
  const end = () => {
    if (playing) setReplay(undefined);
    else {
      setEnded(run);
      record.revealed(run);
    }
  };
  const base = fresh && !designer.artwork ? STARTING : inUse;

  return (
    <div
      className="td-header"
      data-photo={photo ? (preview?.layout?.shot ?? "close") : undefined}
      data-phase={phase}
      data-motion={moving ? "moving" : "still"}
      data-tall={fresh || !!source?.wallpaper || undefined}
    >
      {photo && preview?.layout?.shot === "wide" && (
        <img className="td-wide-sky" alt="" draggable={false} src={photo} />
      )}
      {photo ? (
        <img
          className="ap-print"
          alt=""
          draggable={false}
          src={photo}
          style={{
            objectPosition:
              preview?.layout?.shot === "wide"
                ? "right center"
                : preview?.layout
                  ? `50% ${Math.max(0, preview.layout.heightFocus - 38)}%`
                  : "center",
          }}
        />
      ) : preview && !preview.wallpaper ? (
        <ScenePreview key={selection} theme={preview} mode={mode} />
      ) : (
        <StillLight colours={base} />
      )}
      {moving && (
        <MovingLight
          key={playing ? "replay" : run}
          seed={playing ? replay.seed : progress.seed}
          opening={playing ? base : refining ? inUse : STARTING}
          target={playing ? base : arrived || designer.artwork ? inUse : null}
          onEnd={end}
        />
      )}
      <div className="td-header-words">
        {scope !== null && (
          <span className="td-scope">
            <span role="status" aria-atomic="true">
              {scope}
            </span>
            {phase === "waiting" && progress.since !== null && (
              <Elapsed since={progress.since} now={record.now} />
            )}
          </span>
        )}
        <strong key={title} title={title}>
          {title}
        </strong>
        {swatches !== null && (
          <span
            className="td-swatches"
            role="img"
            aria-label={`Studio palette ${swatches.join(", ")}`}
          >
            {swatches.map((colour, index) => (
              <span key={index} style={{ background: colour }} />
            ))}
          </span>
        )}
        {phase === "rest" && designer.fresh && (
          <span className="td-hint">{images ? "Start with a prompt or an image." : NEW_HINT}</span>
        )}
      </div>
      {!designer.asking && (
        <div className="td-art-controls">
          {photo && <Artwork name={title} photo={photo} />}
          {!quiet && (
            <button
              aria-label={action}
              type="button"
              title={action}
              onClick={() => {
                if (moving) end();
                else setReplay({ selection, fresh, seed: Math.random() });
              }}
            >
              <svg viewBox="0 0 20 20" aria-hidden="true" fill="currentColor">
                {moving ? (
                  <rect x="4" y="4" width="12" height="12" rx="2" />
                ) : (
                  <path d="M5 4Q5 2 7 3L17 9Q19 10 17 11L7 17Q5 18 5 16Z" />
                )}
              </svg>
            </button>
          )}
        </div>
      )}
    </div>
  );
}

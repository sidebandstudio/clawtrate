// A recording or a video a bot handed over, played in the Work pane (work-pane.md, sections 13
// and 14; F-117): the system's player for play, pause and the position, and beside it the speed,
// 0.5× to 2×, kept for the session. It plays only from the address it is given, a `data:` address
// made from the bytes the gateway sent for this task, and only once the person presses play. It
// opens where it was paused or closed (F-634), paused, kept with the file's place: written when it
// pauses, ends or closes, never while it plays.

import { useCallback, useEffect, useMemo, useRef, useState, type SyntheticEvent } from "react";
import { Menu, type MenuEntry } from "../Menu.tsx";

/** The speeds offered, as the design names them. */
export const SPEEDS = [0.5, 1, 1.5, 2] as const;
export type Speed = (typeof SPEEDS)[number];

/** The speed chosen last in this session: the next recording or video starts at it. */
let sessionSpeed: Speed = 1;
const keepSpeed = (speed: Speed) => {
  sessionSpeed = speed;
};

/** "0.5×", "1×", "1.5×", "2×". */
export const speedWords = (speed: Speed): string => `${speed}×`;

/** The speed menu's items: one radio a speed, the one playing now checked. */
export function speedEntries(now: Speed, choose: (speed: Speed) => void): MenuEntry[] {
  return SPEEDS.map((speed) => ({
    kind: "radio",
    label: speedWords(speed),
    checked: speed === now,
    onSelect: () => choose(speed),
  }));
}

/** The end of a recording: its last 3 seconds, or its last tenth when that is shorter. */
export const endSlack = (duration: number): number => Math.min(3, duration / 10);

/**
 * Where a recording opens, in seconds, from the position kept for it: there, unless that is not a
 * position, its length is unknown, or it is at its end (`endSlack`) or past it, when it opens
 * from the start.
 */
export function reopenedAt(kept: number | null, duration: number): number {
  if (kept === null || !Number.isFinite(kept) || kept <= 0 || !Number.isFinite(duration)) return 0;
  return kept >= duration - endSlack(duration) ? 0 : kept;
}

/**
 * What keeps the position as it plays: a pause keeps where it paused, the end keeps the start.
 * Nothing else: it is never written while it plays (closing writes it too, in `MediaPlayer`).
 */
export const playedHandlers = (keep: (seconds: number) => void) => ({
  onPause: (event: SyntheticEvent<HTMLMediaElement>) => keep(event.currentTarget.currentTime),
  onEnded: () => keep(0),
});

/** Where a recording was paused or closed (seconds, or null), and where each is kept. */
export type MediaPlace = { at: number | null; onPlayed: (seconds: number) => void };

type PlayerProps = {
  kind: "audio" | "video";
  url: string;
  name: string;
  onError: () => void;
  place?: MediaPlace;
};

export function MediaPlayer(props: PlayerProps) {
  // A late event from the previous source must never seek the new element.
  return <Recording key={`${props.kind}:${props.name}:${props.url}`} {...props} />;
}

function Recording({ kind, url, name, onError, place }: PlayerProps) {
  const media = useRef<HTMLAudioElement & HTMLVideoElement>(null);
  const [saved] = useState(() => place?.at ?? 0);
  const [hidden, setHidden] = useState(Number.isFinite(saved) && saved > 0);
  // Showing controls after a stall doesn't make the player's initial zero a new place.
  const restore = useRef<"metadata" | "seeking" | "stalled" | "ready">(
    hidden ? "metadata" : "ready",
  );
  const stalledAt = useRef(0);
  const reveal = useCallback((state: "ready" | "stalled") => {
    if (state === "stalled") stalledAt.current = media.current?.currentTime ?? 0;
    restore.current = state;
    setHidden(false);
  }, []);
  useEffect(() => {
    if (!hidden) return;
    const timer = setTimeout(() => {
      if (restore.current === "metadata" || restore.current === "seeking") reveal("stalled");
    }, 3_000);
    return () => clearTimeout(timer);
  }, [hidden, reveal]);
  const onPlayed = place?.onPlayed;
  const keep = useCallback(
    (seconds: number) => {
      if (restore.current === "ready") onPlayed?.(seconds);
    },
    [onPlayed],
  );
  const played = useMemo(() => playedHandlers(keep), [keep]);
  // At the end currentTime is still the duration. Keep the start, as onEnded did.
  useEffect(() => {
    const element = media.current;
    return () => {
      if (element) keep(element.ended ? 0 : element.currentTime);
    };
  }, [keep]);
  const [speed, setSpeed] = useState<Speed>(sessionSpeed);
  /** The speed button while its menu is open: focus goes back to it. */
  const [open, setOpen] = useState<HTMLButtonElement | null>(null);
  // A new source starts at the default rate: both are set, so a load never puts it back to 1×.
  const apply = useCallback(() => {
    const element = media.current;
    if (!element) return;
    element.defaultPlaybackRate = speed;
    element.playbackRate = speed;
  }, [speed]);
  useEffect(apply, [apply]);
  const choose = (next: Speed) => {
    keepSpeed(next);
    setSpeed(next);
    open?.focus();
    setOpen(null);
  };
  const props = {
    ref: media,
    className: kind === "audio" ? "reader-audio" : "reader-video",
    controls: true,
    // Its own Download and speed are the pane's; it is never sent to another device.
    controlsList: "nodownload noplaybackrate noremoteplayback",
    // The bytes are already here: reading them all costs nothing and draws the first frame.
    preload: "auto",
    src: url,
    "aria-label": name,
    onError: () => {
      if (!media.current) return;
      if (restore.current !== "ready") reveal("stalled");
      onError();
    },
    onLoadedMetadata: () => {
      apply();
      const element = media.current;
      if (!element || restore.current !== "metadata") return;
      if (!Number.isFinite(element.duration)) return reveal("stalled");
      const at = reopenedAt(saved, element.duration);
      if (!at) return reveal("ready");
      restore.current = "seeking";
      try {
        element.currentTime = at;
      } catch {
        reveal("stalled");
      }
    },
    onSeeked: () => {
      const element = media.current;
      if (element && restore.current === "seeking") {
        reveal(Math.abs(element.currentTime - saved) < 0.1 ? "ready" : "stalled");
      }
    },
    onSeeking: () => {
      // The pending automatic seek can still report its own target after the timeout.
      const at = media.current?.currentTime;
      if (
        restore.current === "stalled" &&
        at !== undefined &&
        at !== stalledAt.current &&
        at !== saved
      )
        reveal("ready");
    },
    onPlaying: () => reveal("ready"),
    ...played,
    ...(hidden ? { style: { visibility: "hidden" as const } } : {}),
  } as const;
  return (
    <div className="media-player" data-testid="media-player" data-kind={kind}>
      {kind === "audio" ? (
        <audio {...props} />
      ) : (
        <video {...props} playsInline disablePictureInPicture />
      )}
      <div className="media-speed">
        <button
          type="button"
          className="button"
          aria-haspopup="menu"
          aria-expanded={open !== null}
          aria-label={`Playback speed, ${speedWords(speed)}`}
          title="Playback speed"
          data-testid="media-speed"
          onClick={(event) => {
            const from = event.currentTarget;
            setOpen((now) => (now ? null : from));
          }}
        >
          {speedWords(speed)}
        </button>
        {open && (
          <Menu
            label="Playback speed"
            className="media-speed-menu"
            entries={speedEntries(speed, choose)}
            trigger={open}
            onClose={(refocus) => {
              if (refocus) open.focus();
              setOpen(null);
            }}
          />
        )}
      </div>
    </div>
  );
}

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

export function MediaPlayer({
  kind,
  url,
  name,
  onError,
  place,
}: {
  kind: "audio" | "video";
  url: string;
  name: string;
  onError: () => void;
  place?: MediaPlace;
}) {
  const media = useRef<HTMLAudioElement & HTMLVideoElement>(null);
  // With a position kept, the player is hidden until it is there: its time and scrubber, and a
  // video's frame, never show the start first. Its room is kept, so nothing moves.
  const [seeking, setSeeking] = useState(() => (place?.at ?? 0) > 0);
  // The position shown is the one to keep only once the kept one is put back.
  const onPlayed = place?.onPlayed;
  const keep = useCallback(
    (seconds: number) => {
      if (!seeking) onPlayed?.(seconds);
    },
    [seeking, onPlayed],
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
      setSeeking(false);
      onError();
    },
    onLoadedMetadata: () => {
      apply();
      const element = media.current;
      const at = element ? reopenedAt(place?.at ?? null, element.duration) : 0;
      if (element && at > 0) element.currentTime = at;
      else setSeeking(false);
    },
    onSeeked: () => setSeeking(false),
    ...played,
    ...(seeking ? { style: { visibility: "hidden" as const } } : {}),
  } as const;
  return (
    <div className="media-player" data-testid="media-player" data-kind={kind}>
      {kind === "audio" ? (
        <audio {...props} />
      ) : (
        // Reserve the frame before metadata arrives. Fit other shapes without cropping them.
        <video
          {...props}
          style={{ ...props.style, aspectRatio: "16 / 9", minWidth: 0, objectFit: "contain" }}
          playsInline
          disablePictureInPicture
        />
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

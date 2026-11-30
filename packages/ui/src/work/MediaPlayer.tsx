// A recording or a video a bot handed over, played in the Work pane (work-pane.md, sections 13
// and 14; F-117): the system's player for play, pause and the position, and beside it the speed,
// 0.5× to 2×, kept for the session. It plays only from the address it is given, a `data:` address
// made from the bytes the gateway sent for this task, and only once the person presses play.

import { useCallback, useEffect, useRef, useState } from "react";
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

export function MediaPlayer({
  kind,
  url,
  name,
  onError,
}: {
  kind: "audio" | "video";
  url: string;
  name: string;
  onError: () => void;
}) {
  const media = useRef<HTMLAudioElement & HTMLVideoElement>(null);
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
    onError,
    onLoadedMetadata: apply,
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

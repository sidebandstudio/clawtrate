// Frames are few: at most `MAX_LIVE_PAGE_FRAMES` pages in a conversation are alive, on the
// desktop and on the iPhone, which shares this file.

import { MAX_LIVE_PAGE_FRAMES } from "@clawtrate/core";
import { useEffect, useReducer, useState } from "react";

/** The frames alive now, one token each: never more than `MAX_LIVE_PAGE_FRAMES`. */
const alive = new Map<symbol, () => void>();
/** Frames on screen waiting for room, each told to try again when a frame goes. */
const waiting = new Set<() => void>();
/** A deck keeps its place while scrolled away, until a visible page needs its slot. */
const resting = new Set<symbol>();

/**
 * Whether this frame may be alive: it is on screen and has room. A frame that leaves the
 * screen or goes gives its room to one that waits.
 */
export function useLiveFrame(onScreen: boolean, expanded = false, retain = false): boolean {
  const [token] = useState(() => Symbol("page frame"));
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!onScreen) {
      if (retain && alive.has(token)) {
        resting.add(token);
        for (const next of [...waiting]) next();
      }
      return;
    }
    resting.delete(token);
    const take = () => {
      if (!alive.has(token) && alive.size >= MAX_LIVE_PAGE_FRAMES) {
        const idle = resting.values().next().value;
        if (idle) alive.get(idle)?.();
        else if (!expanded) return;
        // An expanded page covers all inline ones. Let it claim a slot even when
        // the rest of the conversation is still inside the viewport.
        else alive.values().next().value?.();
      }
      alive.set(token, () => {
        alive.delete(token);
        if (!resting.delete(token)) waiting.add(take);
        redraw();
      });
      waiting.delete(take);
      redraw();
    };
    waiting.add(take);
    take();
    return () => {
      waiting.delete(take);
      if (retain || !alive.delete(token)) return;
      for (const next of [...waiting]) next();
      redraw();
    };
  }, [onScreen, token, expanded, retain]);
  useEffect(
    () => () => {
      resting.delete(token);
      if (alive.delete(token)) for (const next of [...waiting]) next();
    },
    [token],
  );
  return (onScreen || retain) && alive.has(token);
}

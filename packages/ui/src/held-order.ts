// Nothing in the rail's list changes place while the person points at it, walks it by key or has
// one of its menus open (#3011): what the record moved meanwhile moves once they are done. The
// marks and times on the rows go on changing, and a change of the person's own is drawn at once.

import {
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type PointerEvent,
} from "react";

/** The order drawn while held: every row where it was, one that came since after them. */
export function heldOrder(held: readonly string[], now: readonly string[]): readonly string[] {
  const known = new Set(held);
  const added = now.filter((key) => !known.has(key));
  return added.length ? [...held, ...added] : held;
}

type Held = {
  own: string;
  /** Every row there was when the hold began, drawn or not. */
  known: readonly string[];
  drawn: readonly string[];
  kept: readonly string[];
};
/** `next`, or `last` itself when it holds the same. */
const steady = (last: readonly string[], next: readonly string[]) =>
  last.length === next.length && last.every((key, at) => key === next[at]) ? last : next;

/**
 * What stays put while `holding`: `places`, where each row stood when last drawn, and `kept`, the
 * rows a list cut short drew. A row not drawn has no place to keep. `own` is what the person's own
 * changes of the order come to: when it changes, and when a new task or bot of theirs (`current`)
 * opens, the order is the record's again. `drew` is told, in each render, what is drawn.
 */
export function useHeldRows(
  keys: readonly string[],
  holding: boolean,
  own: string,
  current: string | null,
) {
  const [held, setHeld] = useState<Held>({ own, known: keys, drawn: [], kept: [] });
  // A new task's row can come a moment before it opens.
  const opensNew = current !== null && keys.includes(current) && !held.known.includes(current);
  const holds = holding && held.own === own && !opensNew;
  const places: ReadonlyMap<string, number> = useMemo(
    () => new Map(holds ? held.drawn.map((key, at) => [key, at]) : []),
    [holds, held.drawn],
  );
  const kept: ReadonlySet<string> = new Set(holds ? held.kept : []);
  /** `gone`: a row that gives up its place, its list having been closed. */
  const drew = (
    drawn: readonly string[],
    short: readonly string[] = [],
    gone: (key: string) => boolean = () => false,
  ) => {
    const stays = (key: string) => !gone(key);
    const next: Held = {
      own,
      known: holds ? held.known : steady(held.known, keys),
      drawn: steady(held.drawn, (holds ? heldOrder(held.drawn, drawn) : drawn).filter(stays)),
      kept: steady(held.kept, short.filter(stays)),
    };
    if (
      next.own !== held.own ||
      next.known !== held.known ||
      next.drawn !== held.drawn ||
      next.kept !== held.kept
    )
      setHeld(next);
  };
  return { places, kept, drew };
}

/** The longest what stands above the bots waits under a pointer at rest. */
export const ABOVE_WAITS_MS = 1000;

/**
 * What stands above the bots: a row that comes or goes there moves every bot, so while the person
 * points at the list it is as it was drawn, for a second at most, and for all of a drag (#7423).
 * `rows` names the rows there are `now`.
 */
export function useHeldAbove<T>(now: T, rows: string, pointing: boolean, dragging: boolean): T {
  const [drawn, setDrawn] = useState({ now, rows });
  const changed = drawn.rows !== rows;
  const held = changed && (pointing || dragging);
  if (changed && !held) setDrawn({ now, rows });
  const release = useEffectEvent(() => setDrawn({ now, rows }));
  useEffect(() => {
    if (!held || dragging) return;
    const timer = setTimeout(() => release(), ABOVE_WAITS_MS);
    return () => clearTimeout(timer);
  }, [held, dragging]);
  return held ? drawn.now : now;
}

/** `rows` in the places held for them, then those with none, in the order given. */
export const inPlace = <T>(
  rows: readonly T[],
  places: ReadonlyMap<string, number>,
  key: (row: T) => string,
): T[] => {
  const place = (row: T) => places.get(key(row)) ?? places.size;
  return [...rows].sort((a, b) => place(a) - place(b));
};

/**
 * Whether the person is at the list: a mouse over it, or a row reached by key. A mouse left lying
 * on it while they type elsewhere, or in another window, is not at it.
 */
export function useAtList(offline: string[], showing: boolean, dragging: boolean) {
  const [pointing, setPointing] = useState(false);
  const [focused, setFocused] = useState(false);
  const { held, rows, moved } = useOfflineRows(offline, pointing && showing, dragging);
  useEffect(() => {
    if (!pointing) return;
    const leave = () => setPointing(false);
    const typed = (event: KeyboardEvent) => {
      if (!(event.target instanceof Element && event.target.closest(".bot-list"))) leave();
    };
    window.addEventListener("blur", leave);
    document.addEventListener("keydown", typed, true);
    return () => {
      window.removeEventListener("blur", leave);
      document.removeEventListener("keydown", typed, true);
    };
  }, [pointing]);
  // A focused row removed from elsewhere (settled on another device) may leave without a blur.
  useEffect(() => {
    if (focused && !document.activeElement?.closest(".bot-list")) setFocused(false);
  });
  return {
    holdHomes: held,
    offlineRows: rows,
    pointing,
    atList: pointing || focused,
    handlers: {
      onPointerMove: (event: PointerEvent) => {
        if (event.pointerType !== "mouse") return;
        if (!pointing) setPointing(true);
        else moved.current?.();
      },
      onPointerLeave: () => setPointing(false),
      onKeyDownCapture: () => setPointing(false),
      onFocus: (event: FocusEvent) => setFocused(event.target.matches(":focus-visible")),
      onBlur: (event: FocusEvent) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      },
    },
  };
}

/** A Retry appearing or leaving moves every bot. Hold only the places, never a connection. */
function useOfflineRows(offline: string[], pointing: boolean, dragging: boolean) {
  const [drawn, setDrawn] = useState(offline);
  const changed = steady(drawn, offline) !== drawn;
  // A drag uses the places measured at lift, including when the pointer leaves the list.
  const held = (pointing || dragging) && changed;
  if (changed && !held) setDrawn(offline);

  // Start the wait again for a new target, never for another connection change.
  const moved = useRef<(() => void) | null>(null);
  const release = useEffectEvent(() => setDrawn(offline));
  useEffect(() => {
    if (!held || dragging) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => release(), 1500);
    };
    wait();
    moved.current = wait;
    return () => {
      moved.current = null;
      clearTimeout(timer);
    };
  }, [held, dragging]);
  return { held, rows: held ? drawn : offline, moved };
}

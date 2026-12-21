// A setting's explanation behind a small "i" beside its name (#798). `InfoTip` is the "i";
// `InfoCard` is the explanation, placed in the layout's flow right after the setting's row, so
// an open card pushes what follows down and covers nothing: not its own control, not another, not
// a warning that stays in view. The card shows on hover (of the "i", or of the open card), on
// keyboard focus and on tap; Escape (wherever focus is), a second press, a press elsewhere and
// focus leaving put it away; one card is open at a time. The text is always in the page, hidden while closed, so the control keeps
// `aria-describedby` to it and a screen reader reads it whether or not the "i" was opened.

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import { InfoIcon } from "./icons.tsx";

/** How long the card waits after the pointer leaves, so a pointer passing by doesn't flicker it. */
const LEAVE_MS = 150;

// The one card open now, by its id, shared by every "i" on the page.
let openId: string | null = null;
const listeners = new Set<() => void>();
const setOpenId = (next: string | null) => {
  if (openId === next) return;
  openId = next;
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
// Each "i"'s handlers, by its card's id: the pointer over an open card holds it the way the
// pointer over its "i" does, so the card can be read with the pointer on it (WCAG 1.4.13); focus
// in it holds it the way focus on the "i" does, so a copy button in it can be reached and pressed.
const hovers = new Map<
  string,
  Record<"enter" | "exit", (event: ReactPointerEvent) => void> &
    Record<"focus" | "blur", () => void>
>();
const useOpenId = () =>
  useSyncExternalStore(
    subscribe,
    () => openId,
    () => null,
  );

/** The "i" beside a setting's name. `id` is its card's (`InfoCard`). */
export function InfoTip({
  id,
  about,
  describes = true,
}: {
  /** The card's id: the control's `aria-describedby` names it too. */
  id: string;
  /** The setting's name, for the button: "About <name>". */
  about: string;
  /**
   * The button is described by its card even while it is closed. False for a card whose text is
   * only for someone who opens it: closed, the button is its label alone.
   */
  describes?: boolean;
}) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  // Put away by Escape, a second press or a press elsewhere: stays away until focus leaves the
  // "i" or the pointer comes back to it.
  const [dismissed, setDismissed] = useState(false);
  const root = useRef<HTMLButtonElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pressing = useRef(false);
  const afterPress = useRef<(() => void) | null>(null);
  // Focus left the "i" while its card was put away, and this script hasn't ended yet. Focus that
  // comes back before it ends was passed through and back by script (a copy's fallback selects
  // in a helper, then returns focus), not brought back by the person: the card stays away.
  const passing = useRef(false);
  const wanted = !dismissed && (pinned || hovered || focused);
  const current = useOpenId();
  const open = current === id;

  const putAway = () => {
    if (leave.current) clearTimeout(leave.current);
    setHovered(false);
    setPinned(false);
    setDismissed(true);
  };

  // Each "i" takes the one place when it is hovered, focused or pressed (below), so the last one
  // asked for is the one shown; it gives the place up once its card isn't wanted any more.
  useEffect(() => {
    if (!wanted && openId === id) setOpenId(null);
  }, [wanted, id]);
  // While its card is open: Escape, wherever focus is, puts away only the card (not the dialog
  // or form around it); a press anywhere but the "i" and its card puts it away too, once the press
  // has ended: a card in the flow that closed as the press began would move the control under it
  // away from the press, and the press would land on nothing. A card may hold a copy button.
  useEffect(() => {
    if (!open) return;
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      // Focus in the card would be left on a hidden control.
      if (document.getElementById(id)?.contains(document.activeElement)) root.current?.focus();
      putAway();
    };
    const away = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !document.getElementById(id)?.contains(target))
        putAway();
    };
    const down = () => {
      pressing.current = true;
    };
    const up = () => {
      // Focus can move in the click that follows pointerup. Only a blur that
      // happened while the pointer was down has to wait for that click.
      pressing.current = false;
      if (afterPress.current) setTimeout(afterPress.current);
      afterPress.current = null;
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("click", away);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointerup", up, true);
    document.addEventListener("pointercancel", up, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("click", away);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointerup", up, true);
      document.removeEventListener("pointercancel", up, true);
      pressing.current = false;
      afterPress.current = null;
    };
  }, [open, id]);
  useEffect(
    () => () => {
      if (leave.current) clearTimeout(leave.current);
      if (openId === id) setOpenId(null);
    },
    [id],
  );

  const enter = (event: ReactPointerEvent) => {
    if (event.pointerType !== "mouse") return;
    if (leave.current) clearTimeout(leave.current);
    setHovered(true);
    setDismissed(false);
    setOpenId(id);
  };
  // A card opened by a press or by focus is brought into view in whatever scrolls around it: a
  // card in a scrolling dialog body may open below its fold, under the dialog's buttons. Not on
  // hover, which would move the "i" from under the pointer.
  const reveal = () =>
    requestAnimationFrame(() =>
      document.getElementById(id)?.scrollIntoView({ block: "nearest", inline: "nearest" }),
    );
  const exit = (event: ReactPointerEvent) => {
    if (event.pointerType !== "mouse") return;
    if (leave.current) clearTimeout(leave.current);
    leave.current = setTimeout(() => setHovered(false), LEAVE_MS);
  };
  const blur = () => {
    const end = () => {
      setFocused(false);
      setPinned(false);
      setDismissed(false);
    };
    // A press elsewhere takes focus as it begins: the card waits for it to end, as above.
    if (pressing.current) afterPress.current = end;
    else end();
  };
  useEffect(() => {
    hovers.set(id, { enter, exit, focus: () => setFocused(true), blur });
    return () => {
      hovers.delete(id);
    };
  });

  return (
    <button
      ref={root}
      type="button"
      className="info-tip-button"
      aria-label={`About ${about}`}
      aria-expanded={open}
      aria-controls={id}
      aria-describedby={describes ? id : undefined}
      data-testid={`${id}-i`}
      onPointerEnter={enter}
      onPointerLeave={exit}
      onFocus={() => {
        setFocused(true);
        if (passing.current) {
          passing.current = false;
          setDismissed(true);
          return;
        }
        setOpenId(id);
        reveal();
      }}
      onBlur={(event) => {
        if (document.getElementById(id)?.contains(event.relatedTarget)) return;
        if (dismissed) {
          passing.current = true;
          queueMicrotask(() => {
            passing.current = false;
          });
        }
        blur();
      }}
      onClick={() => {
        if (open && pinned) {
          setPinned(false);
          setDismissed(true);
        } else {
          setPinned(true);
          setDismissed(false);
          setOpenId(id);
          reveal();
        }
      }}
    >
      <InfoIcon />
    </button>
  );
}

/**
 * A setting's explanation, right after its row: shown while its "i" (`InfoTip`) is open. `block`
 * holds more than a sentence (a facts list), so it is a `div` rather than a paragraph.
 */
export function InfoCard({
  id,
  children,
  block = false,
}: {
  id: string;
  children: ReactNode;
  block?: boolean;
}) {
  const open = useOpenId() === id;
  const Tag = block ? "div" : "p";
  return (
    <Tag
      className="info-tip-card"
      id={id}
      role="note"
      hidden={!open}
      onPointerEnter={(event) => hovers.get(id)?.enter(event)}
      onPointerLeave={(event) => hovers.get(id)?.exit(event)}
      onFocus={() => hovers.get(id)?.focus()}
      onBlur={(event) => {
        const card = event.currentTarget;
        // Checked once focus settles: a copy in the card passes focus through a helper and back.
        setTimeout(() => {
          const now = document.activeElement;
          if (!card.contains(now) && now?.getAttribute("aria-controls") !== id)
            hovers.get(id)?.blur();
        });
      }}
    >
      {children}
    </Tag>
  );
}

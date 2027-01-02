import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { isTyped, typedOn, typedRow, type Typed } from "./type-ahead.ts";

export type MenuEntry =
  | {
      kind: "item";
      label: string;
      onSelect: () => void;
      /** Shown, reachable, and announced as unavailable; choosing it does nothing. */
      disabled?: boolean;
      /** What it acts on, where its name doesn't say: a question, a run, a chat (`entriesInPlace`). */
      about?: string | null;
      /** What it did is over since the menu opened: drawn as unavailable, but `onSelect` still runs. */
      over?: boolean;
      tone?: "danger";
      icon?: ReactNode;
      hint?: string;
      /** A second line saying what the item does beyond its name; also its accessible description. */
      note?: string;
    }
  | {
      kind: "radio";
      icon?: ReactNode;
      label: string;
      checked: boolean;
      onSelect: () => void;
      /** As an item's: shown, reachable, and announced as unavailable. */
      disabled?: boolean;
      /** Both as an item's. */
      about?: string | null;
      over?: boolean;
      /** The language its label is in, where it isn't the app's: it is read out and drawn in it. */
      lang?: string;
      note?: string;
      hint?: string;
    }
  | { kind: "head"; title: string; lines: string[] }
  | { kind: "label"; text: string }
  | {
      kind: "line";
      text: string;
      /** A small item on the line that shows or hides more text under it (`panel`). */
      more?: { label: string; open: boolean; panel: string; onToggle: () => void };
    }
  /** Text under a `line`, as wide as the menu; its item is described by it while it shows. */
  | { kind: "panel"; id: string; lines: string[] }
  | { kind: "rule" };

type MenuRow = Extract<MenuEntry, { kind: "item" | "radio" }>;
const isRow = (entry: MenuEntry): entry is MenuRow =>
  entry.kind === "item" || entry.kind === "radio";

/**
 * An open menu's rows in the places they had as it opened (#7273, #7287): what they are about can
 * change under the hand of a person about to press. A row that is still among `now`'s, by its name and
 * by what it acts on (`about`), does what that one does now. Any other is over: choosing it only
 * closes the menu (`close`). None is added.
 */
export function entriesInPlace(
  opened: readonly MenuEntry[],
  now: readonly MenuEntry[],
  close: () => void,
): MenuEntry[] {
  const rows = now.filter(isRow);
  return opened.map((entry) => {
    if (!isRow(entry)) return entry;
    const still = rows.find(
      (row) => row.kind === entry.kind && row.label === entry.label && row.about === entry.about,
    );
    if (still === undefined || (still.disabled && !entry.disabled))
      return { ...entry, over: true, onSelect: close };
    // Its note and hint stay as they were too: a line less would move every row below it.
    return {
      ...entry,
      onSelect: still.onSelect,
      ...(still.kind === "radio" && { checked: still.checked }),
    };
  });
}

/** `entries`, each about `what` too: for a menu whose own bot, chat or routine can change under it. */
export const allAbout = (what: string, entries: readonly MenuEntry[]): MenuEntry[] =>
  entries.map((entry) =>
    isRow(entry) ? { ...entry, about: `${what} ${entry.about ?? ""}` } : entry,
  );

/**
 * Return held down goes on pressing whatever has focus. Until it is let go, only its first press
 * counts: a row that closes the menu never has it open again, nor what it opens pressed.
 */
function holdReturn() {
  const onKey = (event: globalThis.KeyboardEvent) => {
    if (event.type === "keydown" && event.key === "Enter" && event.repeat) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("keyup", onKey, true);
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("keyup", onKey, true);
}

const closers = new Map<Element, () => void>();

/**
 * How to close the menu the person can see, for Escape pressed outside it (in the message field),
 * leaving focus where it is. One left mounted in a hidden rail or under a cover is out of sight.
 * A menu not drawn by `Menu` closes only by its own keys, so it is kept open and still counts.
 */
export function menuInSight(): (() => void) | undefined {
  for (const menu of document.querySelectorAll('[role="menu"]')) {
    if (menu.getClientRects().length > 0 && !menu.closest("[inert]")) {
      return closers.get(menu) ?? (() => {});
    }
  }
  return undefined;
}

/**
 * A menu: role `menu` with `menuitem`s and `menuitemradio`s. It opens with focus
 * on the checked item, or else the first. Up and Down move and wrap, Home and
 * End go to the ends, letters go to the row they start, and Enter or Space
 * chooses. Escape closes it and asks for focus to return to the trigger, unless
 * `onEscape` takes it first (a panel that closes); Tab and a click outside close it.
 */
export function Menu({
  label,
  entries: given,
  inPlace,
  onClose,
  className,
  style,
  trigger,
  focusAt,
  onEscape,
  fitWindow = false,
  overPage = false,
  typed,
}: {
  label: string;
  entries: MenuEntry[];
  /**
   * The rows keep their places while it is open (`entriesInPlace`). What one that is over does:
   * `close` asks for focus to return to the trigger, as Escape does.
   */
  inPlace?: "close" | (() => void);
  /** `refocus` is true when focus should return to the control that opened the menu. */
  onClose: (refocus: boolean) => void;
  className?: string;
  style?: CSSProperties;
  /** Clicks on the trigger are the trigger's own; they do not count as outside. */
  trigger?: HTMLElement | null;
  /**
   * When set, focus moves to the item at this index: after items are added in place. Only as it
   * is set, not as it changes after: rows that change above that item later never move focus.
   */
  focusAt?: number;
  /** Escape goes here first; true when it was taken, and the menu stays open. */
  onEscape?: () => boolean;
  /**
   * A fixed menu whose foot would pass the window's moves up until it fits, as it is drawn: every
   * row stays in reach however many it has (one taller than the window scrolls, by its style).
   */
  fitWindow?: boolean;
  /** Drawn over everything on the page: nothing it opens in cuts it off or moves its place. */
  overPage?: boolean;
  /** The letter that opened it: it opens on the row that letter goes to. */
  typed?: Typed | null;
}) {
  const [opened] = useState(given);
  const entries =
    inPlace === undefined
      ? given
      : entriesInPlace(opened, given, inPlace === "close" ? () => onClose(true) : inPlace);
  const ref = useRef<HTMLUListElement>(null);
  const word = useRef<Typed | null>(typed ?? null);
  const rows = () => [...(ref.current?.querySelectorAll<HTMLElement>(".menu-item") ?? [])];
  const typedTo = (items: HTMLElement[], from: number, text: string): HTMLElement | undefined =>
    items[
      typedRow(
        items.map((each) => each.getAttribute("aria-label") ?? each.textContent ?? ""),
        from,
        text,
      )
    ];

  useLayoutEffect(() => {
    if (overPage) ref.current?.showPopover?.();
  }, [overPage]);

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const margin = 8;
    // A menu anchored to one side of its button can run past the window's other edge at phone
    // width (#6243). Shift it back in; a menu in a hidden rail has no width and stays put.
    menu.style.translate = "";
    const { left, right, width } = menu.getBoundingClientRect();
    const shift = width && Math.max(margin - left, Math.min(0, window.innerWidth - margin - right));
    if (shift) menu.style.translate = `${shift}px`;
    // Windows and Linux keep their title row even in full screen. Use the whole list's height,
    // including what scrolls, so both bounds follow a change of zoom while the menu is open.
    if (menu.matches(':root[data-host="desktop"][data-own-title-row] .rail-menu')) {
      const room = Math.max(menu.scrollHeight, menu.getBoundingClientRect().height) + margin;
      if (typeof style?.top === "number") {
        menu.style.top = `clamp(var(--titlebar-height) + ${margin}px, ${style.top}px, 100vh - ${room}px)`;
      } else if (typeof style?.bottom === "number") {
        // Sort opens upwards in the rail of pictures.
        menu.style.bottom = `clamp(${margin}px, ${style.bottom}px, 100vh - var(--titlebar-height) - ${room}px)`;
      }
      return;
    }
    if (!fitWindow) return;
    const { top, height } = menu.getBoundingClientRect();
    const fits = Math.max(margin, window.innerHeight - margin - height);
    if (top > fits) menu.style.top = `${fits}px`;
  }, [fitWindow, entries, style?.top, style?.bottom, style?.left, style?.right]);

  // Whether the menu had focus: true when focus lands in it, false when focus lands on anything
  // else. A focused row that is removed moves focus to the page with no focus event, so this still
  // says the menu had it; Tab from there to another control lands focus outside and clears it.
  const hasFocus = useRef(false);
  useLayoutEffect(() => {
    const menu = ref.current;
    const onFocusIn = (event: FocusEvent) => {
      hasFocus.current = menu?.contains(event.target as Node) ?? false;
    };
    document.addEventListener("focusin", onFocusIn, true);
    return () => document.removeEventListener("focusin", onFocusIn, true);
  }, []);
  // The menu may move focus only if it had it and focus is still in it or lost to the page: a
  // menu never takes focus from another control, whatever happened to its rows first.
  const mayMoveFocus = () => {
    const active = document.activeElement;
    return (
      hasFocus.current &&
      (!active || active === document.body || (ref.current?.contains(active) ?? false))
    );
  };

  // Both focus moves run as the entries change, in the same task, so a key pressed straight after
  // (Escape) finds focus in the menu.
  const focusedAt = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    const was = focusedAt.current;
    focusedAt.current = focusAt;
    if (focusAt === undefined || was !== undefined || !mayMoveFocus()) return;
    ref.current?.querySelectorAll<HTMLElement>(".menu-item")[focusAt]?.focus();
  }, [focusAt]);

  // A focused row that went away (its entries changed in place) leaves focus in the menu.
  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu || !mayMoveFocus() || menu.contains(document.activeElement)) return;
    (
      menu.querySelector<HTMLElement>('[aria-checked="true"]') ??
      menu.querySelector<HTMLElement>(".menu-item")
    )?.focus();
  }, [entries]);

  // Once, on opening: a parent's re-render can pass a new `onClose` or `trigger`, and never moves
  // focus inside an open menu.
  useEffect(() => {
    const menu = ref.current;
    (
      menu?.querySelector<HTMLElement>('[aria-checked="true"]') ??
      menu?.querySelector<HTMLElement>(".menu-item")
    )?.focus();
    if (!typed) return;
    const items = rows();
    const checked = items.findIndex((each) => each.getAttribute("aria-checked") === "true");
    typedTo(items, checked, typed.text)?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Only as it opens.
  }, []);

  useEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    closers.set(menu, () => onClose(false));
    return () => void closers.delete(menu);
  }, [onClose]);

  useEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      if (menu.contains(target) || trigger?.contains(target)) return;
      onClose(false);
    };
    document.addEventListener("pointerdown", onPointer, true);
    return () => document.removeEventListener("pointerdown", onPointer, true);
  }, [onClose, trigger]);

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (event.key === "Enter") {
      // One still held from the press that opened the menu chooses nothing.
      if (event.repeat) event.preventDefault();
      else holdReturn();
      return;
    }
    const items = rows();
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next: number | null = null;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (!onEscape?.()) onClose(true);
      return;
    } else if (event.key === "Tab") {
      onClose(false);
      return;
    } else if (isTyped(event)) {
      const now = typedOn(word.current, event.key, event.timeStamp);
      if (now === null) return;
      const row = typedTo(items, index, now.text);
      // A space chooses the row, as a button's own key, unless a row's name goes on with it.
      if (event.key === " " && !row) return;
      event.preventDefault();
      word.current = now;
      row?.focus();
    }
    if (next !== null) {
      event.preventDefault();
      word.current = null;
      items[next]?.focus();
    }
  };

  // Beside rows with a tick, a shortcut leaves the tick's column free: they all end on one line.
  const ticks = entries.some((entry) => entry.kind === "radio");
  return (
    <ul
      ref={ref}
      className={className ? `menu ${className}` : "menu"}
      role="menu"
      aria-label={label}
      style={style}
      popover={overPage ? "manual" : undefined}
      onKeyDown={onKeyDown}
    >
      {entries.map((entry, index) => {
        switch (entry.kind) {
          case "head":
            return (
              <li key={index} className="menu-head" role="presentation">
                <strong>{entry.title}</strong>
                {entry.lines.map((line) => (
                  <span key={line}>{line}</span>
                ))}
              </li>
            );
          case "label":
            return (
              <li key={index} className="menu-label" role="presentation">
                {entry.text}
              </li>
            );
          case "line":
            return (
              <li key={index} className="menu-line" role="none">
                <span>{entry.text}</span>
                {entry.more && (
                  <button
                    type="button"
                    className="menu-item menu-more"
                    role="menuitem"
                    aria-expanded={entry.more.open}
                    aria-controls={entry.more.panel}
                    aria-describedby={entry.more.open ? entry.more.panel : undefined}
                    tabIndex={-1}
                    onClick={entry.more.onToggle}
                  >
                    {entry.more.label}
                  </button>
                )}
              </li>
            );
          case "panel":
            return <MenuPanel key={index} id={entry.id} lines={entry.lines} />;
          case "rule":
            return <li key={index} className="menu-rule" role="separator" />;
          case "radio":
            return (
              <li key={index} role="none">
                <button
                  type="button"
                  className="menu-item"
                  role="menuitemradio"
                  aria-checked={entry.checked}
                  lang={entry.lang}
                  aria-disabled={entry.disabled || entry.over || undefined}
                  aria-label={entry.label}
                  aria-description={entry.note}
                  tabIndex={-1}
                  onClick={entry.disabled ? undefined : entry.onSelect}
                >
                  {entry.icon}
                  <span className="menu-item-text">
                    {entry.label}
                    {entry.note && <span className="menu-note">{entry.note}</span>}
                  </span>
                  {entry.hint && (
                    <kbd className="menu-hint" aria-hidden="true">
                      {entry.hint}
                    </kbd>
                  )}
                  <span className="glyph" data-state="check" aria-hidden="true" />
                </button>
              </li>
            );
          case "item":
            return (
              <li key={index} role="none">
                <button
                  type="button"
                  className="menu-item"
                  role="menuitem"
                  data-tone={entry.tone}
                  aria-disabled={entry.disabled || entry.over || undefined}
                  aria-label={entry.note ? entry.label : undefined}
                  aria-description={entry.note}
                  tabIndex={-1}
                  onClick={entry.disabled ? undefined : entry.onSelect}
                >
                  {entry.icon}
                  {entry.note ? (
                    <span className="menu-item-text">
                      {entry.label}
                      <span className="menu-note">{entry.note}</span>
                    </span>
                  ) : (
                    entry.label
                  )}
                  {entry.hint && (
                    <kbd className="menu-hint" aria-hidden="true">
                      {entry.hint}
                    </kbd>
                  )}
                  {entry.hint && ticks && <span className="glyph" aria-hidden="true" />}
                </button>
              </li>
            );
        }
      })}
    </ul>
  );
}

/** Text under a menu's line: as it shows, it comes into view in a menu that scrolls. */
function MenuPanel({ id, lines }: { id: string; lines: string[] }) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    ref.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  return (
    <li ref={ref} id={id} className="menu-panel" role="none">
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
    </li>
  );
}

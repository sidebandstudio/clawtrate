// The theme panel (#3384): Add theme, Edit theme and Customize a copy, in a panel that floats over
// whatever is on screen, so every change is judged on the app itself. It holds a name, the Light /
// Dark pair and six colors for each, painted over the app as they change. On a desktop window it is
// dragged by its header, resized from its corner and minimized to a pill; at phone width it is a
// sheet at the bottom. Mounted once at the top of the app, it survives moving between screens.
//
// Escape inside it does nothing: an open color picker or "i" card closes itself first, and an
// edit is never thrown away by a key. Cancel and × put the saved theme back and leave a notice in
// the rail with Undo, which opens the panel again on the same draft. Save is today's.

import { useCallback, useEffect, useId, useRef, useState, type PointerEvent } from "react";
import { haptic } from "../haptics.ts";
import { CheckIcon, CloseIcon, MinusIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { ONE_PANE_BELOW } from "../layout.ts";
import { RailNoticeLine } from "../RailActions.tsx";
import { RAIL_NOTICE_MS } from "../task-menu.ts";
import { paletteFrom, type Mode, type Palette } from "./colour.ts";
import { previewStyle } from "./preview.ts";
import { appearanceStore, coloursOf, NAME_LINE, SESSION_LINE, type ThemeColours } from "./store.ts";
import { cleanName, colourOf, NAME_LIMIT } from "./theme-file.ts";
import { clampPlace, keepPlace, keptPlace, type Place, type Room } from "./theme-panel-place.ts";
import { themePanel, useThemePanel, type PanelDraft, type PanelView } from "./theme-panel.ts";
import type { Theme } from "./themes.ts";
import { loadWallpaper, RENDER_ERROR } from "./wallpaper.ts";
import "./appearance.css";
import "./theme-panel.css";

const FIELDS: ReadonlyArray<[keyof ThemeColours, string]> = [
  ["background", "Background"],
  ["sidebar", "Sidebar"],
  ["accent", "Accent"],
  ["messages", "Your messages"],
  ["text", "Text"],
  ["secondary", "Secondary"],
];

const SIDE_NAMES: Record<Mode, string> = { light: "Light", dark: "Dark" };

/** Today's longer line about contrast, behind the footer's "i". */
export const READABLE_LINE = "Clawtrate adjusts contrast to keep text readable.";

/** One appearance's palette after a field changes: the six as set, everything else worked out. */
export function withColour(
  mode: Mode,
  palette: Palette,
  key: keyof ThemeColours,
  value: string,
): Palette {
  const six = coloursOf(palette);
  // Your messages follow the accent while they are the same color.
  if (key === "accent" && six.accent === six.messages) six.messages = value;
  six[key] = value;
  return paletteFrom(mode, {
    canvas: six.background,
    sidebar: six.sidebar,
    accent: six.accent,
    message: six.messages,
    text: six.text,
    second: six.secondary,
  });
}

/** The panel's title for what it edits. */
export const panelTitle = (view: PanelView) =>
  view.kind === "add" ? "Add theme" : view.theme.saved ? "Edit theme" : "Customize a copy";

/** The draft an edit starts from: a copy's name, the appearance showing, the theme's colors. */
export function startingDraft(view: PanelView): PanelDraft {
  const store = appearanceStore();
  const from = view.kind === "edit" ? view.theme : store.shownTheme();
  const name =
    view.kind === "add"
      ? ""
      : view.theme.saved
        ? view.theme.name
        : store.uniqueName(
            `${[...view.theme.name]
              .slice(0, NAME_LIMIT - 5)
              .join("")
              .trim()} copy`,
          );
  return {
    name,
    side: store.shownMode(),
    palettes: { light: from.light, dark: from.dark },
    changed: false,
  };
}

/** The window's room, followed as it is resized. */
function useRoom(): Room {
  const read = () => ({ width: window.innerWidth, height: window.innerHeight });
  const [room, setRoom] = useState(read);
  useEffect(() => {
    const resize = () => setRoom(read());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return room;
}

export function ThemePanel({ onSaved }: { onSaved?: (text: string) => boolean }) {
  const { open } = useThemePanel();
  if (!open) return null;
  return <Editor key={open.serial} view={open.view} draft={open.draft} onSaved={onSaved} />;
}

function Editor({
  view,
  draft: start,
  onSaved,
}: {
  view: PanelView;
  draft: PanelDraft | undefined;
  /** Says "Saved …" where Appearance is open; false when it isn't, so the rail says it. */
  onSaved: ((text: string) => boolean) | undefined;
}) {
  const store = appearanceStore();
  const id = useId();
  const { minimized, line, forward } = useThemePanel();
  const editing = view.kind === "edit" ? view.theme : null;
  const title = panelTitle(view);
  const [first] = useState(() => start ?? startingDraft(view));
  const [name, setName] = useState(first.name);
  const [side, setSide] = useState<Mode>(first.side);
  const [palettes, setPalettes] = useState(first.palettes);
  const [changed, setChanged] = useState(first.changed);
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const firstColor = useRef<HTMLInputElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const shownName = name.trim() || "New theme";

  // The theme as it stands, painted over the app while it is being made; put back as it closes.
  const draft = (): Theme => ({
    id: editing?.saved ? editing.id : "",
    name: shownName,
    ...palettes,
  });
  useEffect(() => {
    if (editing || changed) store.previewTheme(draft(), side);
    else store.previewTheme(null);
    // The draft is made from these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palettes, side, changed]);
  useEffect(() => () => store.previewTheme(null), [store]);
  useEffect(() => themePanel.report(changed, shownName), [changed, shownName]);

  // Opened, or brought forward: the panel takes the keyboard, at its first field. Minimized, the
  // pill does.
  useEffect(() => {
    if (minimized) pill.current?.focus();
    else (view.kind === "add" ? nameField : firstColor).current?.focus({ preventScroll: true });
  }, [minimized, forward, view.kind]);

  const setColour = (key: keyof ThemeColours, value: string) => {
    // A color field gives `#rrggbb`; it is still read as one before it reaches the theme.
    const colour = colourOf(value);
    if (!colour) return;
    setChanged(true);
    setError("");
    setPalettes((was) => ({ ...was, [side]: withColour(side, was[side], key, colour) }));
  };

  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => pending.current?.abort(), []);
  const save = async (job: AbortController) => {
    const clean = cleanName(name);
    if (!clean || clean !== name.trim()) {
      setError(NAME_LINE);
      nameField.current?.focus();
      return;
    }
    const next = draft();
    if (editing?.wallpaper) {
      const revision = store.themeRevision();
      const { wallpaperContrast } = await loadWallpaper(editing.wallpaper, {
        ...editing,
        ...palettes,
      });
      next.wallpaper = editing.wallpaper;
      if (editing.wallpaperMotion) next.wallpaperMotion = editing.wallpaperMotion;
      next.wallpaperContrast = wallpaperContrast;
      if (job.signal.aborted) return;
      if (revision !== store.themeRevision())
        return setError("The selection changed. I kept your latest theme.");
    }
    const kept = store.saveTheme({ ...next, name: clean }, side);
    if ("refused" in kept) return setError(kept.refused);
    themePanel.close();
    const text = kept.kept ? `Saved ${kept.theme.name}` : SESSION_LINE;
    if (!onSaved?.(text)) themePanel.tell(text);
    haptic("confirm");
  };
  const run = async (action: (job: AbortController) => Promise<void>) => {
    if (pending.current) return;
    const job = new AbortController();
    pending.current = job;
    setBusy(true);
    try {
      await action(job);
    } catch (failure) {
      if (!job.signal.aborted) setError(failure instanceof Error ? failure.message : RENDER_ERROR);
    } finally {
      pending.current = null;
      if (!job.signal.aborted) setBusy(false);
    }
  };
  // Cancel and × alike: the saved theme is back, and a changed edit can come back with Undo.
  const cancel = () => {
    if (changed) themePanel.discard(view, { name, side, palettes, changed });
    else themePanel.close();
  };

  // Where it sits on a desktop window, and how a drag or a resize moves it.
  const room = useRoom();
  const sheet = room.width < ONE_PANE_BELOW;
  const [place, setPlace] = useState<Place>(() => keptPlace(room));
  const shown = clampPlace(place, room);
  const held = useRef<{ kind: "move" | "size"; x: number; y: number; from: Place } | null>(null);
  const [moving, setMoving] = useState<"move" | "size" | null>(null);
  const grab = (kind: "move" | "size") => (event: PointerEvent<HTMLElement>) => {
    if (sheet || event.button !== 0) return;
    // The header's own buttons are pressed, not dragged.
    if (kind === "move" && (event.target as HTMLElement).closest("button, input")) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    held.current = { kind, x: event.clientX, y: event.clientY, from: shown };
    setMoving(kind);
  };
  const follow = (event: PointerEvent<HTMLElement>) => {
    const at = held.current;
    if (!at) return;
    const dx = event.clientX - at.x;
    const dy = event.clientY - at.y;
    setPlace(
      clampPlace(
        at.kind === "move"
          ? { ...at.from, left: at.from.left + dx, top: at.from.top + dy }
          : { ...at.from, width: at.from.width + dx, height: at.from.height + dy },
        room,
      ),
    );
  };
  const letGo = useCallback(() => {
    if (!held.current) return;
    held.current = null;
    setMoving(null);
    setPlace((now) => {
      keepPlace(now);
      return now;
    });
  }, []);

  return (
    <>
      <section
        ref={panel}
        className="theme-panel"
        role="dialog"
        aria-modal="false"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-who`}
        data-testid="theme-panel"
        data-sheet={sheet ? "" : undefined}
        data-minimized={minimized ? "" : undefined}
        data-moving={moving ?? undefined}
        inert={minimized}
        style={
          sheet
            ? undefined
            : { left: shown.left, top: shown.top, width: shown.width, height: shown.height }
        }
        onKeyDown={(event) => {
          // An Escape meant for the app never throws an edit away, and never leaves the panel.
          if (event.key === "Escape") event.preventDefault();
        }}
      >
        <form
          className="tp-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void run(save);
          }}
        >
          <header
            className="tp-head"
            onPointerDown={grab("move")}
            onPointerMove={follow}
            onPointerUp={letGo}
            onPointerCancel={letGo}
          >
            {sheet && <span className="tp-handle" aria-hidden="true" />}
            <div className="tp-title">
              <h2 id={`${id}-title`}>{title}</h2>
              <p id={`${id}-who`}>
                {shownName} · {SIDE_NAMES[side]}
              </p>
            </div>
            {/* The header's tools. Inspect, when it comes, goes first among them. */}
            <div className="tp-tools">
              <button
                type="button"
                className="icon-button"
                data-variant="quiet"
                aria-label="Minimize"
                title="Minimize"
                onClick={() => themePanel.minimize(true)}
              >
                <MinusIcon />
              </button>
              <button
                type="button"
                className="icon-button"
                data-variant="quiet"
                aria-label="Close"
                title="Close"
                onClick={cancel}
              >
                <CloseIcon />
              </button>
            </div>
          </header>
          <div className="tp-body ap-custom">
            <label className="ap-name">
              Theme name
              <input
                ref={nameField}
                className="input"
                maxLength={NAME_LIMIT}
                autoComplete="off"
                placeholder="My theme"
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setChanged(true);
                  setError("");
                }}
              />
            </label>
            <div className="ap-sides" role="group" aria-label="Appearance to edit">
              {(["light", "dark"] as const).map((each) => (
                <button
                  key={each}
                  type="button"
                  aria-pressed={each === side}
                  onClick={() => setSide(each)}
                >
                  <span className="ap-pearl" data-side={each} aria-hidden="true">
                    <span style={previewStyle(palettes[each], each)} />
                  </span>
                  <span>{SIDE_NAMES[each]}</span>
                  {each === side && <CheckIcon />}
                </button>
              ))}
            </div>
            <div className="ap-fields">
              {FIELDS.map(([key, label], at) => {
                const value = coloursOf(palettes[side])[key];
                return (
                  <label key={key}>
                    {label}
                    <span>
                      <input
                        ref={at === 0 ? firstColor : undefined}
                        type="color"
                        aria-label={`${label} color`}
                        value={value}
                        onChange={(event) => setColour(key, event.target.value)}
                      />
                      <code>{value}</code>
                    </span>
                  </label>
                );
              })}
            </div>
            {line && (
              <p className="ap-error" role="status">
                {line}
              </p>
            )}
            {error && (
              <p className="ap-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <footer className="tp-foot">
            <div className="tp-foot-row">
              <p className="tp-readable">
                <span>Text stays readable.</span>
                <InfoTip id={`${id}-readable`} about="Text stays readable" />
              </p>
              <button
                type="button"
                className="button"
                data-variant="quiet"
                data-size="sm"
                onClick={cancel}
              >
                Cancel
              </button>
              <button
                disabled={busy}
                type="submit"
                className="button"
                data-variant="primary"
                data-size="sm"
              >
                Save theme
              </button>
            </div>
            <InfoCard id={`${id}-readable`}>{READABLE_LINE}</InfoCard>
          </footer>
        </form>
        {!sheet && (
          <span
            className="tp-grip"
            aria-hidden="true"
            onPointerDown={grab("size")}
            onPointerMove={follow}
            onPointerUp={letGo}
            onPointerCancel={letGo}
          />
        )}
      </section>
      {minimized && (
        <button
          ref={pill}
          type="button"
          className="tp-pill"
          data-sheet={sheet ? "" : undefined}
          data-testid="theme-panel-pill"
          aria-label={`Show ${title}: ${shownName}`}
          onClick={() => themePanel.minimize(false)}
        >
          <span className="ap-pearl" data-side={side} aria-hidden="true">
            <span style={previewStyle(palettes[side], side)} />
          </span>
          <span>
            {title} · {shownName}
          </span>
        </button>
      )}
    </>
  );
}

/** The panel's notice in the rail: an edit discarded, with Undo; or a save said there. */
export function ThemePanelNotice() {
  const { notice } = useThemePanel();
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!notice || held) return;
    const timer = setTimeout(
      () => themePanel.dismiss(notice.at),
      notice.undo ? RAIL_NOTICE_MS.action : RAIL_NOTICE_MS.alone,
    );
    return () => clearTimeout(timer);
  }, [notice, held]);
  if (!notice) return null;
  return (
    <RailNoticeLine
      notice={{
        text: notice.text,
        tone: "info",
        ...(notice.undo ? { action: { label: "Undo", onSelect: notice.undo } } : {}),
      }}
      dismiss={() => themePanel.dismiss(notice.at)}
      onHold={setHeld}
    />
  );
}

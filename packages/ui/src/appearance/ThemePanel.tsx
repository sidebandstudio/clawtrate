// The theme panel (#3384): Add theme, Edit theme and Customize a copy, in a panel that floats over
// whatever is on screen, so every change is judged on the app itself. It holds a name, the Light /
// Dark pair and their colors, painted over the app as they change. On a desktop window it is
// dragged by its header, resized from its corner and minimized to a pill; at phone width it is a
// sheet at the bottom. Mounted once at the top of the app, it survives moving between screens.
//
// Escape inside it does nothing: an open color picker or "i" card closes itself first, and an
// edit is never thrown away by a key. Cancel and × put the saved theme back and leave a notice in
// the rail with Undo, which opens the panel again on the same draft. Save is today's.

import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { haptic } from "../haptics.ts";
import { CheckIcon, CloseIcon, MinusIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { mouseWasLast } from "../kept-focus.ts";
import { ONE_PANE_BELOW } from "../layout.ts";
import { useWindowInFront } from "../window-front.ts";
import { RailNoticeLine } from "../RailActions.tsx";
import { RAIL_NOTICE_MS } from "../task-menu.ts";
import type { Mode } from "./colour.ts";
import { sameColors } from "./editor-colors.ts";
import { Inspect, OFF, type Inspection, type InspectKeys } from "./inspect/Inspect.tsx";
import type { PaintToken } from "./paint-tokens.ts";
import { ThemeColors } from "./ThemeColors.tsx";
import { previewStyle } from "./preview.ts";
import { appearanceStore, copyStem, NAME_LINE, SESSION_LINE, useAppearance } from "./store.ts";
import { cleanName, NAME_LIMIT, THEME_FILE_LINES } from "./theme-file.ts";
import { ReplyCodeBlock } from "../work/CodeBlock.tsx";
import {
  clampPlace,
  keepPlace,
  keptPlace,
  mostHeight,
  type Place,
  type Room,
} from "./theme-panel-place.ts";
import { themePanel, useThemePanel, type PanelDraft, type PanelView } from "./theme-panel.ts";
import type { Theme } from "./themes.ts";
import { loadWallpaper, RENDER_ERROR } from "./wallpaper.ts";
import "./appearance.css";
import "./theme-panel.css";

const SIDE_NAMES: Record<Mode, string> = { light: "Light", dark: "Dark" };

/** Today's longer line about contrast, behind the footer's "i". */
export const READABLE_LINE = "Clawtrate adjusts contrast to keep text readable.";

/** The panel's title for what it edits. */
export const panelTitle = (view: PanelView) =>
  view.kind === "add"
    ? "Add theme"
    : view.kind === "import"
      ? "Import theme"
      : view.theme.saved
        ? "Edit theme"
        : "Customize a copy";

/** Code as replies and files show it, to judge an imported theme's code colors by. */
export const CODE_SAMPLE = [
  "// Even legs, 100 m of climb each",
  "export function legs(parts = 3) {",
  '  return split("effort", parts, true);',
  "}",
].join("\n");

/** The draft an edit starts from: a copy's name, the appearance showing, the theme's colors. */
export function startingDraft(view: PanelView): PanelDraft {
  const store = appearanceStore();
  // An import starts from what its files gave, and is a change from the first moment.
  if (view.kind === "import")
    return {
      name: view.draft.name,
      side: view.draft.side,
      palettes: view.draft.palettes,
      changed: true,
    };
  const from = view.kind === "edit" ? view.theme : store.shownTheme();
  const name =
    view.kind === "add"
      ? ""
      : view.theme.saved
        ? view.theme.name
        : store.uniqueName(copyStem(view.theme.name));
  return {
    name,
    side: store.shownMode(),
    palettes: { light: from.light, dark: from.dark },
    changed: false,
    ...(view.kind === "edit" && from.saved
      ? {
          version: store.savedVersion(from, false),
          used: { light: store.get().light === from.id, dark: store.get().dark === from.id },
        }
      : {}),
  };
}

function readRoom(titlebar: Element | null): Room {
  return {
    width: window.innerWidth,
    height: window.innerHeight,
    ...(titlebar && { titlebarHeight: titlebar.getBoundingClientRect().height }),
  };
}

/** At a new zoom the Windows and Linux row can change height after the window resizes. */
function useRoom(titlebar: Element | null): Room {
  const [room, setRoom] = useState(() => readRoom(titlebar));
  useEffect(() => {
    const resize = () => setRoom(readRoom(titlebar));
    const row = titlebar && new ResizeObserver(resize);
    if (titlebar) row?.observe(titlebar);
    window.addEventListener("resize", resize);
    return () => {
      row?.disconnect();
      window.removeEventListener("resize", resize);
    };
  }, [titlebar]);
  return room;
}

export function ThemePanel({
  onSaved,
}: {
  onSaved?: (text: string, undo?: () => void, live?: () => boolean) => boolean;
}) {
  const { open } = useThemePanel();
  // Install before the shell's capture shortcuts. The editor only owns keys during Inspect.
  const keysRef: InspectKeys = useRef(null);
  useLayoutEffect(() => {
    const route = (event: KeyboardEvent) => keysRef.current?.(event);
    window.addEventListener("keydown", route, true);
    return () => window.removeEventListener("keydown", route, true);
  }, []);
  if (!open) return null;
  return (
    <Editor
      keysRef={keysRef}
      key={open.serial}
      view={open.view}
      draft={open.draft}
      onSaved={onSaved}
    />
  );
}

function Editor({
  keysRef,
  view,
  draft: start,
  onSaved,
}: {
  keysRef: InspectKeys;
  view: PanelView;
  draft: PanelDraft | undefined;
  /** Says "Saved …" where Appearance is open, with Undo while `live`; false when it isn't open. */
  onSaved: ((text: string, undo?: () => void, live?: () => boolean) => boolean) | undefined;
}) {
  const store = appearanceStore();
  const id = useId();
  const { minimized, line, forward } = useThemePanel();
  const editing = view.kind === "edit" ? view.theme : null;
  const title = panelTitle(view);
  const [initial] = useState(() => startingDraft(view));
  const first = start ?? initial;
  const [name, setName] = useState(first.name);
  const [side, setSide] = useState<Mode>(first.side);
  const [palettes, setPalettes] = useState(first.palettes);
  const [underlying, setUnderlying] = useState(first.underlying ?? initial.palettes);
  const [advanced, setAdvanced] = useState(first.advanced ?? false);
  const [filter, setFilter] = useState(first.filter ?? "");
  const [inspection, inspect] = useState<Inspection>(OFF);
  const pick = (row: PaintToken) => {
    if (row.token !== "--bg" && row.token !== "--accent") setAdvanced(true);
    setFilter("");
    inspect({ on: inspection.on, row });
  };
  useLayoutEffect(() => {
    if (minimized) inspect(OFF);
  }, [minimized]);
  const importing = view.kind === "import" ? view.draft : null;
  const changed =
    !!importing ||
    name !== initial.name ||
    (["light", "dark"] as const).some(
      (mode) => !sameColors(initial.palettes[mode], palettes[mode]),
    );
  const [error, setError] = useState("");
  const panel = useRef<HTMLElement>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const firstColor = useRef<HTMLInputElement>(null);
  const pill = useRef<HTMLButtonElement>(null);
  const shownName = name.trim() || editing?.name || "Your new theme";

  // The theme as it stands, painted over the app while it is being made; put back as it closes.
  const draft = (): Theme => ({
    id: editing?.saved ? editing.id : "",
    name: shownName,
    ...palettes,
  });
  useEffect(() => {
    if (editing || changed || side !== initial.side) store.previewTheme(draft(), side);
    else store.previewTheme(null);
    // The draft is made from these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palettes, side, changed]);
  useEffect(() => () => store.previewTheme(null), [store]);
  // The lines name it by its name; a new theme not named yet is "your new theme".
  const named = name.trim() || (editing ? editing.name : "");
  useEffect(() => themePanel.report(changed, named), [changed, named]);

  // Closed, the panel gives the keyboard back to what opened it. Taken once: StrictMode runs this again
  // with the keyboard already in the panel.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    opener.current ??= document.activeElement as HTMLElement | null;
    return () => {
      requestAnimationFrame(() => {
        if (!mouseWasLast() && document.activeElement === document.body)
          opener.current?.focus({ preventScroll: true });
      });
    };
  }, []);

  // Opened, or brought forward: the panel takes the keyboard, at its first field. Minimized, the
  // pill does.
  useEffect(() => {
    if (minimized) pill.current?.focus();
    else (view.kind === "add" ? nameField : firstColor).current?.focus({ preventScroll: true });
  }, [minimized, forward, view.kind]);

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
    const revision = editing?.wallpaper ? store.themeRevision() : undefined;
    if (editing?.wallpaper) {
      const { wallpaperContrast } = await loadWallpaper(editing.wallpaper, {
        ...editing,
        ...palettes,
      });
      next.wallpaper = editing.wallpaper;
      if (editing.wallpaperMotion) next.wallpaperMotion = editing.wallpaperMotion;
      next.wallpaperContrast = wallpaperContrast;
      if (job.signal.aborted) return;
    }
    // Follow even writes whose storage event has not arrived. A different selection
    // alone is fine. A changed or missing original must never be written over.
    const conflict =
      editing && first.version && !first.version(true)
        ? store.get().saved.some((theme) => theme.id === editing.id)
          ? "changed"
          : "removed"
        : null;
    if (!conflict && revision !== undefined && revision !== store.themeRevision())
      return setError("The selection changed. I kept your latest theme.");
    // A copy of a gallery theme keeps the picture, look and weather of the theme the panel opened on.
    const edit = { ...next, name: clean };
    const kept = !editing
      ? store.saveTheme(edit, side)
      : editing.saved
        ? store.saveEdit(editing, edit, side, conflict, first.used ?? { light: false, dark: false })
        : store.saveCopy(editing, edit, side);
    if ("refused" in kept) return setError(kept.refused);
    themePanel.close();
    if (importing) {
      // Undo takes the installed theme away and puts back what was in use, until anything follows.
      const { live, undo } = store.installUndo(kept);
      const back = () => void undo();
      const said = kept.kept ? THEME_FILE_LINES.imported(kept.theme.name, false) : SESSION_LINE;
      if (!onSaved?.(said, back, live)) themePanel.tell(said, back, live);
      haptic("confirm");
      return;
    }
    const text = !kept.kept
      ? SESSION_LINE
      : conflict && editing
        ? `${editing.name} was ${conflict} in another window, so this was saved as ${kept.theme.name}.`
        : `Saved ${kept.theme.name}`;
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
    if (changed)
      themePanel.discard(view, {
        ...first,
        name,
        side,
        palettes,
        underlying,
        changed,
        advanced,
        filter,
      });
    else themePanel.close();
  };

  // On Windows and Linux the title row makes room for the pill beside the native caption buttons.
  const [titlebar] = useState(() =>
    document.querySelector(':root[data-host="desktop"][data-own-title-row] .app > .titlebar'),
  );
  const room = useRoom(titlebar);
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
    // A panel as tall as what it holds is resized from the height it is drawn at.
    const height = shown.height ?? panel.current?.getBoundingClientRect().height ?? null;
    held.current = { kind, x: event.clientX, y: event.clientY, from: { ...shown, height } };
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
          : {
              ...at.from,
              width: at.from.width + dx,
              height: at.from.height === null ? null : at.from.height + dy,
            },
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

  // The pill: "Add theme" until a new theme has a name, then the panel's title and the name. On a
  // desktop window it rests in the title band; at phone width, just above the composer.
  const unnamed = view.kind === "add" && !name.trim();
  const pillBottom = useRestingPlace(minimized && sheet, pill);
  const restore = (
    <button
      inert={!minimized}
      ref={pill}
      type="button"
      className="tp-pill"
      data-sheet={sheet ? "" : undefined}
      data-testid="theme-panel-pill"
      aria-label={unnamed ? `Show ${title}` : `Show ${title}: ${shownName}`}
      style={sheet && pillBottom !== null ? { bottom: pillBottom } : undefined}
      onClick={() => themePanel.minimize(false)}
    >
      <span className="ap-pearl" data-side={side} aria-hidden="true">
        <span style={previewStyle(palettes[side], side)} />
      </span>
      <span>{unnamed ? title : `${title} · ${shownName}`}</span>
    </button>
  );

  return (
    <>
      {!minimized && (
        <Inspect
          keysRef={keysRef}
          state={inspection}
          set={inspect}
          pick={pick}
          panel={panel}
          sheet={sheet}
          advanced={advanced}
          mode={side}
          palette={palettes[side]}
        />
      )}
      <section
        ref={panel}
        className="theme-panel"
        // A minimized editor on Windows or Linux leaves the row free to drag (open-over-window.ts).
        role={titlebar && minimized ? undefined : "dialog"}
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
            : {
                left: shown.left,
                top: shown.top,
                width: shown.width,
                // As tall as what it holds until resized; never past the window's margin.
                ...(shown.height === null ? {} : { height: shown.height }),
                maxHeight: mostHeight(shown.top, room),
              }
        }
        onKeyDown={(event) => {
          if (inspection.on || inspection.row) event.stopPropagation();
          // An Escape meant for the app never throws an edit away, and never leaves the panel.
          if (event.key === "Escape") {
            // Inspect can leave focus on a different row from the open picker.
            if (!event.defaultPrevented) {
              const open = event.currentTarget.querySelector<HTMLButtonElement>(
                '.tc-value button[aria-expanded="true"]',
              );
              open?.click();
              open?.focus();
            }
            event.preventDefault();
          }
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
            <div className="tp-tools">
              <button
                type="button"
                className="button tp-inspect"
                data-size="sm"
                data-variant={inspection.on ? "primary" : "quiet"}
                aria-pressed={inspection.on}
                onClick={() => inspect({ on: !inspection.on, row: null })}
              >
                <svg
                  aria-hidden="true"
                  width="16"
                  height="16"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                >
                  <circle cx="8" cy="8" r="6.5" />
                  <circle cx="8" cy="8" r="2.5" />
                </svg>
                Inspect
              </button>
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
                readOnly={busy}
                onChange={(event) => {
                  setName(event.target.value);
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
                  disabled={busy}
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
            {importing?.made[side] && (
              <p className="ap-dim tp-made">Made from the {importing.made[side]} version.</p>
            )}
            {importing && (
              <div className="md tp-sample">
                <ReplyCodeBlock text={CODE_SAMPLE} language="ts" />
              </div>
            )}
            <ThemeColors
              disabled={busy}
              mode={side}
              palette={palettes[side]}
              underlying={underlying[side]}
              firstColor={firstColor}
              advanced={advanced}
              selected={inspection.row}
              pick={pick}
              setAdvanced={(next) => {
                inspect({ ...inspection, row: null });
                setAdvanced(next);
              }}
              filter={filter}
              setFilter={setFilter}
              onChange={(palette, base) => {
                // A native color picker can still have a change on its way when Save starts.
                if (pending.current) return;
                if (base) setUnderlying((was) => ({ ...was, [side]: base }));
                setError("");
                setPalettes((was) => ({ ...was, [side]: palette }));
              }}
            />
          </div>
          <footer className="tp-foot">
            {line && (
              <p className="ap-dim" role="status">
                {line}
              </p>
            )}
            {error && (
              <p className="ap-error" role="alert">
                {error}
              </p>
            )}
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
                {importing ? "Import and apply" : "Save theme"}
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
      {/* Keep one button mounted so crossing the sheet breakpoint preserves keyboard focus. */}
      {titlebar ? createPortal(restore, titlebar) : restore}
    </>
  );
}

/** The pill's gap above the composer at phone width. */
const PILL_GAP = 8;

/** What the pill must never cover at phone width: the composer, or the read-only bar in its place. */
const BELOW = ".main-pane:not([data-settings]) .conversation .composer";

/**
 * Where the pill rests at phone width while `active`: its distance from the window's bottom, just
 * above the composer (or the bottom margin with none on screen). While it shows, the transcript
 * and Settings get its height as extra bottom room (`--theme-pill-room`), so nothing stays under it.
 */
function useRestingPlace(active: boolean, pill: RefObject<HTMLButtonElement | null>) {
  const [bottom, setBottom] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const tops = [...document.querySelectorAll<HTMLElement>(BELOW)]
        .filter(
          (each) =>
            each.getClientRects().length > 0 && getComputedStyle(each).visibility === "visible",
        )
        .map((each) => each.getBoundingClientRect().top);
      const edge = Math.min(innerHeight - PILL_GAP, ...tops);
      setBottom(Math.round(innerHeight - edge + PILL_GAP));
      const height = pill.current?.offsetHeight ?? 0;
      root.style.setProperty("--theme-pill-room", `${height + 2 * PILL_GAP}px`);
      root.dataset.themePillRoom = "";
    };
    const soon = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    // The composer grows as a message is written, and comes and goes with the screen.
    const sizes = new ResizeObserver(soon);
    sizes.observe(document.body);
    for (const each of document.querySelectorAll(BELOW)) sizes.observe(each);
    const changes = new MutationObserver(() => {
      for (const each of document.querySelectorAll(BELOW)) sizes.observe(each);
      soon();
    });
    changes.observe(document.querySelector(".shell") ?? document.body, {
      childList: true,
      subtree: true,
    });
    window.addEventListener("resize", soon);
    return () => {
      cancelAnimationFrame(frame);
      sizes.disconnect();
      changes.disconnect();
      window.removeEventListener("resize", soon);
      root.style.removeProperty("--theme-pill-room");
      delete root.dataset.themePillRoom;
    };
  }, [active, pill]);
  return bottom;
}

/** The panel's notice in the rail: an edit discarded, with Undo; or a save said there. */
export function ThemePanelNotice() {
  const { notice } = useThemePanel();
  // Read again as the appearance changes: an Undo that something has followed is no longer offered.
  useAppearance();
  const [held, setHeld] = useState(false);
  // It waits while its window isn't in front, and starts its whole time again on return.
  const front = useWindowInFront();
  useEffect(() => {
    if (!notice || held || !front) return;
    const timer = setTimeout(
      () => themePanel.dismiss(notice.at),
      notice.undo ? RAIL_NOTICE_MS.action : RAIL_NOTICE_MS.alone,
    );
    return () => clearTimeout(timer);
  }, [notice, held, front]);
  if (!notice) return null;
  return (
    <RailNoticeLine
      notice={{
        text: notice.text,
        tone: "info",
        ...(notice.undo && (notice.live?.() ?? true)
          ? { action: { label: "Undo", undo: true, onSelect: notice.undo } }
          : {}),
      }}
      dismiss={() => themePanel.dismiss(notice.at)}
      onHold={setHeld}
    />
  );
}

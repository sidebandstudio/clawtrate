// Add theme, Edit theme and Customize a copy: a name, the Light / Dark pair and six colours for
// each, painted over the app as they change and put back on Cancel; and, for Add theme, Import
// JSON. A colour field gives `#rrggbb` itself; every other colour is worked out from the six.

import { useEffect, useId, useRef, useState } from "react";
import { Dialog } from "../bots/Dialog.tsx";
import { haptic } from "../haptics.ts";
import { CheckIcon, CloseIcon, EditIcon, UploadIcon } from "../icons.tsx";
import { paletteFrom, type Mode, type Palette } from "./colour.ts";
import { useThemeEditor } from "./theme-choice.ts";
import { previewStyle } from "./preview.ts";
import { appearanceStore, coloursOf, NAME_LINE, SESSION_LINE, type ThemeColours } from "./store.ts";
import { BUNDLE_LIMIT, unpackTheme, loadWallpaper, RENDER_ERROR } from "./wallpaper.ts";
import { cleanName, colourOf, NAME_LIMIT } from "./theme-file.ts";
import type { Theme } from "./themes.ts";

/** What the dialog reports as it closes; `session` when storage didn't keep it. */
export type DialogNotice = { text: string; session?: true; refused?: true };

const SESSION_NOTICE: DialogNotice = { text: SESSION_LINE, session: true };

export type ThemeDialogView =
  | { kind: "add" }
  /** A saved theme, edited in place; a gallery theme, edited as a copy. */
  | { kind: "edit"; theme: Theme };

const FIELDS: ReadonlyArray<[keyof ThemeColours, string]> = [
  ["background", "Background"],
  ["sidebar", "Sidebar"],
  ["accent", "Accent"],
  ["messages", "Your messages"],
  ["text", "Text"],
  ["secondary", "Secondary"],
];

const SIDE_NAMES: Record<Mode, string> = { light: "Light", dark: "Dark" };

/** One appearance's palette after a field changes: the six as set, everything else worked out. */
function withColour(mode: Mode, palette: Palette, key: keyof ThemeColours, value: string): Palette {
  const six = coloursOf(palette);
  // Your messages follow the accent while they are the same colour.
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

export function ThemeDialog({
  view,
  onClose,
}: {
  view: ThemeDialogView;
  /** With the notice to show, when something was kept or applied for this session. */
  onClose: (notice?: DialogNotice) => void;
}) {
  const store = appearanceStore();
  const id = useId();
  const editing = view.kind === "edit" ? view.theme : null;
  const copy = editing !== null && !editing.saved;
  const title = editing ? (copy ? "Customize a copy" : "Edit theme") : "Add theme";
  const [tab, setTab] = useState<"custom" | "import">("custom");
  const [from] = useState(() => editing ?? store.shownTheme());
  const [name, setName] = useState(() =>
    editing
      ? copy
        ? store.uniqueName(
            `${[...editing.name]
              .slice(0, NAME_LIMIT - 5)
              .join("")
              .trim()} copy`,
          )
        : editing.name
      : "",
  );
  const [initialName] = useState(name);
  const [side, setSide] = useState<Mode>(() => store.shownMode());
  const [palettes, setPalettes] = useState({ light: from.light, dark: from.dark });
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState("");
  const [json, setJson] = useState("");
  const nameField = useRef<HTMLInputElement>(null);

  // The theme as it stands, painted over the app while it is being made; put back as it closes.
  const draft = (): Theme => ({
    id: editing?.saved ? editing.id : "",
    name: name.trim() || "New theme",
    ...palettes,
  });
  useEffect(() => {
    if (tab === "custom" && (editing || changed)) store.previewTheme(draft(), side);
    else store.previewTheme(null);
    // The draft is made from these.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [palettes, side, tab, changed]);
  useEffect(() => () => store.previewTheme(null), [store]);

  const setColour = (key: keyof ThemeColours, value: string) => {
    // A colour field gives `#rrggbb`; it is still read as one before it reaches the theme.
    const colour = colourOf(value);
    if (!colour) return;
    setChanged(true);
    setPalettes((was) => ({ ...was, [side]: withColour(side, was[side], key, colour) }));
  };

  const pending = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);

  const editor = useThemeEditor(
    draft().name,
    () => {
      if (pending.current || name !== initialName || json) return true;
      return (["light", "dark"] as const).some((mode) => {
        const before = coloursOf(from[mode]);
        const after = coloursOf(palettes[mode]);
        return FIELDS.some(([key]) => before[key] !== after[key]);
      });
    },
    onClose,
  );

  useEffect(() => () => pending.current?.abort(), []);
  const save = async (job: AbortController) => {
    if (tab === "import") {
      const bundle = await unpackTheme(json);
      if (job.signal.aborted) return;
      const done = store.importTheme(bundle.text, bundle.picture);
      if (!done.ok)
        return done.full ? onClose({ text: done.line, refused: true }) : setError(done.line);
      onClose(done.kept ? { text: done.line } : SESSION_NOTICE);
      haptic("confirm");
      return;
    }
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
    onClose(kept.kept ? { text: `Saved ${kept.theme.name}` } : SESSION_NOTICE);
    haptic("confirm");
  };

  const readFile = async (file: File) => {
    if (file.size > BUNDLE_LIMIT) throw new Error("Choose a readable JSON file under 1.2 MB.");
    try {
      setJson(await file.text());
      setError("");
    } catch {
      throw new Error("Choose a readable JSON file under 1.2 MB.");
    }
  };

  const run = async (action: (job: AbortController) => Promise<void>) => {
    if (pending.current) return;
    const job = new AbortController();
    pending.current = job;
    setBusy(true);
    try {
      await action(job);
    } catch (error) {
      if (!job.signal.aborted) setError(error instanceof Error ? error.message : RENDER_ERROR);
    } finally {
      pending.current = null;
      if (!job.signal.aborted) setBusy(false);
    }
  };

  return (
    <Dialog
      kind="settings"
      labelledBy={`${id}-title`}
      onClose={() => onClose()}
      testId="theme-dialog"
    >
      <form
        className="ap-dialog"
        noValidate
        onChange={editor.clear}
        onSubmit={(event) => {
          event.preventDefault();
          void run(save);
        }}
      >
        <header className="ap-dialog-head">
          <h2 id={`${id}-title`}>{title}</h2>
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Close"
            title="Close (Esc)"
            onClick={() => onClose()}
          >
            <CloseIcon />
          </button>
        </header>
        {!editing && (
          <div className="ap-segments ap-tabs" role="group" aria-label="Add theme using">
            <button
              type="button"
              disabled={busy}
              aria-pressed={tab === "custom"}
              onClick={() => {
                setTab("custom");
                setError("");
              }}
            >
              <EditIcon />
              <span>Custom colors</span>
            </button>
            <button
              type="button"
              disabled={busy}
              aria-pressed={tab === "import"}
              onClick={() => {
                setTab("import");
                setError("");
              }}
            >
              <UploadIcon />
              <span>Import JSON</span>
            </button>
          </div>
        )}
        {tab === "import" ? (
          <div className="ap-import">
            <p>
              Exported Studio themes include their wallpaper. Other compatible themes import their
              name and colors.
            </p>
            <label className="ap-file">
              <UploadIcon />
              Choose a JSON file
              <input
                disabled={busy}
                type="file"
                accept=".json,application/json"
                onChange={(event) => {
                  const file = event.currentTarget.files?.[0];
                  if (file) void run(() => readFile(file));
                }}
              />
            </label>
            <textarea
              aria-label="Theme JSON"
              placeholder="Or paste your theme JSON here"
              spellCheck={false}
              readOnly={busy}
              value={json}
              onChange={(event) => {
                setJson(event.target.value);
                setError("");
              }}
            />
          </div>
        ) : (
          <div className="ap-custom">
            <label className="ap-name">
              Theme name
              <input
                ref={nameField}
                className="input"
                data-b-focus=""
                maxLength={NAME_LIMIT}
                autoComplete="off"
                placeholder="My theme"
                value={name}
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
                  onClick={() => {
                    setSide(each);
                    setChanged(true);
                  }}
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
              {FIELDS.map(([key, label]) => {
                const value = coloursOf(palettes[side])[key];
                return (
                  <label key={key}>
                    {label}
                    <span>
                      <input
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
            <p className="ap-dim">Clawtrate adjusts contrast to keep text readable.</p>
          </div>
        )}
        {editor.message && (
          <p className="ap-dim" role="status">
            {editor.message}
          </p>
        )}
        {error && (
          <p className="ap-error" role="alert">
            {error}
          </p>
        )}
        <footer className="ap-dialog-foot">
          <button type="button" className="button" data-variant="quiet" onClick={() => onClose()}>
            Cancel
          </button>
          <button disabled={busy} type="submit" className="button" data-variant="primary">
            {tab === "import" ? "Import and apply" : "Save theme"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

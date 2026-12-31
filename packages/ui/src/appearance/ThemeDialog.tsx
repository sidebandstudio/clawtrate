// Import theme: a theme file from this computer. A Clawtrate theme file is read and applied as it
// always was. A VS Code color theme file, or the light and dark files of one theme, opens in the
// theme panel to be looked at on the app before it is installed. Which reader reads a file is
// decided before it is read, and a file the VS Code reader refuses is never read another way.
// Adding and editing a theme's colors happen in the theme panel (ThemePanel.tsx).

import { useEffect, useId, useMemo, useRef, useState, type DragEvent } from "react";
import { useThemeEditor } from "./theme-choice.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { haptic } from "../haptics.ts";
import { CloseIcon, UploadIcon } from "../icons.tsx";
import { keptSheet, sheetKey, useKeptSheet } from "../kept-sheets.ts";
import type { Mode } from "./colour.ts";
import { Segments } from "./Segments.tsx";
import { appearanceStore, SESSION_LINE } from "./store.ts";
import {
  fileKind,
  importDraft,
  NEITHER_LINE,
  pair,
  readFile,
  sideOf,
  type ReadFile,
} from "./theme-import.ts";
import { themePanel } from "./theme-panel.ts";
import { VSCODE_THEME_LINES } from "./vscode-theme.ts";
import { BUNDLE_LIMIT, unpackTheme, RENDER_ERROR } from "./wallpaper.ts";

/** What the dialog reports as it closes; `session` when storage didn't keep it. */
export type DialogNotice = { text: string; session?: true };

const SESSION_NOTICE: DialogNotice = { text: SESSION_LINE, session: true };

export const IMPORT_LINES = {
  tooLarge: "Choose a readable JSON file under 1.2 MB.",
  oneOrTwo: "Choose one theme file, or the light and dark files of one theme.",
  noSide: (file: string) =>
    `${file} doesn't say whether it's light or dark, so it's set by its background.`,
  sameSide: (side: Mode) => `Both files are ${side}. Choose one for each side.`,
  neither: (file: string) => `${file} isn't a Clawtrate or VS Code theme file.`,
  namedRefusal: (file: string, line: string) => {
    if (line === NEITHER_LINE) return IMPORT_LINES.neither(file);
    if (line === VSCODE_THEME_LINES.notTheme) return `${file} isn't a VS Code color theme file.`;
    if (line === VSCODE_THEME_LINES.tooComplex)
      return `${file} is too large or too complex to read.`;
    if (line === VSCODE_THEME_LINES.twice)
      return `${file} gives the same setting two different values.`;
    if (line === VSCODE_THEME_LINES.noColours) return `${file} has no colors Clawtrate can use.`;
    return line;
  },
};

const SIDES = [
  { id: "light", name: "Light" },
  { id: "dark", name: "Dark" },
] as const;

/**
 * One file or two waiting for their sides: each read, at the side it states or its background
 * suggests, until the person changes it.
 */
type Pairing = { files: ReadFile[]; sides: (Mode | null)[] };

/** The theme as something else closed the dialog. Themes are this device's: no engine, no bot. */
const KEPT = sheetKey("", null, "import-theme");
type Left = { json: string; pairing: Pairing | null };

export function ThemeDialog({
  onClose,
}: {
  /** With the notice to show, when something was kept or applied for this session. */
  onClose: (notice?: DialogNotice) => void;
}) {
  const store = appearanceStore();
  const id = useId();
  const [error, setError] = useState("");
  const [left] = useState(() => keptSheet<Left>(KEPT));
  const [json, setJson] = useState(left?.json ?? "");
  const [pairing, setPairing] = useState<Pairing | null>(left?.pairing ?? null);
  const [over, setOver] = useState(false);
  const letGo = useKeptSheet(KEPT, json || pairing ? ({ json, pairing } satisfies Left) : null);
  /** Imported, on to the panel, or cancelled. */
  const end = (notice?: DialogNotice) => {
    letGo();
    onClose(notice);
  };

  const pending = useRef<AbortController | null>(null);
  const editor = useThemeEditor(
    "your new theme",
    () => !!pending.current || !!json || !!pairing,
    end,
  );
  const [busy, setBusy] = useState(false);
  useEffect(() => () => pending.current?.abort(), []);
  const kind = useMemo(() => (json ? fileKind(json) : "neither"), [json]);

  /** The panel opens on the files at their sides; a changed edit there is finished first. */
  const preview = (files: ReadFile[], sides: (Mode | null)[]) => {
    const paired = pair(files, sides);
    if (!paired.ok) return;
    const edit = themePanel.changedEdit();
    if (edit) {
      themePanel.finishFirst();
      return setError(`Finish editing ${edit.name} first.`);
    }
    end();
    themePanel.open({ kind: "import", draft: importDraft(paired.files) });
  };

  /**
   * With two files, name the first one refused. Otherwise list both in the order they came,
   * so the person sees both sides before the preview. One file that states its side opens at once.
   */
  const take = (files: Array<{ name: string; text: string }>) => {
    const read = files.map(({ name, text }) => readFile(name, text));
    const refused = read.find((each) => "line" in each);
    if (refused && "line" in refused)
      return setError(
        files.length === 2 ? IMPORT_LINES.namedRefusal(refused.file, refused.line) : refused.line,
      );
    const ok = read as ReadFile[];
    // A file that names no side starts at the one its background suggests, said and changeable.
    const sides = ok.map((each) => sideOf(each).side);
    if (ok.length === 1 && sideOf(ok[0]!).stated) return preview(ok, sides);
    setJson("");
    setPairing({ files: ok, sides });
  };

  const save = async (job: AbortController) => {
    if (pairing) return preview(pairing.files, pairing.sides);
    // For pasted text as for a file, the reader can recognize a repeated key or a limit
    // even before it knows the file's kind.
    if (kind !== "clawtrate") return take([{ name: "The pasted theme", text: json }]);
    const bundle = await unpackTheme(json);
    if (job.signal.aborted) return;
    const done = store.importTheme(bundle.text, bundle.picture);
    if (!done.ok) return setError(done.line);
    end(done.kept ? { text: done.line } : SESSION_NOTICE);
    haptic("confirm");
  };

  const readFiles = async (list: File[], job: AbortController) => {
    setError("");
    if (list.length === 0) return;
    if (list.length > 2) return setError(IMPORT_LINES.oneOrTwo);
    // The size before anything is read; the reader checks it again once the text is decoded.
    if (list.some((file) => file.size > BUNDLE_LIMIT)) throw new Error(IMPORT_LINES.tooLarge);
    let files: Array<{ name: string; text: string }>;
    try {
      files = await Promise.all(
        list.map(async (file) => ({ name: file.name, text: await file.text() })),
      );
    } catch {
      throw new Error(IMPORT_LINES.tooLarge);
    }
    if (job.signal.aborted) return;
    const kinds = files.map((file) => fileKind(file.text));
    if (files.length === 1 && kinds[0] === "clawtrate") {
      setPairing(null);
      setJson(files[0]!.text);
      return;
    }
    // A Clawtrate theme file has both sides already: it never pairs with another file.
    if (kinds.includes("clawtrate")) return setError(IMPORT_LINES.oneOrTwo);
    // A rejected replacement must leave the current text or file choices in place.
    take(files);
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

  // The chooser is the drop target: files dropped anywhere else do what they did before.
  const carriesFiles = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  const dragOver = (event: DragEvent) => {
    if (busy || !carriesFiles(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setOver(true);
  };

  // A side set by a background is said, and can be changed; two files at one side can't go on.
  const paired = pairing && pair(pairing.files, pairing.sides);
  const same = !!paired && !paired.ok && paired.ask === "same";
  const lines = [
    ...(pairing?.files ?? [])
      .filter((each) => !sideOf(each).stated)
      .map((each) => IMPORT_LINES.noSide(each.file)),
    ...(same && pairing ? [IMPORT_LINES.sameSide(pairing.sides[0]!)] : []),
  ];
  // The button says what it will do, by the rule that chooses the reader: "Preview" only for a
  // VS Code theme; "Import and apply" for a Clawtrate file, for neither, and for an empty field.
  const previewing = !!pairing || kind === "vscode";

  return (
    <Dialog kind="settings" labelledBy={`${id}-title`} onClose={() => end()} testId="theme-dialog">
      <form
        className="ap-dialog"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void run(save);
        }}
      >
        <header className="ap-dialog-head">
          <h2 id={`${id}-title`}>Import theme</h2>
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Close"
            title="Close (Esc)"
            onClick={() => end()}
          >
            <CloseIcon />
          </button>
        </header>
        <div className="ap-import">
          <p>
            Exported Studio themes include their wallpaper. Other compatible themes import their
            name and colors. A VS Code color theme, or its light and dark files together, opens in
            the theme editor first.
          </p>
          <label
            className="ap-file"
            data-over={over || undefined}
            data-testid="theme-drop"
            onDragEnter={dragOver}
            onDragOver={dragOver}
            onDragLeave={(event) => {
              if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
            }}
            onDrop={(event) => {
              if (!carriesFiles(event)) return;
              event.preventDefault();
              setOver(false);
              if (!busy) void run((job) => readFiles(Array.from(event.dataTransfer.files), job));
            }}
          >
            <UploadIcon />
            {over ? "Drop to import" : "Choose or drop a theme file"}
            <input
              disabled={busy}
              type="file"
              multiple
              accept=".json,.jsonc,application/json"
              onChange={(event) => {
                const files = Array.from(event.currentTarget.files ?? []);
                event.currentTarget.value = "";
                void run((job) => readFiles(files, job));
              }}
            />
          </label>
          {pairing ? (
            <ul
              className="ap-files"
              aria-label={pairing.files.length === 1 ? "File to import" : "Files to import"}
            >
              {pairing.files.map((each, at) => (
                <li key={at}>
                  <span>
                    <strong>{each.theme.name}</strong>
                    <span className="ap-dim">{each.file}</span>
                  </span>
                  <Segments<Mode | "">
                    label={
                      // Two files of one name are told apart by their place in the list.
                      pairing.files.length === 2 &&
                      pairing.files[0]!.file === pairing.files[1]!.file
                        ? `${at === 0 ? "First" : "Second"} file, ${each.file}, is`
                        : `${each.file} is`
                    }
                    value={pairing.sides[at] ?? ""}
                    choices={SIDES}
                    onChoose={(side) => {
                      if (!side) return;
                      setPairing({
                        ...pairing,
                        sides: pairing.sides.map((was, i) => (i === at ? side : was)),
                      });
                    }}
                  />
                </li>
              ))}
            </ul>
          ) : (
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
          )}
        </div>
        {lines.length > 0 && (
          <div className="ap-lines" role="status">
            {/* By position: two files of one name with no side each say the same line. */}
            {lines.map((line, at) => (
              <p key={at} className="ap-dim">
                {line}
              </p>
            ))}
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
          <button type="button" className="button" data-variant="quiet" onClick={() => end()}>
            Cancel
          </button>
          <button disabled={busy || same} type="submit" className="button" data-variant="primary">
            {previewing ? "Preview" : "Import and apply"}
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

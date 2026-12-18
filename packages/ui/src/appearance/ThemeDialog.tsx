// Import theme: a theme file, read and applied. Adding and editing a theme's colors happen in the
// theme panel (ThemePanel.tsx).

import { useEffect, useId, useRef, useState } from "react";
import { useThemeEditor } from "./theme-choice.ts";
import { Dialog } from "../bots/Dialog.tsx";
import { haptic } from "../haptics.ts";
import { CloseIcon, UploadIcon } from "../icons.tsx";
import { appearanceStore, SESSION_LINE } from "./store.ts";
import { BUNDLE_LIMIT, unpackTheme, RENDER_ERROR } from "./wallpaper.ts";

/** What the dialog reports as it closes; `session` when storage didn't keep it. */
export type DialogNotice = { text: string; session?: true; refused?: true };

const SESSION_NOTICE: DialogNotice = { text: SESSION_LINE, session: true };

export function ThemeDialog({
  onClose,
}: {
  /** With the notice to show, when something was kept or applied for this session. */
  onClose: (notice?: DialogNotice) => void;
}) {
  const store = appearanceStore();
  const id = useId();
  const [error, setError] = useState("");
  const [json, setJson] = useState("");

  const pending = useRef<AbortController | null>(null);
  const editor = useThemeEditor("your new theme", () => !!pending.current || !!json, onClose);
  const [busy, setBusy] = useState(false);
  useEffect(() => () => pending.current?.abort(), []);
  const save = async (job: AbortController) => {
    const bundle = await unpackTheme(json);
    if (job.signal.aborted) return;
    const done = store.importTheme(bundle.text, bundle.picture);
    if (!done.ok)
      return done.full ? onClose({ text: done.line, refused: true }) : setError(done.line);
    onClose(done.kept ? { text: done.line } : SESSION_NOTICE);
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
            onClick={() => onClose()}
          >
            <CloseIcon />
          </button>
        </header>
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
            Import and apply
          </button>
        </footer>
      </form>
    </Dialog>
  );
}

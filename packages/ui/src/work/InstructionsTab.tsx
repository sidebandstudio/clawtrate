// A bot's instructions, as a page of its Settings: its AGENTS.md (How it works) or its SOUL.md
// (Personality) in an editor a person types in and saves, with what Clawtrate keeps of AGENTS.md
// itself shown apart and read only. It edits through the drafts and saves of `useInstructionsEditor`:
// a draft outlives the pane and the window, and a save is held to the file as it was read, so a
// file changed elsewhere is shown, never overwritten unasked. A file's preview is parsed in the
// background, with the file reader's limits, for anyone who can read it; a structured personality
// on the engine, and "View personality" on the job's row, open Personality on it.

import {
  guideReading,
  isJobDocument,
  type ConnectionState,
  type InstructionFile,
  type InstructionRead,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import {
  BackIcon,
  CheckIcon,
  ChevronIcon,
  CollapseIcon,
  EditIcon,
  ExpandIcon,
  EyeIcon,
  LockIcon,
} from "../icons.tsx";
import { focusNextFrame } from "../chat-focus.ts";
import { Markdown } from "../Markdown.tsx";
import { unmarkedChangeWords } from "../others-chat-words.ts";
import { isMac, shortcutKeys } from "../shortcut-keys.ts";
import { FILE_TITLE, useInstructionsEditor } from "../bots/Instructions.tsx";
import { NextDraft, Note } from "../bots/parts.tsx";
import { useMarkdownPreview } from "../bots/Personality.tsx";
import { PartArt } from "./art/PartArt.tsx";

/** The line under each file's name. */
export const FILE_ABOUT: Record<InstructionFile, string> = {
  "AGENTS.md": "Applies to all tasks",
  "SOUL.md": "Tone and style",
};

/** What the sheet's footer says: the first that holds. */
export function sheetStatus(state: {
  canEdit: boolean;
  tooLong: boolean;
  unsaved: boolean;
  saving: boolean;
  saved: boolean;
  preview: boolean;
}): string {
  if (!state.canEdit || state.tooLong) return "Read only";
  if (state.saving) return "Saving…";
  if (state.unsaved) return "Unsaved changes";
  if (state.saved) return "Saved";
  return state.preview ? "Preview" : "Type to edit";
}

export function InstructionsTab({
  botId,
  name,
  file,
  connection,
  visible,
  announce,
  onBack,
  wide = false,
  onWide = () => {},
  preview = false,
}: {
  botId: string;
  name: string;
  file: InstructionFile;
  connection: ConnectionState;
  visible: boolean;
  announce: (text: string) => void;
  onBack: () => void;
  /** The pane is widened for the editor, and the way to widen it or give the width back. */
  wide?: boolean;
  onWide?: (wide: boolean) => void;
  /** Opened by "View personality": the sheet starts on its preview. */
  preview?: boolean;
}) {
  const editor = useInstructionsEditor({ botId, file, connection, visible, announce });
  const { reads, readError, online } = editor;
  const read = reads?.find((each) => each.name === file);
  return (
    <div className="ins" data-testid="instructions-tab">
      <div className="b-subhead">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Back to settings"
          // Leaving unmounts the editor: a save still out would land with no page to settle it.
          disabled={editor.saving}
          onClick={onBack}
        >
          <BackIcon />
        </button>
        <h3 tabIndex={-1} data-bs-focus="">
          {FILE_TITLE[file]}
        </h3>
      </div>
      {editor.missing ? (
        <p role="alert">
          {editor.missing.title} {editor.missing.reason}
        </p>
      ) : (
        <>
          {!online && (
            <p className="b-hint">Connect to {editor.place.where} to read the instructions.</p>
          )}
          {online && !reads && !readError && <p role="status">Loading instructions…</p>}
          {readError && !reads && (
            <p role="alert">
              Couldn't read the instructions. {readError}{" "}
              <button type="button" className="button" onClick={editor.retry}>
                Try again
              </button>
            </p>
          )}
          {read && (
            <Sheet
              read={read}
              editor={editor}
              name={name}
              locked={
                connection.onlyReads
                  ? unmarkedChangeWords(connection)
                  : `Changing ${name}'s instructions needs admin access.`
              }
              wide={wide}
              onWide={onWide}
              // A structured personality on the engine is read first.
              startOnPreview={
                preview ||
                (file === "SOUL.md" &&
                  connection.engine === true &&
                  !read.tooLong &&
                  isJobDocument(read.text.replace(/\n$/, "")))
              }
            />
          )}
          {read && file === "AGENTS.md" && read.guide !== "" && <Guidance text={read.guide} />}
        </>
      )}
    </div>
  );
}

/**
 * Clawtrate's own part of the file: shown, folded, and never a field. Its markers and notice are
 * left out and the rest is drawn as a message's Markdown is; a section out of shape is shown as
 * its text.
 */
function Guidance({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const reading = guideReading(text);
  return (
    <div className="ins-guidance" data-testid="instructions-guidance">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="instructions-guidance-text"
        onClick={() => setOpen(!open)}
      >
        <LockIcon />
        <span>Clawtrate guidance</span>
        <span className="ins-guidance-tag">Read only</span>
        <ChevronIcon className="ins-guidance-chevron" />
      </button>
      {open && (
        <div id="instructions-guidance-text">
          <p>Clawtrate keeps this part of AGENTS.md separate from your edits.</p>
          {reading === null ? <pre>{text.trimEnd()}</pre> : <Markdown text={reading} />}
        </div>
      )}
    </div>
  );
}

/**
 * A file's preview, parsed in the background with the file reader's limits and drawn as a
 * message's Markdown is. One that can't be drawn points to Edit where Edit is offered, and is the
 * file's text where it isn't.
 */
function SheetPreview({ text, editable }: { text: string; editable: boolean }) {
  const result = useMarkdownPreview(text);
  if (!result)
    return (
      <p className="ins-empty" role="status">
        Preparing preview…
      </p>
    );
  if ("tree" in result) return <Markdown text={text} tree={result.tree} />;
  return editable ? (
    <p className="ins-empty" role="status">
      Couldn't show the preview. Choose Edit to read the text.
    </p>
  ) : (
    <pre>{text}</pre>
  );
}

type Editor = ReturnType<typeof useInstructionsEditor>;

/** One file: its name, the field or its text, what its last save came to, Cancel and Save. */
function Sheet({
  read,
  editor,
  name,
  locked,
  wide,
  onWide,
  startOnPreview = false,
}: {
  read: InstructionRead;
  editor: Editor;
  name: string;
  /** Why this connection can't change it, while it can't. */
  locked: string;
  wide: boolean;
  onWide: (wide: boolean) => void;
  startOnPreview?: boolean;
}) {
  const { canEdit, saving, outcomes, needsAdmin, nextDraft } = editor;
  // A file too long to edit is read only in part, and has no preview.
  const [preview, setPreview] = useState(startOnPreview && !read.tooLong);
  const area = useRef<HTMLTextAreaElement>(null);
  const draft = editor.draftOf(read);
  const outcome = outcomes[read.name];
  const unsaved = editor.changed.includes(read);
  const editable = canEdit && !read.tooLong;
  // On a conflict, "Save mine over it" saves over the file as it is now, so the draft is measured
  // against that version: its line endings or Clawtrate's section may have grown.
  const sizedOn = outcome?.kind === "changed" ? outcome.now : draft.base;
  const tooLongError = editable ? editor.tooLongErrorOf(sizedOn, draft.text) : null;
  const id = `ins-${read.name.replace(".", "-")}`;
  const status = sheetStatus({
    canEdit,
    tooLong: read.tooLong,
    unsaved,
    saving,
    saved: outcome?.kind === "written" && outcome.hash === read.hash,
    preview,
  });
  // Save can lose the keyboard when it disables itself, as can the choice it replaces.
  const overwrite = useRef<HTMLButtonElement>(null);
  const reading = useRef<HTMLDivElement>(null);
  const returnFocus = useRef(false);
  useEffect(() => {
    if (!returnFocus.current || saving) return;
    returnFocus.current = false;
    // A quick answer comes before the browser takes the keyboard off the disabled button.
    const at = document.activeElement;
    if (at !== document.body && !at?.matches(":disabled")) return;
    focusNextFrame(() =>
      overwrite.current && !overwrite.current.disabled
        ? overwrite.current
        : (area.current ?? reading.current),
    );
  }, [saving, outcome]);
  const save = () => {
    returnFocus.current = true;
    void editor.saveOne(read.name);
  };
  // Cmd+S or Ctrl+S saves the file whose field has focus.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (editable && unsaved && !saving && outcome?.kind !== "changed" && tooLongError === null)
        save();
    } else if (event.key === "Escape" && preview) {
      event.preventDefault();
      event.stopPropagation();
      setPreview(false);
      focusNextFrame(() => area.current);
    } else if (event.key === "Escape" && wide) {
      // The width goes back before Escape closes anything else.
      event.preventDefault();
      event.stopPropagation();
      onWide(false);
    }
  };
  const shown = draft.text;
  return (
    <section
      className="ins-sheet"
      data-editable={editable || undefined}
      data-testid={`instructions-${read.name}`}
      onKeyDown={onKeyDown}
    >
      <header>
        <PartArt part={read.name} size={33} />
        <div className="ins-title">
          <strong id={`${id}-name`}>{read.name}</strong>
          <span>{FILE_ABOUT[read.name]}</span>
        </div>
        <NextDraft
          show={
            nextDraft &&
            (() => {
              if (!nextDraft()) return false;
              if (editable) setPreview(false);
              return true;
            })
          }
          announce={editor.announce}
          field={() => area.current ?? reading.current}
          busy={saving}
        />
        {editable ? (
          preview ? (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                setPreview(false);
                focusNextFrame(() => area.current);
              }}
            >
              <EditIcon /> Edit
            </button>
          ) : (
            <button
              type="button"
              className="icon-button"
              data-variant="quiet"
              aria-label="Preview formatting"
              title="Preview formatting"
              onClick={() => setPreview(true)}
            >
              <EyeIcon />
            </button>
          )
        ) : (
          // Read only, the preview is the same toggle, pressed while it shows: there is no Edit.
          !read.tooLong && (
            <button
              type="button"
              className="icon-button"
              data-variant="quiet"
              aria-label="Preview formatting"
              aria-pressed={preview}
              title="Preview formatting"
              onClick={() => setPreview(!preview)}
            >
              <EyeIcon />
            </button>
          )
        )}
        <button
          type="button"
          className="icon-button ins-wide"
          data-variant="quiet"
          aria-label={wide ? "Restore width" : "Expand editor"}
          aria-pressed={wide}
          title={wide ? "Restore width (Esc)" : "Expand editor"}
          onClick={() => onWide(!wide)}
        >
          {wide ? <CollapseIcon /> : <ExpandIcon />}
        </button>
      </header>
      {editable && !preview ? (
        <textarea
          ref={area}
          id={id}
          className="ins-text"
          data-keeps-words=""
          aria-label={`Edit ${read.name}`}
          value={shown}
          readOnly={saving}
          spellCheck
          placeholder={
            read.name === "AGENTS.md"
              ? `Tell ${name} how to work…`
              : `Describe ${name}'s tone and style…`
          }
          onChange={(event) => {
            const text = event.target.value;
            // Nothing of theirs is left: the file as it is now, which may have changed meanwhile. A
            // save nobody could read back keeps its Check again.
            if (text === draft.base.text && outcome?.kind !== "unknown")
              return editor.discard(read.name);
            editor.setDraft(read.name, { text, base: draft.base });
            if (outcome?.kind === "written" || outcome?.kind === "failed")
              editor.setOutcomes((current) => ({ ...current, [read.name]: undefined }));
          }}
        />
      ) : (
        <div
          ref={reading}
          className="ins-read"
          tabIndex={0}
          aria-label={`${read.name}, ${preview ? "preview" : "read only"}`}
        >
          {read.tooLong ? (
            <>
              <p className="b-hint">{read.name} is too long to edit here.</p>
              <pre>{read.text}</pre>
            </>
          ) : shown.trim() === "" ? (
            <p className="ins-empty">Nothing written yet.</p>
          ) : preview ? (
            <SheetPreview text={shown} editable={editable} />
          ) : (
            <pre>{shown}</pre>
          )}
        </div>
      )}
      {tooLongError ? (
        <p className="b-field-error" role="alert">
          {tooLongError}
        </p>
      ) : outcome?.kind === "failed" ? (
        <p className="b-field-error" role="alert">
          Couldn't save. {outcome.error} Your text is kept here.
        </p>
      ) : null}
      {outcome?.kind === "unknown" && (
        <Note tone="warn">
          Clawtrate couldn't read {read.name} back: {outcome.error} Your text is kept here. Check
          again only reads it.{" "}
          <button
            type="button"
            className="button"
            data-size="sm"
            onClick={() => void editor.checkAgain(read.name)}
          >
            Check again
          </button>
        </Note>
      )}
      {outcome?.kind === "changed" && (
        <Note tone="warn" testId={`instructions-changed-${read.name}`}>
          <b>
            {read.name} changed on {editor.place.where}{" "}
            {outcome.again ? "again." : "while you were editing."}
          </b>{" "}
          Your text is kept here. {editor.place.Where} now has:
          <pre className="instructions-text">{outcome.now.missing ? "" : outcome.now.text}</pre>
          <span className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              ref={overwrite}
              disabled={
                saving ||
                !canEdit ||
                outcome.now.tooLong ||
                editor.tooLongErrorOf(outcome.now, draft.text) !== null
              }
              onClick={async () => {
                returnFocus.current = true;
                editor.setSaving(true);
                const done = await editor.saveFile(read.name, draft.text, outcome.now, true);
                if (!editor.live.current) return;
                editor.setSaving(false);
                if (done) editor.announce(`${FILE_TITLE[read.name]} saved`);
              }}
            >
              Save mine over it
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={saving}
              onClick={() => editor.discard(read.name)}
            >
              {editor.place.theirs}
            </button>
          </span>
        </Note>
      )}
      {editable ? (
        <footer>
          <span className="ins-status" role="status" data-saved={status === "Saved" || undefined}>
            {status === "Saved" ? <CheckIcon /> : status === "Type to edit" ? <EditIcon /> : null}
            {status}
          </span>
          <button
            type="button"
            className="button"
            data-variant="quiet"
            disabled={!unsaved || saving}
            onClick={() => {
              editor.discard(read.name);
              focusNextFrame(() => area.current);
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            title={`Save changes (${shortcutKeys("⌘S")}${isMac() ? " or Ctrl+S" : ""})`}
            disabled={!unsaved || saving || outcome?.kind === "changed" || tooLongError !== null}
            onClick={save}
          >
            Save
          </button>
        </footer>
      ) : (
        <footer className="ins-lock">
          <LockIcon />
          <span>
            Read only
            {read.tooLong
              ? ""
              : needsAdmin
                ? `. ${locked}`
                : !editor.online
                  ? `. Connect to ${editor.place.where} to change it.`
                  : ""}
          </span>
        </footer>
      )}
    </section>
  );
}

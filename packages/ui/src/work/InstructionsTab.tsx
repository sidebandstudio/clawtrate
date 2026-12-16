// The Work pane's Instructions tab: the bot's AGENTS.md in an editor a person types in and saves,
// with what Clawtrate keeps of the file itself shown apart and read only, then its Personality
// (SOUL.md) and Memory a press away. It edits through the same drafts and saves as the bot's
// Settings page (`useInstructionsEditor`): a draft outlives the pane and the window, and a save is
// held to the file as it was read, so a file changed elsewhere is shown, never overwritten unasked.
// A file's preview is parsed in the background, with the file reader's limits, for anyone who can
// read it; a structured personality on the engine, and "View personality" in the bot's Settings,
// open Personality on it.

import {
  guideReading,
  isJobDocument,
  type ConnectionState,
  type HostInfo,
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
import { Markdown } from "../Markdown.tsx";
import { BotMemory } from "../memory/BotMemory.tsx";
import { FILE_TITLE, useInstructionsEditor } from "../bots/Instructions.tsx";
import { GrantedBar, Note } from "../bots/parts.tsx";
import { useMarkdownPreview } from "../bots/Personality.tsx";
import agentsArt from "./art/agents.svg";
import memoryArt from "./art/memory.svg";
import personalityArt from "./art/personality.svg";

/** The line under each file's name. */
export const FILE_ABOUT: Record<InstructionFile, string> = {
  "AGENTS.md": "Applies to all tasks",
  "SOUL.md": "Tone and style",
};

/** Each part's picture: a clipboard for AGENTS.md, masks for Personality, a book for Memory. */
export const PART_ART = {
  "AGENTS.md": agentsArt,
  "SOUL.md": personalityArt,
  memory: memoryArt,
} as const;

/** A part's picture, beside its name; it adds nothing a screen reader says. */
function PartArt({ part, size }: { part: keyof typeof PART_ART; size: number }) {
  return (
    <img
      className="ins-art"
      src={PART_ART[part]}
      alt=""
      width={size}
      height={size}
      draggable={false}
    />
  );
}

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

type Sub = "SOUL.md" | "memory" | null;

export function InstructionsTab({
  botId,
  name,
  connection,
  info,
  visible,
  announce,
  wide = false,
  onWide = () => {},
  personality = 0,
}: {
  botId: string;
  name: string;
  connection: ConnectionState;
  info: HostInfo;
  visible: boolean;
  announce: (text: string) => void;
  /** The pane is widened for the editor, and the way to widen it or give the width back. */
  wide?: boolean;
  onWide?: (wide: boolean) => void;
  /**
   * "View personality" in the bot's Settings: each new number is one press, which opens
   * Personality on its preview. A number the tab was drawn with is never acted on.
   */
  personality?: number;
}) {
  const editor = useInstructionsEditor({ botId, connection, info, visible, announce });
  const [sub, setSub] = useState<Sub>(null);
  // The press Personality was opened by, while it stands: its sheet opens on the preview.
  const [asked, setAsked] = useState(0);
  const [seen, setSeen] = useState(personality);
  if (personality !== seen) {
    setSeen(personality);
    setAsked(personality);
    setSub("SOUL.md");
  }
  const subTitle = useRef<HTMLHeadingElement>(null);
  const opener = useRef<Sub>(null);
  const rows = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (sub !== null) subTitle.current?.focus();
    else if (opener.current !== null) {
      rows.current?.querySelector<HTMLElement>(`[data-open="${opener.current}"]`)?.focus();
      opener.current = null;
    }
  }, [sub, asked]);
  // Back is always to the list, with focus on the row of what was open, however it was opened.
  const back = () => {
    opener.current = sub;
    setAsked(0);
    setSub(null);
  };

  if (editor.missing && sub !== "memory")
    return (
      <div className="ins" data-testid="instructions-tab">
        <p role="alert">
          {editor.missing.title} {editor.missing.reason}
        </p>
      </div>
    );

  if (sub === "memory")
    return (
      <div className="ins" data-testid="instructions-tab">
        <BotMemory
          botId={botId}
          missingFolder={editor.missing}
          name={name}
          connection={connection}
          info={info}
          visible={visible}
          announce={announce}
          onBack={back}
        />
      </div>
    );

  const { reads, readError, online } = editor;
  const agents = reads?.find((read) => read.name === "AGENTS.md");
  const soul = reads?.find((read) => read.name === "SOUL.md");
  const body = (
    <>
      {editor.granted && <GrantedBar />}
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
    </>
  );

  if (sub === "SOUL.md")
    return (
      <div className="ins" data-testid="instructions-tab">
        <div className="ins-subhead">
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            aria-label="Back to instructions"
            title="Back"
            onClick={back}
          >
            <BackIcon />
          </button>
          <h3 ref={subTitle} tabIndex={-1}>
            Personality
          </h3>
        </div>
        {body}
        {soul && (
          <Sheet
            // Each press of "View personality" opens the sheet afresh, on its preview.
            key={asked}
            read={soul}
            editor={editor}
            name={name}
            wide={wide}
            onWide={onWide}
            // A structured personality on the engine is read first, as Settings showed it.
            startOnPreview={
              asked !== 0 ||
              (connection.engine === true &&
                !soul.tooLong &&
                isJobDocument(soul.text.replace(/\n$/, "")))
            }
          />
        )}
      </div>
    );

  return (
    <div className="ins" data-testid="instructions-tab">
      {body}
      {agents && <Sheet read={agents} editor={editor} name={name} wide={wide} onWide={onWide} />}
      {agents && agents.guide !== "" && <Guidance text={agents.guide} />}
      {reads && (
        <div className="ins-links" ref={rows}>
          <button
            type="button"
            className="ins-link"
            data-open="SOUL.md"
            onClick={() => setSub("SOUL.md")}
          >
            <PartArt part="SOUL.md" size={31} />
            <span className="ins-link-name">Personality</span>
            <span className="ins-link-tail">
              {soul && editor.changed.includes(soul) ? "Draft" : "SOUL.md"}
            </span>
            <ChevronIcon />
          </button>
          <button
            type="button"
            className="ins-link"
            data-open="memory"
            onClick={() => setSub("memory")}
          >
            <PartArt part="memory" size={31} />
            <span className="ins-link-name">Memory</span>
            <span className="ins-link-tail">MEMORY.md</span>
            <ChevronIcon />
          </button>
        </div>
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
  wide,
  onWide,
  startOnPreview = false,
}: {
  read: InstructionRead;
  editor: Editor;
  name: string;
  wide: boolean;
  onWide: (wide: boolean) => void;
  startOnPreview?: boolean;
}) {
  const { canEdit, saving, outcomes, needsAdmin } = editor;
  // A file too long to edit is read only in part, and has no preview.
  const [preview, setPreview] = useState(startOnPreview && !read.tooLong);
  const area = useRef<HTMLTextAreaElement>(null);
  const draft = editor.draftOf(read);
  const outcome = outcomes[read.name];
  const unsaved = editor.changed.includes(read);
  const editable = canEdit && !read.tooLong;
  const tooLongError = editable ? editor.tooLongErrorOf(draft.base, draft.text) : null;
  const id = `ins-${read.name.replace(".", "-")}`;
  const status = sheetStatus({
    canEdit,
    tooLong: read.tooLong,
    unsaved,
    saving,
    saved: outcome?.kind === "written",
    preview,
  });
  const save = () => void editor.saveOne(read.name);
  // Cmd+S or Ctrl+S saves the file whose field has focus.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      if (editable && unsaved && tooLongError === null) save();
    } else if (event.key === "Escape" && preview) {
      event.preventDefault();
      event.stopPropagation();
      setPreview(false);
      requestAnimationFrame(() => area.current?.focus());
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
        {editable ? (
          preview ? (
            <button
              type="button"
              className="button"
              data-size="sm"
              onClick={() => {
                setPreview(false);
                requestAnimationFrame(() => area.current?.focus());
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
            editor.setDraft(read.name, { text: event.target.value, base: draft.base });
            if (outcome?.kind === "written" || outcome?.kind === "failed")
              editor.setOutcomes((current) => ({ ...current, [read.name]: undefined }));
          }}
        />
      ) : (
        <div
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
              disabled={
                saving ||
                !canEdit ||
                outcome.now.tooLong ||
                editor.tooLongErrorOf(outcome.now, draft.text) !== null
              }
              onClick={async () => {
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
              onClick={() => {
                editor.setDraft(read.name, { text: outcome.now.text, base: outcome.now });
                editor.setOutcomes((current) => ({ ...current, [read.name]: undefined }));
              }}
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
              requestAnimationFrame(() => area.current?.focus());
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="button"
            data-variant="primary"
            title="Save changes (⌘S or Ctrl+S)"
            disabled={!unsaved || saving || tooLongError !== null}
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
                ? `. Changing ${name}'s instructions needs admin access.`
                : !editor.online
                  ? `. Connect to ${editor.place.where} to change it.`
                  : ""}
          </span>
        </footer>
      )}
    </section>
  );
}

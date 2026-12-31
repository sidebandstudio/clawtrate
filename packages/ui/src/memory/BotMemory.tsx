import {
  gatewayStamp,
  ROOT_MEMORY,
  type ConnectionState,
  type GatewayStamp,
  type MemoryDocument,
  type MemoryList as MemoryNotesList,
} from "@clawtrate/core";
import {
  addMemoryItem,
  changeMemoryItem,
  memoryItems,
  memoryItemSource,
  type MemoryItem,
} from "@clawtrate/engine/memory-items";
import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { NOTHING_SAVED } from "./memory-groups.ts";
import { useBridge } from "../bridge.tsx";
import { Confirm } from "../bots/Dialog.tsx";
import { knowsHeading, remembersHeading } from "../bots/file-words.ts";
import { fullDate, machineName } from "../format.ts";
import type { FolderWords } from "../live.ts";
import { BackIcon, ChevronIcon } from "../icons.tsx";
import { InfoCard, InfoTip } from "../InfoTip.tsx";
import { PartArt } from "../work/art/PartArt.tsx";

export function MemoryRow({
  changed = null,
  onOpen,
}: {
  /** Who last changed it. */
  changed?: string | null;
  onOpen: () => void;
}) {
  return (
    <>
      {/* One row that carries the card's name: no label above it (rule 14). */}
      <dl className="facts b-solo">
        <div>
          <button type="button" className="b-open" data-bs="memory" onClick={onOpen}>
            {changed === null ? (
              <span>Memory</span>
            ) : (
              <span className="b-row-main">
                <span>Memory</span>
                <small>{changed}</small>
              </span>
            )}
            <ChevronIcon />
          </button>
        </div>
      </dl>
    </>
  );
}

/** Items and note rows shown before "Show all", and an item's characters before its own. */
export const MEMORY_SHOWN = 10;
export const MEMORY_ITEM_CHARS = 300;

export const memoryInfo = (name: string) =>
  `Changes reach ${name}'s new tasks. A task already open keeps what it had.`;
export { NOTHING_SAVED };

export type Item = { file: MemoryDocument; item: MemoryItem };
export type Draft = {
  path: string;
  text: string;
  item: Item | null;
  /** Where the text was read (`GatewayStamp`): it is saved nowhere else. */
  stamp: GatewayStamp;
};
/** An edit of an item starts from the file's own text of it, not its plain words. */
export const editDraft = (item: Item, stamp: GatewayStamp): Draft => ({
  path: item.file.path,
  text: memoryItemSource(item.file.content, item.item),
  item,
  stamp,
});

/** One root file's first load: a failed read stands alone beside its own file. */
export type RootLoad = { path: string; file: MemoryDocument | null; error: string | null };
export type MemoryData = { root: RootLoad[]; notes: MemoryNotesList };

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const sameItem = (a: Item | null | undefined, b: Item) =>
  a?.file.path === b.file.path && a.file.hash === b.file.hash && a.item.start === b.item.start;

/** An item's text, its long end behind Show all. */
/** `placeholder`: text that stands in for what isn't known yet, set apart wherever it shows. */
export function MemoryText({
  text,
  placeholder,
}: {
  text: string;
  placeholder?: string | undefined;
}) {
  const [all, setAll] = useState(false);
  const long = text.length > MEMORY_ITEM_CHARS;
  // A cut never splits the placeholder: it falls before one the limit would cut through.
  const at = placeholder ? text.lastIndexOf(placeholder, MEMORY_ITEM_CHARS - 1) : -1;
  const cut =
    placeholder && at !== -1 && at + placeholder.length > MEMORY_ITEM_CHARS
      ? at
      : MEMORY_ITEM_CHARS;
  const shown = long && !all ? `${text.slice(0, cut).trimEnd()}…` : text;
  return (
    <>
      <p>
        {placeholder === undefined
          ? shown
          : shown.split(placeholder).flatMap((piece, index) => [
              index > 0 && (
                <span key={index} className="ctx-placeholder">
                  {placeholder}
                </span>
              ),
              piece,
            ])}
      </p>
      {long && (
        <button
          type="button"
          className="link-button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show less" : "Show all"}
        </button>
      )}
    </>
  );
}

/** A list whose rows past the first few wait behind Show all; the button stays where it was.
 * `facts`: rows that open something (`dl.facts`), not items. */
export function MemoryList<T>(
  props: { facts?: boolean } & (
    | { rows: ReactNode[] }
    | { items: T[]; row: (item: T) => ReactNode }
  ),
) {
  const [all, setAll] = useState(false);
  const { facts } = props;
  const count = "rows" in props ? props.rows.length : props.items.length;
  const end = all ? count : MEMORY_SHOWN;
  const shown =
    "rows" in props ? props.rows.slice(0, end) : props.items.slice(0, end).map(props.row);
  return (
    <>
      {facts ? <dl className="facts">{shown}</dl> : <ul className="memory-items">{shown}</ul>}
      {count > MEMORY_SHOWN && (
        <button
          type="button"
          className="link-button"
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show fewer" : `Show all ${count}`}
        </button>
      )}
    </>
  );
}

/** The page's head: Back, its name and the "i" that says when a change takes effect. */
export function MemoryHead({
  name,
  info = memoryInfo(name),
  title,
  busy,
  onBack,
}: {
  name: string;
  info?: string;
  title?: Ref<HTMLHeadingElement> | undefined;
  busy: boolean;
  onBack: () => void;
}) {
  return (
    <>
      <div className="b-subhead">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Back to settings"
          onClick={onBack}
          disabled={busy}
        >
          <BackIcon />
        </button>
        <PartArt part="memory" size={33} />
        <h3 ref={title} tabIndex={-1}>
          {name}'s memory
        </h3>
        <InfoTip id="memory-info" about={`${name}'s memory`} />
      </div>
      <InfoCard id="memory-info">{info}</InfoCard>
    </>
  );
}

/** What the memory page draws from what it holds; `BotMemory` holds it. */
export function MemoryView({
  name,
  missingFolder,
  where,
  online,
  canEdit,
  busy,
  data,
  note,
  readingNote,
  draft,
  changed,
  actionError,
  deleting,
  title,
  editor,
  on,
}: {
  name: string;
  missingFolder?: FolderWords | undefined;
  /** The machine the bot lives on. */
  where: string;
  online: boolean;
  canEdit: boolean;
  busy: boolean;
  data: MemoryData | null;
  note: MemoryDocument | null;
  readingNote: boolean;
  draft: Draft | null;
  /** The file a draft began from changed since. */
  changed: boolean;
  actionError: string | null;
  deleting: Item | null;
  title?: Ref<HTMLHeadingElement>;
  editor?: Ref<HTMLTextAreaElement>;
  on: {
    back: () => void;
    retry: () => void;
    openNote: (path: string) => void;
    edit: (item: Item) => void;
    add: (path: string) => void;
    text: (text: string) => void;
    cancel: () => void;
    save: () => void;
    remove: (item: Item) => void;
    keep: () => void;
    confirmRemove: () => void;
  };
}) {
  const locked = busy || !!missingFolder;
  const form = (current: Draft) => (
    <form
      className="b-note memory-item"
      onSubmit={(event) => {
        event.preventDefault();
        if (canEdit && !locked && !changed && current.text.trim()) on.save();
      }}
    >
      <label>
        Memory text
        <textarea
          className="input"
          ref={editor}
          readOnly={locked}
          required
          rows={4}
          value={current.text}
          onChange={(event) => on.text(event.target.value)}
        />
      </label>
      {changed && (
        <p role="status">{name}'s memory changed while you were editing. Your text is kept here.</p>
      )}
      {actionError && <p role="alert">{actionError}</p>}
      <div className="b-actions">
        <button type="button" className="button" disabled={busy} onClick={on.cancel}>
          Cancel
        </button>
        <button
          type="submit"
          className="button"
          data-variant="primary"
          disabled={locked || !canEdit || changed || !current.text.trim()}
        >
          Save memory
        </button>
      </div>
    </form>
  );

  const row = (entry: Item, editable: boolean) =>
    editable && sameItem(draft?.item, entry) ? (
      <li key={`${entry.file.path}:${entry.item.start}`}>{form(draft!)}</li>
    ) : (
      <li className="b-note memory-item" key={`${entry.file.path}:${entry.item.start}`}>
        <MemoryText text={entry.item.text} />
        {editable && canEdit && (
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={locked || draft !== null}
              onClick={() => on.edit(entry)}
            >
              Edit
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={locked || draft !== null}
              onClick={() => on.remove(entry)}
            >
              Delete
            </button>
          </div>
        )}
      </li>
    );

  const part = (path: string, heading: string, add: string, extra?: ReactNode, more = false) => {
    const load = data?.root.find((entry) => entry.path === path);
    const items = load?.file
      ? memoryItems(load.file.content).map((item) => ({ file: load.file!, item }))
      : [];
    const addButton = canEdit && !draft && load?.file && (
      <button
        type="button"
        className="button"
        data-size="sm"
        aria-label={add}
        disabled={locked}
        onClick={() => on.add(path)}
      >
        Add
      </button>
    );
    // Nothing in it yet: one card row, its state and its Add (rule 12).
    const empty = !load?.error && items.length === 0 && !more;
    return (
      <section key={path}>
        <h4 className="b-group">{heading}</h4>
        {changed && draft?.item?.file.path === path && form(draft)}
        {load?.error ? (
          <p role="alert">
            Couldn't read this. {load.error}{" "}
            <button type="button" className="button" onClick={on.retry}>
              Try again
            </button>
          </p>
        ) : items.length > 0 ? (
          <MemoryList rows={items.map((entry) => row(entry, true))} />
        ) : (
          empty && (
            <div className="facts m-empty">
              <div>
                <span>{NOTHING_SAVED}</span>
                {!(draft && !draft.item && draft.path === path) && addButton}
              </div>
            </div>
          )
        )}
        {extra}
        {draft && !draft.item && draft.path === path ? form(draft) : !empty && addButton}
      </section>
    );
  };

  const notes = data?.notes;
  const noteRows = (notes?.files ?? []).map((file) => (
    <div key={file.path}>
      <button
        type="button"
        className="b-open"
        disabled={!online || readingNote || busy || draft !== null}
        onClick={() => on.openNote(file.path)}
      >
        {file.modifiedAt === null ? "Saved earlier" : `Saved ${fullDate(file.modifiedAt)}`}
        <ChevronIcon />
      </button>
    </div>
  ));

  return (
    <div data-testid="memory-page">
      {missingFolder && (
        <p role="alert">
          {missingFolder.title} {missingFolder.reason}
        </p>
      )}
      <MemoryHead name={name} title={title} busy={busy} onBack={on.back} />
      {!online && <p className="b-hint">Connect to {where} to read memory.</p>}
      {online && !missingFolder && !data && <p role="status">Loading memory…</p>}
      {data && (
        <>
          {part("USER.md", knowsHeading(name), `Add something ${name} knows about you`)}
          {part(
            "MEMORY.md",
            remembersHeading(name),
            `Add something ${name} remembers`,
            <>
              {notes?.notesError && (
                <p className="b-hint">Couldn't read older notes. {notes.notesError}</p>
              )}
              {noteRows.length > 0 && <MemoryList rows={noteRows} facts />}
              {readingNote && <p role="status">Reading…</p>}
              {note && (
                <MemoryList
                  rows={memoryItems(note.content).map((item) => row({ file: note, item }, false))}
                />
              )}
            </>,
            (notes?.files.length ?? 0) > 0 || !!notes?.notesError,
          )}
        </>
      )}
      {actionError && !draft && <p role="alert">{actionError}</p>}
      {deleting && (
        <Confirm
          title="Delete this memory?"
          text={<>“{deleting.item.text}” will be removed. Past conversations stay as they are.</>}
          action="Delete"
          busy={locked}
          onCancel={on.keep}
          onAction={on.confirmRemove}
        />
      )}
    </div>
  );
}

export function BotMemory({
  botId,
  missingFolder,
  name,
  connection,
  announce,
  onBack,
  visible,
}: {
  connection: ConnectionState;
  botId: string;
  missingFolder: FolderWords | undefined;
  visible: boolean;
  name: string;
  announce: (message: string) => void;
  onBack: () => void;
}) {
  const bridge = useBridge();
  const title = useRef<HTMLHeadingElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [data, setData] = useState<MemoryData | null>(null);
  const [note, setNote] = useState<MemoryDocument | null>(null);
  const [readingNote, setReadingNote] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [deleting, setDeleting] = useState<{ item: Item; stamp: GatewayStamp } | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [actionError, setActionError] = useState<string | null>(null);
  const online = connection.status === "connected";
  const canEdit = online && connection.canManage;

  useEffect(() => title.current?.focus(), []);
  const editing = draft !== null;
  useEffect(() => editor.current?.focus(), [editing]);
  useEffect(() => {
    if (!online || !visible || missingFolder) return;
    let active = true;
    void Promise.all([
      // Each root file stands alone: one failing read keeps the other usable.
      Promise.all(
        ROOT_MEMORY.map(async (path): Promise<RootLoad> => {
          try {
            return {
              path,
              file: await bridge.invoke({ type: "readMemory", botId, path }),
              error: null,
            };
          } catch (error) {
            return { path, file: null, error: errorText(error) };
          }
        }),
      ),
      // The notes list stands alone too; its own failure keeps the roots usable.
      bridge
        .invoke({ type: "listMemory", botId })
        .catch((error: unknown) => ({ files: [], notesError: errorText(error), truncated: false })),
    ]).then(([root, notes]) => {
      if (active) setData({ root, notes });
    });
    return () => {
      active = false;
    };
  }, [bridge, botId, online, revision, visible, connection.connectedAt, missingFolder]);

  // An edit that began from an older revision of its file: the gateway would refuse it.
  const file = draft?.item?.file;
  const now = file && data?.root.find((entry) => entry.path === file.path)?.file;
  const changed = !!file && !!data && (now?.hash ?? null) !== file.hash;

  async function openNote(path: string) {
    setNote(null);
    setReadingNote(true);
    setActionError(null);
    try {
      setNote(await bridge.invoke({ type: "readMemory", botId, path }));
    } catch (error) {
      setActionError(errorText(error));
    } finally {
      setReadingNote(false);
    }
  }

  async function save(path: string, text: string | null, item: Item | null, stamp: GatewayStamp) {
    const current = item?.file ?? data?.root.find((entry) => entry.path === path)?.file ?? null;
    const before = current?.content ?? "";
    const content = item
      ? changeMemoryItem(before, item.item, text)
      : addMemoryItem(before, text ?? "");
    setBusy(true);
    setActionError(null);
    try {
      await bridge.invoke({
        type: "writeMemory",
        botId,
        path,
        stamp,
        expectedHash: current?.hash ?? null,
        content,
      });
      setDraft(null);
      setDeleting(null);
      setRevision((value) => value + 1);
      announce(text === null ? "Memory deleted" : "Memory saved");
    } catch (error) {
      setDeleting(null);
      setActionError(errorText(error));
      setRevision((value) => value + 1);
    } finally {
      setBusy(false);
    }
  }

  return (
    <MemoryView
      name={name}
      missingFolder={missingFolder}
      where={machineName(connection)}
      online={online}
      canEdit={canEdit}
      busy={busy}
      data={data}
      note={note}
      readingNote={readingNote}
      draft={draft}
      changed={changed}
      actionError={actionError}
      deleting={deleting?.item ?? null}
      title={title}
      editor={editor}
      on={{
        back: onBack,
        retry: () => setRevision((value) => value + 1),
        openNote: (path) => void openNote(path),
        edit: (item) => {
          setActionError(null);
          setDraft(editDraft(item, gatewayStamp(connection)));
        },
        add: (path) => {
          setActionError(null);
          setDraft({ path, text: "", item: null, stamp: gatewayStamp(connection) });
        },
        text: (text) => setDraft((current) => current && { ...current, text }),
        cancel: () => {
          setDraft(null);
          setActionError(null);
        },
        save: () => {
          if (draft) void save(draft.path, draft.text, draft.item, draft.stamp);
        },
        remove: (item) => setDeleting({ item, stamp: gatewayStamp(connection) }),
        keep: () => {
          if (!busy) setDeleting(null);
        },
        confirmRemove: () => {
          if (deleting) void save(deleting.item.file.path, null, deleting.item, deleting.stamp);
        },
      }}
    />
  );
}

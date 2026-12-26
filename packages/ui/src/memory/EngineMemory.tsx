// A bot's memory on the engine: every item the engine lists, in three groups, each with who saved
// it and when. An item is edited in place, forgotten with Undo, or added to About you or the bot's
// own group, each through the engine's items, saved as the person's. `useMemoryItems` holds the list
// and what is done in it; Settings' page about the person (`AboutYouPage`) shows the profile with it.

import {
  gatewayStamp,
  type ConnectionState,
  type MemoryEntry,
  type MemoryFile,
  type MemoryItems,
  type MemoryScope,
  type MemoryUnread,
} from "@clawtrate/core";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { usePageDraft, type DraftKind } from "../bots/page-drafts.ts";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { machineName } from "../format.ts";
import type { FolderWords } from "../live.ts";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import { PlusIcon } from "../icons.tsx";
import { PageAction } from "../settings/parts.tsx";
import { MemoryHead, MemoryList, MemoryText, NOTHING_SAVED } from "./BotMemory.tsx";
import { BotNotes, NotePage } from "./BotNotes.tsx";
import { ContextPreview } from "./ContextPreview.tsx";
import {
  forgotLine,
  ABOUT_YOU,
  ABOUT_YOU_LINE,
  botGroupLine,
  conversationLine,
  memoryGroups,
  memorySourceLine,
  profileOffLine,
  readingStops,
  readsToHere,
  remembersGroup,
  THIS_CONVERSATION,
  tooLongLine,
  type MemoryNames,
} from "./memory-groups.ts";

/** An edit keeps the item it began from: listed again without it, its form stays with the text. */
type Draft = { item: MemoryEntry; text: string } | { scope: "personal" | "bot"; text: string };

const isItem = (value: unknown): value is MemoryEntry => {
  const item = value as Partial<MemoryEntry> | null | undefined;
  return (
    typeof item?.id === "string" && typeof item.scope === "string" && typeof item.text === "string"
  );
};
/** The memory being written, kept until it is saved or cancelled. */
const MEMORY_DRAFT: DraftKind<Draft | null> = {
  page: "memory",
  blank: null,
  typed: (draft) => draft !== null && draft.text !== ("item" in draft ? draft.item.text : ""),
  parse: ({ item, scope, text }) =>
    typeof text !== "string"
      ? null
      : isItem(item)
        ? { item, text }
        : scope === "personal" || scope === "bot"
          ? { scope, text }
          : null,
};
/** An About you memory being written: kept apart, since it isn't shown while the bot doesn't use it. */
export const ABOUT_YOU_DRAFT: DraftKind<Draft | null> = { ...MEMORY_DRAFT, page: "about-you" };
const isAboutYou = (draft: Draft) =>
  ("item" in draft ? draft.item.scope : draft.scope) === "personal";

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** An item as a notice names it: its first words. */

/**
 * The engine's items of a bot's memory, or of the person's profile alone (`botId` null), and what a
 * person does with them: edit, forget with Undo, add. `draft` is the memory being written and
 * `slotOf` changes where it is kept.
 */
export function useMemoryItems({
  botId,
  missingFolder,
  connection,
  announce,
  visible,
  draft,
  slotOf,
  changedLine,
  onList,
}: {
  connection: ConnectionState;
  botId: string | null;
  missingFolder?: FolderWords | undefined;
  visible: boolean;
  announce: (message: string) => void;
  draft: Draft | null;
  slotOf: (draft: Draft) => (next: (was: Draft | null) => Draft | null) => void;
  /** Said over an edit whose item changed meanwhile. */
  changedLine: string;
  /** Each list as it is read; null when it couldn't be. */
  onList?: (list: MemoryItems | null) => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const notices = useActionRunner(announce);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [items, setItems] = useState<MemoryEntry[] | null>(null);
  // The files the engine couldn't read: each says so in its own group, the others stay usable.
  const [unread, setUnread] = useState<MemoryUnread[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setDraft = (next: Draft) => slotOf(next)(() => next);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const online = connection.status === "connected";
  const canEdit = online && connection.canManage;
  // A missing folder keeps every change shown but unusable, and the page says why.
  const locked = busy || !!missingFolder;
  const names: MemoryNames = {
    bot: (id) => state.bots.find((bot) => bot.id === id)?.name ?? null,
    task: (id) =>
      Object.values(state.tasksByBot)
        .flat()
        .find((task) => task.key === id)?.title ?? null,
  };

  const editing = draft && slotOf(draft);
  useEffect(() => editor.current?.focus(), [editing]);
  // Saved or cancelled, the form takes the keyboard with it: back to the button at the title, which
  // couldn't be pressed meanwhile.
  const titleButton = useRef<HTMLButtonElement>(null);
  const adding = draft !== null && "scope" in draft;
  useEffect(
    () => () => {
      const button = adding && titleButton.current;
      if (button && document.activeElement === document.body) button.focus();
    },
    [adding],
  );
  useEffect(() => {
    if (!online || !visible || missingFolder) return;
    let active = true;
    const read =
      botId === null
        ? bridge.invoke({ type: "listProfileItems" })
        : bridge.invoke({ type: "listMemoryItems", botId });
    read.then(
      (list) => {
        if (!active) return;
        setItems(list.items);
        setUnread(list.unread);
        setLoadError(null);
        onList?.(list);
      },
      (error: unknown) => {
        if (!active) return;
        setLoadError(errorText(error));
        // The profile may be refused where it was shown before: nothing of it stays.
        if (botId === null) setItems(null);
        onList?.(null);
      },
    );
    return () => {
      active = false;
    };
  }, [bridge, botId, online, revision, visible, connection.connectedAt, missingFolder, onList]);

  async function write(run: () => Promise<void>, said: string): Promise<boolean> {
    setBusy(true);
    setActionError(null);
    try {
      await run();
      announce(said);
      return true;
    } catch (error) {
      setActionError(errorText(error));
      return false;
    } finally {
      setBusy(false);
      setRevision((value) => value + 1);
    }
  }

  const add = (scope: MemoryScope, text: string, taskId?: string): Promise<void> =>
    botId === null
      ? bridge.invoke({ type: "addProfileItem", text, stamp: gatewayStamp(connection) })
      : bridge.invoke({
          type: "addMemoryItem",
          botId,
          scope,
          ...(taskId === undefined ? {} : { taskId }),
          text,
          stamp: gatewayStamp(connection),
        });
  const change = (id: string, text: string | null): Promise<void> =>
    botId === null
      ? bridge.invoke({ type: "changeProfileItem", id, text, stamp: gatewayStamp(connection) })
      : bridge.invoke({
          type: "changeMemoryItem",
          botId,
          id,
          text,
          stamp: gatewayStamp(connection),
        });

  async function save(current: Draft) {
    const text = current.text.trim();
    const done = await write(
      () => ("item" in current ? change(current.item.id, text) : add(current.scope, text)),
      "Memory saved",
    );
    if (done) slotOf(current)((was) => (was === current ? null : was));
  }

  async function forget(item: MemoryEntry) {
    if (!(await write(() => change(item.id, null), "Memory forgotten"))) return;
    notices.tell({
      tone: "info",
      text: forgotLine(item.text),
      action: {
        label: "Undo",
        undo: true,
        // Put back as the person's: the engine keeps no source for a removed item.
        onSelect: () => void write(() => add(item.scope, item.text, item.taskId), "Memory saved"),
      },
    });
  }

  const form = (current: Draft, changed = false) => (
    <form
      className="b-note memory-item"
      data-keeps-words=""
      onSubmit={(event) => {
        event.preventDefault();
        if (!locked && current.text.trim()) void save(current);
      }}
    >
      <label>
        Memory text
        <textarea
          className="input"
          ref={editor}
          readOnly={locked}
          required
          rows={3}
          value={current.text}
          onChange={(event) => setDraft({ ...current, text: event.target.value })}
        />
      </label>
      {changed && <p role="status">{changedLine}</p>}
      {actionError && <p role="alert">{actionError}</p>}
      <div className="b-actions">
        <button
          type="button"
          className="button"
          disabled={busy}
          onClick={() => {
            slotOf(current)(() => null);
            setActionError(null);
          }}
        >
          Cancel
        </button>
        <button
          type="submit"
          className="button"
          data-variant="primary"
          disabled={locked || !current.text.trim()}
        >
          Save memory
        </button>
      </div>
    </form>
  );

  const row = (item: MemoryEntry) =>
    draft && "item" in draft && draft.item.id === item.id ? (
      <li key={item.id}>{form(draft)}</li>
    ) : (
      <li className="b-note memory-item" key={item.id}>
        <MemoryText text={item.text} />
        <small>{memorySourceLine(item, names)}</small>
        {canEdit && !item.cantChange && (
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={locked || draft !== null}
              onClick={() => {
                setActionError(null);
                setDraft({ item, text: item.text });
              }}
            >
              Edit
            </button>
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={locked || draft !== null}
              onClick={() => void forget(item)}
            >
              Forget
            </button>
          </div>
        )}
      </li>
    );

  /** The open edit of an item of this list that is no longer in it, kept at the list's head. */
  const kept = (list: MemoryEntry[], belongs: (item: MemoryEntry) => boolean) =>
    draft &&
    "item" in draft &&
    belongs(draft.item) &&
    !list.some((item) => item.id === draft.item.id) &&
    form(draft, true);

  /** Why the group's files couldn't be read, with Try again; nothing when they all were. */
  const couldnt = (files: MemoryUnread[]) =>
    files.length > 0 && (
      <p role="alert">
        Couldn't read this. {[...new Set(files.map((file) => file.reason))].join(" ")}{" "}
        <button type="button" className="button" onClick={() => setRevision((v) => v + 1)}>
          Try again
        </button>
      </p>
    );

  /**
   * One group: its heading (null under a page's title that says it), who sees it, its items, and its
   * Add when it takes new ones.
   */
  const group = (
    key: string,
    heading: string | null,
    line: string,
    list: MemoryEntry[],
    /** `atTitle`: its button stands at the page's title, with `label` as its words. */
    scope?: { scope: "personal" | "bot"; label: string; atTitle?: boolean },
    rowOf = row,
  ): ReactNode => {
    const adding = scope && draft && "scope" in draft && draft.scope === scope.scope;
    const failed = unread.filter((file) => file.scope === key);
    const begin = () => {
      setActionError(null);
      setDraft({ scope: scope!.scope, text: "" });
    };
    const addButton = scope && !scope.atTitle && canEdit && !draft && (
      <button
        type="button"
        className="button"
        data-size="sm"
        aria-label={scope.label}
        disabled={locked}
        onClick={begin}
      >
        Add
      </button>
    );
    return (
      <section key={key} data-group={key}>
        {scope?.atTitle && canEdit && failed.length === 0 && (
          <PageAction>
            <button
              ref={titleButton}
              type="button"
              className="button"
              data-variant="primary"
              disabled={locked || draft !== null}
              onClick={begin}
            >
              <PlusIcon />
              {scope.label}
            </button>
          </PageAction>
        )}
        {heading !== null && <h4 className="b-group">{heading}</h4>}
        <p className="b-hint">{line}</p>
        {couldnt(failed)}
        {kept(list, (item) => item.scope === key)}
        {list.length > 0 ? (
          <MemoryList rows={list.map(rowOf)} />
        ) : (
          !adding &&
          failed.length === 0 && (
            <div className="facts m-empty">
              <div>
                <span>{NOTHING_SAVED}</span>
                {addButton}
              </div>
            </div>
          )
        )}
        {adding ? form(draft) : list.length > 0 && addButton}
      </section>
    );
  };

  /** What stands over the groups: a forgotten item's Undo, and why there is no list. */
  const head = (
    <>
      {notices.notice && (
        <RailNoticeLine
          notice={
            missingFolder && notices.notice.action
              ? { ...notices.notice, action: { ...notices.notice.action, disabled: true } }
              : notices.notice
          }
          dismiss={notices.dismiss}
          onHold={notices.hold}
        />
      )}
      {!online && <p className="b-hint">Connect to {machineName(connection)} to read memory.</p>}
      {loadError && (
        <p role="alert">
          Couldn't read this. {loadError}{" "}
          <button type="button" className="button" onClick={() => setRevision((v) => v + 1)}>
            Try again
          </button>
        </p>
      )}
      {online && !missingFolder && !items && !loadError && <p role="status">Loading memory…</p>}
    </>
  );
  const foot = actionError && !draft && <p role="alert">{actionError}</p>;
  return { items, unread, names, busy, head, foot, group, kept, couldnt, row };
}

export function EngineMemory({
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
  const state = useClawtrateState();
  const title = useRef<HTMLHeadingElement>(null);
  const [botDraft, changeBotDraft] = usePageDraft(MEMORY_DRAFT, connection, botId);
  const [yourDraft, changeYourDraft] = usePageDraft(ABOUT_YOU_DRAFT, connection, botId);
  const [previewing, setPreviewing] = useState(false);
  const [note, setNote] = useState<MemoryFile | null>(null);
  // The row a note was opened from, which has the focus again after it.
  const noteRow = useRef<HTMLElement | null>(null);
  const usesProfile = state.bots.find((bot) => bot.id === botId)?.usesProfile !== false;
  // About you isn't shown while the bot doesn't use it, so a draft kept for it isn't open then. It
  // is again once the bot does, after any memory begun meanwhile is saved or cancelled.
  const draft = botDraft ?? (usesProfile ? yourDraft : null);
  const { items, unread, names, busy, head, foot, group, kept, couldnt, row } = useMemoryItems({
    botId,
    missingFolder,
    connection,
    announce,
    visible,
    draft,
    slotOf: (draft) => (isAboutYou(draft) ? changeYourDraft : changeBotDraft),
    changedLine: `${name}'s memory changed while you were editing. Your text is kept here.`,
  });

  // Back from Preview context too.
  useEffect(() => title.current?.focus(), [previewing]);
  useEffect(() => {
    if (note !== null || noteRow.current === null) return;
    noteRow.current.focus();
    // Gone, or not to be pressed while offline.
    if (document.activeElement !== noteRow.current) title.current?.focus();
  }, [note]);

  if (previewing)
    return (
      <ContextPreview
        botId={botId}
        name={name}
        connection={connection}
        onBack={() => setPreviewing(false)}
      />
    );

  const groups = items && memoryGroups(items, usesProfile);
  const stops = groups && readingStops(groups);
  const tooLong = !!stops && stops.size > 0;
  /** An item's row, under the line where the bot's reading stops when it stops before it. */
  const rowOf = (item: MemoryEntry) =>
    stops?.has(item) ? (
      <Fragment key={item.id}>
        <li className="memory-stop">{readsToHere(name)}</li>
        {row(item)}
      </Fragment>
    ) : (
      row(item)
    );
  // A conversation whose last note was changed elsewhere while being edited keeps its edit.
  const editedTask = draft && "item" in draft ? draft.item.taskId : undefined;
  // So does one whose notes couldn't be read, which says so under its name.
  const unreadTasks = unread.flatMap((file) => (file.taskId === undefined ? [] : [file.taskId]));
  for (const taskId of [editedTask, ...unreadTasks])
    if (groups && taskId && !groups.tasks.some((each) => each.taskId === taskId))
      groups.tasks.push({ taskId, items: [] });
  const page = (
    // Kept while a note is open, so the list is as it was after it.
    <div data-testid="memory-page" hidden={note !== null}>
      {missingFolder && (
        <p role="alert">
          {missingFolder.title} {missingFolder.reason}
        </p>
      )}
      <MemoryHead name={name} title={title} busy={busy} onBack={onBack} />
      {!missingFolder && (
        <p>
          {tooLong && `${tooLongLine(name)} `}
          <button
            type="button"
            className="link-button"
            disabled={busy}
            onClick={() => setPreviewing(true)}
          >
            Preview context
          </button>
        </p>
      )}
      {head}
      {groups && (
        <>
          {groups.personal ? (
            group(
              "personal",
              ABOUT_YOU,
              ABOUT_YOU_LINE,
              groups.personal,
              { scope: "personal", label: "Add something about you" },
              rowOf,
            )
          ) : (
            <p className="b-hint" data-group="personal">
              {profileOffLine(name)}
            </p>
          )}
          {group(
            "bot",
            remembersGroup(name),
            botGroupLine(name),
            groups.bot,
            { scope: "bot", label: `Add something ${name} remembers` },
            rowOf,
          )}
          {groups.tasks.length > 0 && (
            <section data-group="task">
              <h4 className="b-group">{THIS_CONVERSATION}</h4>
              <p className="b-hint">{conversationLine(name)}</p>
              {groups.tasks.map(({ taskId, items: notes }) => (
                <section key={taskId}>
                  <h5 className="b-group">{names.task(taskId) ?? "A conversation"}</h5>
                  {couldnt(unread.filter((file) => file.taskId === taskId))}
                  {kept(notes, (item) => item.taskId === taskId)}
                  <MemoryList rows={notes.map(rowOf)} />
                </section>
              ))}
            </section>
          )}
          {!missingFolder && (
            <BotNotes
              {...{ botId, name, connection }}
              // Read again after a note: it may have been renamed or deleted meanwhile.
              visible={visible && note === null}
              onRead={() => {
                // The row that had the focus went with the list before.
                if (
                  noteRow.current?.isConnected === false &&
                  document.activeElement === document.body
                )
                  title.current?.focus();
              }}
              onOpen={(open, row) => {
                noteRow.current = row;
                setNote(open);
              }}
            />
          )}
        </>
      )}
      {foot}
    </div>
  );
  return (
    <>
      {note && <NotePage {...{ botId, name, note, announce }} onBack={() => setNote(null)} />}
      {page}
    </>
  );
}

// A bot's memory on the engine: every item the engine lists, in three groups, each with who saved
// it and when. An item is edited in place, forgotten with Undo, or added to About you or the bot's
// own group, each through the engine's items, saved as the person's. `useMemoryItems` holds the list
// and what is done in it; Settings' page about the person (`AboutYouPage`) shows the profile with it.

import {
  gatewayStamp,
  MEMORY_FORMAT_UPDATE,
  type ConnectionState,
  type MemoryEntry,
  type MemoryFile,
  type MemoryItems,
  type MemoryUnread,
} from "@clawtrate/core";
import {
  Fragment,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { seesProfile } from "../access.ts";
import { usePageDraft, type DraftKind } from "../bots/page-drafts.ts";
import { NextDraft } from "../bots/parts.tsx";
import { useBridge, useClawtrateState } from "../bridge.tsx";
import { featureUpdate } from "../feature-update.tsx";
import { machineName } from "../format.ts";
import type { FolderWords } from "../live.ts";
import { RailNoticeLine, useActionRunner } from "../RailActions.tsx";
import { PlusIcon } from "../icons.tsx";
import { mouseWasLast } from "../kept-focus.ts";
import { useKeyedRead } from "../routines/read.ts";
import { PageAction } from "../settings/parts.tsx";
import { MemoryHead, MemoryList, MemoryText, NOTHING_SAVED } from "./BotMemory.tsx";
import { BotNotes, NotePage } from "./BotNotes.tsx";
import { EMPTY_IMPORT, ImportNotes } from "./ImportNotes.tsx";
import { NoteSharing, type ShareFocus } from "./NoteSharing.tsx";
import { PREVIEW_CONTEXT } from "./context-preview.ts";
import { ContextPreview } from "./ContextPreview.tsx";
import { noteMemoryChanged, useMemoryChanges } from "./memory-changes.ts";
import {
  forgotLine,
  ABOUT_YOU,
  ABOUT_YOU_LINE,
  ABOUT_YOU_OWNERS,
  botGroupLine,
  conversationLine,
  memoryGroups,
  memorySourceParts,
  OPENING_CHAT,
  memoryWriterFor,
  profileOffLine,
  readingTurns,
  readsFromHere,
  readsToHere,
  remembersGroup,
  SOURCE_CHAT_GONE,
  SOURCE_NOT_FOUND,
  sourceShown,
  THIS_CONVERSATION,
  TOO_LARGE_TO_FORGET,
  tooLongLine,
  type MemoryNames,
} from "./memory-groups.ts";
import {
  memoryEdits,
  notPutBack,
  sameItem,
  whoseMemory,
  type MemoryDraft as Draft,
} from "./memory-edits.ts";
import { NotPutBack } from "./NotPutBack.tsx";
import { findSource, useChatOpener } from "./source-chat.ts";

const canSave = (draft: Draft) =>
  "scope" in draft || (draft.source !== undefined && draft.item.revision !== undefined);

/** Two items that read the same share an id. */
const keyOf = (item: MemoryEntry) => item.revision ?? item.id;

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
  typed: (draft) => draft !== null && draft.text !== ("item" in draft ? draft.source : ""),
  // The person's words alone, and what they are for: the source is read again from its file.
  stored: (draft) =>
    draft === null || !("item" in draft) || draft.source === undefined
      ? draft
      : draft.text === draft.source
        ? null
        : { ...draft, source: null },
  parse: ({ item, scope, text, source }) =>
    typeof text !== "string"
      ? null
      : isItem(item)
        ? { item, text, ...(source === null ? { source } : {}) }
        : scope === "personal" || scope === "bot"
          ? { scope, text }
          : null,
};
/** An About you memory being written: kept apart, since it isn't shown while the bot doesn't use it. */
export const ABOUT_YOU_DRAFT: DraftKind<Draft | null> = { ...MEMORY_DRAFT, page: "about-you" };
const isAboutYou = (draft: Draft) =>
  ("item" in draft ? draft.item.scope : draft.scope) === "personal";

/** A list's items, without the lines that say where the bot's reading stops. */
const ROWS = "li:not(.memory-stop)";

/** Why something was refused comes into view, also under the last note one sees. */
const intoView = (line: HTMLElement | null) => line?.scrollIntoView?.({ block: "nearest" });
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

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
  nextDraft,
  changedLine,
  title,
  activity,
  onList,
}: {
  connection: ConnectionState;
  botId: string | null;
  missingFolder?: FolderWords | undefined;
  visible: boolean;
  announce: (message: string) => void;
  draft: Draft | null;
  nextDraft: (() => boolean) | null;
  slotOf: (draft: Draft) => (next: (was: Draft | null) => Draft | null) => void;
  /** Said over an edit whose item changed meanwhile. */
  changedLine: string;
  /** The page's title, which has the keyboard once nothing is left in its place. */
  title?: RefObject<HTMLElement | null>;
  /** A run can change what the bot remembers without a press in this window. */
  activity?: string;
  /** Each list as it is read; null when it couldn't be. */
  onList?: (list: MemoryItems | null) => void;
}) {
  const bridge = useBridge();
  const state = useClawtrateState();
  const notices = useActionRunner(announce);
  const editor = useRef<HTMLTextAreaElement>(null);
  const [missingShares, setMissingShares] = useState<MemoryItems["missingShares"]>();
  const [shareTeams, setShareTeams] = useState<string[]>([]);
  const [items, setItems] = useState<MemoryEntry[] | null>(null);
  const [canImport, setCanImport] = useState(false);
  // Preview context replaces the list. Keep the selection and Undo here for this bot and machine.
  const [noteImport, setNoteImport] = useState(EMPTY_IMPORT);
  const importing = noteImport.notes.length > 0 || noteImport.receipt !== null;
  // The files the engine couldn't read: each says so in its own group, the others stay usable.
  const [unread, setUnread] = useState<MemoryUnread[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const setDraft = (next: Draft) => slotOf(next)(() => next);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  // Why an item's editor couldn't open. Its source is read for it first, and an answer counts only
  // while `asked` is still its own.
  const [unopened, setUnopened] = useState<{ item: MemoryEntry; error: string } | null>(null);
  const asked = useRef<object | null>(null);
  const openNone = () => {
    asked.current = null;
    setUnopened(null);
  };
  // A forgotten item that Undo couldn't put back, and why: its words stay to copy until dismissed.
  const [lost, setLost] = useState<{ text: string; error: string } | null>(null);
  const [revision, setRevision] = useState(0);
  // Also what was changed from a chat, while the page stays open.
  const changes = useMemoryChanges();
  // And by a run or on another device. A bot's list has the profile's items too.
  const { filesRev } = state.bots.find((bot) => bot.id === botId) ?? {};
  const { profileRev } = connection;
  const online = connection.status === "connected";
  const canEdit = online && connection.canManage;
  // Re-read shares after a roster change or a visit to another window.
  const roster =
    botId === null
      ? ""
      : state.botTeams
          ?.filter((team) => team.members.some((m) => m.botId === botId))
          .map((team) => team.id + ":" + team.revision)
          .join(",");
  useEffect(() => {
    if (!visible || !online || !roster) return;
    const refresh = () => setRevision((v) => v + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [visible, online, roster]);
  // A missing folder keeps every change shown but unusable, and the page says why.
  const locked = busy || !!missingFolder;
  const botNames = useMemo(
    () => new Map(state.bots.map((bot) => [bot.id, bot.name])),
    [state.bots],
  );
  const titles = useMemo(() => {
    const byKey = new Map<string, string>();
    for (const tasks of Object.values(state.tasksByBot))
      for (const { key, title } of tasks) if (!byKey.has(key)) byKey.set(key, title);
    return byKey;
  }, [state.tasksByBot]);
  const names: MemoryNames = {
    person: memoryWriterFor(state),
    bot: (id) => botNames.get(id) ?? null,
    task: (id) => titles.get(id) ?? null,
  };

  // The chat a memory was saved in, being opened from its row, or why it wasn't (#6696).
  const opener = useChatOpener();
  const [trip, setTrip] = useState<{ item: MemoryEntry; line: string | null } | null>(null);
  const going = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!visible) going.current?.abort();
    return () => going.current?.abort();
  }, [visible]);
  async function openSource(item: MemoryEntry) {
    const { source } = item;
    if (source.by !== "bot" || opener === null) return;
    going.current?.abort();
    const mine = (going.current = new AbortController());
    const newest = opener.begin();
    const key = source.taskId;
    let held = false;
    let messageId: string | null = null;
    let line: string | null = null;
    setTrip({ item, line });
    try {
      if (source.turnId !== null && bridge.getState().transcripts[key] === undefined) {
        held = true;
        await bridge.send({ type: "openSession", key, preview: true });
      }
      messageId = await findSource(bridge, key, source.turnId, mine.signal);
    } catch (error) {
      line = `Couldn't open this chat. ${errorText(error)}`;
    }
    const { aborted } = mine.signal;
    const [botId] =
      Object.entries(bridge.getState().tasksByBot).find(([, tasks]) =>
        tasks.some((task) => task.key === key),
      ) ?? [];
    if (botId === undefined) {
      // Settled or deleted meanwhile: its row says so from now on, and it is read out once.
      line = null;
      if (!aborted) announce(`${SOURCE_CHAT_GONE}.`);
    } else if (line === null && !aborted && newest()) {
      // The chat on screen holds it from here on.
      held = false;
      opener.open({ botId, key, messageId, said: sourceShown(names.bot(source.botId) ?? "") });
      if (messageId === null) line = SOURCE_NOT_FOUND;
    }
    if (held) opener.done(key);
    // Another was asked for since, or the page was left: this one has nothing to say.
    if (going.current !== mine) return;
    setTrip(line === null || aborted ? null : { item, line });
  }

  const editing = draft && slotOf(draft);
  useEffect(() => {
    editor.current?.focus();
    // Its buttons too, as it opens at the edge of what one sees.
    intoView(editor.current?.form ?? null);
  }, [editing]);
  // Listed again without its item, the form stands anew at the list's head: it keeps the keyboard.
  const moved =
    draft !== null &&
    "item" in draft &&
    items !== null &&
    !items.some((item) => sameItem(item, draft.item));
  useEffect(() => {
    if (moved && document.activeElement === document.body) editor.current?.focus();
  }, [moved]);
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
  // A form that closes and a forgotten row take the keyboard with them too: to what stands in their
  // place, or else to the group's Add.
  const held = useRef<{ control: Element; group: Element; at: number } | null>(null);
  const placeIn = (group: Element, control: Element) => {
    const row = control.closest("li");
    return row ? [...group.querySelectorAll(ROWS)].indexOf(row) : -1;
  };
  const holdPlace = ({ target, currentTarget }: FocusEvent<HTMLElement>) => {
    const at = placeIn(currentTarget, target);
    held.current = { control: target, group: currentTarget, at };
  };
  useEffect(() => {
    const was = held.current;
    // Another device can add or forget an item before it.
    if (was?.control.isConnected) was.at = placeIn(was.group, was.control);
    if (busy || !was || was.control.isConnected) return;
    held.current = null;
    if (mouseWasLast() || document.activeElement !== document.body) return;
    const rows = was.group.querySelectorAll(ROWS);
    const row = was.at < 0 ? undefined : (rows[was.at] ?? rows[rows.length - 1]);
    // An item's own Edit, never a button of a form open in the row's place.
    const next =
      row?.querySelector<HTMLElement>(":scope > .b-actions > button:enabled") ??
      was.group.querySelector<HTMLElement>("[data-add]") ??
      titleButton.current;
    // The group can go with its last item.
    if (next?.isConnected && was.group.isConnected) next.focus();
    else title?.current?.focus();
  });
  // Undo re-creates the row. Match the lasting entry id on the next list, never a later refresh.
  const shareFocus = useRef<ShareFocus | null>(null);
  // The one that waited when the shown list was asked for: a list asked for before the change can
  // come in with its answer, and isn't the next list (#9506).
  const [listedFor, setListedFor] = useState<ShareFocus | null>(null);
  useEffect(() => {
    if (!online || !visible || missingFolder) return;
    let active = true;
    const waiting = shareFocus.current;
    const read =
      botId === null
        ? bridge.invoke({ type: "listProfileItems" })
        : bridge.invoke({ type: "listMemoryItems", botId });
    read.then(
      (list) => {
        if (!active) return;
        setListedFor(waiting);
        setItems(list.items);
        setCanImport(list.importNotes === true);
        setShareTeams(list.shareTeams ?? []);
        setMissingShares(list.missingShares);
        setUnread(list.unread);
        setLoadError(null);
        onList?.(list);
      },
      (error: unknown) => {
        if (!active) return;
        setListedFor(waiting);
        setLoadError(errorText(error));
        // The profile may be refused where it was shown before: nothing of it stays.
        if (botId === null) setItems(null);
        onList?.(null);
      },
    );
    return () => {
      active = false;
    };
  }, [
    bridge,
    botId,
    online,
    revision,
    changes,
    activity,
    filesRev,
    profileRev,
    visible,
    connection.connectedAt,
    connection.canManage,
    roster,
    missingFolder,
    onList,
  ]);
  // What was asked about this list is of no use to the next, unless the change was made elsewhere:
  // an Edit just pressed still opens, held to the version it was pressed on.
  useEffect(
    () => () => {
      asked.current = null;
    },
    [bridge, botId, online, revision, changes, visible, connection.connectedAt, missingFolder],
  );

  useEffect(() => {
    const pending = shareFocus.current;
    if (!pending || (visible && pending !== listedFor)) return;
    shareFocus.current = null;
    // Sharing may have stopped while the note was missing. Undo still restored the note.
    if (!pending.teamId && visible && !loadError) announce("Memory saved");
  }, [items, listedFor, loadError, visible, announce]);

  /** Runs a change and says so once it is made; `failed` takes the reason when it isn't. */
  async function write(
    run: () => Promise<void>,
    said: string | ShareFocus,
    failed: (error: string) => void = setActionError,
  ): Promise<boolean> {
    setBusy(true);
    setActionError(null);
    try {
      await run();
      if (typeof said === "string") announce(said);
      else shareFocus.current = said;
      return true;
    } catch (error) {
      failed(errorText(error));
      return false;
    } finally {
      setBusy(false);
      noteMemoryChanged();
    }
  }

  const update = featureUpdate("memory", machineName(connection));
  const formatting =
    actionError === MEMORY_FORMAT_UPDATE
      ? featureUpdate("formatting", machineName(connection))
      : null;
  const edits = memoryEdits((command) => bridge.invoke(command), botId, connection);

  // A Save whose answer was lost: what is saved now is what was typed, so nothing is left to save.
  // Only its source tells: the list shows a note without its Markdown.
  const again =
    online && !busy && moved && draft.text !== draft.source && draft.item.entryId !== undefined
      ? items.find(({ entryId }) => entryId === draft.item.entryId)
      : undefined;
  const [now] = useKeyedRead(again ? JSON.stringify([again.id, again.revision]) : null, () =>
    edits.edit(again!),
  );
  const settled = now.status === "ready" && now.value.source.trim() === draft?.text.trim();
  useLayoutEffect(() => {
    if (!settled || !draft) return;
    slotOf(draft)(() => null);
    setActionError(null);
    announce("Memory saved");
  });

  /** Opens an item's editor on what its file holds, its links, code and line breaks among it. */
  async function edit(item: MemoryEntry) {
    setActionError(null);
    openNone();
    if (item.revision === undefined) {
      setUnopened({ item, error: update.line });
      return;
    }
    const mine = (asked.current = {});
    try {
      const next = await edits.edit(item);
      if (asked.current === mine) setDraft(next);
    } catch (error) {
      if (asked.current !== mine) return;
      setUnopened({ item, error: errorText(error) });
      // Its file may have changed since: the next press is on the list as it is now.
      setRevision((value) => value + 1);
    }
  }

  async function save(current: Draft) {
    const close = () => slotOf(current)((was) => (was === current ? null : was));
    if ("item" in current && current.text === current.source) {
      setActionError(null);
      close();
      return;
    }
    const done = await write(() => edits.save(current), "Memory saved");
    if (done) close();
    else editor.current?.focus();
  }

  async function forget(item: MemoryEntry) {
    openNone();
    let removed: Awaited<ReturnType<typeof edits.forget>> | undefined;
    await write(async () => {
      removed = await edits.forget(item);
    }, "Memory forgotten");
    if (!removed) return;
    const receipt = removed;
    const whose = whoseMemory(item.scope, botId === null ? null : names.bot(botId));
    notices.tell({
      tone: "info",
      text: forgotLine(item.text),
      action: {
        label: "Undo",
        undo: true,
        // The very text goes back where it was, with who saved it and when (#6390).
        onSelect: () =>
          void write(
            () => edits.putBack(receipt),
            item.entryId && item.sharedWith?.length ? { entryId: item.entryId } : "Memory saved",
            (error) => setLost({ text: receipt.words, error: notPutBack(error, whose) }),
          ),
      },
    });
  }

  const form = (current: Draft, changed = false) => (
    <form
      className="b-note memory-item"
      data-keeps-words=""
      onSubmit={(event) => {
        event.preventDefault();
        if (!locked && canSave(current) && current.text.trim()) void save(current);
      }}
    >
      <label>
        Memory text
        <textarea
          className="input"
          ref={editor}
          readOnly={locked || !canSave(current)}
          required
          rows={3}
          value={current.text}
          onChange={(event) => setDraft({ ...current, text: event.target.value })}
        />
      </label>
      {(changed || !canSave(current)) && (
        <p role="status">
          {changed
            ? changedLine
            : "This draft has no original text to compare with the note. You can still copy it."}
        </p>
      )}
      {actionError && <p role="alert">{formatting?.line ?? actionError}</p>}
      {/* With why it wasn't saved, which stands right over them. */}
      <div className="b-actions" ref={actionError ? intoView : undefined}>
        {formatting?.button}
        <NextDraft announce={announce} field={() => editor.current} show={nextDraft} busy={busy} />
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
          disabled={
            locked ||
            !canSave(current) ||
            !current.text.trim() ||
            (isAboutYou(current) && !seesProfile(connection))
          }
        >
          Save memory
        </button>
      </div>
    </form>
  );

  // Where that is said: by the item, also once it is listed again, or else under the list.
  const unopenedAt =
    unopened &&
    (items?.find((item) => sameItem(item, unopened.item)) ??
      items?.find((item) => item.id === unopened.item.id));
  /** Who saved it and when: the chat a bot saved it in opens there, or says that it can't. */
  const sourceLine = (item: MemoryEntry) => {
    const { before, chat, after } = memorySourceParts(item, names);
    const opening = trip?.line === null && sameItem(trip.item, item);
    return (
      <>
        {before}
        {chat !== null && opener !== null ? (
          <button
            type="button"
            className="link-button memory-chat"
            aria-label={`Open chat ${chat}`}
            aria-busy={opening}
            disabled={!online}
            onClick={() => void openSource(item)}
          >
            {chat}
          </button>
        ) : (
          chat
        )}
        {after}
        {item.source.by === "person" &&
          item.source.importedFile &&
          ` · ${item.source.importedFile}`}
        {item.source.by === "bot" && chat === null && ` · ${SOURCE_CHAT_GONE}`}
        {opening && ` · ${OPENING_CHAT}`}
      </>
    );
  };
  const repeated = new Set<string>();
  const seen = new Set<string>();
  for (const item of items ?? []) {
    if (seen.has(item.id)) repeated.add(item.id);
    seen.add(item.id);
  }
  const row = (item: MemoryEntry) =>
    draft && "item" in draft && sameItem(draft.item, item) ? (
      <li key={keyOf(item)}>{form(draft, item.revision !== undefined && !canSave(draft))}</li>
    ) : (
      <li className="b-note memory-item" key={keyOf(item)}>
        <MemoryText text={item.text} />
        <small>{sourceLine(item)}</small>
        {trip && trip.line !== null && sameItem(trip.item, item) && (
          <p role="alert" ref={intoView}>
            {trip.line}
          </p>
        )}
        {!canEdit &&
          item.sharedWith?.map((teamId) => {
            const team = state.botTeams?.find((t) => t.id === teamId);
            return team && <small key={teamId}>Shared with {team.name}</small>;
          })}
        {canEdit && !item.cantChange && item.tooLarge && (
          <small>
            {TOO_LARGE_TO_FORGET} <code>{item.file}</code>
          </small>
        )}
        {canEdit && !item.cantChange && (
          <div className="b-actions">
            <button
              type="button"
              className="button"
              data-size="sm"
              disabled={locked || draft !== null}
              onClick={() => void edit(item)}
            >
              Edit
            </button>
            {!item.tooLarge && (
              <button
                type="button"
                className="button"
                data-size="sm"
                disabled={locked || draft !== null}
                onClick={() => void forget(item)}
              >
                Forget
              </button>
            )}
            {botId !== null &&
              item.scope === "bot" &&
              item.entryId &&
              item.revision &&
              state.botTeams &&
              (shareTeams.length > 0 || item.sharedWith?.length) && (
                <NoteSharing
                  botId={botId}
                  id={item.id}
                  entryId={item.entryId}
                  revision={item.revision}
                  bots={state.bots}
                  teams={state.botTeams}
                  available={item.text.length <= 2000 && !repeated.has(item.id) ? shareTeams : []}
                  sharedWith={item.sharedWith ?? []}
                  connection={connection}
                  locked={locked || draft !== null}
                  write={write}
                  stopButton={(teamId, button) => {
                    const pending = shareFocus.current;
                    if (!visible || !pending || pending.entryId !== item.entryId) return;
                    if (pending.teamId !== undefined && pending.teamId !== teamId) return;
                    shareFocus.current = null;
                    button.focus();
                  }}
                />
              )}
          </div>
        )}
        {unopened && unopenedAt === item && (
          <p role="alert" ref={intoView}>
            {unopened.error} {unopened.item.revision === undefined && update.button}
          </p>
        )}
      </li>
    );

  /** The open edit of an item of this list that is no longer in it, kept at the list's head. */
  const kept = (list: MemoryEntry[], belongs: (item: MemoryEntry) => boolean) =>
    draft &&
    "item" in draft &&
    belongs(draft.item) &&
    !list.some((item) => sameItem(item, draft.item)) &&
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
      openNone();
      setDraft({ scope: scope!.scope, text: "" });
    };
    const addButton = scope && !scope.atTitle && canEdit && !draft && (
      <button
        type="button"
        className="button"
        data-size="sm"
        aria-label={scope.label}
        data-add
        disabled={locked}
        onClick={begin}
      >
        Add
      </button>
    );
    const addFromFiles = key === "bot" &&
      botId !== null &&
      items &&
      canImport &&
      (canEdit || (!online && importing)) &&
      !failed.length && (
        <ImportNotes
          add={addButton}
          value={noteImport}
          onChange={setNoteImport}
          botId={botId}
          stamp={gatewayStamp(connection)}
          items={items}
          locked={locked || !!draft || !canEdit || connection.gatewayId === null}
          write={write}
        />
      );
    const reviewing = !adding && addFromFiles && noteImport.notes.length > 0;
    return (
      <section
        key={key}
        data-group={key}
        data-reviewing={reviewing ? "" : undefined}
        onFocus={holdPlace}
      >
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
        {key === "bot" &&
          canEdit &&
          missingShares?.map(({ teamId, entryId }) => {
            const team = state.botTeams?.find((t) => t.id === teamId);
            return (
              team && (
                <div className="b-note memory-item" key={teamId + ":" + entryId}>
                  <p>
                    A note shared with {team.name} is missing. If it comes back, sharing resumes.
                  </p>
                  <div className="b-actions">
                    <button
                      type="button"
                      className="button"
                      data-size="sm"
                      disabled={locked || draft !== null}
                      aria-label={`Stop sharing the missing note with ${team.name}`}
                      onClick={() =>
                        void write(
                          () =>
                            bridge.invoke({
                              type: "unshareMemoryItem",
                              teamId,
                              entryId,
                              stamp: gatewayStamp(connection),
                            }),
                          `Stopped sharing with ${team.name}.`,
                        )
                      }
                    >
                      Stop sharing
                    </button>
                  </div>
                </div>
              )
            );
          })}
        {kept(list, (item) => item.scope === key)}
        {list.length > 0 ? (
          <MemoryList items={list} row={rowOf} />
        ) : (
          !adding &&
          failed.length === 0 && (
            <div className="facts m-empty">
              <div>
                <span>{NOTHING_SAVED}</span>
                {!addFromFiles && addButton}
              </div>
            </div>
          )
        )}
        {adding ? form(draft) : addFromFiles || (list.length > 0 && addButton)}
      </section>
    );
  };

  /** What stands over the groups: a forgotten item's Undo or its words, and why there is no list. */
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
      {lost && <NotPutBack lost={lost} onDismiss={() => setLost(null)} />}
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
  const refusal = actionError ?? (unopenedAt ? null : unopened?.error);
  const foot = refusal && !draft && (
    <p role="alert">
      {refusal} {!actionError && unopened && unopened.item.revision === undefined && update.button}
    </p>
  );
  return { items, unread, names, busy, head, foot, group, kept, couldnt, row, edit, holdPlace };
}

export function EngineMemory({
  botId,
  missingFolder,
  name,
  connection,
  announce,
  onBack,
  visible,
  asked = null,
  onAsked,
}: {
  /** The item a chat's row asked to edit, by its lasting id: its editor opens once it is listed. */
  asked?: string | null;
  onAsked?: () => void;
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
  const [botDraft, changeBotDraft, , nextBot] = usePageDraft(MEMORY_DRAFT, connection, botId);
  const [yourDraft, changeYourDraft, , nextYours] = usePageDraft(
    ABOUT_YOU_DRAFT,
    connection,
    botId,
  );
  const [previewing, setPreviewing] = useState(false);
  const [note, setNote] = useState<MemoryFile | null>(null);
  // The row a note was opened from, which has the focus again after it.
  const noteRow = useRef<HTMLElement | null>(null);
  const usesProfile = state.bots.find((bot) => bot.id === botId)?.usesProfile !== false;
  // About you isn't shown while the bot doesn't use it, so a draft kept for it isn't open then. It
  // is again once the bot does, after any memory begun meanwhile is saved or cancelled.
  const draft = botDraft ?? (usesProfile ? yourDraft : null);
  const tasks = state.tasksByBot[botId];
  // Reread the lists as runs settle. Only the open file also needs each recorded file change.
  const activity = useMemo(
    () => JSON.stringify(tasks?.map(({ key, status }) => [key, status]) ?? []),
    [tasks],
  );
  const noteRevision = useMemo(
    () => JSON.stringify([connection.connectedAt, activity, tasks?.map((task) => task.filesRev)]),
    [connection.connectedAt, activity, tasks],
  );
  const listed = useMemoryItems({
    botId,
    activity,
    missingFolder,
    connection,
    announce,
    visible,
    draft,
    nextDraft: botDraft ? nextBot : nextYours,
    slotOf: (draft) => (isAboutYou(draft) ? changeYourDraft : changeBotDraft),
    changedLine: `${name}'s memory changed while you were editing. Your text is kept here.`,
    title,
  });
  const { items, unread, names, busy, head, foot, group, kept, couldnt, row, edit, holdPlace } =
    listed;
  // Once for what was asked, on the first list read.
  const askedShown = useRef<string | null>(null);
  useEffect(() => {
    if (asked === null || items === null || askedShown.current === asked) return;
    askedShown.current = asked;
    onAsked?.();
    const item = items.find((each) => each.entryId === asked);
    // A memory being written already stays open: it is never put away for another.
    if (item && draft === null && !missingFolder) void edit(item);
  });

  // Back from Preview context too.
  useEffect(() => title.current?.focus(), [previewing]);
  useEffect(() => {
    if (note !== null || noteRow.current === null) return;
    noteRow.current.focus();
    // Gone, or not to be pressed while offline.
    if (document.activeElement !== noteRow.current) title.current?.focus();
  }, [note]);

  // About you is its owner's alone: anyone else sees it only over a text they typed there before.
  const owner = seesProfile(connection);
  const aboutYou = usesProfile && (owner || (draft !== null && isAboutYou(draft)));
  const groups = useMemo(() => items && memoryGroups(items, aboutYou), [items, aboutYou]);
  const turns = useMemo(() => groups && readingTurns(groups), [groups]);
  if (previewing)
    return (
      <ContextPreview
        botId={botId}
        name={name}
        connection={connection}
        onBack={() => setPreviewing(false)}
      />
    );

  const tooLong = !!turns && turns.size > 0;
  /** An item's row, under the line where the bot's reading stops or starts when it does so there. */
  const rowOf = (item: MemoryEntry) =>
    turns?.has(item) ? (
      <Fragment key={keyOf(item)}>
        <li className="memory-stop">
          {(turns.get(item) === "stops" ? readsToHere : readsFromHere)(name)}
        </li>
        {row(item)}
      </Fragment>
    ) : (
      row(item)
    );
  // A conversation whose last note was changed elsewhere while being edited keeps its edit.
  const editedTask = draft && "item" in draft ? draft.item.taskId : undefined;
  // So does one whose notes couldn't be read, which says so under its name.
  const unreadTasks = unread.flatMap((file) => (file.taskId === undefined ? [] : [file.taskId]));
  const conversations = [...(groups?.tasks ?? [])];
  for (const taskId of [editedTask, ...unreadTasks])
    if (taskId && !conversations.some((each) => each.taskId === taskId))
      conversations.push({ taskId, items: [] });
  const page = (
    // Kept while a note is open, so the list is as it was after it.
    <div data-testid="memory-page" hidden={note !== null}>
      {missingFolder && (
        <p role="alert">
          {missingFolder.title} {missingFolder.reason}
        </p>
      )}
      <MemoryHead
        name={name}
        title={title}
        busy={busy}
        onBack={onBack}
        info={`${name} uses changes from its next run on, also in an open chat. A run in progress can still use the old text.`}
      />
      {!missingFolder && (
        <p>
          {tooLong && `${tooLongLine(name)} `}
          <button
            type="button"
            className="link-button"
            disabled={busy}
            onClick={() => setPreviewing(true)}
          >
            {PREVIEW_CONTEXT}
          </button>
        </p>
      )}
      {head}
      {groups && (
        <>
          {groups.personal
            ? group(
                "personal",
                ABOUT_YOU,
                owner ? ABOUT_YOU_LINE : ABOUT_YOU_OWNERS,
                groups.personal,
                { scope: "personal", label: "Add something about you" },
                rowOf,
              )
            : owner && (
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
          {conversations.length > 0 && (
            <section data-group="task">
              <h4 className="b-group">{THIS_CONVERSATION}</h4>
              <p className="b-hint">{conversationLine(name)}</p>
              {conversations.map(({ taskId, items: notes }) => (
                <section key={taskId} onFocus={holdPlace}>
                  <h5 className="b-group">{names.task(taskId) ?? "A conversation"}</h5>
                  {couldnt(unread.filter((file) => file.taskId === taskId))}
                  {kept(notes, (item) => item.taskId === taskId)}
                  <MemoryList items={notes} row={rowOf} />
                </section>
              ))}
            </section>
          )}
          {!missingFolder && (
            <BotNotes
              {...{ botId, name, connection, activity }}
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
      {note && (
        <NotePage
          {...{ botId, name, note, announce, visible }}
          revision={noteRevision}
          onBack={() => setNote(null)}
        />
      )}
      {page}
    </>
  );
}

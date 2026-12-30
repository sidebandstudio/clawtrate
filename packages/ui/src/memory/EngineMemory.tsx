// A bot's memory on the engine: every item the engine lists, in three groups, each with who saved
// it and when. An item is edited in place, forgotten with Undo, or added to About you or the bot's
// own group, each through the engine's items, saved as the person's. `useMemoryItems` holds the list
// and what is done in it; Settings' page about the person (`AboutYouPage`) shows the profile with it.

import {
  gatewayStamp,
  type ConnectionState,
  type MemoryCut,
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
import { NoteSharing } from "./NoteSharing.tsx";
import { ContextPreview } from "./ContextPreview.tsx";
import { noteMemoryChanged, useMemoryChanges } from "./memory-changes.ts";
import {
  forgotLine,
  ABOUT_YOU,
  ABOUT_YOU_LINE,
  botGroupLine,
  conversationLine,
  memoryGroups,
  memorySourceParts,
  OPENING_CHAT,
  profileOffLine,
  readingStops,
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
import { NotPutBack, notPutBack, whoseMemory, wordsOf } from "./NotPutBack.tsx";
import { findSource, useChatOpener } from "./source-chat.ts";

/**
 * An edit keeps the item it began from, in the version of its file it was listed in: listed again
 * without it, its form stays with the text. `source` is the item as its file held it, which the text
 * began as (#6382): null once the draft was put away, and missing in one an older app kept, whose
 * text began as the plain words on the page. That one can be copied, not saved.
 */
type Edit = { item: MemoryEntry; text: string; source?: string | null };
type Draft = Edit | { scope: "personal" | "bot"; text: string };
const canSave = (draft: Draft) =>
  "scope" in draft || (draft.source !== undefined && draft.item.revision !== undefined);

/** Whether both are one item in one version of its file. */
const sameItem = (a: MemoryEntry, b: MemoryEntry) => a.id === b.id && a.revision === b.revision;
/** The item's lasting id, which a change of it is held to, where the engine gives one (#6687). */
const own = ({ entryId }: MemoryEntry) => (entryId === undefined ? {} : { entryId });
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

/** Why something was refused comes into view, also under the last note one sees. */
const intoView = (line: HTMLElement | null) => line?.scrollIntoView?.({ block: "nearest" });
const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));
/** An item as a notice names it: its first words. */

/** An engine from before edits by the item's source (#6382) lists none it can change safely. */
const engineTooOld = (connection: ConnectionState) =>
  `Update Clawtrate on ${machineName(connection)} to make this change.`;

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
  const [missingShares, setMissingShares] = useState<MemoryItems["missingShares"]>();
  const [shareTeams, setShareTeams] = useState<string[]>([]);
  const [items, setItems] = useState<MemoryEntry[] | null>(null);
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
  const names: MemoryNames = {
    bot: (id) => state.bots.find((bot) => bot.id === id)?.name ?? null,
    task: (id) =>
      Object.values(state.tasksByBot)
        .flat()
        .find((task) => task.key === id)?.title ?? null,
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
      const hold = () => (held = true);
      messageId = await findSource(bridge, key, source.turnId, mine.signal, hold);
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
        setShareTeams(list.shareTeams ?? []);
        setMissingShares(list.missingShares);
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
      // What was asked about this list is of no use to the next.
      asked.current = null;
    };
  }, [
    bridge,
    botId,
    online,
    revision,
    changes,
    visible,
    connection.connectedAt,
    connection.canManage,
    roster,
    missingFolder,
    onList,
  ]);

  /** Runs a change and says so once it is made; `failed` takes the reason when it isn't. */
  async function write(
    run: () => Promise<void>,
    said: string,
    failed: (error: string) => void = setActionError,
  ): Promise<boolean> {
    setBusy(true);
    setActionError(null);
    try {
      await run();
      announce(said);
      return true;
    } catch (error) {
      failed(errorText(error));
      return false;
    } finally {
      setBusy(false);
      noteMemoryChanged();
    }
  }

  /** `typed`: just as the person typed it, or refused (#6451). */
  const add = (
    scope: MemoryScope,
    text: string,
    taskId?: string,
    typed: { typed?: true } = {},
  ): Promise<void> =>
    botId === null
      ? bridge.invoke({ type: "addProfileItem", text, ...typed, stamp: gatewayStamp(connection) })
      : bridge.invoke({
          type: "addMemoryItem",
          botId,
          scope,
          ...(taskId === undefined ? {} : { taskId }),
          text,
          ...typed,
          stamp: gatewayStamp(connection),
        });

  /** Opens an item's editor on what its file holds, its links, code and line breaks among it. */
  async function edit(item: MemoryEntry) {
    setActionError(null);
    openNone();
    const { id, revision } = item;
    if (revision === undefined) {
      setUnopened({ item, error: engineTooOld(connection) });
      return;
    }
    const mine = (asked.current = {});
    try {
      const { text } = await bridge.invoke({
        type: "readMemoryItemSource",
        botId,
        ...{ id, revision, ...own(item) },
        stamp: gatewayStamp(connection),
      });
      if (asked.current !== mine) return;
      // As a text field gives it back.
      const source = text.replace(/\r\n?/g, "\n");
      setDraft({ item, source, text: source });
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
    const done = await write(async () => {
      if ("scope" in current) return add(current.scope, current.text, undefined, { typed: true });
      const { item, text } = current;
      const { id, revision } = item;
      if (revision === undefined) throw new Error(engineTooOld(connection));
      const stamp = gatewayStamp(connection);
      await bridge.invoke({
        type: "editMemoryItemSource",
        botId,
        id,
        revision,
        ...own(item),
        text,
        stamp,
      });
    }, "Memory saved");
    if (done) close();
    else editor.current?.focus();
  }

  async function forget(item: MemoryEntry) {
    openNone();
    const { id, revision } = item;
    const stamp = gatewayStamp(connection);
    let cut: MemoryCut | undefined;
    const done = await write(async () => {
      if (revision !== undefined) {
        cut = await bridge.invoke({
          type: "removeMemoryItem",
          botId,
          id,
          revision,
          ...own(item),
          stamp,
        });
        return;
      }
      // An engine from before goes by the id alone, and Undo there adds the words again.
      const removal = { id, text: null, stamp };
      await (botId === null
        ? bridge.invoke({ type: "changeProfileItem", ...removal })
        : bridge.invoke({ type: "changeMemoryItem", botId, ...removal }));
    }, "Memory forgotten");
    if (!done) return;
    const putBack = () =>
      cut
        ? bridge.invoke({ type: "putMemoryItemBack", botId, ...cut, stamp })
        : add(item.scope, item.text, item.taskId);
    const whose = whoseMemory(item.scope, botId === null ? null : names.bot(botId));
    const words = cut ? wordsOf(cut) : item.text;
    notices.tell({
      tone: "info",
      text: forgotLine(item.text),
      action: {
        label: "Undo",
        undo: true,
        // The very text goes back where it was, with who saved it and when (#6390).
        onSelect: () =>
          void write(putBack, "Memory saved", (error) =>
            setLost({ text: words, error: notPutBack(error, whose) }),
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
        <p role="status">{changed ? changedLine : engineTooOld(connection)}</p>
      )}
      {actionError && <p role="alert">{actionError}</p>}
      {/* With why it wasn't saved, which stands right over them. */}
      <div className="b-actions" ref={actionError ? intoView : undefined}>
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
          disabled={locked || !canSave(current) || !current.text.trim()}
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
                />
              )}
          </div>
        )}
        {unopened && unopenedAt === item && (
          <p role="alert" ref={intoView}>
            {unopened.error}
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
        {key === "bot" &&
          canEdit &&
          missingShares?.map(({ teamId, entryId }) => {
            const team = state.botTeams?.find((t) => t.id === teamId);
            return (
              team && (
                <div className="b-note memory-item" key={teamId + ":" + entryId}>
                  <p>
                    A note shared with {team.name} is missing. If you undo Forget, sharing resumes.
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
      {lost && <NotPutBack lost={lost} announce={announce} onDismiss={() => setLost(null)} />}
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
  const foot = refusal && !draft && <p role="alert">{refusal}</p>;
  return { items, unread, names, busy, head, foot, group, kept, couldnt, row, edit, shareTeams };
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
  const listed = useMemoryItems({
    botId,
    missingFolder,
    connection,
    announce,
    visible,
    draft,
    slotOf: (draft) => (isAboutYou(draft) ? changeYourDraft : changeBotDraft),
    changedLine: `${name}'s memory changed while you were editing. Your text is kept here.`,
  });
  const { items, unread, names, busy, head, foot, group, kept, couldnt, row, edit } = listed;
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
      <Fragment key={keyOf(item)}>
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
            groups.bot.some((item) => item.sharedWith?.length)
              ? "Teams get the notes marked as shared."
              : listed.shareTeams.length > 0
                ? "You can share individual notes with a bot team."
                : botGroupLine(name),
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

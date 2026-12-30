// A bot's Knowledge page in its Settings, on the engine (#3857): a person gives the bot a
// reference, a text file or a passage, and chooses how the bot takes it. Use this file puts it in
// the bot's files, Remember this saves it to its memory in the scope chosen, and Follow these steps
// makes one of its skills; each says where it came from. Below, what the bot has of what it was
// given, each with whom it is for and where it came from. Removing a file leaves what was
// remembered from it, and the other way round. Someone who may only read sees the list, with
// nothing to give or remove. Nothing here grants anything: what the bot may do is its
// Permissions, which the engine enforces.
import type { BotReferences, ConnectionState, MemoryScope, ReferenceOrigin } from "@clawtrate/core";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useBridge } from "../bridge.tsx";
import {
  BackIcon,
  BookmarkIcon,
  CheckIcon,
  CloseIcon,
  EyeIcon,
  FileIcon,
  MoreIcon,
  RepeatIcon,
  TrashIcon,
  UploadIcon,
} from "../icons.tsx";
import { noteFilesChanged } from "../files-read.ts";
import { noteMemoryChanged } from "../memory/memory-changes.ts";
import { stillMotion } from "../rail-motion.ts";
import { screenStamp, shownStamp } from "../stamp.ts";
import { holdWords } from "../unsent-here.ts";
import {
  ADD_FILE,
  CAME_WITH_IMPORT,
  CANCEL,
  CLEAR_CHANGES,
  CLOSE_FILE,
  clearFile,
  FILE_GONE_NEXT,
  FILE_KIND,
  FILE_NAME,
  FILE_TOO_LARGE,
  FILE_UNREAD,
  fileGoneLine,
  fileGoneTitle,
  giveButton,
  givenLine,
  giveHeading,
  hasHeading,
  KEEP_IN,
  KNOWLEDGE,
  listFailed,
  LOADING,
  MEMORY_KIND,
  MEMORY_NOT_REMOVED,
  MEMORY_REMOVED,
  NO_TEXT,
  NOT_TEXT_FILE,
  notRemovedLine,
  NOTHING_GIVEN,
  OPTIONS,
  READ_FAILED_NEXT,
  readFailedTitle,
  REMOVE,
  REMOVE_FILE,
  REMOVE_MEMORY,
  REMOVE_STEPS,
  REMOVE_THIS_MEMORY,
  REPLACE_DRAFT,
  STEPS_EDITED,
  STEPS_NOT_REMOVED,
  STEPS_UNCHECKED,
  removedLine,
  removeFileLine,
  removeMemoryLine,
  removeMissingLine,
  removeStepsLine,
  removeTitle,
  rowLine,
  scopeChoices,
  STEPS_KIND,
  STEPS_NAME,
  STEPS_WHEN,
  STEPS_WHEN_PLACEHOLDER,
  TEXT_LABEL,
  TEXT_PLACEHOLDER,
  TOO_LONG_TO_REMEMBER,
  TRY_AGAIN,
  useLimit,
  uses,
  VIEW_FILE,
  type ReferenceUse,
} from "./knowledge-words.ts";
import {
  hasPageDraft,
  NOT_KEPT,
  usePageDraft,
  usePageGives,
  type DraftKind,
} from "./page-drafts.ts";
import { Confirm as ConfirmChange } from "./Dialog.tsx";
import { NextDraft } from "./parts.tsx";
import { EDIT_DRAFT } from "./skill-edit.ts";
import type { ShownChanges } from "./use-changes.ts";
import "./knowledge.css";

/** The longest file a bot is given here, and the longest memory item, as the engine takes them. */
const FILE_MAX_BYTES = 1024 * 1024;
const MEMORY_MAX_CHARS = 2000;

const message = (failure: unknown) =>
  failure instanceof Error ? failure.message : String(failure);

/** The longest name the page gives a file or steps. */
const NAME_MAX = 120;

/** Only letters, digits, dots, dashes and underscores, without accents, from a letter or digit. */
const plainPart = (part: string) =>
  part
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .replace(/-+/g, "-");

/**
 * A plain file name from a person's own: what the engine takes as a name in `references/`. A name
 * with nothing plain before its extension takes the fallback's, and keeps its own extension.
 */
export function plainName(name: string, fallback: string): string {
  const extension = /\.[A-Za-z0-9]{1,16}$/.exec(name)?.[0] ?? "";
  const own = plainPart(name.slice(0, name.length - extension.length));
  if (own === "" && extension === "") return fallback;
  const base = own === "" ? fallback.replace(/\.[^.]*$/, "") : own;
  return `${base.slice(0, NAME_MAX - extension.length)}${extension}`;
}

/** A skill's name from a file's: its name without its extension, lower case. */
const stepsNameOf = (name: string | null) =>
  plainName((name ?? "").replace(/\.[^.]*$/, "").toLowerCase(), "steps");

/** The first line of the text, for a skill's "when to use it", cut to fit. */
const firstLine = (text: string) =>
  (text.split("\n").find((line) => line.trim() !== "") ?? "").trim().slice(0, 120);

/** The name a file given from pasted text starts with. */
const PASTED_NAME = "notes.txt";

/** What a person is giving the bot, as typed so far, kept until it is given. */
type Draft = {
  use: ReferenceUse;
  text: string;
  /** The file picked, by its plain name; null for text pasted. */
  file: string | null;
  /** The person changed the picked file's text: only here is it as they have it. */
  corrected: boolean;
  /** The name the bot's file gets. */
  fileName: string;
  scope: Extract<MemoryScope, "bot" | "personal">;
  /** Null until the person types their own. */
  stepsName: string | null;
  stepsWhen: string | null;
};
const textOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";
const DRAFT: DraftKind<Draft> = {
  page: "knowledge",
  blank: {
    use: "file",
    text: "",
    file: null,
    corrected: false,
    fileName: PASTED_NAME,
    scope: "bot",
    stepsName: null,
    stepsWhen: null,
  },
  typed: (draft) =>
    draft.text !== "" ||
    draft.file !== null ||
    draft.fileName !== PASTED_NAME ||
    draft.stepsName !== null ||
    draft.stepsWhen !== null,
  // What a picked file holds stays in memory, as it can be picked again: its typed names are kept,
  // and so is the text once the person corrected it.
  stored: (draft) =>
    draft.file === null || draft.corrected
      ? draft
      : draft.fileName === draft.file && draft.stepsName === null && draft.stepsWhen === null
        ? null
        : { ...draft, file: null, text: "" },
  parse: ({ use, text, file, corrected, fileName, scope, stepsName, stepsWhen }) =>
    (use === "file" || use === "memory" || use === "steps") &&
    typeof text === "string" &&
    typeof fileName === "string" &&
    (scope === "bot" || scope === "personal") &&
    textOrNull(stepsName) &&
    textOrNull(stepsWhen)
      ? {
          ...{ use, text, fileName, scope, stepsName, stepsWhen },
          ...(corrected === true && typeof file === "string"
            ? { file, corrected }
            : { file: null, corrected: false }),
        }
      : null,
};

/** The arrow keys, Home and End move through a group's choices and choose, as in any radio group. */
const radioKeys =
  <T,>(values: readonly T[], chosen: T, choose: (value: T) => void) =>
  (event: KeyboardEvent<HTMLElement>) => {
    const at = values.indexOf(chosen);
    const last = values.length - 1;
    const next = at === last ? 0 : at + 1;
    const before = at === 0 ? last : at - 1;
    const moves: Partial<Record<string, number>> = {
      ArrowDown: next,
      ArrowRight: next,
      ArrowUp: before,
      ArrowLeft: before,
      Home: 0,
      End: last,
    };
    const to = moves[event.key];
    if (to === undefined) return;
    event.preventDefault();
    choose(values[to]!);
    event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[to]?.focus();
  };

type ListedFile = BotReferences["files"][number];
type Open = { name: string; listed: ListedFile | undefined } & (
  | { text: string }
  | { failed: "gone" | "other" }
  | { reading: true }
);
/** A Remove card keeps the file, memory or steps as it was listed when the card opened. */
type Confirm =
  | { kind: "file"; name: string; addedAt: number; missing: boolean }
  | {
      kind: "memory";
      row: string;
      id: string;
      revision: string | undefined;
      entryId: string | undefined;
      from: ReferenceOrigin;
    }
  | { kind: "steps"; name: string; hash: string; made?: string };

/** Whether the row still holds the file opened for viewing or removal. */
const sameFile = (
  now: ListedFile | undefined,
  then: { name: string; addedAt: number; missing?: boolean },
) =>
  now?.name === then.name &&
  now.addedAt === then.addedAt &&
  (now.missing === true) === (then.missing === true);

/** Whether what a Remove card was opened for is listed as it was then. */
const listedStill = (list: BotReferences, then: Confirm) =>
  then.kind === "file"
    ? sameFile(
        list.files.find((each) => each.name === then.name),
        then,
      )
    : then.kind === "steps"
      ? list.steps.some(
          (each) => each.name === then.name && each.hash === then.hash && each.made === then.made,
        )
      : list.memory.some((each) => each.id === then.id && each.revision === then.revision);
const rowOf = (what: Confirm) => (what.kind === "memory" ? what.row : `${what.kind}:${what.name}`);

export function KnowledgePage({
  botId,
  name,
  usesProfile,
  visible,
  admin,
  connection,
  announce,
  onBack,
  activity,
  show,
  onShow,
  changes,
}: {
  botId: string;
  name: string;
  /** Whether the bot gets the person's profile: About you is offered only then. */
  usesProfile: boolean;
  /** Whether the page is in sight: the engine is asked for nothing while it isn't. */
  visible: boolean;
  admin: boolean;
  connection: ConnectionState;
  announce: (text: string) => void;
  onBack: () => void;
  /**
   * The bot's tasks, each by its status and its last message: a turn starting or answering
   * changes it, and each change reads the list again, so what is listed follows the chat beside it.
   */
  activity: string;
  /** A file to open now, asked for from under an answer that read it; `onShow` once it is opening. */
  show: { name: string } | null;
  onShow: () => void;
  changes: ShownChanges;
}) {
  const bridge = useBridge();
  const ids = useId().replace(/[^\w-]/g, "");
  const picker = useRef<HTMLInputElement>(null);
  const addFile = useRef<HTMLButtonElement>(null);
  const page = useRef<HTMLDivElement>(null);
  const listHead = useRef<HTMLHeadingElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const [draft, changeDraft, isUnkept, nextDraft] = usePageDraft(DRAFT, connection, botId);
  const { use, text, file, fileName, scope, stepsName, stepsWhen } = draft;
  // A picked file's text isn't kept as it is: while it is here, it holds what a restart would end.
  const picked = file !== null && !draft.corrected;
  useEffect(() => {
    holdWords("knowledge", picked);
    return () => holdWords("knowledge", false);
  }, [picked]);
  const change = (next: Partial<Draft>) => changeDraft((was) => ({ ...was, ...next }));
  // A give outlives its page: opened again meanwhile, the page still waits for it.
  const [gives, beginGive] = usePageGives("knowledge", connection, botId);
  const [removing, setRemoving] = useState(false);
  const busy = removing || gives.out;
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ use: ReferenceUse; text: string } | null>(null);
  const [read, setRead] = useState<BotReferences | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [options, setOptions] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // The row whose Remove card closed because its file changed.
  const [notRemoved, setNotRemoved] = useState<string | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  // Whether the open file was asked for from the chat: the page then has room to start at it.
  const bringing = useRef<string | null>(null);
  const [fromChat, setFromChat] = useState(false);
  // Each pick, edit, clear and give counts: a file's read is used only if nothing came after it.
  const edits = useRef(0);
  const edited = () => {
    edits.current += 1;
  };

  // Lists are asked for from several places: an answer never replaces that of a later ask.
  const asks = useRef({ last: 0, shown: 0 });
  const list = useCallback(async () => {
    const mine = (asks.current.last += 1);
    const answer = await bridge.invoke({ type: "listBotReferences", botId });
    if (mine > asks.current.shown) {
      asks.current.shown = mine;
      setRead(answer);
      setOpen((was) => {
        if (!was) return null;
        const now = answer.files.find((each) => each.name === was.name);
        if (was.listed ? sameFile(now, was.listed) : !now) return was;
        // Keep the explanation for a file that vanished as it opened, never its reply.
        if ("reading" in was && (!now || now.missing))
          return { name: was.name, listed: now, failed: "gone" };
        return null;
      });
      setReadError(null);
    }
    return answer;
  }, [bridge, botId]);
  const online = connection.status === "connected";
  useEffect(() => {
    if (!online || !visible) return;
    let live = true;
    list().catch((failure: unknown) => live && setReadError(message(failure)));
    return () => {
      live = false;
    };
  }, [list, online, visible, connection.connectedAt, reads, gives.answered, activity]);
  // A file's confirmation says it goes with the next message, so it goes when the bot's tasks
  // next change.
  useEffect(() => setDone((was) => (was?.use === "file" ? null : was)), [activity]);
  // About you is the shared profile: written only while the bot uses it. Once the bot stops, its
  // own memory is chosen, and stays chosen if it uses the profile again: a new choice is needed.
  useEffect(() => {
    if (!usesProfile) changeDraft((was) => (was.scope === "bot" ? was : { ...was, scope: "bot" }));
  }, [usesProfile, changeDraft]);
  const keptIn = usesProfile ? scope : "bot";
  /** Moves focus to a row's Options button, or to the list's heading once the row is gone. */
  const focusRow = (key: string, options?: FocusOptions) =>
    (
      page.current?.querySelector<HTMLElement>(`[data-row="${CSS.escape(key)}"]`) ??
      listHead.current
    )?.focus(options);
  /** Why the Remove card of `row` closed by itself, for a file from how it is listed now. */
  const notRemovedWords = (row: string) => {
    if (row.startsWith("memory:")) return MEMORY_NOT_REMOVED;
    if (row.startsWith("steps:")) return STEPS_NOT_REMOVED;
    const shown = row.slice("file:".length);
    const now = read?.files.find((each) => each.name === shown);
    return now === undefined
      ? fileGoneTitle(shown, name)
      : notRemovedLine(shown, name, now.missing === true);
  };
  // A Remove card closes once the list shows it changed or gone, and the page
  // says why. Its own removal, while it is out, is no such change.
  useEffect(() => {
    if (confirm === null || read === null || busy) return;
    if (listedStill(read, confirm)) return;
    const row = rowOf(confirm);
    // The keyboard was on the card, or on a row that went with it.
    const at = document.activeElement;
    if (at === null || at === document.body || card.current?.contains(at))
      focusRow(row, { preventScroll: true });
    setConfirm(null);
    setError(null);
    setNotRemoved(row);
    announce(notRemovedWords(row));
  });

  const stamp = () => screenStamp(bridge, shownStamp(connection));
  const origin: ReferenceOrigin =
    file === null ? { kind: "passage" } : { kind: "file", name: file };
  const shownStepsName = stepsName ?? stepsNameOf(file);
  const shownWhen = stepsWhen ?? firstLine(text);
  // What the chosen way can't do. A word, not a hook, but named like one: the lint's rules of
  // hooks want it called on every render, not only when the give form is drawn.
  const limit = useLimit(use, name);

  const [replacement, setReplacement] = useState<{ from: Draft; to: Draft } | null>(null);
  const replace = (to: Draft) => {
    const typedText = (file === null || draft.corrected) && text !== "";
    const named = fileName !== (file ?? PASTED_NAME);
    const steps = to.file !== null && (stepsName !== null || stepsWhen !== null);
    if (typedText || named || steps) setReplacement({ from: draft, to });
    else changeDraft((was) => (was === draft ? to : was));
  };
  const choose = async (picked: File | undefined) => {
    edited();
    const mine = edits.current;
    setError(null);
    setDone(null);
    if (picked === undefined) return;
    // Cancel must leave the same file available for a second pick.
    if (picker.current) picker.current.value = "";
    if (picked.size > FILE_MAX_BYTES) return setError(FILE_TOO_LARGE);
    let words: string;
    try {
      words = await picked.text();
    } catch {
      if (mine === edits.current) setError(FILE_UNREAD);
      return;
    }
    // Something came after this pick: its read changes nothing.
    if (mine !== edits.current) return;
    // A file whose bytes aren't text reads with replacement characters or control characters
    // other than a tab and line breaks.
    const notText = [...words].some((char) => {
      const code = char.codePointAt(0)!;
      return code === 0xfffd || (code < 0x20 && code !== 9 && code !== 10 && code !== 13);
    });
    if (notText) return setError(NOT_TEXT_FILE);
    const plain = plainName(picked.name, PASTED_NAME);
    replace({
      ...draft,
      text: words,
      file: plain,
      corrected: false,
      fileName: plain,
      stepsName: null,
      stepsWhen: null,
    });
  };

  const give = async () => {
    edited();
    setError(null);
    setDone(null);
    if (text.trim() === "") return setError(NO_TEXT);
    if (use === "memory" && [...text.trim()].length > MEMORY_MAX_CHARS) {
      return setError(TOO_LONG_TO_REMEMBER);
    }
    const answered = beginGive();
    try {
      if (use === "file") {
        await bridge.invoke({
          type: "addBotReference",
          botId,
          name: plainName(fileName, file ?? PASTED_NAME),
          text,
          stamp: await stamp(),
        });
      } else if (use === "memory") {
        await bridge.invoke({
          type: "addMemoryItem",
          botId,
          scope: keptIn,
          text: text.trim(),
          from: origin,
          stamp: await stamp(),
        });
      } else {
        await bridge.invoke({
          type: "addBotSkill",
          botId,
          name: shownStepsName,
          description: shownWhen,
          text,
          from: origin,
          stamp: await stamp(),
        });
      }
      const said = givenLine(use, name);
      setDone({ use, text: said });
      announce(said);
      // What was given leaves the page, open or not; what was typed since stays.
      changeDraft((was) =>
        was.text === text && was.file === file
          ? { ...DRAFT.blank, use: was.use, scope: was.scope }
          : was,
      );
      if (picker.current) picker.current.value = "";
    } catch (failure) {
      setError(message(failure));
    } finally {
      // Refused or not, the list is what the engine has now: the page open then reads it again.
      answered();
      noteFilesChanged();
      noteMemoryChanged();
    }
  };

  const view = async (fileShown: string, asked = false) => {
    const listed = read?.files.find((each) => each.name === fileShown);
    setOptions(null);
    setNotRemoved(null);
    setFromChat(asked);
    bringing.current = asked ? fileShown : null;
    if (!listed || listed.missing) {
      setOpen({ name: fileShown, listed, failed: "gone" });
      return;
    }
    // Only this press can finish this read. Closing, replacing or opening again retires it.
    const pending: Open = { name: fileShown, listed, reading: true };
    setOpen(pending);
    const finish = (answer: Open | null) => setOpen((was) => (was === pending ? answer : was));
    // The button pressed goes as the file opens: the keyboard stays on the file's row.
    focusRow(`file:${fileShown}`);
    try {
      const answer = await bridge.invoke({ type: "readBotReference", botId, name: fileShown });
      // The read is by name. Its words may already belong to a replacement.
      const refreshed = await list().catch(() => null);
      if (!refreshed) return finish({ name: fileShown, listed, failed: "other" });
      const now = refreshed.files.find((each) => each.name === fileShown);
      finish(sameFile(now, listed) ? { name: fileShown, listed, text: answer.text } : null);
    } catch {
      // The list replaces a vanished file with its explanation before this fallback.
      await list().catch(() => null);
      finish({ name: fileShown, listed, failed: "other" });
    }
  };
  // The file asked for from the chat opens as View file opens it. Once it and its row are drawn, the
  // page scrolls to start at it, and the keyboard is on its row.
  useEffect(() => {
    if (show === null || read === null) return;
    onShow();
    void view(show.name, true);
  });
  useEffect(() => {
    if (bringing.current === null || open === null || "reading" in open || read === null) return;
    if (open.name !== bringing.current) return;
    bringing.current = null;
    focusRow(`file:${open.name}`, { preventScroll: true });
    const shown = page.current?.querySelector(".kn-view");
    (shown?.closest(".kn-item") ?? shown)?.scrollIntoView({
      block: "start",
      behavior: stillMotion() ? "instant" : "smooth",
    });
  }, [open, read]);
  const closeFile = () => {
    setOpen(null);
    if (open !== null) focusRow(`file:${open.name}`);
  };

  /** Opens a Remove card. */
  const askRemove = (what: Confirm) => {
    setError(null);
    setNotRemoved(null);
    setConfirm(what);
  };

  const remove = async (what: Confirm) => {
    setRemoving(true);
    setError(null);
    try {
      if (what.kind === "file") {
        // The file is read again first: one changed or put back since the card opened stays.
        const now = await list();
        if (!listedStill(now, what)) return;
        await bridge.invoke({
          type: "removeBotReference",
          botId,
          name: what.name,
          // The engine holds the removal to it too: nothing comes in between.
          listed: { addedAt: what.addedAt, missing: what.missing },
          stamp: await stamp(),
        });
        setOpen((was) => (sameFile(was?.listed, what) ? null : was));
      } else if (what.kind === "memory") {
        const { id, revision, entryId } = what;
        await (revision === undefined
          ? bridge.invoke({
              type: "changeMemoryItem",
              botId,
              id,
              text: null,
              stamp: await stamp(),
            })
          : bridge.invoke({
              type: "removeMemoryItem",
              botId,
              id,
              revision,
              ...(entryId === undefined ? {} : { entryId }),
              stamp: await stamp(),
            }));
      } else {
        const checked = await stamp();
        if (hasPageDraft(EDIT_DRAFT, connection, `${botId}/${what.name}`))
          return setError(STEPS_EDITED);
        await bridge.invoke({
          type: "removeBotSkill",
          botId,
          name: what.name,
          hash: what.hash,
          ...(what.made !== undefined && { made: what.made }),
          stamp: checked,
        });
      }
      announce(what.kind === "memory" ? MEMORY_REMOVED : removedLine(what.name));
      setConfirm(null);
      setOptions(null);
      listHead.current?.focus();
    } catch (failure) {
      // Refused because it changed since: the list, read again, closes the card and says so.
      const now = await list().catch(() => null);
      if (now !== null && !listedStill(now, what)) return;
      setError(message(failure));
    } finally {
      // Refused or not, the list is what the engine has now.
      setReads((n) => n + 1);
      noteFilesChanged();
      noteMemoryChanged();
      setRemoving(false);
    }
  };

  const files = read?.files ?? [];
  // About you only while the bot uses the profile.
  const memory = (read?.memory ?? []).filter((each) => usesProfile || each.scope !== "personal");
  // Two that read the same share an id, not a revision (#6390).
  const memoryRow = ({ id, revision }: (typeof memory)[number]) =>
    `memory:${memory.filter((other) => other.id === id).length > 1 ? revision : id}`;
  const steps = read?.steps ?? [];
  // A file listed as missing is gone or changed: the bot doesn't have it.
  const present = new Set(files.filter((each) => !each.missing).map((each) => each.name));
  // What this bot remembers from a file of its own: an About you item names a file, which may have
  // been another bot's.
  const rememberedFrom = (fileShown: string) =>
    memory.filter(
      (each) =>
        each.scope !== "personal" && each.from.kind === "file" && each.from.name === fileShown,
    ).length;
  const scopes = scopeChoices(name).filter((each) => each.scope === "bot" || usesProfile);
  const chooseUse = (chosen: ReferenceUse) => {
    change({ use: chosen });
    setError(null);
    setDone(null);
  };
  const empty = read !== null && files.length + memory.length + steps.length === 0;

  const optionsButton = (key: string, label: string) => (
    <button
      type="button"
      className="icon-button"
      data-variant="quiet"
      aria-label={OPTIONS(label)}
      aria-expanded={options === key}
      data-row={key}
      onClick={() => {
        setOptions(options === key ? null : key);
        setNotRemoved(null);
      }}
    >
      <MoreIcon />
    </button>
  );
  const confirmCard = (key: string, what: Confirm, title: string, line: string, button: string) => (
    <div className="b-note kn-confirm" role="group" aria-label={title} ref={card}>
      <div className="kn-grow">
        <p>
          <b>{title}</b>
        </p>
        <p>{line}</p>
        {error && (
          <p className="b-field-error" role="alert">
            {error}
          </p>
        )}
        <div className="b-actions kn-end">
          <button
            type="button"
            className="button"
            data-size="sm"
            disabled={busy}
            onClick={() => {
              setConfirm(null);
              focusRow(key);
            }}
          >
            {CANCEL}
          </button>
          <button
            type="button"
            className="button"
            data-variant="danger"
            data-size="sm"
            disabled={busy}
            onClick={() => void remove(what)}
          >
            {button}
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <div
      data-testid="knowledge-page"
      className="kn"
      data-from-chat={fromChat && open !== null ? "" : undefined}
      ref={page}
    >
      <div className="b-subhead">
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Back to settings"
          disabled={busy}
          onClick={onBack}
        >
          <BackIcon />
        </button>
        <h3 tabIndex={-1} data-bs-focus="">
          {KNOWLEDGE}
        </h3>
      </div>

      {admin && (
        <section aria-labelledby={`${ids}-give`}>
          <h4 className="b-group" id={`${ids}-give`}>
            {giveHeading(name)}
          </h4>
          <ul
            className="b-choices kn-uses"
            role="radiogroup"
            aria-labelledby={`${ids}-give`}
            onKeyDown={radioKeys(
              uses(name).map((each) => each.use),
              use,
              chooseUse,
            )}
          >
            {uses(name).map((each) => (
              <li key={each.use}>
                <button
                  type="button"
                  className="b-choice"
                  role="radio"
                  aria-checked={use === each.use}
                  tabIndex={use === each.use ? 0 : -1}
                  data-use={each.use}
                  onClick={() => chooseUse(each.use)}
                >
                  <span className="kn-badge" aria-hidden="true">
                    {each.use === "file" ? (
                      <FileIcon />
                    ) : each.use === "memory" ? (
                      <BookmarkIcon />
                    ) : (
                      <RepeatIcon />
                    )}
                  </span>
                  <span className="b-choice-text">
                    <span className="b-choice-title">{each.title}</span>
                    <span className="b-choice-sub">{each.line}</span>
                  </span>
                  <CheckIcon className="b-tick" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>

          <div className="kn-form" data-keeps-words="">
            <div className="b-actions">
              <input
                ref={picker}
                type="file"
                className="kn-picker"
                accept=".txt,.md,.markdown,.csv,.json,.text,text/plain,text/markdown,text/csv"
                aria-label={ADD_FILE}
                aria-hidden="true"
                tabIndex={-1}
                onChange={(event) => void choose(event.target.files?.[0])}
              />
              <button
                ref={addFile}
                type="button"
                className="button"
                data-size="sm"
                disabled={busy}
                onClick={() => picker.current?.click()}
              >
                <UploadIcon aria-hidden="true" />
                {ADD_FILE}
              </button>
              {nextDraft && !picked && (
                <NextDraft
                  announce={announce}
                  field={() => page.current?.querySelector<HTMLTextAreaElement>(".kn-text")}
                  busy={busy}
                  show={() => {
                    if (!nextDraft()) return false;
                    edited();
                    setError(null);
                    setDone(null);
                    return true;
                  }}
                />
              )}
              {file !== null && (
                <span className="kn-chip" data-testid="knowledge-chosen">
                  <FileIcon aria-hidden="true" />
                  <span>{file}</span>
                  <button
                    type="button"
                    className="icon-button"
                    data-variant="quiet"
                    data-size="sm"
                    aria-label={clearFile(file)}
                    disabled={busy}
                    onClick={() => {
                      edited();
                      replace({
                        ...draft,
                        file: null,
                        corrected: false,
                        text: "",
                        fileName: PASTED_NAME,
                      });
                    }}
                  >
                    <CloseIcon />
                  </button>
                </span>
              )}
            </div>
            <label className="b-field">
              <span>{TEXT_LABEL}</span>
              <textarea
                className="input kn-text"
                value={text}
                placeholder={TEXT_PLACEHOLDER}
                disabled={busy}
                onChange={(event) => {
                  edited();
                  change({ text: event.target.value, corrected: file !== null });
                  setDone(null);
                }}
              />
            </label>
            {isUnkept && (
              <p className="b-hint" role="status">
                {NOT_KEPT}
              </p>
            )}
            {use === "file" && (
              <label className="b-field">
                <span>{FILE_NAME}</span>
                <input
                  className="input"
                  type="text"
                  value={fileName}
                  maxLength={120}
                  disabled={busy}
                  onChange={(event) => {
                    edited();
                    change({ fileName: event.target.value });
                  }}
                />
              </label>
            )}
            {use === "memory" && (
              <div
                role="radiogroup"
                aria-labelledby={`${ids}-scope`}
                onKeyDown={radioKeys(
                  scopes.map((each) => each.scope),
                  keptIn,
                  (chosen) => change({ scope: chosen }),
                )}
              >
                <h4 className="b-group" id={`${ids}-scope`}>
                  {KEEP_IN}
                </h4>
                <ul className="b-choices">
                  {scopes.map((each) => (
                    <li key={each.scope}>
                      <button
                        type="button"
                        className="b-choice"
                        role="radio"
                        aria-checked={keptIn === each.scope}
                        tabIndex={keptIn === each.scope ? 0 : -1}
                        onClick={() => change({ scope: each.scope })}
                      >
                        <span className="b-choice-text">
                          <span className="b-choice-title">{each.title}</span>
                          <span className="b-choice-sub">{each.line}</span>
                        </span>
                        <CheckIcon className="b-tick" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {use === "steps" && (
              <>
                <label className="b-field">
                  <span>{STEPS_NAME}</span>
                  <input
                    className="input"
                    type="text"
                    value={shownStepsName}
                    maxLength={120}
                    disabled={busy}
                    onChange={(event) => {
                      edited();
                      change({ stepsName: event.target.value });
                    }}
                  />
                </label>
                <label className="b-field">
                  <span>{STEPS_WHEN}</span>
                  <input
                    className="input"
                    type="text"
                    value={shownWhen}
                    maxLength={1024}
                    placeholder={STEPS_WHEN_PLACEHOLDER}
                    disabled={busy}
                    onChange={(event) => {
                      edited();
                      change({ stepsWhen: event.target.value });
                    }}
                  />
                </label>
              </>
            )}
            <p className="b-hint">{limit}</p>
            <div className="b-actions kn-give">
              <button
                type="button"
                className="button"
                data-variant="primary"
                data-size="sm"
                disabled={busy}
                onClick={() => void give()}
              >
                {giveButton(use, name)}
              </button>
            </div>
            {error && confirm === null && (
              <p className="b-field-error" role="alert">
                {error}
              </p>
            )}
            {done && (
              <p className="b-hint kn-done" role="status">
                <CheckIcon aria-hidden="true" />
                {done.text}
              </p>
            )}
          </div>
        </section>
      )}

      {admin && visible && replacement?.from === draft && (
        <ConfirmChange
          {...(replacement.to.file === null ? CLEAR_CHANGES : REPLACE_DRAFT)}
          fallbackFocus={addFile}
          onCancel={() => setReplacement(null)}
          onAction={() => {
            changeDraft((was) => (was === replacement.from ? replacement.to : was));
            setReplacement(null);
          }}
        />
      )}

      <section aria-labelledby={`${ids}-has`} data-testid="knowledge-has">
        <h4 className="b-group" id={`${ids}-has`} ref={listHead} tabIndex={-1}>
          {hasHeading(name)}
        </h4>
        {read === null && !readError && <p role="status">{LOADING}</p>}
        {readError && (
          <div className="b-note" data-tone="warn">
            <div className="kn-grow">
              <p>{listFailed(readError)}</p>
              <div className="b-actions">
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => setReads((n) => n + 1)}
                >
                  {TRY_AGAIN}
                </button>
              </div>
            </div>
          </div>
        )}
        {notRemoved !== null &&
          !files.some((each) => `file:${each.name}` === notRemoved) &&
          !steps.some((each) => `steps:${each.name}` === notRemoved) &&
          !memory.some((each) => memoryRow(each) === notRemoved) && (
            <p className="b-hint">{notRemovedWords(notRemoved)}</p>
          )}
        {empty && <p className="b-hint">{NOTHING_GIVEN}</p>}
        {read !== null &&
          changes
            .gone(
              "file",
              files.map((each) => each.name),
            )
            .map((line) => (
              <p key={line} className="b-hint">
                {line}
              </p>
            ))}
        {read !== null && !empty && (
          <ul className="kn-list">
            {files.map((each) => {
              const key = `file:${each.name}`;
              const shown = open?.listed && sameFile(each, open.listed) ? open : null;
              return (
                <li
                  key={key}
                  className="kn-item"
                  data-kind="file"
                  data-name={each.name}
                  data-missing={each.missing ? "" : undefined}
                >
                  <div className="kn-row">
                    <span className="kn-badge" aria-hidden="true">
                      <FileIcon />
                    </span>
                    <span className="kn-words">
                      <b>{each.name}</b>
                      <span className="kn-line">
                        {rowLine(FILE_KIND, name, null)}
                        {each.imported && ` · ${CAME_WITH_IMPORT}`}
                        {changes.by("file", each.name) && ` · ${changes.by("file", each.name)}`}
                      </span>
                      {each.missing && (
                        <span className="kn-line" data-tone="warn">
                          {fileGoneTitle(each.name, name)}
                        </span>
                      )}
                      {notRemoved === key && (
                        <span className="kn-line" data-tone="warn">
                          {notRemovedWords(key)}
                        </span>
                      )}
                    </span>
                    {(admin || !each.missing) && optionsButton(key, each.name)}
                  </div>
                  {options === key && (
                    <div className="b-actions kn-end kn-options">
                      {!each.missing && (
                        <button
                          type="button"
                          className="button"
                          data-size="sm"
                          onClick={() => void view(each.name)}
                        >
                          <EyeIcon aria-hidden="true" />
                          {VIEW_FILE}
                        </button>
                      )}
                      {admin && (
                        <button
                          type="button"
                          className="button"
                          data-size="sm"
                          onClick={() =>
                            askRemove({
                              kind: "file",
                              name: each.name,
                              addedAt: each.addedAt,
                              missing: each.missing === true,
                            })
                          }
                        >
                          <TrashIcon aria-hidden="true" />
                          {REMOVE}
                        </button>
                      )}
                    </div>
                  )}
                  {confirm?.kind === "file" &&
                    sameFile(each, confirm) &&
                    confirmCard(
                      key,
                      confirm,
                      removeTitle(each.name),
                      each.missing
                        ? removeMissingLine(name)
                        : removeFileLine(name, rememberedFrom(each.name)),
                      REMOVE_FILE,
                    )}
                  {shown && (
                    <FileView
                      open={shown}
                      bot={name}
                      admin={admin}
                      onClose={closeFile}
                      onRetry={() => void view(each.name)}
                    />
                  )}
                </li>
              );
            })}
            {memory.map((each) => {
              const key = memoryRow(each);
              const fromFile = each.from.kind === "file" ? each.from.name : null;
              // Said only of the bot's own memory: an About you item may name another bot's file.
              const gone =
                fromFile !== null && each.scope !== "personal" && !present.has(fromFile)
                  ? fromFile
                  : null;
              return (
                <li key={key} className="kn-item" data-kind="memory">
                  <div className="kn-row">
                    <span className="kn-badge" aria-hidden="true">
                      <BookmarkIcon />
                    </span>
                    <span className="kn-words">
                      <b className="kn-clip">{each.text}</b>
                      <span className="kn-line">
                        {rowLine(MEMORY_KIND, name, each.from, each.scope === "personal")}
                      </span>
                      {gone !== null && <span className="kn-line">{fileGoneLine(gone)}</span>}
                      {notRemoved === key && (
                        <span className="kn-line" data-tone="warn">
                          {notRemovedWords(key)}
                        </span>
                      )}
                    </span>
                    {admin && !each.cantChange && optionsButton(key, each.text.slice(0, 40))}
                  </div>
                  {options === key && (
                    <div className="b-actions kn-end kn-options">
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        onClick={() =>
                          askRemove({
                            kind: "memory",
                            row: key,
                            id: each.id,
                            revision: each.revision,
                            entryId: each.entryId,
                            from: each.from,
                          })
                        }
                      >
                        <TrashIcon aria-hidden="true" />
                        {REMOVE}
                      </button>
                    </div>
                  )}
                  {confirm?.kind === "memory" &&
                    confirm.row === key &&
                    confirmCard(
                      key,
                      confirm,
                      REMOVE_THIS_MEMORY,
                      removeMemoryLine(
                        name,
                        fromFile !== null && present.has(fromFile) ? fromFile : null,
                      ),
                      REMOVE_MEMORY,
                    )}
                </li>
              );
            })}
            {steps.map((each) => {
              const key = `steps:${each.name}`;
              return (
                <li key={key} className="kn-item" data-kind="steps">
                  <div className="kn-row">
                    <span className="kn-badge" aria-hidden="true">
                      <RepeatIcon />
                    </span>
                    <span className="kn-words">
                      <b>{each.name}</b>
                      <span className="kn-line">{rowLine(STEPS_KIND, name, each.from)}</span>
                      {notRemoved === key && (
                        <span className="kn-line" data-tone="warn">
                          {notRemovedWords(key)}
                        </span>
                      )}
                    </span>
                    {admin && optionsButton(key, each.name)}
                  </div>
                  {options === key && (
                    <div className="b-actions kn-end kn-options">
                      <button
                        type="button"
                        className="button"
                        data-size="sm"
                        onClick={() => {
                          const { name, hash, made } = each;
                          if (hash === undefined) return setError(STEPS_UNCHECKED);
                          askRemove({
                            kind: "steps",
                            name,
                            hash,
                            ...(made !== undefined && { made }),
                          });
                        }}
                      >
                        <TrashIcon aria-hidden="true" />
                        {REMOVE}
                      </button>
                    </div>
                  )}
                  {confirm?.kind === "steps" &&
                    confirm.name === each.name &&
                    confirmCard(
                      key,
                      confirm,
                      removeTitle(each.name),
                      removeStepsLine(name),
                      REMOVE_STEPS,
                    )}
                </li>
              );
            })}
          </ul>
        )}
        {open !== null && !files.some((each) => each.name === open.name) && "failed" in open && (
          <FileView
            open={open}
            bot={name}
            admin={admin}
            onClose={closeFile}
            onRetry={() => void view(open.name)}
          />
        )}
      </section>
    </div>
  );
}

/** A file's text as the bot has it now, or why it couldn't be read and what the person can do. */
function FileView({
  open,
  bot,
  admin,
  onClose,
  onRetry,
}: {
  open: Open;
  bot: string;
  admin: boolean;
  onClose: () => void;
  onRetry: () => void;
}) {
  if ("reading" in open) return <p role="status">{LOADING}</p>;
  if ("failed" in open) {
    const gone = open.failed === "gone";
    return (
      <div className="b-note kn-view" data-tone="warn" role="alert" data-testid="knowledge-failed">
        <div className="kn-grow">
          <p>
            <b>{gone ? fileGoneTitle(open.name, bot) : readFailedTitle(open.name)}</b>
          </p>
          {admin && <p>{gone ? FILE_GONE_NEXT : READ_FAILED_NEXT}</p>}
          <div className="b-actions">
            {!gone && (
              <button type="button" className="button" data-size="sm" onClick={onRetry}>
                {TRY_AGAIN}
              </button>
            )}
            <button type="button" className="button" data-size="sm" onClick={onClose}>
              {CLOSE_FILE}
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="b-note kn-view" data-testid="knowledge-file">
      <div className="kn-grow">
        <div className="kn-between">
          <b>{open.name}</b>
          <button
            type="button"
            className="icon-button"
            data-variant="quiet"
            data-size="sm"
            aria-label={CLOSE_FILE}
            onClick={onClose}
          >
            <CloseIcon />
          </button>
        </div>
        <pre className="kn-original">{open.text}</pre>
      </div>
    </div>
  );
}

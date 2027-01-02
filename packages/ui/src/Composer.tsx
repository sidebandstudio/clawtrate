import { AppTag } from "./apps/AppChat.tsx";
import {
  atMenuRows,
  mentionRows,
  computerOn,
  isPersonsOwn,
  isDrawnPictureSize,
  isSpeechService,
  isStopNow,
  jsonTextLength,
  mainTaskKey,
  MAX_ATTACHMENTS_PER_MESSAGE,
  MAX_MENU_QUERY_CHARS,
  MAX_MENU_ROWS,
  menuRowsOf,
  MAX_SHOWN,
  parseThreadLinkMarkdown,
  UNTITLED_THREAD,
  THREAD_DRAG_TYPE,
  threadChip,
  withoutThreadLinks,
  withThreadLinks,
  MAX_MESSAGE_CHARS,
  MAX_MESSAGE_JSON_CHARS,
  MAX_QUOTES,
  quotedMessage,
  HostReplyLost,
  newSendId,
  randomId,
  RECORDING_KEPT,
  recordingFor,
  refusedFiles,
  refusedLinkState,
  refusedTaskId,
  refusedWeekLimit,
  takenBackSend,
  trimTyped,
  unansweredSend,
  unsureSend,
  type AttachmentInfo,
  type BridgeResultByType,
  type ClawtrateBridge,
  type LinkedThread,
  type Bot,
  type ClawtrateState,
  type MenuRow,
  type MeantFor,
  type OutgoingMessage,
  type Quote,
  type RefusedLinkState,
  type Run,
  type SendLimits,
  type Transcript,
  type WeekLimitRefused,
  type WorkMachine,
} from "@clawtrate/core";
import { TOO_MUCH_WAITING } from "@clawtrate/engine/wire";
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { useBridge, useClawtrateSelector, useClawtrateState } from "./bridge.tsx";
import { NO_ROOM_TO_SETTLE, requireKeptEdit } from "./edit-waiting.ts";
import {
  beginEdit,
  draftBelow,
  editing,
  endEdit,
  onEditing,
  openedEdit,
  underEdit,
} from "./editing.ts";
import { Avatar } from "./Avatar.tsx";
import { readDraftChips, writeDraftChips } from "./draft-chips.ts";
import { useAnswerMask } from "./answer-mask.tsx";
import { DraftReturn } from "./draft-return.ts";
import { useDraftsFull } from "./draft-copy.ts";
import { arrivedAt, draftHome } from "./draft-home.ts";
import { NextRun } from "./NextRun.tsx";
import {
  givenBack,
  HAND_TO_WORDS,
  handToOf,
  keptHandTo,
  readDraftHandTo,
  sentHere,
  writeDraftHandTo,
  type HandTo,
} from "./hand-to.ts";
import { modalOver } from "./bots/on-top.ts";
import { askedWhere, botOfChat, sendsOnceBack, waitingComputer } from "./bots/works-on-words.ts";
import { checkDictated, endWhy, moveWhy, onWhy, sayWhy, whyBack, type Why } from "./draft-why.ts";
import { Glyph } from "./cards/parts.tsx";
import { answersOf, typedDraft } from "./cards/question-draft.ts";
import { pressQuestion } from "./cards/question-press.ts";
import { STILL_MS } from "./cards/still.ts";
import {
  earlierWords,
  isMixed,
  keepsOwn,
  mayGo,
  moveEarlier,
  othersWords,
  putAside,
  SECRET_WORDS,
  isPassing,
  letPass,
  secretAnswerTo,
  stillHolds,
  takeEarlier,
  withoutSent,
  writeWords,
  type Written,
} from "./secret-draft.ts";
import { toldApartFiles } from "./same-name-files.ts";
import { sameShown, screenStamp, shownStamp, type ShownStamp } from "./stamp.ts";
import { collectPieces } from "./reduced-picture.ts";
import { collectBytes } from "./work/content.ts";
import { sentDocument } from "./work/file-kind.ts";
import {
  carry,
  draftAnew,
  draftArrived,
  draftChoices,
  drawnNoMore,
  isSecretDraft,
  keepHere,
  keptAfterAll,
  keptDraft,
  keptEntry,
  letGoTyped,
  showsWords,
  markArrived,
  finishMove,
  moveKept,
  beginJoin,
  endJoin,
  needsRecipient,
  keptNeedsRecipient,
  typedHere,
  readDraft,
  readDraftApp,
  returnDraftApp,
  takeOver,
  writeDraftApp,
  onCarried,
  onUnkept,
  unkeptDrafts,
  writeEntry,
} from "./kept-drafts.ts";
import { asPressed, cameBack, inOrder } from "./came-back.ts";
import { pastedFrom } from "./pasted.ts";
import { LINK_OFFER, onlyLink, usePastedLinks } from "./pasted-links.ts";
import {
  attachedAs,
  heldOf,
  holdFilesOf,
  isHere,
  isOnlyHere,
  keepFiles,
  keepRefused,
  keepsFilesAway,
  holdsFile,
  keptFilesOf,
  letGoFiles,
  letGoIds,
  limitPreviews,
  mayHaveLeft,
  moveStuck,
  onFilesChanged,
  onStuckFiles,
  refusedFilesOf,
  restoredReading,
  savingFile,
  type Attached,
  storeFilesAgain,
  stuckFilesOf,
  sureOfFiles,
  takesOff,
  unsureFilesOf,
} from "./kept-files.ts";
import { ENGINE_FILES, storedAt } from "./kept-file-lists.ts";
import {
  addLateFiles,
  attachedOf,
  lateChat,
  maySecretAsk,
  withAdded,
  type LateFiles,
} from "./late-files.ts";
import {
  alreadyBack,
  askOf,
  keepSend,
  keepWaiting,
  lookedAt,
  keyIn,
  NO_ROOM,
  onKeptSends,
  recoverSends,
  sendsBack,
  useNoRoom,
  type Became,
  type KeptSend,
  type KeptSendFile,
  type MarkReturn,
  type WaitingSend,
} from "./kept-sends.ts";
import { addLinkWords, onLinkWords, takeLinkWords } from "./link-words.ts";
import {
  endFinished,
  endPrivate,
  filesBack,
  markPrivate,
  PRIVATE_FILE,
  movePrivate,
  privateCopies,
  privateSent,
} from "./private-files.ts";
import { holdRecording, useWaitingRecording } from "./unsent-here.ts";
import { attachedSize, DEFAULT_LIMITS, messageRefusal, refusalFor } from "./file-limits.ts";
import { refusedFilesReason } from "./file-refusals.ts";
import { atStart } from "./format.ts";
import {
  ArrowUpIcon,
  CallIcon,
  ChevronIcon,
  CloseIcon,
  FileIcon,
  MicIcon,
  PlusIcon,
} from "./icons.tsx";
import { CallNote, useCall, useCallUnsent } from "./Call.tsx";
import { CALL_SCREEN_WORDS } from "./calls.ts";
import {
  createDictation,
  DICTATION_WORDS,
  OFF,
  placeWords,
  type Dictation,
  type KeptLine,
  type DictationView,
} from "./dictation.ts";
import { DictationBar, DictationNote, setDictatingNow, useSpeechOn } from "./Dictation.tsx";
import { useSpeechServices } from "./speech-services.ts";
import {
  answerPress,
  beginAnswer,
  boxBegun,
  boxEmptied,
  boxLeft,
  draftAnswers,
  keptAnswers,
  MEANT_WORDS,
  setDraftAnswers,
  storeDraftAnswers,
  together,
  useDraftAnswers,
  wroteAnswers,
} from "./draft-answers.ts";
import {
  boxQuestion,
  composerFor,
  couldNotStart,
  folderExplains,
  folderWords,
  openQuestion,
  ON_ITS_WAY_WORDS,
  mustChoose,
  pausedOnTeam,
  queuedWords,
  secretAsked,
  sendName,
  shelfMessages,
  unconfirmedNewTask,
  type ComposerView,
  type SendMode,
} from "./live.ts";
import { useWaitsFor } from "./queued-on.ts";
import {
  TEAM_BOX_WORDS,
  teamAtRows,
  teamSendName,
  whoMaySee,
  type OpenChatBox,
} from "./team-chat/at-team.ts";
import "./team-chat/open-chat.css";
import { AT_MENU_WORDS, ForeignAnswerError, linkableInBatches, shownAt } from "./at-menu.ts";
import { menuHasKeyboard } from "./window-keys.ts";
import { Menu, menuInSight } from "./Menu.tsx";
import { rowsInPlace, type SendRow, type SendRows } from "./send-menu.ts";
import {
  CHAT_COMMAND_REFUSED,
  chipTag,
  chosenText,
  DESKTOP_AT_WORDS,
  DESKTOP_TAG,
  leadingCommand,
  tasksRefusal,
  matches,
  MENU_WORDS,
  menuAt,
  OWN_MARK,
  sentText,
  shown,
} from "./menu-rows.ts";
import { tileOf } from "./picture-preview.ts";
import { OpenableAttachment } from "./PictureViewer.tsx";
import { isNotAvailable, notAvailableWords } from "./NotAvailable.tsx";
import {
  bindQuotes,
  editQuote,
  bringBack,
  heldAgain,
  moveQuotes,
  quoteCopy,
  onQuotes,
  putQuotesBack,
  quotesAt,
  quotesKeptAt,
  quotePlaces,
  recalled,
  removeQuote,
  storeQuotes,
  takeQuotes,
  useQuotes,
  type HeldQuote,
  type QuotePlace,
} from "./quotes.ts";
import { OpenTaskContext } from "./cards/context.tsx";
import { ChatCovered } from "./settings-close.ts";
import { QuoteAction } from "./ReplyQuotes.tsx";
import { QuoteChips, QUOTE_WORDS } from "./SentQuotes.tsx";
import { ShelfFiles } from "./ShelfFiles.tsx";
import {
  askAboutFile,
  currentReadingAsk,
  dropReadingChip,
  pageChip,
  pagedText,
  readingSent,
  setReadingOff,
  useReadingAsk,
} from "./work/reading-ask.ts";
import { ARTIFACT_WORDS } from "./work/artifact.ts";
import { TEAM_CHAT_WORDS } from "./TeamChat.tsx";
import { ThreadChipFace, ThreadLinksContext, ThreadStateFace } from "./ThreadLink.tsx";
import { canFocus } from "./chat-focus.ts";
import { ChatOrigin } from "./chat-origin.ts";
import { useGoneLinks } from "./gone-links.ts";
import { goneLinksNote, linkReach, showLinkBox, toldApart, tooManyLinks } from "./thread-links.ts";
import type { PageRequest } from "./work/InteractivePage.tsx";
import { WeekLimitRefusal } from "./usage/WeekLimitRefusal.tsx";
import { namedAfter, sentBy, takesChats } from "./whose.ts";
import { command, isMac, shortcutKeys } from "./shortcut-keys.ts";
import { chatScope } from "./appearance/designer/theme-chat.ts";
import {
  THEME_ROW,
  themeCommandOf,
  useThemeCommand,
  withThemeRow,
} from "./appearance/designer/theme-command.ts";

export { draftHome } from "./draft-home.ts";
export { messageRefusal, refusalFor, size } from "./file-limits.ts";

/** How long a touch on Send is held before its menu opens. */
const LONG_PRESS_MS = 500;

// Beside a draft's words, the keys of the tasks added to it, in order, and nothing else about them:
// kept the same way and as long as the words.
const draftTasks = new Map<string, string[]>();
/** A chip's refusal: the engine's sentence, and what became of its thread when it is that. */
const linkRefusalOf = (error: unknown) => ({
  reason: error instanceof Error ? error.message : String(error),
  state: refusedLinkState(error),
});

onCarried((from, to) => carry(draftTasks, from, to));
function readDraftTasks(key: string): string[] {
  return draftTasks.get(key) ?? readDraftList(`clawtrate.draft-tasks.${key}`);
}
export function writeDraftTasks(key: string, keys: string[]): void {
  draftTasks.set(key, keys);
  writeDraftList(`clawtrate.draft-tasks.${key}`, keys);
}
/** The tasks added to the draft of `key`, here or in another window. */
export const allDraftTasks = (key: string): string[] => [
  ...new Set([...readDraftTasks(key), ...readDraftList(`clawtrate.draft-tasks.${key}`)]),
];

/**
 * The drafts whose press waits for what it reads before its message can go. A second press is the
 * same one, also in a box drawn anew as the chat was left and opened again.
 */
const looking = new Set<string>();
const isLooking = (key: string) => [...looking].some((each) => draftHome(each) === draftHome(key));
/**
 * The chats being looked up for a draft and the bot its message goes to. What answers once that
 * message has gone, or goes to another bot, links nothing: it would go with the next one.
 */
const lookups = new Set<{ draft: string; to: string | undefined }>();
const endLookups = (draft: string): void => {
  for (const each of lookups) if (draftHome(each.draft) === draftHome(draft)) lookups.delete(each);
};
/** The stand-ins whose conversation arrived in this window, each with that conversation's key. */
const listedAs = new Map<string, string>();
/**
 * What words are said for, as Dictate is pressed: the question they are the secret answer to, and the
 * one the box was for as it began, which words that find the box empty answer. Null for a message.
 * `passing`: the run that asks was being stopped by then, as for words typed (`Written.passing`).
 */
type SaidFor = { answers: string | null; begun: string | null; passing: true | undefined };
/**
 * The recording that waits for a draft while its composer isn't drawn. One at most, as the host
 * holds one.
 */
let keptRecording:
  | ({ home: string; line: KeptLine; drop: (() => void) | undefined } & SaidFor)
  | null = null;
let shownDictation: { home: () => string; session: Dictation } | null = null;

/** The question names the recording. Only a successful deletion gives it up, wherever it waits then. */
export function recordingIn(engineId: string | null, taskKey: string): (() => void) | null {
  if (!engineId) return null;
  const home = draftHome(`engine:${engineId}|${taskKey}`);
  const shown = () =>
    shownDictation?.home() === home && shownDictation.session.hasRecording(true)
      ? shownDictation.session
      : null;
  const waiting = () =>
    keptRecording && draftHome(keptRecording.home) === home ? keptRecording : null;
  if (!shown() && !waiting()) return null;
  return () => {
    const here = shown();
    if (here) {
      here.discard();
      here.drop();
    }
    const parked = waiting();
    if (parked) {
      keptRecording = null;
      parked.drop?.();
      holdRecording(null, !!shownDictation && shownDictation.session.view().phase !== "off");
    }
  };
}
/** The composers drawn for each draft key, told when its words or tasks are written for them. */
type DraftReader = (returnedAbove?: number | null) => void;
const draftReaders = new Map<string, Set<DraftReader>>();
export function onDraftWritten(key: string, read: DraftReader): () => void {
  const readers = draftReaders.get(key) ?? new Set();
  draftReaders.set(key, readers);
  readers.add(read);
  return () => {
    readers.delete(read);
    if (readers.size === 0) draftReaders.delete(key);
  };
}
// A refused send can outlive both the composer and the screen that took its place.
const returns = new Set<(key: string) => void>();
export function onDraftReturned(read: (key: string) => void): () => void {
  returns.add(read);
  return () => {
    returns.delete(read);
  };
}
const draftWritten = (key: string, returnedAbove?: number | null): void => {
  for (const read of [...(draftReaders.get(key) ?? [])]) read(returnedAbove);
};

/** Whether a chat's message field holds no words, followed as they are typed or put there. */
export function useFieldEmpty(scope: string | null, taskKey: string): boolean {
  const key = draftHome(`${scope ?? ""}|${taskKey}`);
  const isEmpty = () => readDraft(key) === "";
  return useSyncExternalStore(
    useCallback((changed) => onDraftWritten(key, changed), [key]),
    isEmpty,
    isEmpty,
  );
}

/** Why the draft of `key` is back in its box (`draft-why.ts`), until its words are others. */
export function useWhyBack(key: string): readonly Why[] {
  const read = () => whyBack(key);
  const why = useSyncExternalStore(
    useCallback(
      (changed) => {
        const stops = [onDraftWritten(key, changed), onWhy(changed)];
        return () => {
          for (const stop of stops) stop();
        };
      },
      [key],
    ),
    read,
    read,
  );
  // Its words are others as drawn: typed back, they are the person's own.
  useEffect(() => {
    if (whyBack(key).length === 0) endWhy(key);
  }, [key, why]);
  return why;
}

/**
 * Two drafts for one chat as one: the shown one's words, a blank line, then the other's. Words that
 * are in both go in once, also where the other is the end of the shown one, typed on.
 */
function joined(shown: string, other: string): string {
  if (other.trim() === "") return shown;
  for (let at = 0; ;) {
    const rest = shown.slice(at);
    if (other.startsWith(rest)) return shown.slice(0, at) + other;
    if (rest.startsWith(other) && /^\s/.test(rest.slice(other.length))) return shown;
    const next = shown.indexOf("\n\n", at);
    if (next < 0) return `${shown}\n\n${other}`;
    at = next + 2;
  }
}

/**
 * A bot's main conversation, drawn as a stand-in at the bot's own key until the engine lists it under
 * its own id (#3784): what the stand-in's draft holds follows it there, its words, the bot they go
 * to, a chosen command, linked tasks, file names, files and passages. A draft kept there already
 * stays first, and the stand-in's goes under it (`joined`). Nothing is sent. True when the box drawn
 * for the stand-in shows what the conversation's holds now.
 */
export function followDraft(
  scope: string | null,
  gatewayId: string | null,
  from: string,
  to: string,
): boolean {
  if (from === to) return false;
  // Into the draft set aside there, never in with a message edited in front of it (#6500).
  const under = underEdit(`${scope ?? ""}|${to}`);
  if (under !== null) {
    const home = `${scope ?? ""}|${from}`;
    followDraft(scope, gatewayId, from, under.slice(under.indexOf("|") + 1));
    const box = `${scope ?? ""}|${to}`;
    // Those of what was sent there, and what is written there later, are the chat's own.
    movePrivate(under, box);
    if (arrivedAt.get(home) === under) arrivedAt.set(home, box);
    return false;
  }
  const [was, now] = [`${scope ?? ""}|${from}`, `${scope ?? ""}|${to}`];
  const draftAt = (key: string, task: string) => ({
    text: readDraft(key),
    app: readDraftApp(key),
    handTo: readDraftHandTo(key),
    chips: readDraftChips(key),
    tasks: readDraftTasks(key),
    names: readDraftList(`clawtrate.draft-files.${key}`),
    files: keptFilesOf(scope, task),
  });
  // Passages are kept by their task, wherever the words are, and say nothing of where those go.
  const holds = ({ text, handTo, chips, tasks, files }: ReturnType<typeof draftAt>) =>
    text !== "" || handTo !== null || chips.length > 0 || tasks.length > 0 || files.length > 0;
  // Left at the stand-in when storage had no room: tried again.
  if (arrivedAt.get(now) === was) arrivedAt.delete(now);
  listedAs.set(was, now);
  // Nothing typed here: what goes is what storage holds now, also where another window changed it.
  const drawn = readDraft(was);
  const chosen = readDraftHandTo(was) !== null || readDraftApp(was) !== null;
  if (drawn ? keptDraft(was) !== drawn : !chosen) drawnNoMore(was);
  const [box, there] = [draftAt(was, from), draftAt(now, to)];
  /** What is kept there goes in too, unless storage didn't take this window's own. */
  const takesAll = secretAnswerTo(now) !== null || !unkeptDrafts().has(now);
  /** What the words that go in with the stand-in's are for. */
  const theirs: (string | null)[] = [];
  // With what another window keeps there, unless storage didn't take this one's own.
  if (secretAnswerTo(now) !== null) putAside(now, othersWords(now));
  else if (!unkeptDrafts().has(now)) {
    const others = othersWords(now);
    there.text = joined(there.text, others);
    if (others.trim() !== "") theirs.push(keptAnswers(now));
  }
  // Another window may have taken what is held here to the conversation already, and then left
  // nothing kept at the stand-in.
  const arrived = draftArrived(was) && keptDraft(was) === "";
  if (arrived || !(holds(box) || earlierWords(was) || quotesKeptAt(gatewayId, from))) {
    if (arrived) finishMove(was, now);
    movePrivate(was, now);
    takeEarlier(was);
    if (box.text && box.text === there.text && box.app !== null && there.app === null)
      writeDraftApp(now, box.app);
    letGoTyped(was);
    arrivedAt.set(was, now);
    setDraftAnswers(was, null);
    moveQuotes(gatewayId, from, to);
    // With nothing at either, the box stays too: a file picker may be open over it (#6789).
    const empty = !holds(box) && !holds(there) && there.names.length === 0;
    return drawn === "" ? empty : drawn === there.text;
  }
  const answers = secretAnswerTo(was);
  const mixed = isMixed(was) ? ({ mixed: true } as const) : {};
  // This window's words, and what another typed at the stand-in since: beside a secret set aside.
  const others = othersWords(was);
  if (answers !== null) putAside(was, others);
  const mine = { text: answers === null ? joined(box.text, others) : box.text, handTo: box.handTo };
  // What all of it is for in one draft, read before any of it moves.
  const own = together(draftAnswers(was), ...(others.trim() === "" ? [] : [keptAnswers(was)]));
  const marks = privateCopies(was, now);
  // Storage can't speak for words it didn't take.
  const isOnlyHere = unkeptDrafts().has(now);
  const tried = isOnlyHere
    ? "join"
    : moveKept(was, now, holds(there), ...marks, ...quoteCopy(gatewayId, from, to));
  // With no room to join them safely both stay as they are, unless the other is in this window alone.
  const moved = tried === "join" && !beginJoin(was, now) && !isOnlyHere ? false : tried;
  if (moved === true && holds(there)) {
    Object.assign(there, { text: "", handTo: null, chips: [], tasks: [], files: [], names: [] });
    theirs.length = 0;
  }
  if (holds(there)) theirs.push(draftAnswers(now));
  const meant = together(own, ...theirs);
  if (moved === "join") {
    markArrived(was);
  } else if (!moved) {
    arrivedAt.delete(was);
    arrivedAt.set(now, was);
    takeOver(was);
    // As one draft there, and in this window whatever storage does.
    writeWords(was, mine.text, { answers, ...mixed, meant: own });
    writeDraftHandTo(was, box.handTo);
    writeDraftChips(was, box.chips);
    writeDraftTasks(was, box.tasks);
    moveQuotes(gatewayId, from, to, true);
    return mine.text === drawn;
  }
  movePrivate(was, now);
  arrivedAt.set(was, now);
  if (takesAll) takeOver(now);
  // What went there of a draft that holds a secret answer is what is set aside from it.
  if (answers !== null && !holds(there)) writeEntry(now, "", false, earlierWords(was), own);
  moveEarlier(was, now);
  letGoTyped(was);
  if (holds(there)) {
    if (box.text) returnDraftApp(now, box.app ?? undefined);
    writeDraftApp(was, null);
  } else if (box.app !== readDraftApp(now)) writeDraftApp(now, box.app);
  takeOver(was);
  writeEntry(was, "", false, "", null);
  writeDraftHandTo(was, null);
  writeDraftChips(was, []);
  writeDraftTasks(was, []);
  writeDraftList(`clawtrate.draft-files.${was}`, []);
  moveStuck(was, now);
  keepFiles(scope, from, []);
  const alone = there.text.trim() === "" && (mine.text.trim() !== "" || !there.handTo);
  const both = givenBack(there, mine);
  const beside = secretAnswerTo(now) !== null;
  if (beside) both.refused = there.text;
  if (answers !== null) both.typed = mine.text;
  let text = alone ? mine.text : joined(both.refused, both.typed);
  let at: Written["at"];
  if (!alone && answers !== null) {
    if (both.refused !== there.text) writeWords(now, both.refused, { answers: null });
    text = `${both.refused}\n\n${both.typed}`;
    at = { from: both.refused.length, to: text.length };
  } else if (!alone && beside) {
    // Never in with a secret there.
    putAside(now, both.typed);
    text = there.text;
  }
  writeWords(now, text, { answers, ...mixed, at, meant });
  setDraftAnswers(was, null);
  writeDraftHandTo(now, alone ? mine.handTo : both.handTo);
  const added = box.chips.filter(
    (chip) => !there.chips.some((each) => each.insert === chip.insert),
  );
  writeDraftChips(now, [...there.chips, ...added]);
  writeDraftTasks(now, [...new Set([...there.tasks, ...box.tasks])]);
  writeDraftList(`clawtrate.draft-files.${now}`, [...new Set([...there.names, ...box.names])]);
  const files = box.files.filter((file) => !there.files.some((each) => each.key === file.key));
  keepFiles(scope, to, [...there.files, ...files]);
  moveWhy(was, now);
  moveQuotes(gatewayId, from, to);
  endJoin(now);
  return text === drawn;
}

/** Whether a question is open in the chat of the draft `home`, as its engine lists that. */
const asksIn = ({ botHomes, connection, tasksByBot }: ClawtrateState, home: string): boolean =>
  (botHomes ?? [{ gatewayId: connection.gatewayId, tasksByBot }]).some((on) =>
    Object.values(on.tasksByBot)
      .flat()
      .some(
        (task) => task.waitingFor === "question" && home === `engine:${on.gatewayId}|${task.key}`,
      ),
  );

/** A question the list alone tells of: which one it is, and whether it asks for a secret, isn't said. */
const LISTED_ASK = { question: null, secret: false };

/** What Edit gives back of a waiting message. */
type TakenBack = Pick<
  BridgeResultByType["takeBackMessage"],
  "text" | "app" | "attachments" | "links" | "sendId"
>;
/** The copy of one that is on its way out of its chat, and the id it goes out under. */
export type KeptEdit = Pick<
  ReturnType<typeof keepSend>,
  "kept" | "gone" | "leaves" | "settled" | "goesInto"
> & {
  id: string;
  /** All of it, as it is kept. */
  send: KeptSend;
  /** Its passages, as they go back: known again by their ids where the app ends meanwhile (#6623). */
  quotes: readonly HeldQuote[];
  /** Asked for before under this id, and it isn't known yet what became of it. */
  again: boolean;
  /** Has it wait beside the box, taken back, until the box is free for it. False with none kept. */
  beside: () => boolean;
};

/**
 * Keeps what Edit takes out of the chat `taskKey` until its draft has it (#5884), as a message on
 * its way is kept: with its answer lost, it is asked for and comes back as one does. Null away from
 * the engine. `queueFor`: the question it goes on waiting behind. `how`: the id it was asked for
 * under before, when it was written, and its place where the engine doesn't say (`KeptSend.left`).
 */
export function keepEdit(
  scope: string | null | undefined,
  taskKey: string,
  message: Pick<OutgoingMessage, "id" | "quotes">,
  back: TakenBack,
  queueFor: string | null = null,
  how: { id?: string; at?: number; left?: number; paragraph?: true; alone?: boolean } = {},
): KeptEdit | null {
  if (!keepsFilesAway(scope)) return null;
  const taken = recalled(back.text);
  const quotes = heldAgain(taken.quotes, message.quotes);
  const { id = randomId(), at = Date.now(), left } = how;
  const home = draftHome(`${scope}|${taskKey}`);
  const files = filesBack(home, message.id, back).map(({ besideSecret, ...info }) => ({
    name: info.fileName,
    mimeType: info.mimeType,
    bytes: info.sizeBytes,
    info,
    ...(besideSecret && { besideSecret }),
  }));
  const send: KeptSend = {
    ...{ id, at, edit: message.id, emptied: true, text: taken.words, handTo: null },
    ...(back.app && { app: back.app }),
    ...(queueFor !== null && { queueFor }),
    ...(left !== undefined && { left }),
    ...(how.paragraph && { paragraph: true as const }),
    ...(how.alone && { alone: true as const }),
    chips: [],
    tasks: back.links ?? [],
    files,
    quotes,
  };
  const kept = keepSend(home, send);
  // With no room to say why it is back, it stays kept, and its chat asks for it.
  const beside = () => {
    if (!kept.waits({ title: TAKEN_BACK, reason: null }, files)) return kept.leaves();
    endPrivate(home, message.id);
    return true;
  };
  const { gone, leaves, settled, goesInto } = kept;
  const again = how.id !== undefined;
  return { id, send, again, kept: kept.kept, gone, beside, leaves, settled, goesInto, quotes };
}

/**
 * A message taken back from the bar or the rail: its words, tasks, files and passages go into
 * the draft kept there, ahead of what it holds, as the composer puts them (`onTakenBack`).
 */
export function keepTakenBack(
  scope: string | null,
  place: QuotePlace,
  message: Pick<OutgoingMessage, "id" | "quotes">,
  back: TakenBack,
  copy: Pick<KeptEdit, "goesInto" | "quotes"> | null = null,
): void {
  const home = draftHome(`${scope ?? ""}|${place.taskKey}`);
  const taken = recalled(back.text);
  putQuotesBack(place, copy?.quotes ?? heldAgain(taken.quotes, message.quotes));
  draftAnew(home);
  if (!typedHere(home) && !readDraft(home)) takeOver(home);
  const typed = { text: readDraft(home), handTo: readDraftHandTo(home) };
  returnDraftApp(home, back.app);
  const kept = givenBack({ text: taken.words, handTo: null }, typed);
  // A secret answer goes to no bot: no name goes in front of it.
  if (secretAnswerTo(home) !== null) kept.typed = typed.text;
  else if (kept.typed !== typed.text) writeWords(home, kept.typed, { answers: null });
  const front = kept.typed.trim() ? `${kept.refused}\n\n` : kept.refused;
  // Finish addressing it before marking the text write. A later choice belongs to the person.
  writeDraftHandTo(home, kept.handTo);
  copy?.goesInto(home);
  writeWords(home, kept.typed.trim() ? front + kept.typed : front, {
    ...{ answers: null, message: true, meant: null },
    at: { from: 0, to: front.length },
  });
  writeDraftTasks(home, [...new Set([...(back.links ?? []), ...readDraftTasks(home)])]);
  const task = home.slice(home.indexOf("|") + 1);
  const ids = back.attachments.map(({ id }) => id);
  keepFiles(scope, task, [
    ...filesBack(home, message.id, back).map((info) => ({
      ...attachedAs(info),
      onEngine: true as const,
    })),
    ...keptFilesOf(scope, task).filter((file) => !file.info || !ids.includes(file.info.id)),
  ]);
  endPrivate(home, message.id);
  // A box already open, or drawn again meanwhile, reads the draft before the chat closes.
  // The earlier draft is now below the message and possibly a bot's name. A blank one was replaced.
  draftWritten(
    home,
    typed.text.trim() ? front.length + kept.typed.length - typed.text.length : null,
  );
  draftWritten(`files:${home}`);
}

const asKept = (file: Attached): KeptSendFile => ({
  ...{ name: file.name, mimeType: file.mimeType, bytes: file.bytes },
  info: file.onEngine && !file.missing ? file.info : null,
  ...(!file.besideSecret && file.reading && { reading: file.reading }),
  ...(isHere(file) && file.info && { held: file.info }),
  ...(file.besideSecret && { besideSecret: true as const }),
  ...(isHere(file) && file.unkept && { unkept: file.unkept }),
  ...(file.missing && { missing: file.missing }),
});

/** The passages that are replies, as the engine takes them. */
const repliesOf = (quotes: readonly HeldQuote[]) =>
  quotes.flatMap(({ reply, text, cut }) =>
    reply ? [{ ...reply, text, ...(cut && { cut }) }] : [],
  );

/** All the box of `home` holds, for one with an engine. */
function boxHolds(home: string) {
  const [scope, task] = [home.slice(0, home.indexOf("|")), home.slice(home.indexOf("|") + 1)];
  const place = { gatewayId: scope.slice("engine:".length), taskKey: task };
  return {
    ...{ scope, task, place, text: readDraft(home), handTo: readDraftHandTo(home) },
    ...{ app: readDraftApp(home), chips: readDraftChips(home), tasks: readDraftTasks(home) },
    ...{ files: keptFilesOf(scope, task), quotes: quotesAt(place) },
  };
}

/**
 * Puts a waiting message that is out of its chat in the box of `home`, whose draft is set aside
 * meanwhile (#6500). False with no room for both: the box is as it was.
 */
function editInBox(home: string, send: KeptSend): boolean {
  openedEdit(home);
  const { scope, task, place } = boxHolds(home);
  const { id: from, edit, app, text, tasks, quotes } = send;
  const files = send.files.flatMap(({ info, besideSecret }) =>
    info
      ? [{ ...attachedAs(info), onEngine: true as const, ...(besideSecret && { besideSecret }) }]
      : [],
  );
  const original: KeptSend = {
    ...{ id: newSendId(), at: Date.now(), emptied: true, alone: true, text, handTo: null },
    ...(app && { app }),
    ...{ chips: [], tasks, files: send.files, quotes },
  };
  const put = beginEdit(home, { from, original }, () => {
    draftAnew(home);
    if (!typedHere(home)) takeOver(home);
    // With none of its own it stays so, also beside an app.
    writeDraftApp(home, app ?? "");
    writeWords(home, text, {
      ...{ answers: null, message: true, meant: null },
      at: { from: 0, to: text.length },
    });
    writeDraftTasks(home, tasks);
    keepFiles(scope, task, files);
    putQuotesBack(place, quotes);
    const stored = storedAt(ENGINE_FILES + home).map(({ id }) => id);
    return (
      unkeptDrafts().get(home) !== Infinity &&
      files.every(({ info }) => stored.includes(info!.id)) &&
      readDraftList(`clawtrate.draft-tasks.${home}`).length === tasks.length &&
      !quotePlaces().some((each) => `engine:${each.gatewayId}|${each.taskKey}` === home)
    );
  });
  if (put && edit !== undefined) endPrivate(home, edit);
  return put;
}

/**
 * Whether a message still waits its turn, so one sent now goes behind it. One that asks where to go
 * holds nothing up.
 */
export const waitsItsTurn = ({ status, meantFor }: OutgoingMessage): boolean =>
  status === "queued" && meantFor === undefined;

/**
 * Cancel: the draft set aside for the message edited in the box of `home` is back, and the message is
 * as it was. Where it `waits`, as the bot has a turn or another message before it, it goes back to its
 * chat behind those. Else the bot would start it at once: it stays beside the box, for the person to
 * send or delete. False with no room to keep it: all is as it was.
 */
export function cancelEdit(
  bridge: ClawtrateBridge,
  home: string,
  taskKey: string,
  waits: boolean,
): boolean {
  const edit = editing(home);
  if (edit === null) return true;
  const original: KeptSend = { ...edit.original, at: Date.now() };
  const { files: there } = boxHolds(home);
  const said = { title: TAKEN_BACK, reason: null };
  const kept = keepSend(home, waits ? original : { ...original, canceled: true, said });
  if (!kept.kept() || !endEdit(home)) {
    kept.settled();
    return false;
  }
  const ids = original.files.map(({ info }) => info?.id);
  letGoFiles(
    there.filter(({ info }) => !info || !ids.includes(info.id)),
    bridge,
  );
  if (waits) sendAsItWas(bridge, home, taskKey, kept, original);
  else kept.waits(said, original.files);
  return true;
}

/** Send on the row of a message that Cancel left beside the box: it goes as it was, once. */
export async function sendCanceled(
  bridge: ClawtrateBridge,
  taskKey: string,
  { name, send }: WaitingSend,
): Promise<void> {
  await lookedAt(send.id);
  const { said: _said, canceled: _canceled, ...original } = send;
  const kept = keepWaiting(name, original);
  if (kept) sendAsItWas(bridge, keyIn(name, send), taskKey, kept, original);
}

/**
 * Sends a waiting message that was edited, as it was before, under the one id it has for that: it is
 * there once. One that can't go waits beside the box, as any message that didn't.
 */
function sendAsItWas(
  bridge: ClawtrateBridge,
  home: string,
  taskKey: string,
  kept: ReturnType<typeof keepSend>,
  { id, text, app, tasks, files, quotes }: KeptSend,
): void {
  const infos = files.flatMap(({ info }) => (info ? [info] : []));
  const places = files.flatMap(({ besideSecret }, at) => (besideSecret ? [at] : []));
  markPrivate(home, id, places);
  const replies = repliesOf(quotes);
  const send = async () => {
    const links = tasks.length
      ? await bridge.invoke({ type: "linkTasks", keys: tasks, refuseUnlisted: true })
      : [];
    if (links.length < tasks.length) throw new Error(LINKS_UNREAD);
    return bridge.invoke({
      ...{ type: "sendMessage", key: taskKey, mode: "queue", sendId: id, kept: true },
      text: composedText([], quotes, withThreadLinks(text, links)),
      attachmentIds: infos.map((info) => info.id),
      ...(app && { app }),
      ...(infos.length > 0 && { engineFiles: infos }),
      ...(replies.length > 0 && { quotes: replies }),
      ...(links.length > 0 && { linkKeys: links.map(({ link }) => link.key) }),
    });
  };
  void send()
    .then(
      (answer) => privateSent(draftHome(home), id, answer?.messageId),
      (error: unknown) => {
        // The engine has it, or may: that is asked for under its id, and it is never sent again.
        if (unansweredSend(error)) return;
        const unsure = unsureSend(error);
        if ((unsure || error instanceof HostReplyLost) && kept.leaves(unsure)) return;
        endPrivate(draftHome(home), id);
        const became = refusedFiles(error);
        const back = files.map((file): KeptSendFile => {
          const lost = became?.missing.find((each) => each.id === file.info?.id);
          return lost ? { ...file, info: null, missing: lost.why } : file;
        });
        const reason = error instanceof Error ? error.message : String(error);
        const why = { title: refusedTitle(error, false), reason };
        // With no room to say why, it is asked for, and comes back by that.
        if (!kept.waits(why, back)) kept.leaves();
      },
    )
    .finally(() => kept.settled());
}

/** `files` of `home` but for those the person took off that couldn't be removed (#8608). */
const withoutRefused = (home: string, files: readonly Attached[]) => {
  const off = refusedFilesOf(home);
  return files.filter(({ key, info }) => !off.some(({ id }) => id === (info?.id ?? key)));
};

/**
 * Has what is made of a waiting message in the box of `home` wait beside it, taken back, and the draft
 * that was set aside for it be back. False with no room for it.
 */
export function leaveEdit(home: string): boolean {
  const { text, handTo, app, chips, tasks, files: held, quotes } = boxHolds(home);
  const files = withoutRefused(home, held);
  if (!holdsContent({ text, files, tokens: chips, quotes, linked: tasks })) return endEdit(home);
  const kept = keepSend(home, {
    ...{ id: randomId(), at: Date.now(), emptied: true, alone: true, text, handTo, tasks, quotes },
    ...(app && { app }),
    chips: chips.map(({ kind, name, insert }) => ({ kind, name, insert })),
    files: files.map(asKept),
  });
  kept.taking(files.filter(isOnlyHere));
  if (!kept.waits({ title: TAKEN_BACK, reason: null }, files.map(asKept))) {
    kept.settled();
    return false;
  }
  letGoFiles(held.filter((file) => !files.includes(file)));
  return endEdit(home);
}

/** The second click of a double one: it may land on what has come there since, and presses nothing. */
export const isSecondClick = (event?: { detail: number }): boolean => (event?.detail ?? 0) > 1;

/** Ends the edit in the box of `home`. What the box still holds goes ahead of the draft that is back. */
export function joinEdit(home: string): boolean {
  const { scope, task, place, text, chips, tasks, files: held, quotes } = boxHolds(home);
  const files = withoutRefused(home, held);
  if (!endEdit(home)) return false;
  letGoFiles(held.filter((file) => !files.includes(file)));
  const typed = readDraft(home);
  if (text.trim()) {
    const front = typed.trim() ? `${text}\n\n` : text;
    writeWords(home, typed.trim() ? front + typed : front, {
      ...{ answers: null, message: true, meant: null },
      at: { from: 0, to: front.length },
    });
  }
  writeDraftChips(home, [...chips, ...readDraftChips(home)]);
  writeDraftTasks(home, [...new Set([...tasks, ...readDraftTasks(home)])]);
  keepFiles(scope, task, [...files, ...keptFilesOf(scope, task)]);
  if (quotes.length > 0) putQuotesBack(place, quotes);
  draftWritten(home);
  draftWritten(`files:${home}`);
  return true;
}

/** Writes the draft `home`, its files and the passages of `place` once more, as there is room again. */
export function storeAgain(home: string, place: QuotePlace): void {
  if (unkeptDrafts().get(home) === Infinity) {
    // The very words are there by now: another window's, which says what they are for.
    if (keepsOwn(home)) keptAfterAll(home);
    else writeWords(home, readDraft(home), { answers: null });
  }
  writeDraftHandTo(home, readDraftHandTo(home));
  writeDraftChips(home, readDraftChips(home));
  writeDraftTasks(home, readDraftTasks(home));
  storeFilesAgain(home);
  storeDraftAnswers(home);
  storeQuotes(place);
}

function readDraftList(key: string): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(kept) ? kept.filter((each) => typeof each === "string") : [];
  } catch {
    return [];
  }
}
/** Whether the storage took it. */
function writeDraftList(key: string, values: string[]): boolean {
  try {
    if (values.length > 0) localStorage.setItem(key, JSON.stringify(values));
    else localStorage.removeItem(key);
    return true;
  } catch {
    // Storage may be unavailable; the draft still lives for this page.
    return false;
  }
}

/**
 * A sent file as it goes back into the box, still unsent: a picture's original, never its thumbnail,
 * or the stored copy `fileId` of another file. Null where it can't be read back.
 */
async function recalledFile(
  bridge: ClawtrateBridge,
  key: string,
  messageKey: string,
  index: number,
  chip: Attached,
  shown: ShownStamp,
  fileId: string | null,
): Promise<Attached | null> {
  const stamp = await screenStamp(bridge, shown);
  if (fileId !== null) {
    const read = await bridge.invoke({ type: "readChatFile", key, artifactId: fileId, stamp });
    if (read.status === "failed" && read.gone) return { ...chip, missing: "gone" };
    if (read.status !== "content") return null;
    const bytes = await collectBytes(bridge, read.transfer, read.bytes);
    return bytes instanceof Uint8Array ? unsent(bytes, chip, chip.mimeType) : null;
  }
  const read = (offset: number) =>
    bridge.invoke({ type: "readSentPicture", key, messageKey, index, stamp, offset });
  const first = await read(0);
  if (first.status !== "content" && first.status !== "piece") return null;
  const bytes =
    first.status === "piece"
      ? await collectPieces(first, read)
      : await collectBytes(bridge, first.transfer, first.bytes);
  return bytes instanceof Uint8Array ? unsent(bytes, chip, first.mimeType) : null;
}

/** A new file of these bytes in the place of the sent one. */
function unsent(bytes: Uint8Array, chip: Attached, type: string): Attached {
  const file = new File([new Uint8Array(bytes)], chip.name, { type });
  const restored = attachedOf([file], !!chip.besideSecret)[0]!;
  // The message carries no original modification date.
  delete restored.changed;
  return restored;
}

/** A matching name alone can be a folder, or a file the app still has to read. */
const replacesFile = (file: Attached) =>
  !file.besideSecret && !file.missing && !file.error && file.info !== null;

/** A chip counts once, even if its preview and its saved copy arrive separately. */
function fileReminder(names: string[], files: Attached[], previous?: ReadonlySet<string>) {
  const missingFiles = [...names];
  const counted = new Set<string>();
  for (const file of files) {
    if (!replacesFile(file)) continue;
    counted.add(file.key);
    if (previous?.has(file.key)) continue;
    const at = missingFiles.indexOf(file.name);
    if (at !== -1) missingFiles.splice(at, 1);
  }
  return { missingFiles, counted };
}

/** `names` without one of each in `off`: two files can have one name. */
function namesWithout(names: string[], off: string[]): string[] {
  const left = [...names];
  for (const name of off) {
    const at = left.indexOf(name);
    if (at !== -1) left.splice(at, 1);
  }
  return left;
}

function missingFileNote(names: string[], mayBeRemoved: boolean): string {
  const what = names.length < 3 ? names.join(" and ") : `${names.length} files`;
  if (mayBeRemoved) {
    const [were, them] = names.length === 1 ? ["wasn't", "it"] : ["weren't", "them"];
    return `${what} ${were} kept. You may have removed ${them}.`;
  }
  if (names.length === 1) return `${what} wasn't kept. Add it again, or send without it.`;
  return `${what} weren't kept. Add them again, or send without them.`;
}

/** Where the next start would have files back that left the message (`stuckFilesOf`), by name. */
function stuckNote(names: string[]): string {
  if (names.length === 1)
    return `Removing ${names[0]} couldn't be saved. If Clawtrate closes, it may be back.`;
  const what = names.length === 2 ? names.join(" and ") : `${names.length} files`;
  return `Removing ${what} couldn't be saved. If Clawtrate closes, they may be back.`;
}
/** Where that couldn't even be written down (`takesOff`): they are on the message still, by name. */
function refusedNote(names: string[]): string {
  if (names.length === 1) return `${names[0]} couldn't be removed, so it's still attached.`;
  const what = names.length === 2 ? names.join(" and ") : `${names.length} files`;
  return `${what} couldn't be removed, so they're still attached.`;
}
/** The same of what couldn't go with the message anyway: it holds nothing else back. */
function leftOutNote(names: string[]): string {
  if (names.length === 1) return `${names[0]} couldn't be removed. Your message goes without it.`;
  const what = names.length === 2 ? names.join(" and ") : `${names.length} files`;
  return `${what} couldn't be removed. Your message goes without them.`;
}
/** After such a start: the message waits until the person has looked. */
const UNSURE = {
  note: "These files may include one you removed. Check them before you send.",
  keep: "Keep these files",
};
/** The same with one file in the box. */
const UNSURE_ONE = {
  note: "This file may be one you removed. Check it before you send.",
  keep: "Keep this file",
};

/** What a file's own chip says when nothing is left of it to send. */
export const MISSING_CHIP = {
  gone: "Wasn't kept. Add it again.",
  sent: "Already sent. Add it again to send it twice.",
};
/** The same where the person may have removed it (`unsureFilesOf`): nothing asks for it again. */
const MAYBE_REMOVED_CHIP = {
  gone: "Wasn't kept. You may have removed it.",
  sent: "Already sent. You may have removed it.",
};

/** What a file's own chip says when it could not be read. */
const UNREAD_CHIP = "Couldn't be read. It may have moved.";

/** Has the person choose one file, for the one named `name` that could not be read. */
function ChooseAgain({
  name,
  onOpen,
  choose,
  chooseLate,
}: {
  name: string;
  /** The picker is about to open. */
  onOpen: () => void;
  choose: (files: FileList) => void;
  /** The same once the box is gone, which React no longer hears: the first one drawn is kept. */
  chooseLate: (event: Event) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const late = useRef(chooseLate);
  useEffect(() => input.current?.addEventListener("change", late.current), []);
  return (
    <>
      <button
        type="button"
        className="button"
        data-size="sm"
        aria-label={`Choose again for ${name}`}
        onClick={() => {
          onOpen();
          input.current?.click();
        }}
      >
        Choose again
      </button>
      <input
        ref={input}
        type="file"
        hidden
        onChange={(event: ChangeEvent<HTMLInputElement>) => {
          // None: the picker was cancelled.
          if (event.target.files?.length) choose(event.target.files);
          event.target.value = "";
        }}
      />
    </>
  );
}

/** The computer the app runs on, by what its browser says of it. */
const here = () => {
  const system = globalThis.navigator?.platform ?? "";
  return computerOn(isMac() ? "darwin" : system.startsWith("Win") ? "win32" : undefined);
};
/** What a file says of itself that a restart would lose, though it can still be sent. */
export const unkeptNote = (why: Attached["unkept"]): string | null =>
  why === undefined
    ? null
    : `Won't be kept if Clawtrate closes.${why === "full" ? ` ${atStart(here())} is full.` : ""}`;

/** Why a message waits for the files nothing is left of, by name; null when it has none. */
export function missingFilesReason(
  files: readonly Pick<Attached, "name" | "missing">[],
  mayBeRemoved = false,
): string | null {
  const named = (why: Attached["missing"]) =>
    files.flatMap((file) => (file.missing === why ? [file.name] : []));
  const [gone, sent] = [named("gone"), named("sent")];
  const all = (names: string[]) => new Intl.ListFormat("en").format(names);
  const parts = [
    gone.length > 0 && `${all(gone)} ${gone.length === 1 ? "wasn't" : "weren't"} kept.`,
    sent.length > 0 && `${all(sent)} ${sent.length === 1 ? "was" : "were"} already sent.`,
  ].filter(Boolean);
  if (parts.length === 0) return null;
  const them = gone.length + sent.length === 1 ? "it" : "them";
  return mayBeRemoved
    ? `${parts.join(" ")} Remove ${them} to send without ${them}.`
    : `${parts.join(" ")} Add ${them} again, or remove ${them} to send without ${them}.`;
}

/**
 * The words of the draft `home` before dictated ones went over a selection in them, to be put back;
 * null where nothing was replaced, or it holds a secret answer, which is never kept.
 */
const replacedIn = (home: string, draft: string, { start, end }: { start: number; end: number }) =>
  start < end && secretAnswerTo(home) === null ? draft : null;

export type AddDraft = (words: string, keys: readonly string[]) => void;
export type AttachFiles = (files: FileList | File[]) => void;
export type PickFiles = () => void;

/** Whether the composer holds a message: words, or a file, chip, quote or task with none. */
export const holdsContent = (draft: {
  text: string;
  files: readonly unknown[];
  tokens: readonly unknown[];
  quotes: readonly unknown[];
  linked: readonly unknown[];
}) =>
  draft.text.trim().length > 0 ||
  draft.files.length > 0 ||
  draft.tokens.length > 0 ||
  draft.quotes.length > 0 ||
  draft.linked.length > 0;

/**
 * Escape in the message field closes a visible menu first, even after the run ends.
 * Otherwise the call's sheet takes Escape while it is open. Like ⌘., Escape can stop the
 * run, but only from an empty field. A draft, files included, keeps the run. A held
 * key's repeats stop nothing, nor does an Escape an input method took (229, as for Enter).
 */
export function fieldEscape(
  event: { repeat: boolean; isComposing: boolean; keyCode: number },
  field: { menu: boolean; sheet: boolean; draft: boolean },
): "menu" | "stop" | null {
  if (event.repeat || event.isComposing || event.keyCode === 229) return null;
  if (field.menu) return "menu";
  return field.sheet || field.draft ? null : "stop";
}

/** Said of an example another page had for this chat, whose box holds a draft (#6670). */
const LEFT_OUT = {
  title: "Your draft is still here.",
  text: "The example wasn't added to it.",
  newTask: "Use it in a new task",
};
/** Above the box while a waiting message is edited in it (#6500). */
export const EDIT_WORDS = {
  line: "Editing a waiting message.",
  back: "Your draft comes back after this.",
  busy: "The message box is busy. Try again in a moment.",
};
const STILL_IN_COMPOSER = "This message is still in the composer.";
const COULDNT_SEND = "Couldn't send this message.";
const LINKS_UNREAD = "Its linked chats couldn't be read. Send it again.";
export const UNCONFIRMED = "Couldn't confirm this message.";
export const TAKEN_BACK = "Message taken back.";
/** A message on its way as the app ended, back in its box (`kept-sends.ts`). */
export const CAME_BACK = {
  "not-sent": {
    title: "This message wasn't sent.",
    reason: "Clawtrate closed before it went out. It's back here.",
  },
  // The words of a message no engine confirmed while the app was open (`BACK.unsure`).
  unsure: {
    title: UNCONFIRMED,
    reason: "It may have arrived. Look in the chat before you send it again.",
  },
};
/** The same, or why it came back while its page was loaded again, as said in the page that sent it. */
export const whyCameBack = (became: Exclude<Became, { found: "sent" }>) =>
  became.found === "taken-back"
    ? { title: TAKEN_BACK, reason: became.reason || null }
    : became.found === "not-sent" && became.reason !== undefined
      ? { title: COULDNT_SEND, reason: became.reason }
      : CAME_BACK[became.found];

/** What is said over the reason of a message that didn't go. */
const refusedTitle = (error: unknown, newTask: boolean) =>
  unsureSend(error)
    ? UNCONFIRMED
    : takenBackSend(error)
      ? TAKEN_BACK
      : newTask
        ? "Couldn't start a new task."
        : COULDNT_SEND;

export type Notice = {
  id: string;
  title: string;
  reason: string | null;
  retry?: () => void;
  /** Said in full, wrapping where it needs to, rather than cut to one line. */
  wrap?: true;
  /**
   * Refused at a bot's weekly limit: Change limit, and Send once anyway, which is `again`, or
   * what the composer holds sent as it was (`how`).
   */
  week?: { refused: WeekLimitRefused } & (
    | { again: () => void }
    | { how: SendMode | "new-task"; file?: Pick<Attached, "key" | "name"> }
  );
  /** A page's edits that weren't sent, by the message whose version they were made on. */
  edits?: string;
  /** Said of words that are back in the box: kept with them (`draft-why.ts`). */
  back?: true;
  /** With `back`: a file added beside a secret is among what is back (`Why.private`). */
  private?: true;
  /** Something to look at, where nothing went wrong. */
  tone?: "warn";
  /** The draft's words from before what is said of it: Restore original puts them back. */
  original?: string;
};

// A pure module's, so the phone says it in the same words (`live.ts`).
export { unconfirmedNewTask };

/**
 * A message's text as it is sent: a skill's or command's chip first, as its own text (the gateway
 * runs a command or skill named so), then each quoted passage as a block, then the words. With no
 * passage it is the chip and the words on one line, as ever (`sentText`).
 */
export const composedText = (
  chips: readonly MenuRow[],
  quotes: readonly Quote[],
  words: string,
): string => {
  const work = quotes.filter((quote) => !("reply" in quote));
  if (work.length === 0) return sentText(chips, words);
  const lead = leadingCommand(chips, words);
  return lead ? quotedMessage(work, lead.rest, lead.line) : quotedMessage(work, words);
};

/**
 * Why this draft's quotes can't go, or null: past the most one message quotes (a send that didn't
 * go brought its quotes back beside ones added meanwhile), or behind one of the gateway's own
 * commands, which reads only its first line and would drop them.
 */
export function quotesRefusal(
  chips: readonly MenuRow[],
  quotes: readonly Quote[],
  words = "",
  rows: readonly MenuRow[] | null = null,
): string | null {
  if (quotes.length > MAX_QUOTES) return QUOTE_WORDS.over(quotes.length - MAX_QUOTES);
  // As it would go: past the text's own bounds the engine refuses it, so Send is held here.
  const body = composedText(chips, quotes, words);
  if (
    quotes.length > 0 &&
    (body.length > MAX_MESSAGE_CHARS || jsonTextLength(body) > MAX_MESSAGE_JSON_CHARS)
  )
    return QUOTE_WORDS.tooLong;
  // A command typed by hand counts as one chosen from "/".
  if (quotes.length > 0 && leadingCommand(chips, words, rows)?.kind === "command")
    return QUOTE_WORDS.command;
  return null;
}

/** What needs the person, for the shelf's row and ⌘J. */
export type NeedsYou = { kind: "approval" | "question"; text: string } | null;

type MenuState = {
  trigger: "/" | "@";
  query: string;
  rows: MenuRow[] | null;
  /** Whether the gateway's answer held every matching row (fewer than `MAX_MENU_ROWS`). */
  complete: boolean;
  /** Whether more of the bot's files may match than the answer holds (`MenuAnswer`). */
  partial: boolean;
  error: string | null;
  /** The failed read's error itself, for the engine's "not available yet" (NotAvailable.tsx). */
  failure?: unknown;
  loading: boolean;
};

/** The menu's line when its read failed: the engine's "not available yet", else the reason. */
export function MenuFailed({ error, failure }: { error: string; failure?: unknown }) {
  return (
    <p className="composer-menu-note" role="alert">
      {failure instanceof ForeignAnswerError
        ? AT_MENU_WORDS.unavailable
        : isNotAvailable(failure)
          ? notAvailableWords("This menu")
          : MENU_WORDS.failed(error)}
    </p>
  );
}

/** Whether `state` already holds every row that could match `query` for `trigger`. */
function menuCovered(state: MenuState | null, trigger: "/" | "@", query: string): boolean {
  if (!state || state.trigger !== trigger || state.rows === null || state.error !== null)
    return false;
  const loaded = state.query.toLowerCase();
  const typed = query.toLowerCase();
  return state.complete && !state.partial ? typed.includes(loaded) : typed === loaded;
}

/**
 * The grey detail at a "/" or "@" row's end: whose a row is, in words. On the engine, a bot's own
 * skill is "<Bot>'s own" and the agent's rows have none. In a bot team's chat, a bot `outside` the
 * team says so.
 */
export function MenuRowTag({
  row,
  bot,
  outside = false,
}: {
  row: MenuRow;
  bot: string;
  outside?: boolean;
}) {
  if (outside) return <span className="composer-menu-tag">{TEAM_BOX_WORDS.outside}</span>;
  if (row.source === undefined)
    return <span className="composer-menu-tag">{DESKTOP_TAG[row.kind]}</span>;
  if (row.source === "agent") return null;
  return (
    <span className="composer-menu-tag own">
      <span>{bot}</span>
      {OWN_MARK}
    </span>
  );
}

/** Whether `text` is a stop the person typed that must never wait on a menu read. */
const isTypedStop = (text: string) => isStopNow(text) || /^\/stop$/i.test(text.trim());

export const SHORT_WINDOW = "(max-height: 540px)";

function NoticeShelf({ notesHost, children }: { notesHost: HTMLElement; children: ReactNode }) {
  const stack = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const [more, setMore] = useState(0);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const root = stack.current;
    if (!root) return;
    root.prepend(notesHost);
    const short = window.matchMedia(SHORT_WINDOW);
    // A restored draft or a late job read can redraw an old reminder after a new notice.
    // Keep the other rows in arrival order across groups.
    const live = new Set<Element>();
    let newest: Element | undefined;
    const count = () => {
      const rows = [...root.querySelectorAll(".c-composer-note, .saved-wait, .shelf-row")];
      for (const row of live) if (!root.contains(row)) live.delete(row);
      for (const row of rows) if (!row.matches("[data-standing], .old-drafts")) live.add(row);
      const before = newest;
      newest?.removeAttribute("data-newest");
      newest = [...live].at(-1) ?? rows.at(-1);
      newest?.setAttribute("data-newest", "");
      if (newest !== before) newest?.scrollIntoView?.({ block: "nearest" });
      const others = short.matches ? Math.max(0, rows.length - 1) : 0;
      setMore(others);
      if (!others) setExpanded(false);
    };
    const observer = new MutationObserver(count);
    count();
    observer.observe(root, { childList: true, subtree: true });
    short.addEventListener("change", count);
    return () => {
      short.removeEventListener("change", count);
      observer.disconnect();
      newest?.removeAttribute("data-newest");
      notesHost.remove();
    };
  }, [notesHost]);

  useEffect(() => {
    const shelf = stack.current?.parentElement;
    if (!shelf || !expanded) return;
    const close = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      setExpanded(false);
      toggle.current?.focus();
    };
    shelf.addEventListener("keydown", close);
    return () => shelf.removeEventListener("keydown", close);
  }, [expanded]);

  return (
    <div className="notice-shelf" data-folded={more > 0 ? !expanded : undefined}>
      <div className="notice-stack" ref={stack}>
        {children}
      </div>
      {more > 0 && (
        <button
          type="button"
          ref={toggle}
          className="unfold"
          aria-label={`${more} more ${more === 1 ? "notice" : "notices"}`}
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          +{more}
          <ChevronIcon className="unfold-chevron" />
        </button>
      )}
    </div>
  );
}

// Kept in this window: a send from another window of the app reaches the same outbox, and must
// not move a reader here.
const sentListeners = new Set<(taskKey: string) => void>();

/** Called with the conversation's key each time this window's composer sends to it. */
export function onComposerSent(listener: (taskKey: string) => void): () => void {
  sentListeners.add(listener);
  return () => sentListeners.delete(listener);
}

export function Composer({
  appId,
  bot,
  gateway,
  gatewayId,
  quoteWrap,
  quoteTags = false,
  taskKey,
  transcript,
  recordedQuestions,
  connected,
  notesHost,
  notices,
  needsYou,
  onReview,
  onNotice,
  onDismissNotice,
  onClearNotices,
  onAnnounce,
  focusRef,
  addDraft,
  attachFiles,
  pickFiles,
  chatOver = false,
  onLateFiles,
  pageRequest,
  limits,
  holding = null,
  away = null,
  canAnswer,
  team = null,
}: {
  appId?: string | undefined;
  bot: Bot;
  /** The gateway's address: drafts are kept per gateway and per task. */
  gateway: string | null;
  /** The gateway's identity: passages quoted with "Ask about this" are kept per gateway and task. */
  gatewayId: string | null;
  quoteWrap?: HTMLElement | null;
  /** The engine takes a quote whose place counts the reply's tags. */
  quoteTags?: boolean;
  taskKey: string;
  transcript: Transcript | undefined;
  recordedQuestions?: Transcript["questions"] | undefined;
  connected: boolean;
  notesHost: HTMLElement;
  notices: Notice[];
  needsYou: NeedsYou;
  onReview: () => void;
  onNotice: (notice: Omit<Notice, "id">) => void;
  onDismissNotice: (id: string) => void;
  onClearNotices: () => void;
  onAnnounce: (text: string) => void;
  focusRef: React.RefObject<HTMLTextAreaElement | null>;
  /** Adds words and linked tasks to the draft, after what it holds: nothing is sent. */
  addDraft?: React.RefObject<AddDraft | null>;
  /** Attaches files through the same checks as "+" and paste: nothing is sent. */
  attachFiles?: React.RefObject<AttachFiles | null>;
  /** Opens the file picker as "+" does; nothing while "+" is off. */
  pickFiles?: React.RefObject<PickFiles | null>;
  /** Another chat is held over the conversation, and let go it is linked here. */
  chatOver?: boolean;
  /** Told what became of files picked once this box was gone. */
  onLateFiles?: ((said: LateFiles) => void) | undefined;
  /** Sends a page's edits as one message of this task, the draft left as it is (#3866). */
  pageRequest?: React.RefObject<PageRequest | null>;
  /** What the gateway said one message may carry; Clawtrate's own ceilings until it has. */
  limits: SendLimits | null;
  /**
   * Why Send waits while the chat shown is the copy kept of it, until this task's own read: said
   * by Send and the field. Nothing is sent, and the draft stays, until then.
   */
  holding?: string | null;
  /** Why Send waits while the engine is away (`awayReason`), said on Send alone. */
  away?: string | null;
  /** This connection may answer a bot's question: an open one is answered from the box. */
  canAnswer: boolean;
  /**
   * The bot team whose chat this is, the bots on it now, and whether any of its bots is at work: Stop
   * ends them all.
   */
  team?: {
    name: string;
    atWork: boolean;
    members: readonly string[];
    paused?: readonly string[];
    open?: OpenChatBox | null;
    /** Who gets what is written here, where the team has changed since the chat began. */
    receives?: string | null;
  } | null;
}) {
  const ceilings = limits ?? DEFAULT_LIMITS;
  const workMachines = useClawtrateSelector((state) => state.workMachines);
  const runsHeld = useClawtrateSelector((state) => state.runsHeld === true);
  const waitsFor = useWaitsFor(transcript, !connected || team !== null);
  const bridge = useBridge();
  const holdingId = useId();
  const missingId = useId();
  const unsureId = useId();
  const refusedId = useId();
  // A draft belongs to one task on one gateway, and stays where it was while storage has no room to
  // follow its conversation (`followDraft`).
  const draftKey = draftHome(`${gateway ?? ""}|${taskKey}`);
  const draftTask = draftKey.slice(draftKey.indexOf("|") + 1);
  // The draft this composer holds now. A stand-in's composer stays as its conversation arrives and
  // its draft moves to the listed key (`followDraft`); one drawn again there leaves this one behind.
  // Either way, a write that comes after (an answered link check, a recognised word, a send put
  // back) goes where the draft is now (`draftHome`), never under the stand-in's key.
  const draftNow = useRef(draftKey);
  useLayoutEffect(() => {
    draftNow.current = draftKey;
  }, [draftKey]);
  // Whether this composer is still drawn: one that went (a stand-in's, its conversation arrived)
  // changes the draft and its files where they are kept now, for the composer drawn there.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  /** Where a change made in this composer is kept: in its own box, it is a draft not decided yet. */
  const homeToWrite = useCallback(() => {
    const home = draftHome(draftNow.current);
    if (here.current && home === draftNow.current) {
      draftAnew(home);
      listedAs.delete(home);
    }
    return home;
  }, []);
  // Before anything of the draft is read: the app may have ended between two of them.
  const [edit, setEdit] = useState(() => openedEdit(draftKey));
  const [text, setTextState] = useState(() => readDraft(draftKey));
  const diskFull = useDraftsFull();
  // The browser's storage refused these words: a restart brings back what is kept there still.
  const isRefused = () => unkeptDrafts().get(draftKey) === Infinity;
  const wordsUnkept = useSyncExternalStore(onUnkept, isRefused, isRefused);
  const stuckNow = () => stuckFilesOf(draftKey);
  const stuckFiles = useSyncExternalStore(onStuckFiles, stuckNow, stuckNow);
  const unsureNow = () => unsureFilesOf(draftKey);
  const unsureFiles = useSyncExternalStore(onStuckFiles, unsureNow, unsureNow);
  const filesUnsure = unsureFiles.size > 0;
  const mayBeRemoved = ({ key, info }: Attached) => unsureFiles.has(info?.id ?? key);
  const refusedNow = () => refusedFilesOf(draftKey);
  const stillOn = useSyncExternalStore(onStuckFiles, refusedNow, refusedNow);
  const [restoredApp, setRestoredApp] = useState(() => readDraftApp(draftKey));
  const [sentApp, setSentApp] = useState<string>();
  const besideApp = appId !== sentApp ? appId : undefined;
  // The words in the box, for the words still being heard as it goes.
  const boxNow = useRef(text);
  useLayoutEffect(() => {
    boxNow.current = text;
  }, [text]);
  // The question that what is typed now is the secret answer to. Words put back say themselves
  // whether they were one, whatever is asked by then.
  const secretNow = useRef<string | null>(null);
  /** And whether the run that asks for it is being stopped. */
  const passingNow = useRef<true | undefined>(undefined);
  /** What this field held as a secret answer: what Undo brings back of that is one again. */
  const wereSecret = useRef(
    new Map<string, Pick<Written, "mixed" | "passing"> & { answers: string }>(),
  );
  useLayoutEffect(() => {
    const answers = secretAnswerTo(draftKey);
    if (answers !== null)
      wereSecret.current.set(text, {
        answers,
        ...(isMixed(draftKey) && { mixed: true }),
        ...(isPassing(draftKey) && { passing: true }),
      });
  }, [text, draftKey]);
  /** Where the field's selection starts, and in which words: what is typed next replaces that. */
  const selected = useRef<{ from: number; of: string } | null>(null);
  // The question that words in the box answer now, by the id "Queue" goes by; null for none.
  const asksNow = useRef<{ question: string | null; secret: boolean } | null>(null);
  const setText = useCallback(
    (next: string, how: Written = { answers: secretNow.current, passing: passingNow.current }) => {
      setTextState(next);
      const home = homeToWrite();
      writeWords(home, next, how);
      if ((!next && !how.message) || how.sent !== undefined) writeDraftApp(home, null);
      else if (appId && readDraftApp(home) === null)
        writeDraftApp(home, how.message ? "" : (restoredApp ?? besideApp ?? ""));
      draftWritten(home);
      if (!here.current && next.trim()) for (const read of returns) read(home);
    },
    [homeToWrite, appId, besideApp, restoredApp],
  );
  // An answer meant as a secret is shown nowhere else.
  useLayoutEffect(() => {
    const home = draftHome(draftKey);
    showsWords(home, secretAnswerTo(home) === null ? text : "");
  }, [draftKey, text]);
  // A chip whose thread the engine refused to link, with its words, until it is removed or the
  // composer moves to another task.
  const [refusedLinks, setRefusedLinks] = useState<
    Readonly<Record<string, { reason: string; state: RefusedLinkState | null }>>
  >({});
  useEffect(() => setRefusedLinks({}), [draftKey]);
  // An engine draft's files stay with it while this composer is away (Settings, Routines, another
  // task, a reconnect), until they are sent or removed: in this window's memory, and those the
  // engine keeps also once the app was closed (`kept-files`).
  const [{ files, batchRefusal }, setAttachments] = useState<{
    files: Attached[];
    batchRefusal: { limit: number; attempt: number } | null;
  }>(() => ({ files: keptFilesOf(gateway, draftTask), batchRefusal: null }));
  const setFiles = useCallback(
    (change: (current: Attached[]) => Attached[]) => {
      setAttachments(({ files, batchRefusal }) => {
        const next = change(files);
        return {
          files: limitPreviews(gateway, draftTask, next),
          batchRefusal: next.length === files.length ? batchRefusal : null,
        };
      });
    },
    [gateway, draftTask],
  );
  const keptHere = useRef(files);
  useEffect(() => {
    keptHere.current = files;
    keepFiles(gateway, draftTask, files);
  }, [gateway, draftTask, files]);
  // After a restart a private name comes only from the message, never from the draft on disk.
  useEffect(() => {
    if (
      !transcript ||
      !files.some((file) => file.recalled && file.besideSecret && file.name === PRIVATE_FILE)
    )
      return;
    const names = new Map<string, string>();
    for (const { key, recalled: sourceFile, name, besideSecret } of files) {
      if (!sourceFile || !besideSecret || name !== PRIVATE_FILE) continue;
      const { message, index } = sourceFile;
      const source =
        transcript.outbox.find((row) => row.id === message) ??
        transcript.items.find(
          (row) =>
            row.messageId === message || row.idempotencyKey === message || row.id === message,
        );
      const found = source?.attachments?.[index]?.fileName;
      if (found && found !== name) names.set(key, found);
    }
    if (names.size)
      setFiles((current) =>
        current.map((file) =>
          names.has(file.key) ? { ...file, name: names.get(file.key)! } : file,
        ),
      );
  }, [files, setFiles, transcript]);
  const changeFiles = useCallback(
    (change: (current: Attached[]) => Attached[]) => {
      const home = homeToWrite();
      const at = home.indexOf("|");
      const scope = home.slice(0, at);
      const task = home.slice(at + 1);
      // Kept at once, not only once it is drawn: the copy of its message goes right after.
      const current = keptFilesOf(scope, task);
      const next = change(current);
      keepFiles(scope, task, next);
      holdFilesOf(home, next);
      if (here.current && home === draftNow.current) {
        // One another window added joins the box in this same change. Drawn without it first, the
        // box would take it off the draft unseen.
        const isIn = (all: readonly Attached[], { key }: Attached) =>
          all.some((each) => each.key === key);
        const added = current.filter((file) => !isIn(keptHere.current, file));
        return setFiles((all) => change([...all, ...added.filter((file) => !isIn(all, file))]));
      }
      // A late read discarded by the old box changed nothing. Reloading that list can
      // overwrite the replacement's saved id before the new box has drawn it.
      if (next !== current) draftWritten(`files:${home}`);
    },
    [homeToWrite, setFiles],
  );
  // Files kept for this draft from elsewhere (a send put back by a composer that went) are drawn.
  useEffect(
    () =>
      onDraftWritten(`files:${draftKey}`, () => setFiles(() => keptFilesOf(gateway, draftTask))),
    [draftKey, gateway, draftTask, setFiles],
  );
  // One the host lost meanwhile says so, and a deleted chat's go.
  useEffect(
    () =>
      onFilesChanged((key, change) => {
        if (key === draftKey) setFiles(change);
      }),
    [draftKey, setFiles],
  );
  // A restart waits for files added here, and asks first while one lives in this window alone, also
  // while this composer is away and an engine draft's files are kept for its return. Those the
  // engine keeps are there after it, as the words are.
  useEffect(() => holdFilesOf(draftKey, files), [draftKey, files]);
  useEffect(
    () => () => holdFilesOf(draftKey, keptFilesOf(gateway, draftTask)),
    [draftKey, gateway, draftTask],
  );
  // Passages from "Ask about this", sent above the words; they stay with this task and gateway.
  // The task's session, once its history named one: a task that later takes this key is another.
  const sessionId = transcript?.sessionId || undefined;
  const place = useMemo(() => ({ gatewayId, taskKey, sessionId }), [gatewayId, taskKey, sessionId]);
  // Once the gateway confirms the session, the passages kept for this task are that session's.
  useEffect(() => bindQuotes(place), [place]);
  const quotes = useQuotes(place);
  // A file open in the reading view over this conversation: the field asks about it (its page as a
  // chip), and a message takes the file with it.
  const openFile = useReadingAsk(gatewayId, taskKey);
  // After a weekly refusal the file is already in the box, even if another one is open now.
  // One the person took off, where that couldn't be saved, is no question's any more.
  const isStillOn = ({ key, info }: Attached) => stillOn.some(({ id }) => id === (info?.id ?? key));
  const readers = files.filter((file) => file.reading && !isStillOn(file));
  const chooseFile =
    readers.length > 1
      ? "More than one message came back with a file. Keep one file and check the words before sending."
      : null;
  const returned = chooseFile ? undefined : readers[0];
  const isOpen = ({ reading }: Attached) => !!reading && reading.key === openFile?.file.key;
  // One the person took off doesn't come back by itself from the view that still has it open.
  const reading = readers.length > 0 || openFile?.isOff ? null : openFile;
  const page = returned?.reading ? returned.reading.page : reading?.chip ? reading.page : null;
  // Focus a visible field at once. Only a drawer has to give the window back
  // first, and its delayed focus must not steal a selection after a quick send.
  useEffect(() => {
    let frame: number | undefined;
    const stop = onQuotes((added) => {
      if (added?.gatewayId !== gatewayId || added.taskKey !== taskKey) return;
      if (frame !== undefined) cancelAnimationFrame(frame);
      if (reachable(focusRef.current)) {
        frame = undefined;
        focusRef.current?.focus();
        return;
      }
      const quote = quotesAt(added).at(-1);
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => {
          frame = undefined;
          if (quote && quotesAt(added).includes(quote)) focusRef.current?.focus();
        });
      });
    });
    return () => {
      stop();
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
  }, [gatewayId, taskKey, focusRef]);
  // The skill or command chosen from the "/" menu: a chip sent before the words, kept with the draft
  // and written where it is now, as they are. A chip that still carries `attach` is a library skill
  // on its way onto the task.
  const [tokens, setTokensState] = useState(() => readDraftChips(draftKey));
  const setTokens = useCallback(
    (next: (current: readonly MenuRow[]) => readonly MenuRow[]) => {
      const home = homeToWrite();
      writeDraftChips(home, next(readDraftChips(home)));
      draftWritten(home);
    },
    [homeToWrite],
  );
  // The bot chosen with "@" at the very start, which the message goes to instead of this task's: kept
  // with the draft and written where it is now, as its words are.
  const [chooseBot, setChooseBot] = useState(() => needsRecipient(draftKey));
  const [chosenTo, setHandToState] = useState(() => readDraftHandTo(draftKey));
  const setHandTo = useCallback(
    (next: HandTo | null, picked = false) => {
      const home = homeToWrite();
      writeDraftHandTo(home, next, picked);
      draftWritten(home);
    },
    [homeToWrite],
  );
  const handToOffered = useClawtrateSelector((state) => state.connection.handTo === true);
  const bots = useClawtrateSelector((state) => state.bots);
  // By the name it has now, also in a draft kept from before it was renamed.
  const handTo = useMemo(() => {
    const now = bots.find((each) => each.id === chosenTo?.botId);
    if (chosenTo === null || now === undefined || now.name === chosenTo.name) return chosenTo;
    return { ...chosenTo, name: now.name, insert: `@${now.name}` };
  }, [chosenTo, bots]);
  /** The library skill this composer attached to the task, for its line and Undo (F-071). */
  const [attached, setAttached] = useState<{
    name: string;
    skillId: string;
    insert: string;
    phase: "ready" | "done";
  } | null>(null);
  // The chip command whose skill Undo is taking off, kept apart from the line Dismiss clears.
  const [detaching, setDetaching] = useState<string | null>(null);
  /** The menu the words before the caret open: its trigger, what follows it, and where it starts. */
  const [picker, setPickerState] = useState<{
    trigger: "/" | "@";
    query: string;
    start: number;
  } | null>(null);
  const pickerRef = useRef<{ trigger: "/" | "@"; query: string; start: number } | null>(null);
  const setPicker = useCallback(
    (next: { trigger: "/" | "@"; query: string; start: number } | null) => {
      pickerRef.current = next;
      setPickerState(next);
    },
    [],
  );
  const [menuRows, setMenuRows] = useState<MenuState | null>(null);
  // `/theme`: the app's own command where the engine can ask a question, and the theme it saved.
  const themeCommand = useThemeCommand();
  // Whether it is the app's here is read only once the box needs to know.
  const { check: checkTheme } = themeCommand;
  const wantsTheme = picker?.trigger === "/" || text.startsWith("/the");
  useEffect(() => {
    if (wantsTheme) void checkTheme();
  }, [wantsTheme, checkTheme]);
  // A read that answers after this composer is gone (another task or gateway) asks nothing more.
  useEffect(
    () => () => {
      pickerRef.current = null;
    },
    [],
  );
  /** The latest menu read; an earlier one's answer is not shown. */
  const menuRead = useRef(0);
  /** The latest skill chosen to attach; only its answer sets the line. */
  const attachChoice = useRef(0);
  const [active, setActive] = useState(0);
  /**
   * Where the caret goes once the field shows the text just set, if somewhere. A draft opened again
   * starts with it at the end, not the browser's start: what is said or typed next goes on from there.
   */
  const caretAt = useRef<number | null>(text.length || null);
  /** Empties the box of a secret answer. A message set aside for that is back as it stood. */
  const clearSecret = useCallback(() => {
    const home = homeToWrite();
    // With what another window keeps there, which may hold that message too.
    const [others, all] = [othersWords(home), keptDraft(home)];
    const meant = together(draftAnswers(home), ...(others === "" ? [] : [keptAnswers(home)]));
    setText("", { answers: null });
    let earlier = takeEarlier(home);
    if (others !== "")
      earlier = `\n${all}\n`.includes(`\n${earlier}\n`) ? all : joined(earlier, others);
    if (earlier === "") return;
    takeOver(home);
    setText(earlier, { answers: null, meant });
    caretAt.current = earlier.length;
  }, [homeToWrite, setText]);
  useLayoutEffect(() => {
    if (caretAt.current === null) return;
    focusRef.current?.setSelectionRange(caretAt.current, caretAt.current);
    caretAt.current = null;
  });
  const [menu, setMenuState] = useState<null | "mode" | "send">(null);
  /** The open menu's rows as they were when it opened. */
  const [menuOpened, setMenuOpened] = useState<(SendRows & { menu: typeof menu }) | null>(null);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  /** Open a menu; focus returns to `from` when it closes (Send, for a long press). */
  const setMenu = (next: null | "mode" | "send", from?: HTMLElement | null) => {
    setTrigger(
      from ?? (next === "mode" ? modeRef.current : next === "send" ? sendRef.current : null),
    );
    setMenuState(next);
  };
  // Touch and hold on Send opens the same menu, as a sheet from the foot of the screen.
  const pressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressed = useRef(false);
  // Link words put in the field, and how many were there as the pointer went down on Send: a press
  // that began before some came lets go of Send without sending them. That takes a new press.
  const linkWordsIn = useRef(0);
  const pressedAt = useRef<number | null>(null);
  const endPress = () => {
    if (pressTimer.current) clearTimeout(pressTimer.current);
    pressTimer.current = null;
  };
  // The mode chosen from the menu lasts for the run it was chosen in.
  const [chosen, setChosen] = useState<{ run: string; mode: "steer" | "queue" } | null>(null);
  // Queue in place of an answer applies to one message on one question.
  const [queueFor, setQueueFor] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  // The tasks the message links, each dragged onto the field or chosen from "@": their keys only,
  // kept with the draft. Each is drawn from the list as it is now, and sent as its link only while
  // the list holds it.
  const [taskKeys, setTaskKeysState] = useState(() => readDraftTasks(draftKey));
  // Written where the draft is now, read back by the composers drawn for it (this one among them),
  // also after this one has gone: a link answered once the stand-in's composer was drawn again.
  const setTaskKeys = useCallback(
    (next: (current: string[]) => string[]) => {
      const home = homeToWrite();
      writeDraftTasks(home, next(readDraftTasks(home)));
      draftWritten(home);
    },
    [homeToWrite],
  );
  // Where the words of Dictate go, and what they are said for (`SaidFor`).
  const dictatedAt = useRef({
    ...{ start: 0, end: 0, answers: null as string | null, begun: null as string | null },
    choices: undefined as ReturnType<typeof draftChoices> | undefined,
    passing: undefined as true | undefined,
    field: null as HTMLTextAreaElement | null,
  });
  // What is written for this draft from elsewhere is drawn here: its words, its bot, its chips and
  // its tasks.
  useEffect(() => {
    const read: DraftReader = (returnedAbove) => {
      const words = readDraft(draftKey);
      if (returnedAbove !== undefined) {
        // Move both together. A speech result or the chat closing can precede the next drawing.
        const at = dictatedAt.current;
        const moved = (offset: number) =>
          returnedAbove === null ? words.length : returnedAbove + offset;
        dictatedAt.current = { ...at, start: moved(at.start), end: moved(at.end) };
        boxNow.current = words;
      }
      setTextState((current) => (current === words ? current : words));
      setRestoredApp(readDraftApp(draftKey));
      setChooseBot(needsRecipient(draftKey));
      const goesTo = readDraftHandTo(draftKey);
      setHandToState((current) => (current?.botId === goesTo?.botId ? current : goesTo));
      setTokensState(readDraftChips(draftKey));
      const keys = readDraftTasks(draftKey);
      setTaskKeysState((current) =>
        current.length === keys.length && current.every((key, at) => key === keys[at])
          ? current
          : keys,
      );
    };
    const stop = onDraftWritten(draftKey, read);
    // Read once now too: a composer that went as this one was drawn (a stand-in's, its words
    // heard as it went) wrote before this one listened.
    read();
    return stop;
  }, [draftKey]);
  // Of a file that lives in this window alone, its name survives a reload. Returning to a task in
  // this window can still recover it.
  const namesKey = `clawtrate.draft-files.${draftKey}`;
  // A file kept with the draft is there to send without a word.
  const hasDraft =
    text.length > 0 ||
    tokens.length > 0 ||
    taskKeys.length > 0 ||
    files.some((file) => !file.missing && !isOnlyHere(file));
  const [reminder, setReminder] = useState(() =>
    fileReminder(hasDraft ? readDraftList(namesKey) : [], files),
  );
  /**
   * The box has another draft, and the field shows the one before it still: a letter typed then
   * belongs to neither as it stands, and goes in once the new one is drawn.
   */
  const swapped = useRef<{ typed: string } | null>(null);
  useLayoutEffect(() => {
    const typed = swapped.current?.typed;
    swapped.current = null;
    const field = focusRef.current;
    if (!typed || !field) return;
    queueMicrotask(() => editField(field, field.value.length, field.value.length, typed));
  });
  /** When a draft that was set aside came back into the box, until something is typed there. */
  const draftBackAt = useRef(-Infinity);
  // Another draft is in the box, all of it at once: a waiting message, or the one it was put before.
  useLayoutEffect(() => {
    setEdit(openedEdit(draftKey));
    return onEditing((home, moved) => {
      if (home !== draftKey) return;
      setEdit(editing(draftKey));
      if (!moved) return;
      swapped.current = { typed: "" };
      draftWritten(draftKey);
      draftWritten(`files:${draftKey}`);
      setReminder(fileReminder(readDraftList(namesKey), keptFilesOf(gateway, draftTask)));
      setRefusedLinks({});
      caretAt.current = readDraft(draftKey).length;
    });
  }, [draftKey, namesKey, gateway, draftTask]);
  const { missingFiles, counted } = reminder;
  if (missingFiles.length) {
    if (!hasDraft) setReminder(fileReminder([], []));
    else if (files.some((file) => replacesFile(file) && !counted.has(file.key)))
      setReminder(fileReminder(missingFiles, files, counted));
  }
  const namesHad = useRef({ key: namesKey, names: [] as string[] });
  useEffect(() => {
    // Keep the name even when a read fails and the chip cannot survive a restart.
    // A refused folder has no file. Never keep a name from beside a secret.
    const lasting = files.filter((file) => {
      if (file.besideSecret || (file.error && !file.file)) return false;
      // Another window took it off, so it isn't one to ask for at the next start.
      if (unsureFiles.get(file.info?.id ?? file.key) === false) return false;
      if (file.info !== null) return !file.missing;
      // A send that did not arrive can return just a name, with no chip kept on disk.
      return isOnlyHere(file) && !missingFiles.includes(file.name);
    });
    const names = [...lasting.map((file) => file.name), ...missingFiles];
    const had = namesHad.current.key === namesKey ? namesHad.current.names : [];
    namesHad.current = { key: namesKey, names };
    if (writeDraftList(namesKey, hasDraft ? names : [])) return;
    // A full storage has no room for a name added since, but takes a shorter list. One taken off
    // goes from it, or the next start asks for that file again. Another window's names stay (#8608).
    const stored = readDraftList(namesKey);
    let left = stored;
    const off = namesWithout(had, names);
    for (const name of off) {
      // It may never have had the second of two files with one name: the one still here keeps its.
      if (namesWithout(left, names).includes(name)) left = namesWithout(left, [name]);
    }
    // Refused too, it is tried again with the next change, or as the files' own list is taken.
    if (left !== stored && !writeDraftList(namesKey, left))
      namesHad.current.names = [...names, ...off];
  }, [namesKey, hasDraft, files, missingFiles, stuckFiles, unsureFiles]);
  const putDraft = useCallback(
    (next: string) => {
      caretAt.current = next.length;
      setText(next);
      focusRef.current?.focus();
    },
    [setText, focusRef],
  );
  const appendDraft = useCallback<AddDraft>(
    (words, keys) => {
      setTaskKeys((current) => [...new Set([...current, ...keys])]);
      putDraft(text && words ? `${text}\n\n${words}` : text || words);
    },
    [text, setTaskKeys, putDraft],
  );
  useImperativeHandle(addDraft, () => appendDraft, [appendDraft]);
  const [linkArrivals, setLinkArrivals] = useState(0);
  // An example this draft kept out of the box, and the draft it was: said until that one is gone.
  const [leftOut, setLeftOut] = useState<{ words: string; draft: string } | null>(null);
  const openTask = useContext(OpenTaskContext);
  useEffect(() => {
    return onLinkWords(() => setLinkArrivals((count) => count + 1));
  }, []);
  const threadLinks = useContext(ThreadLinksContext);
  const engine = threadLinks?.engine === true;
  const gatewayNow = threadLinks?.gatewayId ?? null;
  const listedTask = useCallback(
    (key: string) =>
      gatewayNow === null ? undefined : threadLinks?.tasks.find((task) => task.key === key),
    [gatewayNow, threadLinks],
  );
  /** The links of the keys the list holds now, with their titles now. */
  const linksNow = useCallback(
    (keys: readonly string[]) =>
      keys.flatMap((key) => {
        const task = listedTask(key);
        return task ? [{ link: { gateway: gatewayNow!, key }, title: task.title }] : [];
      }),
    [gatewayNow, listedTask],
  );
  const linked = useMemo(() => linksNow(taskKeys), [linksNow, taskKeys]);
  /** The same detail the chip shows for tasks of one name (#6479). */
  const detailOf = (row: MenuRow): string | null => {
    const link = row.kind === "thread" ? parseThreadLinkMarkdown(row.insert)?.link : undefined;
    const task = link && listedTask(link.key);
    return task ? toldApart(task, threadLinks!.tasks).detail : null;
  };
  // Each chip's title as the list last held it, for a chip whose task it no longer holds.
  const [titlesSeen, setTitlesSeen] = useState<Readonly<Record<string, string>>>({});
  useEffect(() => {
    const fresh = linked.filter(({ link, title }) => title && titlesSeen[link.key] !== title);
    if (fresh.length === 0) return;
    const seen = Object.fromEntries(fresh.map(({ link, title }) => [link.key, title]));
    setTitlesSeen((current) => ({ ...current, ...seen }));
  }, [linked, titlesSeen]);
  // Those the message can't go with, and the line that says to take them off.
  const linksGone = useGoneLinks(taskKeys, refusedLinks);
  const linksGoneNote = goneLinksNote(linksGone.map((key) => titlesSeen[key]));
  // More than one message links, however they came: each stays, and the person says which goes.
  const linksOver = engine ? tooManyLinks(taskKeys.length) : null;
  const linksNote = linksGoneNote ?? linksOver;
  /** The chats the client links of `keys`, for this draft as it is now; none once that has gone. */
  const lookUp = async (keys: string[]): Promise<LinkedThread[]> => {
    const goesTo = () => readDraftHandTo(draftHome(draftNow.current))?.botId;
    const asked = { draft: draftKey, to: goesTo() };
    lookups.add(asked);
    const listed = await bridge.invoke({ type: "linkTasks", keys }).catch(() => []);
    return lookups.delete(asked) && asked.to === goesTo() ? listed : [];
  };
  /**
   * A task's link from a row's drag or an "@" row: its key, once, only for a task the list holds
   * on this gateway. Anything else (another key or gateway, a title, text) adds nothing.
   */
  const addTask = async (markdown: string): Promise<string | null> => {
    const link = parseThreadLinkMarkdown(markdown)?.link;
    const task = link && link.gateway === gatewayNow ? listedTask(link.key) : undefined;
    // A message never links its own thread.
    if (!task || task.key === taskKey || readDraftTasks(draftKey).includes(task.key)) return null;
    // And the client would link it: listed there too.
    if ((await lookUp([task.key])).length === 0) return null;
    setTaskKeys((current) => (current.includes(task.key) ? current : [...current, task.key]));
    focusRef.current?.focus();
    return task.title || UNTITLED_THREAD;
  };
  /** The chat whose pasted link is becoming a chip. */
  const [turning, setTurning] = useState<string | null>(null);
  /** The pastes that became a chip: the words with the link and without, for Undo and Redo. */
  const turned = useRef<{ words: string; without: string; key: string; undone: boolean }[]>([]);
  const modeRef = useRef<HTMLButtonElement>(null);
  const sendRef = useRef<HTMLButtonElement>(null);
  // Dictate, where the host turns speech into text on this device: the bar stands in for the row
  // until Done puts the words where the caret was, or Discard or Esc drops them. Nothing is sent.
  // Where Dictate is the person's choice, it is offered only while their switch is on.
  const speech = useSpeechOn(bridge.speech) ? bridge.speech : undefined;
  const [dictating, setDictating] = useState<DictationView>(OFF);
  const doneRef = useRef<HTMLButtonElement>(null);
  // The same of the recording that waits, which stays with it: a Dictate on this device meanwhile
  // is for what is asked by then.
  const recordedFor = useRef<SaidFor>({ answers: null, begun: null, passing: undefined });
  // A queued Edit or a refused send can come back after listening starts. Move the selection
  // with the draft it belongs to, before a speech result or a task switch can use it.
  const restoreWords = useCallback(
    (
      words: string,
      from: "gateway edit" | "failed send" | "gone chip",
      answers: string | null = null,
      // What came back was no answer, so what it is in the box with now isn't one either.
      meant: string | null = null,
    ) => {
      const current = readDraft(draftHome(draftNow.current));
      const put = (text: string, start: number, to: number) =>
        setText(text, {
          ...{ answers, at: { from: start, to } },
          ...(answers === null && { message: true, ...(from !== "gone chip" && { meant }) }),
        });
      if (!current.trim()) {
        // What is typed next goes on after the name put back, not into it.
        const back = from === "gone chip" ? `${words} ` : words;
        dictatedAt.current = { ...dictatedAt.current, start: back.length, end: back.length };
        put(back, 0, back.length);
      } else if (from === "gateway edit") {
        const text = `${current}\n${words}`;
        put(text, current.length, text.length);
      } else {
        const prefix = words + (from === "gone chip" ? " " : "\n");
        const { start, end, ...at } = dictatedAt.current;
        dictatedAt.current = { ...at, start: start + prefix.length, end: end + prefix.length };
        put(prefix + current, 0, prefix.length);
      }
    },
    [setText],
  );
  /** `restoreWords` for words with the bot they go to: never left under the bot of others typed since. */
  const restoreMeant = useCallback(
    (
      meant: Parameters<typeof givenBack>[0],
      from: Parameters<typeof restoreWords>[1],
      answers: string | null = null,
      question: string | null = null,
    ) => {
      const home = draftHome(draftNow.current);
      const typed = { text: readDraft(home), handTo: readDraftHandTo(home) };
      const back = givenBack(meant, typed);
      const held = secretAnswerTo(home) !== null;
      const begun = typed.text.trim() !== "" && !held;
      // A secret answer goes to no bot: no name goes in front of it.
      if (!held && back.typed !== typed.text) setText(back.typed, { answers: null });
      setHandTo(back.handTo);
      if (answers !== null && begun) {
        // Never into a message: that one stays kept, and is back once the answer went.
        const { length } = back.refused;
        dictatedAt.current = { ...dictatedAt.current, start: length, end: length };
        setText(back.refused, { answers, at: { from: 0, to: length } });
      } else restoreWords(back.refused, from, answers, question);
    },
    [restoreWords, setText, setHandTo],
  );
  // A missing private mark proves nothing once a run ends. Only this box knows which
  // originals it sent without a secret. Keep no names or bytes for recall.
  const lastFiles = useRef<{
    draft: string;
    sendId: string;
    messageId?: string;
    ordinary: boolean[];
  } | null>(null);
  // One submit sends once: while a send is on its way, another does nothing.
  const submitting = useRef(false);
  // What came back while the box handed something off goes in once that is out.
  const keptOut = useRef(false);
  /** Whether words or files are on their way into the box, or an answer out of it. */
  const boxBusy = useRef(false);
  const [handOffs, setHandOffs] = useState(0);
  const handedOff = useCallback(() => {
    submitting.current = false;
    if (!keptOut.current) return;
    keptOut.current = false;
    setHandOffs((count) => count + 1);
  }, []);
  // What a send took out of the box, until the box is drawn without it: a second press before that
  // still has it, and sends nothing.
  const tookOut = useRef<{
    /** The words in the box before; null when it holds the same ones after. */
    text: string | null;
    files: readonly Attached[];
    chips: readonly MenuRow[];
    tasks: readonly string[];
  } | null>(null);
  useLayoutEffect(() => {
    const took = tookOut.current;
    const still =
      took !== null &&
      (took.text === text ||
        files.some((file) => took.files.includes(file)) ||
        tokens.some((chip) => took.chips.includes(chip)) ||
        taskKeys.some((key) => took.tasks.includes(key)));
    if (!still) tookOut.current = null;
  });
  // A chip that came back with the draft stays while its bot still lists it. One it no longer has is
  // put back as the start of the words, so the message is the one its chip would have sent. Asked
  // once the chat can be read and its task is listed, and only after the shell has opened it, which
  // it does as this is first drawn: a chat not open yet has no list to read. A read that failed is
  // asked again only once either changes; until then the chip stays.
  const chipsBack = useRef(tokens);
  const teamHeld = useClawtrateSelector(
    (state) => state.tasksByBot[bot.id]?.find((task) => task.key === taskKey)?.teamHeld,
  );
  const teamWait = teamHeld ? pausedOnTeam(bot.name) : null;
  const taskListed = useClawtrateSelector(
    (state) => state.tasksByBot[bot.id]?.some((task) => task.key === taskKey) === true,
  );
  useEffect(() => {
    const chips = chipsBack.current.filter((chip) => !chip.attach);
    if (!connected || !taskListed || chips.length === 0) return;
    const listed = async ({ name, insert }: MenuRow) => {
      const query = name.slice(0, MAX_MENU_QUERY_CHARS);
      const read = { type: "readComposerMenu", key: taskKey, trigger: "/", query } as const;
      return menuRowsOf(await bridge.invoke(read)).some((row) => row.insert === insert);
    };
    const settle = (still: boolean[]) => {
      // Sent before the answer came: its message goes as it was pressed.
      if (submitting.current) return;
      chipsBack.current = [];
      const now = readDraftChips(draftHome(draftNow.current));
      const gone = chips.filter((chip, at) => !still[at] && now.includes(chip));
      if (gone.length === 0) return;
      setTokens((current) => current.filter((token) => !gone.includes(token)));
      restoreWords(gone.map((chip) => chip.insert).join(" "), "gone chip");
    };
    const asking = setTimeout(() => {
      void Promise.all(chips.map(listed)).then(settle, () => {});
    });
    return () => clearTimeout(asking);
  }, [connected, taskListed, bridge, taskKey, setTokens, restoreWords]);
  // A message this chat's box sent as the app ended or its page was loaded again: its host is asked
  // for it, and one that didn't go is back in front of what is in the box. A stand-in's, as its
  // conversation arrived since.
  const isMain = useClawtrateSelector(
    (state) =>
      state.tasksByBot[bot.id]?.some((task) => task.key === taskKey && task.isMain === true) ===
      true,
  );
  /**
   * Whether a message put in the box would be the answer to a question there. One that was queued
   * behind that question goes in as that again, where the box has no answer yet. One the person took
   * out themselves (`edited`) goes ahead of an answer whose question has gone, as Edit puts it there.
   */
  const boxAnswers = useCallback(
    (queuedOn: string | null, edited = false) => {
      const home = draftHome(draftNow.current);
      const words = readDraft(home).trim() !== "";
      if (words && isSecretDraft(home)) return true;
      // Once this box is gone it no longer hears of a question: the engine's list says.
      const listed = !here.current && asksIn(bridge.getState(), home);
      const asks = here.current ? asksNow.current : listed ? LISTED_ASK : null;
      // An answer that was begun is one still with its question gone, or begun in another box.
      if (asks === null) return words && !edited && draftAnswers(home) !== null;
      return words || asks.secret || queuedOn === null || asks.question !== queuedOn;
    },
    [bridge],
  );
  /**
   * Whether the box holds what a message for `to` can't go in with: an answer, or anything for
   * another bot, as either would then go where the other does.
   */
  const boxTaken = useCallback(
    (to: HandTo | null, queuedOn: string | null, apart = false, edited = false) => {
      const home = draftHome(draftNow.current);
      if (editing(home) !== null || boxAnswers(queuedOn, edited)) return true;
      // A send empties this window's box. Another window may since have filled it for a
      // different bot or a question. Leave the return beside that draft, also on a later retry.
      const kept = keptEntry(home);
      // A reopened box can still name a question that has closed. boxAnswers covers a live one.
      const otherAnswer =
        kept.answers !== null &&
        (!here.current || !keepsOwn(home) || kept.answers !== draftAnswers(home));
      const otherBot = keptNeedsRecipient(home) || keptHandTo(home)?.botId !== to?.botId;
      if (kept.words.trim() && (otherAnswer || otherBot)) return true;
      const words = readDraft(home).trim() !== "";
      const goes = readDraftHandTo(home);
      if (!apart && goes?.botId === to?.botId) return false;
      const at = home.indexOf("|");
      return (
        words ||
        goes !== null ||
        readDraftChips(home).length > 0 ||
        readDraftTasks(home).length > 0 ||
        keptFilesOf(home.slice(0, at), home.slice(at + 1)).length > 0 ||
        quotesAt(place).length > 0
      );
    },
    [place, boxAnswers],
  );
  const queueAgain = useCallback((question: string) => {
    // A secret answer there is for its question still.
    const home = draftHome(draftNow.current);
    if (secretAnswerTo(home) !== null) return;
    setQueueFor(question);
    setDraftAnswers(home, null);
    asksNow.current = null;
  }, []);
  /** Writes the draft once more, as the storage has room again since it was. */
  const storeDraft = useCallback(() => storeAgain(draftHome(draftNow.current), place), [place]);
  /** The words of a message that didn't go, back among those that did so before, as pressed. */
  const restoreSent = useCallback(
    (at: number, words: string, mark?: (draft: string) => void, paragraph = false) => {
      const home = draftHome(draftNow.current);
      // boxTaken has checked who these words are for. Keep another window's message too,
      // before setText replaces the shared draft.
      const others = othersWords(home);
      const box = joined(readDraft(home), others);
      if (others) takeOver(home);
      const back = cameBack(home, { at, text: words, paragraph }, box);
      // Words being dictated go on where they were.
      const moved = (place: number) =>
        place < back.from ? place : Math.min(place, box.length) + back.text.length - box.length;
      const { start, end } = dictatedAt.current;
      dictatedAt.current = { ...dictatedAt.current, start: moved(start), end: moved(end) };
      const to = back.from + back.text.length - box.length;
      mark?.(back.text);
      setText(back.text, {
        answers: null,
        message: true,
        at: { from: back.from, to },
        meant: null,
      });
    },
    [setText],
  );
  /** Null once it is in its chat or back in the box, else why it is back while it waits for that. */
  const comeBack = useCallback(
    (
      send: KeptSend,
      became: Became,
      behind: boolean,
      mark: MarkReturn,
      goesInto: (home: string) => void,
    ) => {
      const home = draftHome(draftNow.current);
      // The app can end before the box is emptied, or while putting the message back.
      const returned = alreadyBack(send, readDraft(home));
      const there =
        send.into === true ||
        (((!send.emptied && stillHolds(home, send.text)) || returned) &&
          readDraftHandTo(home)?.botId === send.handTo?.botId);
      if (became.found === "sent") {
        letGoIds(heldOf(send.files), bridge);
        if (!there || returned) return null;
        const at = { from: 0, to: 0 };
        setText(withoutSent(home, send.text), { answers: null, sent: send.text, at });
        setHandTo(null);
        const files = send.files.map(({ info, held }) => (info ?? held)?.id);
        changeFiles((current) => current.filter(({ info }) => !info || !files.includes(info.id)));
        const chips = send.chips.map(({ insert }) => insert);
        setTokens((current) => current.filter(({ insert }) => !chips.includes(insert)));
        setTaskKeys((current) => current.filter((key) => !send.tasks.includes(key)));
        const shown = quotesAt(place);
        for (const { id } of send.quotes) removeQuote(place, id, shown);
        // The app ended before the draft set aside for it was back.
        if (send.corrects && send.corrects === editing(home)?.original.id) endEdit(home);
        return null;
      }
      // One that may have arrived can still be edited there.
      if (became.found !== "unsure") endPrivate(home, send.edit ?? send.id);
      const why = send.said ?? whyCameBack(became);
      const queuedOn = send.queueFor ?? null;
      if (!there && submitting.current) {
        keptOut.current = true;
        return why;
      }
      const edited = send.edit !== undefined;
      const apart = send.checking || send.alone;
      if (!there && (behind || boxTaken(send.handTo, queuedOn, apart, edited))) return why;
      // It is out of its chat, though Edit never heard so: it is edited from here on (#6500).
      const out = edited && send.alone && why.title === TAKEN_BACK;
      if (out && !boxBusy.current && editInBox(home, send)) return null;
      // A completed write already had its recipient. Another window may have chosen one since.
      if (!there) {
        returnDraftApp(home, send.app);
        setHandTo(send.handTo);
        if (send.text !== "") {
          goesInto(home);
          restoreSent(send.at, send.text, (draft) => mark(draft, why), send.paragraph);
        }
      }
      if (queuedOn !== null) queueAgain(queuedOn);
      const files = send.files.map(
        ({
          info,
          held,
          besideSecret,
          unkept,
          name,
          mimeType,
          bytes,
          reading: original,
          missing = "gone",
        }): Attached => {
          const context = besideSecret
            ? { besideSecret: true as const }
            : restoredReading(original);
          if (info) return { ...attachedAs(info), onEngine: true, ...context };
          // The host says right after whether it is there still.
          if (held)
            return {
              ...attachedAs(held),
              ...context,
              ...(unkept ? { unkept } : !besideSecret && { wasNamed: true as const }),
            };
          const lost = { id: randomId(), fileName: name, mimeType, sizeBytes: bytes };
          return { ...attachedAs(lost), info: null, missing, ...context };
        },
      );
      changeFiles((current) => {
        const heldAs = ({ info }: Attached) =>
          info ? current.find((each) => each.info?.id === info.id) : undefined;
        const back = files.map((file) => heldAs(file) ?? file);
        if (back.every((file) => current.includes(file))) return current;
        // Some may be there still, as the box was being emptied: together they are in its order.
        const others = current.filter((file) => !back.includes(file));
        return inOrder(home, send.at, back, others, ({ key }) => key);
      });
      const chips = send.chips.map((chip): MenuRow => ({ ...chip, description: null }));
      setTokens((current) => {
        const back = chips.filter(({ insert }) => !current.some((chip) => chip.insert === insert));
        return inOrder(home, send.at, back, current, ({ insert }) => insert);
      });
      setTaskKeys((current) => {
        const back = send.tasks.filter((key) => !current.includes(key));
        return inOrder(home, send.at, back, current, (key) => key);
      });
      const quoted = new Set(quotesAt(place).map(({ id }) => id));
      putQuotesBack(
        place,
        send.quotes.filter(({ id }) => !quoted.has(id)),
        send.at,
      );
      const isPrivate = send.files.some(({ besideSecret }) => besideSecret);
      onNotice({ ...why, back: true, ...(isPrivate && { private: true as const }) });
      return null;
    },
    [
      boxTaken,
      queueAgain,
      restoreSent,
      setText,
      setHandTo,
      changeFiles,
      setTokens,
      setTaskKeys,
      place,
      onNotice,
      bridge,
    ],
  );
  // Whether an answer is out that may come back to the box.
  const [answering, setAnswering] = useState(false);
  // What was said on a call and refused at the bot's weekly limit: in the box, as typed.
  const unsent = useCallUnsent();
  const takenUnsent = useRef<typeof unsent>(null);
  useEffect(() => {
    if (!unsent || takenUnsent.current === unsent || edit !== null) return;
    takenUnsent.current = unsent;
    restoreMeant({ text: unsent.text, handTo: null }, "failed send");
    onNotice({
      title: "Couldn't send this message.",
      reason: unsent.reason,
      week: { refused: unsent.refused, how: "send" },
    });
  }, [unsent, edit, restoreMeant, onNotice]);
  /** How the words that Dictate puts in the field now are written: its change says nothing of them. */
  const placing = useRef<Written | null>(null);
  const putWords = useCallback(
    (words: string) => {
      const { start, end, answers, begun, passing, field } = dictatedAt.current;
      const home = draftHome(draftNow.current);
      const draft = readDraft(home);
      const placed = placeWords(draft, start, end, words);
      // Said as no answer, it holds a secret one in the box back.
      const how: Written = {
        ...{ answers, passing, ...(answers === null && { mixed: true }) },
        ...(draft.trim() === "" && { meant: begun }),
      };
      placing.current = how;
      // Before the edit, which may be drawn at once: left for a later drawing, it would move the caret
      // back from what is typed next.
      caretAt.current = placed.caret;
      if (field?.value === draft) {
        const until = Math.min(end, draft.length);
        const put = placed.text.slice(start, placed.text.length - (draft.length - until));
        editField(field, start, until, put);
      }
      placing.current = null;
      if (readDraft(home) !== placed.text) setText(placed.text, how);
    },
    [setText],
  );
  // Changing the app tag changes how the words are saved, even while the same microphone listens.
  const putHere = useRef(putWords);
  useLayoutEffect(() => {
    putHere.current = putWords;
  }, [putWords]);
  const dictation = useMemo(
    () =>
      speech ? createDictation(speech, setDictating, (words) => putHere.current(words)) : null,
    [speech],
  );
  // Another task or bot opened, or the conversation left: the words heard so far go into this
  // task's draft, written as the composer goes, and the microphone is let go. A stand-in's
  // conversation arriving is neither: its composer stays and goes on listening, and words heard
  // as a composer drawn again goes follow its draft (`draftHome`).
  useEffect(() => {
    if (!dictation) return;
    const at = dictatedAt;
    const now = draftNow;
    shownDictation = { home: () => draftHome(now.current), session: dictation };
    if (keptRecording && draftHome(keptRecording.home) === draftHome(now.current)) {
      dictation.restore(keptRecording.line);
      const { answers, begun, passing } = keptRecording;
      recordedFor.current = { answers, begun, passing };
      keptRecording = null;
    }
    return () => {
      if (shownDictation?.session === dictation) shownDictation = null;
      const unsure = dictation.provisional();
      const words = dictation.leave();
      const left = dictation.view();
      if (left.phase === "off" && left.kept)
        // It waits for the conversation, also when the draft of its stand-in stayed apart.
        keptRecording = {
          home: listedAs.get(now.current) ?? now.current,
          line: left.kept,
          drop: speech?.drop?.bind(speech),
          ...recordedFor.current,
        };
      if (!words) return;
      const home = draftHome(now.current);
      // boxLeft released the choices shown with a draft this window hadn't written yet.
      if (!typedHere(home)) takeOver(home, at.current.choices);
      // The box's own words may stand under others there now (`followDraft`): so do these.
      const [draft, own] = [readDraft(home), boxNow.current];
      const under = own !== "" && draft.endsWith(own) ? draft.length - own.length : 0;
      const placed = draft === "" || under > 0 || draft === own;
      const text = placed
        ? placeWords(draft, under + at.current.start, under + at.current.end, words).text
        : joined(draft, words);
      draftAnew(home);
      const { answers, begun, passing } = at.current;
      // Another window can change what the same words answer.
      const meant = draft.trim() === "" ? begun : together(draftAnswers(home), begun);
      writeWords(home, text, { answers, passing, ...(answers === null && { mixed: true }), meant });
      draftWritten(home);
      if (unsure) sayWhy(home, checkDictated(replacedIn(home, draft, at.current)));
    };
  }, [dictation, speech]);
  const listening = dictating.phase !== "off";
  const dictationLine = dictating.phase === "off" ? dictating.line : null;
  // What is said of a dictation that ended holds for the draft as it left it: a change of the words,
  // a send or the switch turned off ends it. Access that was refused still is.
  const passingLine = dictationLine !== null && dictationLine.kind !== "refused";
  useLayoutEffect(() => {
    if (passingLine) return () => dictation?.clearLine();
  }, [passingLine, text, dictation]);
  // A recording that waits: with Dictate off it does so out of sight, and is back with it.
  const kept = (dictation && dictating.phase === "off" && dictating.kept) || null;
  const listensWith = useSpeechServices(bridge.speech?.services)?.dictation;
  const keptRef = useRef<HTMLDivElement>(null);
  const waitingRecording = useWaitingRecording();
  const [keptElsewhere, setKeptElsewhere] = useState(false);
  // An update doesn't install by itself over one, nor over a dictation under way.
  useEffect(() => {
    const at = dictation?.view();
    const waiting = dictation?.hasRecording()
      ? (listedAs.get(draftKey) ?? draftKey)
      : keptRecording?.home;
    holdRecording(waiting ?? null, !!at && at.phase !== "off");
  }, [dictating, dictation, keptElsewhere, draftKey]);
  useEffect(() => () => holdRecording(keptRecording?.home ?? null), []);
  // A window hidden or closed does the same, into the box; one only behind another keeps listening.
  useLayoutEffect(() => {
    if (!dictation) return;
    const closed = () => {
      const unsure = dictation.provisional();
      const words = dictation.leave();
      if (!words) return;
      const home = draftHome(draftNow.current);
      const draft = readDraft(home);
      putWords(words);
      if (unsure) sayWhy(home, checkDictated(replacedIn(home, draft, dictatedAt.current)));
    };
    const hidden = () => {
      if (document.visibilityState === "hidden") closed();
    };
    const unsubscribe = speech?.onWindowHidden?.(closed);
    if (!unsubscribe) document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", closed);
    return () => {
      unsubscribe?.();
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", closed);
    };
  }, [speech, dictation, putWords]);
  // What holds this draft: also a linked task the list no longer shows, and a passage kept until the
  // task's session is known.
  const textAlone =
    !holdsContent({ text: "", files, tokens, quotes, linked: taskKeys }) &&
    !quotesKeptAt(gatewayId, taskKey) &&
    !listening;
  const { question: meantFor, press } = useDraftAnswers(draftKey);
  useEffect(() => {
    // An answer on its way is still in the box: what is put in now would go with it.
    if (press) return;
    const words = takeLinkWords(gatewayId, taskKey);
    if (!words) return;
    if (words.once && (text === words.text || text.endsWith(`\n\n${words.text}`))) return;
    if (textAlone && (text === "" || words.over?.includes(text))) putDraft(words.text);
    else if (!words.onlyEmpty) appendDraft(words.text, []);
    // Pressed again, with the example as it was put there.
    else if (textAlone && text === words.text) return;
    else return setLeftOut({ words: words.text, draft: draftKey });
    setLeftOut(null);
    linkWordsIn.current += 1;
  }, [linkArrivals, gatewayId, taskKey, draftKey, text, putDraft, appendDraft, textAlone, press]);
  if (leftOut && ((text === "" && textAlone) || draftHome(leftOut.draft) !== draftKey))
    setLeftOut(null);
  /** The example in a task of its own, unsent: this draft stays where it is. */
  const captureChat = useContext(ChatOrigin);
  const startingExample = useRef(false);
  const exampleInNewTask = async () => {
    if (!leftOut || !openTask || gatewayId === null || !connected || startingExample.current)
      return;
    startingExample.current = true;
    const stillHere = captureChat();
    try {
      const { key } = await bridge.invoke({ type: "newTask", botId: bot.id, label: null });
      // The person went elsewhere meanwhile: they stay there.
      if (!stillHere() || bridge.getState().connection.gatewayId !== gatewayId) return;
      if (here.current) setLeftOut(null);
      addLinkWords({ gatewayId, taskKey: key, text: leftOut.words, onlyEmpty: true });
      openTask(bot.id, key);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      if (here.current) onNotice({ title: refusedTitle(error, true), reason });
    } finally {
      startingExample.current = false;
    }
  };
  // A service sends at the recording limit. Keep it instead if Settings hides Done and Discard.
  const settingsOpen = useContext(ChatCovered);
  const recordingForService =
    (dictating.phase === "starting" || dictating.phase === "listening") &&
    dictating.service !== null;
  useLayoutEffect(() => {
    if (settingsOpen && recordingForService) dictation?.leave();
  }, [settingsOpen, recordingForService, dictation]);
  // Focus is on Done while the bar is up, and back in the field after it.
  const wasListening = useRef(false);
  useLayoutEffect(() => {
    if (listening && !wasListening.current) doneRef.current?.focus();
    if (!settingsOpen && !listening && wasListening.current) focusRef.current?.focus();
    wasListening.current = listening;
  }, [listening, focusRef, settingsOpen]);
  // Call, where the host listens and speaks on this device and the engine keeps calls. During one
  // the microphone is the call's: Dictate is not offered, and pressing Call again nudges the strip.
  // During a dictation the bar stands in for the row, Call with it.
  const call = useCall();
  const onCall = call?.on ?? false;
  const reportDictation = call?.setDictating;
  useLayoutEffect(() => {
    reportDictation?.(listening);
    return () => reportDictation?.(false);
  }, [listening, reportDictation]);
  // Settings checks whether on-device dictation is still listening before playing a sample.
  useLayoutEffect(() => {
    setDictatingNow(listening);
    return () => setDictatingNow(false);
  }, [listening]);
  useEffect(() => {
    if (onCall) dictation?.clearLine();
  }, [onCall, dictation]);
  const callDisabled = call !== null && !onCall && (call.offer.disabled || !connected);
  const callReason = call?.offer.disabled ? call.offer.reason : null;
  /** The words go where the caret is now, as what they are said for. */
  const markCaret = (said: SaidFor) => {
    const field = focusRef.current;
    dictatedAt.current = {
      start: field?.selectionStart ?? text.length,
      end: field?.selectionEnd ?? text.length,
      // With no words yet the box can show an app that nothing has written down (`setText`).
      choices: {
        ...draftChoices(draftKey),
        app: readDraftApp(draftKey) ?? restoredApp ?? besideApp ?? null,
      },
      ...said,
      field,
    };
  };
  const startDictation = () => {
    if (!dictation) return;
    setMenu(null);
    // The host holds one recording: the one that waits comes first, and a new one never ends it.
    if (isSpeechService(listensWith)) {
      if (kept)
        return keptRef.current?.querySelector<HTMLElement>('[data-testid^="dictate-"]')?.focus();
      if (keptRecording) return setKeptElsewhere(true);
    }
    setKeptElsewhere(false);
    const said = {
      answers: secretNow.current,
      begun: draftAnswers(draftHome(draftNow.current)),
      passing: passingNow.current,
    };
    markCaret(said);
    if (!kept) recordedFor.current = said;
    dictation.clearLine();
    dictation.start();
  };
  // Done, and every key that would send while the bar is up: the words land, and nothing is sent.
  const finishDictation = () => dictation?.done();

  const live = transcript?.runs.find((run) => run.state !== "queued" && isLive(run));
  const runId = live?.id ?? null;
  // On the engine a running turn that takes no message makes one wait for a turn of its own. Beside
  // one that takes it, both are offered once the engine takes `queue`; an engine from before steers
  // it whatever is asked, so there only that is offered, as on the iPhone.
  const queueSends = useClawtrateSelector((state) => state.connection.queueSends === true);
  // The running turn decides, even if the bot has moved since it began. Each waiting
  // message has its own files, independent of what's in the box.
  const canJoin = (withFiles: boolean) =>
    live?.steerable !== false && !(withFiles && live?.filesWait);
  // What is typed now waits too when it's for something else than that turn began on (`message.send`).
  const sendsApart = useClawtrateSelector(
    (state) =>
      state.tasksByBot[bot.id]?.some((task) => task.key === taskKey && task.sendsApart === true) ===
      true,
  );
  const waitingApart = useWaitingApart(taskKey);
  const decided =
    sendsApart || !canJoin(files.length > 0 || reading !== null)
      ? "queue"
      : live?.steerable && !queueSends
        ? "steer"
        : null;
  // The engine keeps no message for later: while it is away, Send waits as a held chat's does,
  // its reason on Send alone (`holding` is the chat's own, with its line).
  const engineAway = away !== null && holding === null;
  const viewOf: Parameters<typeof composerFor>[1] = {
    bot: bot.name,
    connected,
    holding: holding !== null || engineAway,
    engine,
    canAnswer,
    wordsOnly:
      files.length === 0 &&
      tokens.length === 0 &&
      quotes.length === 0 &&
      linked.length === 0 &&
      reading === null,
    // A path, such as "/tmp/notes", is no command.
    command: /^\s*\/[^\s/]+(\s|$)/.test(text),
    chosen: decided ?? (chosen && chosen.run === runId ? chosen.mode : null),
    // A waiting message is no answer, whatever is asked.
    queueFor: edit === null ? queueFor : (openQuestion(transcript, engine === true)?.id ?? null),
    queueSends,
  };
  const secret = edit === null ? secretAsked(transcript, viewOf) : null;
  // A message begun before a secret was asked for is no answer: it goes as one with a file does.
  const begun = secret !== null && text.trim() !== "" && secretAnswerTo(draftKey) === null;
  /** A secret was asked for since the file picker was last opened: what it brings may be part of that. */
  const secretSincePick = useRef(false);
  // Nor do words answer any other question they weren't begun for.
  const boxAsks = boxQuestion(transcript, viewOf);
  const boxEmpty = !holdsContent({ text, files, tokens, quotes, linked: taskKeys });
  const asMessage =
    boxAsks !== null &&
    meantFor !== boxAsks &&
    !boxEmpty &&
    viewOf.wordsOnly === true &&
    secretAnswerTo(draftKey) === null;
  // They wait behind it as a message queued there does, or as one with a file does where the engine
  // or the gateway can't queue it.
  const behind = asMessage ? composerFor(transcript, { ...viewOf, queueFor: boxAsks }) : null;
  const view: ComposerView =
    behind === null
      ? composerFor(transcript, begun ? { ...viewOf, wordsOnly: false } : viewOf)
      : behind.mode !== "hold"
        ? behind
        : {
            ...composerFor(transcript, { ...viewOf, wordsOnly: false }),
            placeholder: `Message ${bot.name}`,
          };
  // Said with the way back, while the words could be the answer from here.
  const saysMessage =
    !chooseBot && !!behind?.answers && handTo === null && holding === null && edit === null;
  // The run that words typed now go on in: they answer what it asked. Once it has ended, its question
  // is answered by a message like any other.
  const answered = handTo === null && view.mode === "hold" && live?.id === view.answers?.runId;
  const running = transcript?.running?.runId === runId ? transcript?.running : undefined;
  const boxOf = useRef(draftKey);
  useLayoutEffect(() => {
    // As a stand-in's conversation arrives, the box is drawn once without the words kept there.
    const unread = boxOf.current !== draftKey && readDraft(draftKey) !== "";
    boxOf.current = draftKey;
    if (boxEmpty && !unread) {
      boxEmptied(draftKey, boxAsks, text);
      // The menu's choice was for the words that are gone. One in place of a secret stays.
      if (boxAsks !== null) setQueueFor((current) => (current === boxAsks ? null : current));
    } else boxBegun(draftKey, text);
  }, [boxEmpty, boxAsks, meantFor, draftKey, text]);
  useLayoutEffect(() => () => boxLeft(draftKey), [draftKey]);
  const clearAnswer = useCallback(
    (home: string, words: string, question: string) => {
      const kept = keptEntry(home);
      const same = kept.words === words && kept.answers === question;
      // Words with no room in the storage left an earlier draft of theirs there.
      if (!kept.words || same || unkeptDrafts().has(home)) {
        endWhy(home);
        setText("", { answers: null });
        return;
      }
      // Another window has put a draft of its own there since.
      letGoTyped(home);
      wroteAnswers(home, kept.answers, kept.sent ? null : undefined);
      draftWritten(home);
    },
    [setText],
  );
  useLayoutEffect(() => {
    if (!engine || !meantFor || !text || isSecretDraft(draftKey)) return;
    const sent = answerPress(draftKey);
    if (sent && (!connected || !sameShown(sent, bridge.getState().connection))) {
      setDraftAnswers(draftKey, meantFor, null);
      return;
    }
    const card = recordedQuestions?.find((each) => each.id === meantFor);
    const secret = card?.delivery !== undefined || card?.questions.some((item) => item.secret);
    if (!secret && (!card || card.status === "pending")) {
      if (sent === null && !whyBack(draftKey).some((line) => line.title === UNCONFIRMED))
        sayWhy(draftKey, CAME_BACK.unsure);
      return;
    }
    // Older records say only that the question was answered.
    const given = (card?.raw as { answer?: { text?: unknown; optionId?: unknown } } | null)?.answer;
    const confirmed =
      sent !== undefined &&
      card?.status === "answered" &&
      typeof given?.optionId !== "string" &&
      (typeof given?.text !== "string" || given.text === trimTyped(text));
    if (secret || confirmed) return clearAnswer(draftKey, text, meantFor);
    if (sent === null) endWhy(draftKey);
    setDraftAnswers(draftKey, null);
  }, [engine, meantFor, text, recordedQuestions, draftKey, press, connected, bridge, clearAnswer]);
  // What the words the box was emptied of were for: Undo brings that back with them.
  const stood = useRef<{ text: string; meant: string | null } | null>(null);
  const emptied = useRef(new Map<string, string | null>());
  useLayoutEffect(() => {
    if (!boxEmpty) stood.current = { text, meant: meantFor };
    else if (stood.current !== null) {
      emptied.current.set(stood.current.text, stood.current.meant);
      stood.current = null;
    }
  }, [boxEmpty, text, meantFor]);
  const undoEmptied = (words: string): Pick<Written, "meant"> => {
    const all = emptied.current;
    if (all.size === 0) return {};
    // Emptied letter by letter, all of them are back at once, and nothing names them.
    const [first = null, ...others] = all.values();
    const shared = others.every((each) => each === first) ? first : null;
    return { meant: all.get(words) ?? (all.has(words) ? null : shared) };
  };
  /** The person says that the words in the box are the answer after all. */
  const makeAnswer = () => {
    setQueueFor(null);
    // With these words, as another window may keep its own there by now.
    setText(text, { answers: null, meant: boxAsks });
  };
  /** And sends them as that. What can't go stays in the box, as the answer. */
  const sendAnswer = () => {
    makeAnswer();
    return sendAs("hold", false, false, true);
  };
  useLayoutEffect(() => {
    secretNow.current = secret;
    passingNow.current = secret !== null && view.stopping ? true : undefined;
    if (secret !== null) secretSincePick.current = true;
  }, [secret, view.stopping]);
  // Typed as the run was being stopped, the words are the person's to send once its question closed.
  const [, setLetGo] = useState(0);
  const closed = transcript !== undefined && secret === null;
  useLayoutEffect(() => {
    if (closed && letPass(draftKey)) setLetGo((count) => count + 1);
  }, [closed, draftKey, text]);
  const waitsForStop = secret !== null && isPassing(draftKey);
  // Said from the moment its question goes, until the box is empty. While one still asks, whatever
  // keeps every message back is why Send waits.
  const secretTo = secretAnswerTo(draftKey);
  // An answer can outlive its question, including after a refusal or Undo.
  const privateAnswer = secretTo ?? secret;
  const returning = useContext(DraftReturn);
  useLayoutEffect(() => {
    const field = focusRef.current;
    if (returning && field) return returning.bind(field, draftKey, privateAnswer !== null);
  }, [returning, focusRef, draftKey, privateAnswer]);
  const { mask, hide: hideAnswer } = useAnswerMask(
    JSON.stringify([draftKey, secret, boxAsks, privateAnswer]),
    answering || listening,
  );
  const secretAsks = transcript?.questions.some(
    // On the engine only the run that asked takes it.
    ({ id, status, runId: by }) =>
      id === secretTo && status === "pending" && (!engine || by === runId),
  );
  // Nothing asks for a secret any more: the message set aside for one is back, but never into it.
  const comesBack = closed && secretTo === null && !(text !== "" && isSecretDraft(draftKey));
  useLayoutEffect(() => {
    if (comesBack && earlierWords(draftKey)) restoreWords(takeEarlier(draftKey), "failed send");
  }, [comesBack, draftKey, restoreWords]);
  const secretStays =
    !transcript || waitsForStop || mayGo(draftKey, view.mode, handTo === null ? view.answers : null)
      ? null
      : !secretAsks
        ? SECRET_WORDS.closed
        : view.offline || holding !== null
          ? null
          : mustChoose(transcript, engine === true)
            ? SECRET_WORDS.choose
            : SECRET_WORDS.open;
  // While a secret is asked for, whatever else keeps the box from answering now.
  const asks = secret !== null || (view.answers !== null && view.mode === "hold");
  const { queueQuestion } = view;
  // Until the chat is read on this connection, the engine's list says whether a question is open.
  const notRead = transcript?.status !== "ready" || transcript.behind === true;
  const listAsks = useClawtrateSelector(
    (state) => engine && notRead && asksIn(state, draftHome(draftKey)),
  );
  useLayoutEffect(() => {
    if (asks) asksNow.current = { question: queueQuestion, secret: secret !== null };
    else asksNow.current = listAsks ? LISTED_ASK : null;
  }, [asks, listAsks, queueQuestion, secret]);
  // What came back and waits for the box goes in once that is free. Also with no connection: the
  // host may have it on its way still, or have seen its end.
  const boxFree =
    !answering &&
    !asks &&
    !listAsks &&
    handTo === null &&
    edit === null &&
    !holdsContent({ text, files, tokens, quotes, linked: taskKeys });
  const cameToWait = useSyncExternalStore(onKeptSends, sendsBack, sendsBack);
  // Each message whose run finished; as words, so that a reply being written looks at nothing again.
  const finished = (transcript?.runs ?? [])
    .flatMap(({ state, anchorItemId }) =>
      state === "completed" && anchorItemId !== null ? [anchorItemId] : [],
    )
    .join("\n");
  useEffect(() => {
    if (engine) endFinished(draftKey, finished.split("\n"));
  }, [engine, draftKey, finished]);
  useEffect(() => {
    if (!engine || !keepsFilesAway(gateway)) return;
    const keys = [draftKey, ...(isMain ? [`${gateway}|${mainTaskKey(bot.id)}`] : [])];
    const ask = (send: KeptSend) => bridge.invoke(askOf(taskKey, send));
    return recoverSends(keys, connected, ask, comeBack, storeDraft);
  }, [
    engine,
    connected,
    gateway,
    draftKey,
    isMain,
    bot.id,
    taskKey,
    bridge,
    comeBack,
    storeDraft,
    boxFree,
    edit,
    cameToWait,
    handOffs,
  ]);

  // Checked as drawn, against the gateway's current policy: a reconnect that changed it
  // changes what is refused. The request is the one the engine would build: the words as sent,
  // a command chip's text in front, and each file as the request names it.
  const refusalOf = (file: Attached) =>
    (file.missing && (mayBeRemoved(file) ? MAYBE_REMOVED_CHIP : MISSING_CHIP)[file.missing]) ??
    (file.unreadable && UNREAD_CHIP) ??
    file.error ??
    refusalFor({ size: file.bytes, type: file.mimeType, name: file.name }, ceilings);
  // The reading view's file goes with the message as a chosen file does, and is checked as one.
  const readingFile = reading?.file ?? null;
  const readingRefused = readingFile
    ? refusalFor(
        { size: readingFile.bytes, type: readingFile.type, name: readingFile.name },
        ceilings,
      )
    : null;
  const wholeRefusal = (all: readonly Attached[]) =>
    messageRefusal(
      {
        sessionKey: taskKey,
        text: composedText(tokens, quotes, withThreadLinks(text, linked)),
        idempotencyKey: "x".repeat(36),
        queueMode: view.mode === "steer" ? "steer" : "followup",
        files: [
          ...all.map((file) => ({
            fileName: file.name,
            mimeType: file.mimeType,
            bytes: file.bytes,
          })),
          ...(readingFile
            ? [{ fileName: readingFile.name, mimeType: readingFile.type, bytes: readingFile.bytes }]
            : []),
        ],
      },
      ceilings,
      bot.worksOn !== undefined,
    );
  const wholeRefused = wholeRefusal(files);
  // A file that couldn't be removed never goes. One that could go holds Send until the person has
  // chosen; one that can't as things are stays behind, and the rest goes without it.
  const stillThere = files.filter(isStillOn);
  const canGo = (file: Attached) =>
    handTo === null && wholeRefused === null && refusalOf(file) === null;
  const staysHolding = stillThere.filter(canGo);
  const leftBehind = stillThere.filter((file) => !canGo(file));
  const going = leftBehind.length > 0 ? files.filter((file) => !leftBehind.includes(file)) : files;
  const whole = leftBehind.length > 0 ? wholeRefusal(going) : wholeRefused;
  const namesOf = (all: readonly Attached[]) => all.map(({ name }) => name);
  const refusedSays =
    staysHolding.length > 0
      ? refusedNote(namesOf(staysHolding))
      : leftBehind.length > 0
        ? leftOutNote(namesOf(leftBehind))
        : null;
  const tooMuch = whole !== null;
  // The "/" menu's rows, when they have been read: they tell a typed command's kind.
  const slashRows = menuRows?.trigger === "/" ? menuRows.rows : null;
  const quotesRefused =
    quotesRefusal(tokens, quotes, withThreadLinks(text, linked), slashRows) ??
    (tasksRefusal(tokens, linked.length, text, slashRows) && CHAT_COMMAND_REFUSED);
  const linkRefused = taskKeys.map((key) => refusedLinks[key]?.reason).find(Boolean) ?? null;
  // A message to another bot takes words and links only: nothing else waits behind Send unsaid.
  const handCarries =
    handTo !== null && (going.length > 0 || quotes.length > 0 || readingFile !== null);
  const refused =
    chooseFile !== null ||
    secretStays !== null ||
    handCarries ||
    linkRefused !== null ||
    linksOver !== null ||
    going.some((file) => refusalOf(file) !== null) ||
    readingRefused !== null ||
    tooMuch ||
    quotesRefused !== null;
  /** Takes these off the message; false when one has to stay (`takesOff`), which the box then says. */
  const removeFiles = (gone: readonly Attached[]): boolean => {
    if (gone.some(isOpen)) setReadingOff(true);
    const off = gone.filter((file) => takesOff(draftKey, file));
    // What the host holds for them is free again at once, except of a waiting message, whose Cancel
    // has it back.
    const waited = (id: string) => edit?.original.files.some(({ info }) => info?.id === id);
    const attachmentIds = off.flatMap(({ info, missing }) =>
      info && !missing && !waited(info.id) ? [info.id] : [],
    );
    if (attachmentIds.length > 0) {
      const released = bridge.send({ type: "releaseAttachments", attachmentIds });
      if (files.some((file) => file.error === TOO_MUCH_WAITING))
        void released.then(() =>
          setFiles((current) =>
            current.map((file) =>
              file.error === TOO_MUCH_WAITING ? { ...file, error: null } : file,
            ),
          ),
        );
    }
    setFiles((current) => current.filter(({ key }) => !off.some((each) => each.key === key)));
    if (off.length === gone.length) {
      focusRef.current?.focus();
      return true;
    }
    const on = gone.filter((file) => !off.includes(file));
    const could = on.filter(canGo);
    onAnnounce(could.length > 0 ? refusedNote(namesOf(could)) : leftOutNote(namesOf(on)));
    return false;
  };
  // A file the limits admit is on its way to the host until the host holds it.
  const pending = (file: Attached) => !file.info && refusalOf(file) === null;
  // From when it is added until a restart would find it here. One that a limit refuses isn't saved,
  // and neither is one beside a secret.
  const saving = (file: Attached) =>
    keepsFilesAway(gateway) && savingFile(file, bridge) && refusalOf(file) === null;
  // A picture is a tile: its thumbnail, with its name and size read, not printed. One refused says
  // why, so it stays a chip, as does one that can't be drawn.
  const asTile = (file: Attached) =>
    (file.preview !== null || file.drawing !== null) &&
    refusalOf(file) === null &&
    unkeptNote(file.unkept) === null;
  const twins = toldApartFiles(files);
  const uploading = going.some(pending);
  // A chip waits while its skill is on its way onto the task, or off it again (Undo).
  const attaching = tokens.some((token) => token.attach || token.insert === detaching);
  useLayoutEffect(() => {
    boxBusy.current = answering || listening || uploading || attaching;
  }, [answering, listening, uploading, attaching]);
  const hasContent = holdsContent({ text, files: going, tokens, quotes, linked });
  const ready =
    !chooseBot &&
    !bot.missingFolder &&
    !bot.needsSubscription &&
    !refused &&
    !uploading &&
    !attaching &&
    !waitsForStop &&
    !filesUnsure &&
    staysHolding.length === 0 &&
    holding === null &&
    !engineAway;
  const canSend = hasContent && ready && !press;
  const unreadAt = files.findIndex((file) => file.unreadable && going.includes(file));
  const unread = files[unreadAt];
  const unreadPlace = twins[unreadAt]?.place;
  const unreadName = unread && `${unread.name}${unreadPlace ? ` (${unreadPlace})` : ""}`;
  const unsureSays = files.length === 1 ? UNSURE_ONE : UNSURE;
  const refusalReason =
    holding ??
    (engineAway ? away : null) ??
    (refused
      ? ((secretStays && `${secretStays.title} ${secretStays.text}`.trim()) ??
        chooseFile ??
        (handCarries ? HAND_TO_WORDS.carriesOnly : null) ??
        (linkRefused && (linksGoneNote ?? linkRefused)) ??
        linksOver ??
        quotesRefused ??
        readingRefused ??
        whole ??
        refusedFilesReason(going) ??
        missingFilesReason(
          going,
          going.some((file) => file.missing && mayBeRemoved(file)),
        ) ??
        (unread
          ? mayBeRemoved(unread)
            ? `Remove ${unreadName} to send without it.`
            : `Choose ${unreadName} again, or remove it to send without it.`
          : "Remove the files that are too large to send."))
      : null) ??
    (staysHolding.length > 0 ? refusedSays : null) ??
    (filesUnsure ? unsureSays.note : null);

  const teamName = team?.name ?? null;
  const openChat = team?.open ?? null;
  // In a team's chat a helper may work on with the lead's run done.
  const mayStop = view.stoppable !== null || (team?.atWork === true && !view.offline);
  const stoppable = view.stoppable?.id ?? null;
  const stopName = teamName === null ? `Stop ${bot.name}` : TEAM_CHAT_WORDS.stop(teamName);
  const stop = useCallback(() => {
    if (teamName !== null) {
      onAnnounce(TEAM_CHAT_WORDS.stoppingSaid(teamName));
      void bridge.send({ type: "stopBotTeam", key: taskKey }).catch((error: unknown) =>
        onNotice({
          title: TEAM_CHAT_WORDS.notStopped(teamName, error),
          reason: error instanceof Error ? error.message : String(error),
        }),
      );
      return;
    }
    if (stoppable === null) return;
    // One the engine refused or never answered is told on the run (`Run.stopError`), as a notice.
    void bridge.send({ type: "stopRun", key: taskKey, runId: stoppable }).catch(() => {});
    onAnnounce("Stopping");
  }, [bridge, taskKey, onAnnounce, onNotice, teamName, stoppable]);

  /** The draft goes: a notice that it is still in the composer, or was refused, no longer holds. */
  const takeDraft = useCallback(() => {
    submitting.current = true;
    endLookups(draftNow.current);
    // Sending words alone takes the refusal too, even though the file count stays at zero.
    setAttachments((current) =>
      current.batchRefusal ? { ...current, batchRefusal: null } : current,
    );
    for (const notice of notices)
      if (notice.title === STILL_IN_COMPOSER || (notice.week && "how" in notice.week))
        onDismissNotice(notice.id);
    if (passingLine) dictation?.clearLine();
  }, [notices, onDismissNotice, passingLine, dictation]);

  // A page's edits, applied (#3866): one message of this task, sent as Send sends one, with its
  // notices, as a reply to the message of the version on screen. Whatever is in the field stays
  // there for the person's next message.
  useImperativeHandle(
    pageRequest,
    () =>
      async ({ text: words, replyTo, sendId, past, again }) => {
        const unsent = { title: "Couldn't send these edits.", edits: replyTo ?? "" };
        // What was said of this page's edits before no longer holds; another page's still does.
        for (const notice of notices) if (notice.edits === unsent.edits) onDismissNotice(notice.id);
        if (
          !connected ||
          bot.missingFolder ||
          bot.needsSubscription ||
          holding !== null ||
          submitting.current
        ) {
          onNotice({
            ...unsent,
            reason:
              "This conversation can't send a message right now. Apply them again in a moment.",
          });
          return null;
        }
        submitting.current = true;
        try {
          for (const listener of [...sentListeners]) listener(taskKey);
          const { messageId } = await bridge.invoke({
            type: "sendMessage",
            key: taskKey,
            text: words,
            mode: "auto",
            attachmentIds: [],
            sendId,
            ...(replyTo === undefined ? {} : { replyToId: replyTo }),
            ...(past && { pastWeekLimit: true as const }),
          });
          return { messageId };
        } catch (error) {
          // Sent, and no answer came: its row says so, and it may still turn out to have arrived.
          if (unansweredSend(error)) return { messageId: null };
          const week = refusedWeekLimit(error);
          onNotice({
            ...unsent,
            reason: error instanceof Error ? error.message : String(error),
            ...(week && { week: { refused: week, again } }),
          });
          return null;
        } finally {
          handedOff();
        }
      },
    [
      connected,
      bot.missingFolder,
      bot.needsSubscription,
      holding,
      notices,
      onDismissNotice,
      onNotice,
      bridge,
      taskKey,
      handedOff,
    ],
  );

  const apps = useClawtrateSelector((state) => state.apps);
  const tagged =
    restoredApp === null
      ? besideApp
      : restoredApp === appId
        ? appId
        : apps?.find((each) => each.id === restoredApp)?.id;
  const app = handTo ? undefined : tagged;
  // A command waiting for a lookup belongs to these words in this box. Leaving the chat
  // or replacing the words retires it, even if the same command is typed again.
  const commandVersion = useRef(0);
  useLayoutEffect(
    () => () => {
      commandVersion.current++;
    },
    [draftKey, text],
  );
  /** Whether anything is on its way into the box or out of it: no other draft goes in meanwhile. */
  const busy = () =>
    boxBusy.current ||
    submitting.current ||
    tookOut.current !== null ||
    isLooking(draftKey) ||
    !!answerPress(draftKey);
  /** Nothing of what was changed is sent: the message is as it was. */
  const cancel = () => {
    if (submitting.current || isLooking(draftKey)) return;
    if (listening) dictation?.discard();
    const waits = connected && (!!live || shelfMessages(transcript).some(waitsItsTurn));
    if (!cancelEdit(bridge, draftHome(draftKey), taskKey, waits))
      onNotice({ title: "Couldn't bring your draft back.", reason: NO_ROOM_TO_SETTLE });
    draftBackAt.current = performance.now();
  };
  /**
   * The one send operation: Enter, Send and the menu all come here. The send
   * takes the draft and its files at once, so the field is free for the next
   * words while it goes out and nothing later clears them. If the host
   * refuses it, the words and files come back, ahead of anything typed since. `pastWeek`: Send
   * once anyway, past its bot's weekly limit. `asAnswer`: words that would go as a message answer the
   * question after all.
   */
  const newTasks = takesChats(bot) && !app;
  const sendAs = useCallback(
    async (how: SendMode | "new-task", quoteOnly = false, pastWeek = false, asAnswer = false) => {
      // What is drawn, and pressed, is the draft before the one in the box now.
      if (chooseBot || swapped.current) return;
      const question = (asAnswer ? behind : view)?.answers ?? null;
      const home = draftHome(draftNow.current);
      if (answerPress(home)) return;
      if (!mayGo(home, quoteOnly ? "send" : how, handTo === null ? question : null)) {
        // Said above the box already, unless another key or the menu asked for this.
        if (!secretStays && !waitsForStop && !view.offline && holding === null)
          onNotice({ title: SECRET_WORDS.open.title, reason: SECRET_WORDS.open.text });
        return;
      }
      // As pressed: a secret may be asked for, and typed, before this is out.
      const secretly = isSecretDraft(home);
      // While the message goes to another bot, no new task of this one is offered, by its keys too.
      if (how === "new-task" && (handTo !== null || !newTasks)) return;
      // This box's own, once it hands its message off, says so (`goes`).
      if (isLooking(draftKey) && !submitting.current) return;
      const version = commandVersion.current;
      // A write can already have reached the draft before React draws it.
      const sameCommand = () =>
        version === commandVersion.current &&
        draftHome(draftKey) === home &&
        readDraft(home) === text &&
        isSecretDraft(home) === secretly;
      const look = async <T,>(read: Promise<T>): Promise<T> => {
        looking.add(draftKey);
        try {
          return await read;
        } finally {
          looking.delete(draftKey);
        }
      };
      const goes = () => {
        if (submitting.current)
          onNotice({
            title: STILL_IN_COMPOSER,
            reason:
              "The composer is still handing off the previous message. Send this draft again when it finishes.",
          });
        return submitting.current || tookOut.current !== null;
      };
      // `/theme` at the very start of the box, with nothing else to send, where the engine can
      // ask a question: never a message. Anywhere else it is sent as any message is. A secret answer
      // may begin like it.
      const theme =
        !secretly &&
        edit === null &&
        going.length === 0 &&
        tokens.length === 0 &&
        quotes.length === 0 &&
        linked.length === 0 &&
        reading === null &&
        handTo === null
          ? themeCommandOf(text)
          : undefined;
      const themeSubscriptions = theme ? await look(themeCommand.check()) : null;
      if (theme && !sameCommand()) return;
      if (theme && themeSubscriptions !== null) {
        // One question at a time: the box holds its words until it ends.
        if (themeCommand.asking) return;
        const end = await themeCommand.run(theme.words, themeSubscriptions, {
          scope: chatScope(gateway, taskKey),
          after: transcript?.items.at(-1)?.id ?? null,
          text,
        });
        if (!here.current || draftNow.current !== draftKey) return;
        if ("failure" in end && !end.inChat) onNotice({ title: end.failure, reason: null });
        if (!sameCommand()) return;
        if ("answered" in end || "opened" in end) setText("", { answers: null });
        focusRef.current?.focus();
        return;
      }
      if (!ready || (!hasContent && !quoteOnly)) {
        // Waiting for the chat's own read or the engine: nothing is sent, and the draft stays.
        if (holding !== null || engineAway) return;
        // A refused file already says why beside it; a file on its way says nothing else.
        if (hasContent && uploading && !refused)
          onNotice({
            title: STILL_IN_COMPOSER,
            reason: "Its files are still being added. Send it again when they finish.",
          });
        else if (attaching && !refused)
          onNotice({
            title: STILL_IN_COMPOSER,
            reason: "Its skill is still being attached to this task. Send it again when it is.",
          });
        return;
      }
      if (goes()) return;
      // Another window may have taken one of these files off since: the box asks, and nothing goes.
      if (mayHaveLeft(draftKey)) return;
      // Words alone, while a question that takes typed text is open, answer it as its own
      // "Type your own answer" does: no message waits behind the question to run after it. A quote
      // sent from its own box is a message, whatever `view` said before it was added.
      if (how === "hold" && !quoteOnly && question !== null && handTo === null && edit === null) {
        takeDraft();
        const words = text;
        hideAnswer();
        const sending = engine && !secretly ? shownStamp(bridge.getState().connection) : null;
        const stillOurs = sending && beginAnswer(home, question.id, sending);
        if (sending) {
          endWhy(home);
          handedOff();
        } else {
          setAnswering(true);
          setText("", { answers: null });
        }
        const failed = await pressQuestion(
          bridge,
          bridge.invoke,
          sending ?? shownStamp(bridge.getState().connection),
          {
            type: "answerQuestion",
            key: taskKey,
            questionId: question.id,
            ...(engine && !view.asMessage && { liveOnly: true as const }),
            answers: answersOf(question.questions, {
              [question.questions[0]!.id]: typedDraft(words),
            }),
          },
        );
        if (stillOurs) {
          if (!stillOurs()) return;
          if (failed === null) clearAnswer(home, words, question.id);
          else {
            endWhy(home);
            setDraftAnswers(home, question.id);
          }
        } else {
          handedOff();
          setAnswering(false);
        }
        if (failed === null) onAnnounce("Answer sent");
        else if (!sending) {
          // Back in the box a secret is still one, also with its question gone by now.
          const answers = question.questions.some((each) => each.secret) ? question.id : null;
          const now = draftHome(draftNow.current);
          const alone = readDraft(now).trim() === "" || draftAnswers(now) === question.id;
          // Any other is its answer still, unless words for something else are in the box by now.
          const meant = alone ? question.id : null;
          restoreMeant({ text: words, handTo: null }, "failed send", answers, meant);
        }
        if (failed !== null)
          onNotice({ title: "Couldn't send this answer.", reason: failed, back: true });
        return;
      }
      if (how === "new-task" && (going.length > 0 || reading !== null)) {
        // Task creation takes no files yet; nothing is sent, and nothing is lost.
        onNotice({
          title: "Couldn't start a new task.",
          reason: "A new task can't take files yet. Send them in this task, or remove them first.",
        });
        return;
      }
      if (how === "new-task" && quotes.length > 0) {
        // A passage belongs to this task: it is never sent to another.
        onNotice({
          title: "Couldn't start a new task.",
          reason: "Its quotes belong to this task. Send them here, or remove them first.",
        });
        return;
      }
      // A passage from Ask about this stays in the draft on Stop. A quoted reply, a question
      // over an open file or a message to a team still sends its quotes with the words.
      if (
        how !== "new-task" &&
        edit === null &&
        (runId !== null || mayStop) &&
        going.length === 0 &&
        tokens.length === 0 &&
        (quotes.length === 0 ||
          (teamName === null && reading === null && !quotes.some(({ reply }) => reply))) &&
        taskKeys.length === 0 &&
        handTo === null &&
        isStopNow(text)
      ) {
        if (!mayStop) {
          // No one current turn is established here: the words stay, and nothing is sent.
          onNotice({
            title: "Couldn't ask for Stop.",
            reason: "The current turn isn't available to stop here.",
          });
          return;
        }
        setText("", { answers: null });
        stop();
        return;
      }
      // A command typed by hand whose kind isn't known yet: the "/" menu's rows are read first, so
      // quotes and tasks never go behind one of the gateway's own commands, which would drop them,
      // and a page's line goes with a skill and not with one of those.
      const paging = how !== "new-task" && page !== null;
      let rows = slashRows;
      if (
        (quotes.length > 0 || linked.length > 0 || paging) &&
        leadingCommand(tokens, text, slashRows)?.kind === "unknown"
      ) {
        const read = { type: "readComposerMenu", key: taskKey, trigger: "/" } as const;
        endLookups(draftKey);
        rows = await look(bridge.invoke(read).then(menuRowsOf, () => null));
        // A page's edits may have gone meanwhile.
        if (!sameCommand() || goes()) return;
        const refusal =
          quotesRefusal(tokens, quotes, text, rows) ??
          (tasksRefusal(tokens, linked.length, text, rows) && CHAT_COMMAND_REFUSED);
        if (refusal) {
          onNotice({ title: "Couldn't send this message.", reason: refusal });
          return;
        }
      }
      /** A draft is set aside for this one: what comes back of it waits behind that. */
      const alone = edit !== null && draftBelow(home);
      // One send of this task's quotes at a time, even across leaving the task and coming back. On
      // the engine the next goes behind it (`sending`), and comes back with it.
      const pressed = Date.now();
      const send = takeQuotes(place, engine, pressed);
      if (send === null) {
        onNotice({
          title: STILL_IN_COMPOSER,
          reason:
            "The composer is still handing off the previous message. Send this draft again when it finishes.",
        });
        return;
      }
      takeDraft();
      const words = text;
      const chips = tokens;
      const goingTo = handTo;
      // On the disk before the box is empty, and until its engine has it. Never a secret.
      const sendId = goingTo ? randomId() : newSendId();
      const withIt = how === "new-task" ? null : (reading?.file ?? null);
      // Meant as a message, it doesn't come back as an answer.
      const queuedOn = how === "hold" ? null : view.queueQuestion;
      // The chats linked as Send was pressed, less any taken off since. One added since stays.
      const keysLeft = readDraftTasks(draftKey);
      const keysNow = taskKeys.filter((key) => keysLeft.includes(key));
      const isPrivate = going.some((file) => file.besideSecret);
      const marks = engine && keepsFilesAway(gateway) && isPrivate;
      // Before the message, so that the disk has both at once.
      if (marks) {
        const held = going.filter((file) => file.info);
        const places = held.flatMap((file, place) => (file.besideSecret ? [place] : []));
        markPrivate(draftKey, sendId, places);
      }
      /** None of it went, so there is nothing of it to edit in the chat. */
      const neverWent = () => marks && endPrivate(draftHome(draftKey), sendId);
      const keptSend =
        engine && keepsFilesAway(gateway) && !secretly
          ? keepSend(draftKey, {
              ...{ id: sendId, at: pressed, text: words, handTo: goingTo },
              ...(app && { app }),
              ...(how === "new-task" && { newTask: true }),
              ...(queuedOn !== null && { queueFor: queuedOn }),
              ...(alone && { alone: true as const }),
              ...(edit && { corrects: edit.original.id }),
              chips: chips.map(({ kind, name, insert }) => ({ kind, name, insert })),
              tasks: keysNow,
              files: [
                ...going.map(asKept),
                ...(withIt
                  ? [
                      {
                        name: withIt.name,
                        mimeType: withIt.type,
                        bytes: withIt.bytes,
                        info: null,
                        reading: { key: withIt.key, page },
                      },
                    ]
                  : []),
              ],
              quotes: send.quotes,
            })
          : null;
      /**
       * Nothing went, and the box holds it still. Its words come back where they were written over
       * meanwhile: in front of the new ones, or beside the box where they can't go in with them.
       */
      const stays = (reason: string) => {
        if (secretly) keepHere(draftHome(draftNow.current));
        neverWent();
        tookOut.current = null;
        const there = stillHolds(draftHome(draftNow.current), words);
        const back = !there && !keptSend?.dropped();
        if (back) {
          const said = { title: COULDNT_SEND, reason };
          if (!boxTaken(goingTo, queuedOn))
            restoreSent(pressed, words, (draft) => keptSend?.returning(draft, said));
          else if (keptSend?.waits(said, [])) return;
          else restoreMeant({ text: words, handTo: goingTo }, "failed send");
        }
        // On the disk in the draft before it goes from beside it.
        keptSend?.settled();
        if (back) storeDraft();
      };
      // The client's list as it stands now, after any wait, and each link built by the client. What
      // is cleared is exactly what is sent, and what the message links is exactly what its text
      // shows. On the engine every chip goes, or the message waits: a chip whose task the list no
      // longer holds says why on itself.
      let sent: LinkedThread[] | null | undefined = [];
      let refusal = LINKS_UNREAD;
      if (keysNow.length > 0) {
        const read = { type: "linkTasks", keys: keysNow } as const;
        const links = bridge.invoke(engine ? { ...read, refuseUnlisted: true } : read);
        sent = await look(links).catch((error: unknown) => {
          const key = refusedTaskId(error);
          if (key === null || !keysNow.includes(key)) return null;
          const refused = linkRefusalOf(error);
          refusal = refused.reason;
          setRefusedLinks((current) => ({ ...current, [key]: refused }));
          return undefined;
        });
      }
      if (!sent || (engine && sent.length < keysNow.length)) {
        handedOff();
        stays(refusal);
        send.settle(false);
        // A link the engine refused says why on its own chip.
        if (sent !== undefined) onNotice({ title: COULDNT_SEND, reason: refusal });
        return;
      }
      const sentKeys = sent.map(({ link }) => link.key);
      const linkedWords = withThreadLinks(words, sent);
      const composed = composedText(chips, send.quotes, linkedWords);
      const replies = repliesOf(send.quotes);
      // What is sent leaves the field now, before any wait: anything typed or added while the
      // reading view's file is handed over stays for the next message. A send that doesn't go
      // puts what it took back in front of it.
      const taken = going;
      // What is sent leaves the field: its words and its files. Anything typed or added after the
      // press stays, also in a composer drawn meanwhile where the draft went (a stand-in's, its
      // conversation arrived).
      const before = readDraft(draftHome(draftNow.current));
      const toSame = readDraftHandTo(draftHome(draftNow.current))?.botId === goingTo?.botId;
      const left = withoutSent(draftHome(draftNow.current), words);
      // What was said of these words as they came back goes with them.
      endWhy(draftHome(draftNow.current));
      const was = before === left ? null : before;
      tookOut.current = { text: was, files: taken, chips, tasks: sentKeys };
      if (app && app === besideApp) setSentApp(app);
      setText(left, { answers: null, sent: words, at: { from: 0, to: 0 } });
      if (edit === null) setQueueFor(null);
      // By its key: a file is another object once its preview came or gave way
      // (`limitPreviews`), or it was lost.
      const isTaken = ({ key }: Attached) => taken.some((each) => each.key === key);
      keptSend?.taking(taken.filter(isOnlyHere));
      changeFiles((current) => current.filter((file) => !isTaken(file)));
      setTokens((current) => current.filter((token) => !chips.includes(token)));
      // Another bot chosen since is for what is typed there now.
      if (toSame) setHandTo(null);
      setTaskKeys((current) => current.filter((key) => !sentKeys.includes(key)));
      setRefusedLinks({});
      setPicker(null);
      keptSend?.emptied();
      if (edit !== null) {
        joinEdit(draftHome(draftNow.current));
        draftBackAt.current = performance.now();
        // The box is drawn with the draft next, whatever that has in common with this one.
        tookOut.current = { text: null, files: [], chips: [], tasks: [] };
        // Those of the message as it was that the person took off, kept until now for Cancel.
        const off = edit.original.files.flatMap(({ info }) =>
          info && !taken.some((file) => file.info?.id === info.id) ? [info.id] : [],
        );
        if (off.length > 0) void bridge.send({ type: "releaseAttachments", attachmentIds: off });
      }
      /** Its files after a refusal, as they go back to the box. */
      const refusedWith = (error: unknown, reader?: Attached): Attached[] => {
        // What the engine keeps of them now is named by its ids, and what is gone says so.
        const became = refusedFiles(error);
        const returning = reader ? [...taken, reader] : taken;
        const back = returning.map((file): Attached => {
          const now = became?.kept.find((each) => each.id === file.info?.id);
          if (now) return { ...file, info: now.file, onEngine: true };
          const lost = became?.missing.find((each) => each.id === file.info?.id);
          return lost ? { ...file, missing: lost.why } : file;
        });
        // Release only what isn't going back to the box.
        const drawn = new Set(returning.map((file) => file.info?.id));
        const extra = became?.kept.filter((each) => !drawn.has(each.id)) ?? [];
        if (extra.length > 0)
          void bridge.send({
            type: "releaseAttachments",
            attachmentIds: extra.map((each) => each.file.id),
          });
        else if (asked && !reader) letGoFiles([attachedAs(asked)], bridge);
        return back;
      };
      // A send that doesn't go puts back what it took where the draft is now: the field as it was
      // when nothing was typed since it left, else its words above what is there; and its files.
      // False when the box has none of it: it waits, with why, until an answer or a message for
      // another bot is out of there, or its chat was deleted meanwhile.
      const putBack = (said: Pick<Notice, "title" | "reason">, back: Attached[]): boolean => {
        tookOut.current = null;
        if (keptSend?.dropped()) {
          letGoFiles(back, bridge);
          return false;
        }
        const home = draftHome(draftNow.current);
        if (secretly) keepHere(home);
        // Only where its words were taken from in front of those: else they'd be lost with it.
        const partLeft = left !== "" && was !== null && toSame;
        const asBefore =
          edit === null &&
          partLeft &&
          readDraft(home) === left &&
          readDraftHandTo(home) === null &&
          keepsOwn(home);
        const full = asBefore
          ? editing(home) !== null || boxAnswers(queuedOn)
          : boxTaken(goingTo, queuedOn, alone);
        const { title, reason } = said;
        // It waits with its files, those the engine keeps and those held here.
        if (full && keptSend?.waits({ title, reason }, back.map(asKept))) return false;
        if (!goingTo) {
          if (asBefore) writeDraftApp(home, app ?? restoredApp);
          else if (!full) returnDraftApp(home, app ?? restoredApp ?? undefined);
        }
        if (asBefore) {
          asPressed(home, pressed, before);
          const at = { from: 0, to: before.length - left.length };
          setHandTo(goingTo);
          keptSend?.returning(before, { title, reason });
          setText(before, { answers: null, message: true, at });
        } else if (!full) {
          setHandTo(goingTo);
          if (words !== "")
            restoreSent(pressed, words, (draft) => keptSend?.returning(draft, { title, reason }));
        } else if (words !== "") restoreMeant({ text: words, handTo: goingTo }, "failed send");
        if (queuedOn !== null) queueAgain(queuedOn);
        changeFiles((current) => {
          const others = current.filter((file) => !isTaken(file));
          return inOrder(home, pressed, back, others, ({ key }) => key);
        });
        if (reminder.missingFiles.length) setReminder(reminder);
        setTokens((current) => inOrder(home, pressed, chips, current, ({ insert }) => insert));
        setTaskKeys((current) => {
          const others = current.filter((key) => !sentKeys.includes(key));
          return inOrder(home, pressed, sentKeys, others, (key) => key);
        });
        // On the disk in the draft before it goes from beside it.
        keptSend?.settled();
        storeDraft();
        return true;
      };
      // Over the reading view: the file goes with it, as a chosen file does, and its page first.
      const asking = how === "new-task" ? null : reading;
      const asked = asking ? await asking.attach().catch(() => null) : null;
      if (asking && !asked) {
        const said = {
          title: "Couldn't send this message.",
          reason: "The file couldn't be attached. Your message is still here. Send it again.",
        };
        neverWent();
        const inBox = putBack(said, taken);
        handedOff();
        send.settle(!inBox);
        if (inBox) onNotice(said);
        return;
      }
      const body = paging
        ? pagedText(composed, pageChip(page), leadingCommand(chips, linkedWords, rows))
        : composed;
      const attachmentIds = [
        ...taken.flatMap((file) => (file.info ? [file.info.id] : [])),
        ...(asked ? [asked.id] : []),
      ];
      // On an engine, those it keeps with this draft, so also a window opened since can send them.
      const kept = taken.flatMap((file) => (file.onEngine && file.info ? [file.info] : []));
      const engineFiles = engine && attachmentIds.length > 0 ? { engineFiles: kept } : {};
      // The chips' tasks, only when there are any: a send without chips is the command it was.
      const linkKeys = sentKeys;
      const links = {
        ...(linkKeys.length > 0 && { linkKeys }),
        ...(pastWeek && { pastWeekLimit: true as const }),
        ...(keptSend?.kept() && { kept: true as const }),
      };
      // On the engine the box is free once the message is out: it has a row of its own there until
      // it went, however long its connection is gone, and the next one goes behind it.
      let holds = true;
      const out = <T,>(sent: Promise<T>): Promise<T> => {
        if (engine) {
          holds = false;
          handedOff();
        }
        return sent;
      };
      try {
        if (goingTo !== null) {
          await out(
            bridge.invoke({
              type: "sendMessage",
              key: taskKey,
              text: body,
              mode: "auto",
              attachmentIds,
              ...(engine && { sendId }),
              handTo: goingTo.botId,
              ...links,
            }),
          );
          onAnnounce(HAND_TO_WORDS.sent(goingTo.name));
          return;
        }
        if (how === "new-task") {
          // The new task runs on its own; this viewer stays on this one, unless the person opens it.
          await out(
            bridge.invoke({
              type: "createTask",
              botId: bot.id,
              text: body,
              label: null,
              aside: true,
              ...links,
            }),
          );
          onAnnounce("Started as a new task");
          return;
        }
        for (const listener of [...sentListeners]) listener(taskKey);
        lastFiles.current =
          engine && taken.length
            ? {
                draft: draftKey,
                sendId,
                ordinary: taken
                  .filter((file) => file.info)
                  .map((file) => !file.besideSecret && !file.onEngine),
              }
            : null;
        const answer = await out(
          bridge.invoke({
            type: "sendMessage",
            key: taskKey,
            text: body,
            mode: how === "queue" ? "queue" : "auto",
            attachmentIds,
            ...(engine && { sendId }),
            ...(app && { app }),
            ...engineFiles,
            ...(replies.length && { quotes: replies }),
            ...links,
          }),
        );
        // It went, whatever its answer says: without the engine's id, Edit goes by `sendId` alone.
        if (lastFiles.current?.sendId === sendId && answer?.messageId)
          lastFiles.current.messageId = answer.messageId;
        if (marks) privateSent(draftHome(draftKey), sendId, answer?.messageId);
        // The reading view gives way to this conversation, at its latest message, where the reply
        // comes, with the composer's focus there: the view it was asked from, only while that
        // file is still the one open. A step to another file meanwhile keeps that one.
        const open = currentReadingAsk();
        if (
          open?.taskKey === taskKey &&
          open.gatewayId === gatewayId &&
          open.file.key === (asking?.file.key ?? returned?.reading?.key)
        ) {
          readingSent(taskKey);
          open.onSent();
        }
        if (view.mode === "hold") onAnnounce(engine ? "Message accepted" : "Held until you answer");
        else if (how === "queue" || view.stopping)
          onAnnounce(teamWait ?? waitsFor ?? queuedWords(runsHeld));
      } catch (error) {
        // The engine took it, and its message is in the conversation or on its way there: it isn't
        // given back to be sent twice. A new task's says so here, since none of it shows in this one.
        if (unansweredSend(error)) {
          if (how === "new-task") onNotice(unconfirmedNewTask(error, bot.name));
          return;
        }
        // The browser lost its host, which may have it: it is asked for once that is back.
        const cut = error instanceof HostReplyLost;
        if (cut && keptSend?.leaves()) return;
        // Take back after a lost reply can end the call before the engine settles the
        // original send id. Keep its files with it, outside the next draft.
        if (unsureSend(error) && goingTo === null && how !== "new-task" && keptSend) {
          const pending =
            asking && asked
              ? [...taken, { ...attachedAs(asked), reading: { key: asking.file.key, page } }]
              : taken;
          if (keptSend.leaves(true, pending.map(asKept))) return;
        }
        if (!cut && !unsureSend(error)) neverWent();
        const week = refusedWeekLimit(error);
        const reader =
          week && asking && asked
            ? { ...attachedAs(asked), reading: { key: asking.file.key, page } }
            : undefined;
        const back = refusedWith(error, reader);
        const original = reader ?? returned;
        const file = original && { key: original.key, name: original.name };
        // Beside the limit's buttons stands its own sentence: a missing file says so on its chip.
        const reason =
          (week ? null : missingFilesReason(back)) ??
          (error instanceof Error ? error.message : String(error));
        const said = cut
          ? CAME_BACK.unsure
          : { title: refusedTitle(error, how === "new-task"), reason: reason || null };
        const inBox = putBack(said, back);
        send.settle(!inBox);
        if (!inBox) return;
        // A file read may have found the folder gone while this send was on its way.
        const now = bridge.getState().bots.find((each) => each.id === bot.id);
        if (folderExplains(folderWords(now), reason)) return;
        // A link the engine refused says why on its own chip, as a refused file does.
        const linkKey = refusedTaskId(error);
        if (linkKey !== null && linkKeys.includes(linkKey))
          setRefusedLinks((current) => ({ ...current, [linkKey]: linkRefusalOf(error) }));
        else
          onNotice({
            ...said,
            ...(week
              ? { week: { refused: week, how, ...(file && { file }) } }
              : { back: true as const }),
            ...(isPrivate && { private: true as const }),
          });
      } finally {
        if (holds) handedOff();
        keptSend?.settled();
        send.settle(true);
      }
    },
    [
      edit,
      themeCommand,
      restoredApp,
      gateway,
      transcript,
      focusRef,
      reading,
      returned,
      page,
      gatewayId,
      ready,
      chooseBot,
      holding,
      engineAway,
      hasContent,
      uploading,
      attaching,
      refused,
      text,
      going,
      changeFiles,
      reminder,
      tokens,
      handTo,
      hideAnswer,
      secretStays,
      waitsForStop,
      linked,
      engine,
      taskKeys,
      setTaskKeys,
      quotes,
      place,
      slashRows,
      bridge,
      bot.id,
      bot.name,
      newTasks,
      app,
      besideApp,
      taskKey,
      draftKey,
      setText,
      clearAnswer,
      setTokens,
      setHandTo,
      restoreMeant,
      boxAnswers,
      boxTaken,
      queueAgain,
      restoreSent,
      storeDraft,
      setPicker,
      onAnnounce,
      onNotice,
      takeDraft,
      handedOff,
      view,
      behind,
      mayStop,
      teamWait,
      teamName,
      stop,
      runId,
      runsHeld,
      waitsFor,
    ],
  );

  // Window-wide keys: ⌘. stops, ⌘↵ sends from anywhere except inside a card
  // that answers it, ⌘I focuses the field, ⌘L adds the selected text.
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (listening && dictation && event.key === "Escape") {
        if (
          event.isComposing ||
          event.keyCode === 229 ||
          event.repeat ||
          !reachable(doneRef.current)
        )
          return;
        event.preventDefault();
        const { phase, ...at } = dictation.view();
        if (phase !== "finishing" || ("service" in at && at.service)) dictation.discard();
        return;
      }
      if (!command(event)) return;
      // A press an input method took, or one made while it composes, is its own, as in the field: it
      // sends and adds nothing. ⌘. that the input method let through still stops the run.
      if (event.keyCode === 229 || (event.isComposing && event.key !== ".")) return;
      // While the bar is up, ⌘. still stops the run and leaves the dictation as it is, and ⌘↵ is
      // Done: the words land, and a second press sends.
      if (listening) {
        if (!reachable(doneRef.current)) return;
        if (event.key === "." && !event.shiftKey) {
          if (mayStop) {
            event.preventDefault();
            if (!event.repeat) stop();
          }
        } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
          event.preventDefault();
          dictation?.done();
        }
        return;
      }
      if (!reachable(focusRef.current)) return;
      const target = event.target as Element | null;
      if (event.key === "." && !event.shiftKey) {
        if (mayStop) {
          event.preventDefault();
          if (!event.repeat) stop();
        }
      } else if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
        if (target === focusRef.current) return;
        event.preventDefault();
        if (event.repeat) return;
        void sendAs(view.mode);
      } else if (event.key.toLowerCase() === "i" && !event.shiftKey) {
        event.preventDefault();
        focusRef.current?.focus();
      } else if (event.key.toLowerCase() === "l" && !event.shiftKey) {
        const selected = globalThis.getSelection?.()?.toString() ?? "";
        if (!selected.trim() || target === focusRef.current || press) return;
        event.preventDefault();
        setText(text ? `${text}\n${selected}` : selected);
        focusRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [view, mayStop, stop, sendAs, focusRef, setText, text, press, listening, dictation]);

  // The "/" and "@" menus (F-071, F-070): read when a menu opens, and again with the typed query
  // when an answer hit MAX_MENU_ROWS or was read for a narrower query. Only the latest read's
  // answer is shown.
  const readMenu = useCallback(
    function load(trigger: "/" | "@", query: string, keepRows: boolean) {
      const asked = ++menuRead.current;
      setMenuRows((current) => ({
        trigger,
        query,
        rows:
          keepRows && current?.trigger === trigger && current.error === null ? current.rows : null,
        complete: false,
        partial: keepRows && current?.trigger === trigger && current.partial,
        error: null,
        loading: true,
      }));
      // "@" lists the tasks the list holds too, after the gateway's bots and routines: those the
      // client would link, with room kept for this bot's (`atMenuRows`).
      const tasks =
        trigger === "@" && threadLinks
          ? threadLinks.tasks.filter((task) => task.key !== taskKey)
          : [];
      // Asked of the engine the list is of, in groups the bridge takes, so a long list loses none;
      // a group that fails, or answers for another engine, fails the read, which the menu says,
      // never "no tasks". Once this read is no longer the latest, no further group goes (F-070).
      const engineAsked = gatewayNow;
      const linkable =
        tasks.length === 0 || engineAsked === null
          ? Promise.resolve([])
          : linkableInBatches(
              (command) => bridge.invoke(command),
              tasks.map((task) => task.key),
              engineAsked,
              () => asked === menuRead.current,
            );
      void Promise.all([
        bridge.invoke({
          type: "readComposerMenu",
          key: taskKey,
          trigger,
          ...(query ? { query } : {}),
        }),
        linkable,
      ]).then(
        ([answer, links]) => {
          if (asked !== menuRead.current) return;
          const gatewayRows = menuRowsOf(answer);
          const keys = new Set(links.map(({ link }) => link.key));
          const rows = atMenuRows(
            gatewayRows,
            bot.id,
            tasks.filter((task) => keys.has(task.key)),
            gatewayNow,
            taskKey,
            (id) => threadLinks?.bot(id)?.name ?? null,
          );
          const settled: MenuState = {
            trigger,
            query,
            rows,
            complete: gatewayRows.length < MAX_MENU_ROWS,
            partial: gatewayRows !== answer,
            error: null,
            loading: false,
          };
          setMenuRows(settled);
          const live = pickerRef.current;
          if (
            live &&
            live.trigger === trigger &&
            live.query.length <= MAX_MENU_QUERY_CHARS &&
            !menuCovered(settled, trigger, live.query)
          ) {
            load(trigger, live.query, true);
          }
        },
        (error: unknown) => {
          if (asked !== menuRead.current) return;
          setMenuRows({
            trigger,
            query,
            rows: [],
            complete: false,
            partial: false,
            error: error instanceof Error ? error.message : String(error),
            failure: error,
            loading: false,
          });
          // What was typed while this read was out is asked for; the failed query isn't again.
          const live = pickerRef.current;
          if (
            live &&
            live.trigger === trigger &&
            live.query !== query &&
            live.query.length <= MAX_MENU_QUERY_CHARS
          )
            load(trigger, live.query, false);
        },
      );
    },
    [bridge, bot.id, taskKey, threadLinks, gatewayNow],
  );
  // An attach or Undo changed the task's "/" list, and a read from before may still list it as it
  // was. An open "/" menu reads again, which drops that read. A menu that opens later reads anyway,
  // and an open "@" menu, which lists no skills, already replaced it.
  // Another engine: no answer read from the last one is shown, settled or still on its way. An
  // open menu ("/" or "@") is read again here; anything else read before is let go, so the next
  // open of a menu reads this engine's.
  const menuEngine = useRef(gatewayNow);
  useEffect(() => {
    if (menuEngine.current === gatewayNow) return;
    menuEngine.current = gatewayNow;
    menuRead.current++;
    const live = pickerRef.current;
    if (live && live.query.length <= MAX_MENU_QUERY_CHARS)
      readMenu(live.trigger, live.query, false);
    else setMenuRows(null);
  }, [gatewayNow, readMenu]);

  const skillsChanged = () => {
    const live = pickerRef.current;
    if (live?.trigger === "/" && live.query.length <= MAX_MENU_QUERY_CHARS)
      readMenu("/", live.query, false);
  };
  const queryTooLong = picker !== null && picker.query.length > MAX_MENU_QUERY_CHARS;
  // The app's own `/theme` comes first among the "/" rows, ahead of any agent command so named.
  // With a skill chosen the message is the lead's to run: "@" then names a bot in its words.
  const picksBot = openChat !== null && tokens.length === 0;
  const listedRows =
    menuRows?.rows && menuRows.trigger === "/" && themeCommand.on
      ? withThemeRow(menuRows.rows)
      : menuRows?.rows && menuRows.trigger === "@" && picksBot && picker
        ? teamAtRows(menuRows.rows, openChat.botIds, team!.members, bots, picker.query)
        : menuRows?.rows;
  // The ordinary @ list leaves out this chat's own bot. Here it too is a choice.
  const choices =
    chooseBot && picker?.trigger === "@" && listedRows
      ? [
          ...mentionRows([bot], null),
          ...listedRows.filter(
            (row) =>
              row.kind === "bot" &&
              row.botId !== bot.id &&
              handToOffered &&
              !tokens.length &&
              bots.some((each) => each.id === row.botId && takesChats(each)),
          ),
        ]
      : listedRows;
  const matchedRows =
    picker && !queryTooLong && menuRows?.trigger === picker.trigger && choices
      ? choices.filter((row) => {
          // While Undo takes a skill off, nothing is attached: its late answer would undo that too.
          if (row.attach && detaching !== null) return false;
          return matches(row, picker.query);
        })
      : [];
  // "@" typed: the closest matches first, before the menu is cut; it says when more matched.
  const atShown = picker?.trigger === "@" ? shownAt(matchedRows, picker.query) : null;
  const shownRows = atShown?.rows ?? matchedRows.slice(0, MAX_SHOWN);
  const menuPartial =
    atShown !== null &&
    !atShown.more &&
    picker!.query !== "" &&
    menuRows?.trigger === "@" &&
    menuRows.partial &&
    (shownRows.length > 0 || !menuRows.loading);
  const menuLoading =
    picker !== null &&
    (menuRows === null ||
      menuRows.trigger !== picker.trigger ||
      menuRows.rows === null ||
      menuRows.loading);
  const menuRereading =
    picker !== null &&
    menuRows !== null &&
    menuRows.trigger === picker.trigger &&
    menuRows.rows !== null &&
    menuRows.loading;
  const pickerOpen =
    privateAnswer === null &&
    picker !== null &&
    !queryTooLong &&
    (menuLoading ||
      (menuRows !== null && menuRows.error !== null) ||
      menuPartial ||
      shownRows.length > 0);
  const watchCaret = (value: string, caret: number) => {
    // A menu query goes to the engine. Undo may just have put a secret back, before the next render.
    if (privateAnswer !== null || isSecretDraft(draftHome(draftNow.current)))
      return setPicker(null);
    // An "@" query goes on past a space only while it continues the open "@" menu and the list may
    // still hold a match: before it is read, while it may hold more than was read, or while a row
    // read matches; past the files searched, while the words before matched one. A read that
    // completed with nothing matching closes the menu, the words kept. A
    // read of these words that failed keeps saying so, as no title can be told missing from it;
    // typing on closes it, the words kept.
    const continues = (phrase: string, start: number) =>
      picker?.trigger === "@" &&
      picker.start === start &&
      menuRows?.trigger === "@" &&
      (menuRows.error !== null
        ? menuRows.query === phrase
        : menuRows.rows === null ||
          !menuRows.complete ||
          (menuRows.partial &&
            menuRows.query !== "" &&
            menuRows.rows.some((row) => matches(row, menuRows.query))) ||
          menuRows.rows.some((row) => matches(row, phrase)));
    // "/" only at the start, and only while no skill or command is chosen (`menuAt`).
    const at = menuAt(value.slice(0, caret), tokens.length > 0 || handTo !== null, continues);
    if (!at) {
      setPicker(null);
      return;
    }
    const { trigger, query, start } = at;
    const opening = !picker || picker.trigger !== trigger;
    if (!picker || picker.trigger !== trigger || picker.start !== start) setActive(0);
    setPicker(at);
    // Read each time a menu opens, so a skill saved meanwhile is listed, when the trigger changes,
    // or when typing moves outside what the last read covers. Only the latest read's answer is
    // shown.
    if (query.length > MAX_MENU_QUERY_CHARS) return;
    if (opening || menuRows?.trigger !== trigger) {
      readMenu(trigger, query, false);
    } else if (
      !menuRows.loading &&
      (menuRows.error === null || menuRows.query !== query) &&
      !menuCovered(menuRows, trigger, query)
    ) {
      readMenu(trigger, query, true);
    }
  };
  /** Whether a bot isn't on the team whose chat this is; never in any other chat. */
  const outsideTeam = (botId: string | undefined) =>
    team !== null && botId !== undefined && !team.members.includes(botId);
  /** Where a message to the bot chosen with "@" goes, and that it isn't on the team. */
  const goesToLine = ({ botId, name }: HandTo) => {
    const line = openChat
      ? TEAM_BOX_WORDS.goesTo(name, whoMaySee(openChat.botIds, team!.members))
      : HAND_TO_WORDS.line(name, bot.name);
    if (team?.paused?.includes(botId)) return `${name} is paused. This message will wait. ${line}`;
    return outsideTeam(botId) ? `${TEAM_BOX_WORDS.outsideLine(name)} ${line}` : line;
  };
  const choose = (row: MenuRow) => {
    if (!picker) return;
    // `/theme` is words in the box, not a chip: the description is typed after it.
    if (row === THEME_ROW) {
      const caret = focusRef.current?.selectionStart ?? text.length;
      const rest = (text.slice(0, picker.start) + text.slice(caret)).trim();
      const chosen = `/theme ${rest}`;
      setText(chosen);
      caretAt.current = chosen.length;
      setPicker(null);
      focusRef.current?.focus();
      return;
    }
    // A skill attaches as it is chosen: while nothing is written (held, or offline), choosing it
    // changes nothing in the draft, its words and chips as they were.
    if (row.attach && !connected) {
      setPicker(null);
      return;
    }
    const caret = focusRef.current?.selectionStart ?? text.length;
    // In a team's open chat a bot named anywhere is the one that answers; its lead does unnamed.
    if ((picksBot || chooseBot) && row.kind === "bot") {
      const rest = text.slice(caret);
      setText(text.slice(0, picker.start) + (chooseBot ? rest : rest.trimStart()));
      caretAt.current = picker.start;
      const to = row.botId === bot.id ? null : { ...row, botId: row.botId! };
      setHandTo(to, true);
      setPicker(null);
      onAnnounce(to === null ? TEAM_BOX_WORDS.answers(bot.name) : goesToLine(to));
      focusRef.current?.focus();
      return;
    }
    // A bot chosen at the very start goes in front as the bot the message goes to, its "@" and
    // what was typed after it leaving the words.
    const named = bots.find((each) => each.id === row.botId);
    const offered = handToOffered && tokens.length === 0 && !handTo;
    const goesTo = handToOf(row, picker, text, offered && (!named || takesChats(named)));
    if (goesTo !== null) {
      setText(text.slice(caret).replace(/^\s+/, ""));
      caretAt.current = 0;
      setHandTo(goesTo);
      setPicker(null);
      onAnnounce(goesToLine(goesTo));
      focusRef.current?.focus();
      return;
    }
    // A mention stays where it was typed, as text; a skill or command becomes a chip (`chosenText`).
    const chosen = chosenText(text, picker, caret, row);
    setText(chosen.text);
    // The caret goes after a mention, or where a thread's "@" was, as the new text is drawn,
    // before any later key lands.
    if (chosen.caret !== null) caretAt.current = chosen.caret;
    if (row.kind === "thread")
      void addTask(row.insert).then((title) => {
        if (title) onAnnounce(MENU_WORDS.added(row));
      });
    else if (chosen.caret === null) {
      setTokens((current) => [...current, row]);
      if (row.attach) attach(row, row.attach);
    }
    setPicker(null);
    if (row.kind !== "thread") onAnnounce(MENU_WORDS.added(row));
    focusRef.current?.focus();
  };
  // The message goes to this task's bot after all, the other bot named in front of the words.
  const sendHere = () => {
    if (handTo === null) return;
    // In a team's open chat the lead reads who was asked: nobody is named in front.
    const here = openChat ? { text, caret: text.length } : sentHere(handTo, text);
    setText(here.text);
    caretAt.current = here.caret;
    setHandTo(null);
    onAnnounce(HAND_TO_WORDS.instead(bot.name));
    focusRef.current?.focus();
  };
  // The person chose the skill, so it is attached without asking; its chip sends the command the
  // gateway's answer gives, and its line offers Undo.
  const attach = (row: MenuRow, { skillId, revision }: NonNullable<MenuRow["attach"]>) => {
    // Nothing is written while the connection is away or this chat not caught up: a row from a
    // menu read before that attaches nothing.
    if (!connected) return;
    const choice = ++attachChoice.current;
    void bridge.invoke({ type: "attachLibrarySkill", key: taskKey, skillId, revision }).then(
      ({ command }) => {
        // The answer was lost: the next "/" reads whether the task has it.
        if (command === null) {
          setTokens((current) => current.filter((token) => token !== row));
          skillsChanged();
          onNotice({
            title: `Clawtrate couldn't confirm ${row.name} was attached to this task.`,
            reason: "Choose it from / again to see whether the task has it.",
          });
          return;
        }
        const insert = `/skill ${command}`;
        const ready: MenuRow = {
          kind: row.kind,
          name: row.name,
          description: row.description,
          insert,
        };
        setTokens((current) => current.map((token) => (token === row ? ready : token)));
        // A skill chosen since, with this one's chip gone, keeps the line.
        if (choice === attachChoice.current)
          setAttached({ name: row.name, skillId, insert, phase: "ready" });
        skillsChanged();
      },
      (error: unknown) => {
        setTokens((current) => current.filter((token) => token !== row));
        onNotice({
          title: `Couldn't attach ${row.name} to this task.`,
          reason: error instanceof Error ? error.message : String(error),
        });
      },
    );
  };
  // A message with the skill's command that hasn't gone yet would reach the gateway after Undo.
  const skillQueued =
    attached !== null &&
    (transcript?.outbox ?? []).some(
      (message) =>
        !["sent", "handled", "cancelled"].includes(message.status) &&
        (message.text === attached.insert || message.text.startsWith(`${attached.insert} `)),
    );
  const detach = () => {
    if (!attached || attached.phase !== "ready" || detaching !== null || !connected) return;
    if (skillQueued) return;
    // A message with its chip is on its way: a refusal puts the chip back, which must still run.
    if (submitting.current) return;
    const { skillId, insert } = attached;
    setDetaching(insert);
    void bridge.invoke({ type: "detachLibrarySkill", key: taskKey, skillId }).then(
      ({ detached }) => {
        setDetaching(null);
        // Whether the task still has it isn't known, so a chip not yet sent can't be trusted.
        if (!detached) {
          setTokens((current) => current.filter((token) => token.insert !== insert));
          skillsChanged();
          onNotice({
            title: `Clawtrate couldn't confirm ${attached.name} was detached.`,
            reason: "Press Undo to try again, or choose it from / to see whether the task has it.",
          });
          return;
        }
        setAttached((current) =>
          current?.skillId === skillId ? { ...current, phase: "done" } : current,
        );
        // A chip still waiting to send it would run nothing now.
        setTokens((current) => current.filter((token) => token.insert !== insert));
        skillsChanged();
      },
      (error: unknown) => {
        setDetaching(null);
        onNotice({
          title: `Couldn't detach ${attached.name}.`,
          reason: error instanceof Error ? error.message : String(error),
        });
      },
    );
  };

  /** The bot a message brought back to the field goes to again; null once it can't be chosen. */
  const goesBackTo = (botId: string): HandTo | null => {
    const to = handToOffered ? bots.find((each) => each.id === botId) : undefined;
    return to ? { botId, name: to.name, insert: `@${to.name}` } : null;
  };
  // An "@" query that went on past a space (`menuAt`): a single word or a "/" never holds one.
  const continuedPhrase = picker?.trigger === "@" && /\s/.test(picker.query);
  const onFieldKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (press) return;
    if (event.key === "Escape" && themeCommand.asking && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      themeCommand.stop();
      return;
    }
    if (pickerOpen && !event.nativeEvent.isComposing) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setPicker(null);
        return;
      }
      const choosing =
        (event.key === "Enter" && !event.shiftKey && !event.altKey && !command(event)) ||
        event.key === "Tab";
      if (shownRows.length > 0) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActive((current) => (current + step + shownRows.length) % shownRows.length);
          return;
        }
        if (choosing) {
          event.preventDefault();
          const row = shownRows[Math.min(active, shownRows.length - 1)]!;
          // `/theme` typed whole and sent with Enter is the command itself, not a pick from the list.
          if (row === THEME_ROW && event.key === "Enter" && themeCommandOf(text)) {
            if (event.repeat) return;
            setPicker(null);
            void sendAs(view.mode);
            return;
          }
          choose(row);
          return;
        }
      } else if (choosing && menuRereading && !isTypedStop(text) && !continuedPhrase) {
        // Reading again over an earlier answer with no matching row yet: Enter and Tab wait for
        // the rows, and never send the typed query as words. A typed stop never waits on a list,
        // nor do words an "@" query went on with past a space: those are the field's own.
        event.preventDefault();
        return;
      }
    }
    // An open picker took Escape first (above).
    const closeShown = event.key === "Escape" ? menuInSight() : undefined;
    const escape =
      event.key === "Escape" &&
      (mayStop || closeShown !== undefined) &&
      fieldEscape(event.nativeEvent, {
        menu: closeShown !== undefined,
        sheet: call?.sheet === true,
        draft: hasContent,
      });
    if (escape) {
      event.preventDefault();
      event.stopPropagation();
      if (escape === "menu") closeShown!();
      else stop();
      return;
    }
    // Up in an empty field brings back the person's latest message in this task, to edit and send
    // again (after a Stop, say). In a draft it moves the caret, as ever.
    if (
      event.key === "ArrowUp" &&
      !event.shiftKey &&
      !event.altKey &&
      !command(event) &&
      !event.nativeEvent.isComposing &&
      boxEmpty &&
      handTo === null &&
      !app &&
      readingFile === null
    ) {
      // A sent message not in history yet is the newest; one on the shelf keeps its own Edit.
      const shelf = shelfMessages(transcript);
      // One that went straight to another bot comes back with that bot, so only while it can.
      const returns = (botId?: string) => botId === undefined || goesBackTo(botId) !== null;
      const pending = transcript?.outbox.findLast(
        (message) =>
          !shelf.includes(message) && sentBy(message.from) === null && returns(message.handTo),
      );
      const item = transcript?.items.findLast(
        (item) =>
          isPersonsOwn(item, transcript.interSession) &&
          !item.writerUnknown &&
          sentBy(item.from) === null &&
          returns(item.handedTo?.botId),
      );
      const wentTo = pending ? pending.handTo : item?.handedTo?.botId;
      const last =
        pending?.text ??
        item?.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join("\n") ??
        "";
      const replies = pending ? pending.quotes : item?.quotes;
      const sent = pending ? pending.attachments : item?.attachments;
      if (last.trim() || replies?.length || sent?.length) {
        event.preventDefault();
        // Trailing whitespace can belong to a quoted table's last row.
        const links = (pending ? undefined : item?.links) ?? [];
        const keys = links.map(({ key }) => key);
        const back = recalled(withoutThreadLinks(last, keys));
        const words = trimTyped(back.words);
        setText(words, { answers: null });
        setHandTo(wentTo === undefined ? null : goesBackTo(wentTo));
        // A chat that is gone by now says so on its chip, by the title the message gives it.
        setTitlesSeen((seen) => ({
          ...Object.fromEntries(links.map(({ key, title }) => [key, title])),
          ...seen,
        }));
        setTaskKeys(() => keys);
        bringBack(place, back.quotes, replies);
        if (sent?.length) {
          // Sent ids can't be reused. Each place blocks Send until recovered, replaced or removed.
          const messageKey = pending ? pending.id : (item?.idempotencyKey ?? item?.messageId);
          const sendId = pending ? (pending.idempotencyKey ?? pending.id) : item?.idempotencyKey;
          const local = lastFiles.current;
          const known =
            local?.draft === draftKey &&
            (sendId !== undefined
              ? local.sendId === sendId
              : local.messageId !== undefined && local.messageId === item?.messageId);
          const attachments = sent.map(({ fileName, mimeType, sizeBytes }) => ({
            id: randomId(),
            fileName,
            mimeType: mimeType ?? "application/octet-stream",
            sizeBytes: sizeBytes ?? 0,
          }));
          const saved =
            engine && messageKey
              ? filesBack(draftKey, pending?.id ?? item?.messageId ?? messageKey, {
                  attachments,
                  ...(sendId && { sendId }),
                })
              : attachments;
          const chips = saved.map((info, index): Attached => ({
            ...attachedAs(info),
            ...((secretNow.current !== null || !known || !local?.ordinary[index]) && {
              besideSecret: true as const,
            }),
            recalled: { message: messageKey ?? item?.id ?? "", index },
            info: null,
            missing: "sent",
          }));
          setFiles((current) => [...current, ...chips]);
          if (messageKey) {
            const { botHomeId, connection } = bridge.getState();
            const shown = shownStamp(connection);
            const restore = async () => {
              for (const [index, chip] of chips.entries()) {
                const fileId = sentDocument(sent[index]!)?.artifactId ?? null;
                const isPicture = isDrawnPictureSize(chip.mimeType, chip.bytes);
                if (chip.besideSecret || (!isPicture && fileId === null)) continue;
                const file = await recalledFile(
                  bridge,
                  taskKey,
                  messageKey,
                  index,
                  chip,
                  shown,
                  isPicture ? null : fileId,
                ).catch(() => null);
                if (
                  !here.current ||
                  draftNow.current !== draftKey ||
                  bridge.getState().botHomeId !== botHomeId
                )
                  return;
                // One the person took off, where that couldn't be saved, never comes back to go.
                const isRefused = refusedFilesOf(draftKey).some(({ id }) => id === chip.key);
                // A replacement of the same name is a new chip, even if the names repeat.
                if (file && !isRefused)
                  setFiles((current) =>
                    current.map((each) => (each.key === chip.key ? file : each)),
                  );
              }
            };
            void restore();
          }
        }
        const field = event.currentTarget;
        const end = words.length;
        requestAnimationFrame(() => field.setSelectionRange(end, end));
        onAnnounce("Last message back in the field");
        return;
      }
    }
    if (
      event.key === "Backspace" &&
      handTo !== null &&
      tokens.length === 0 &&
      (event.currentTarget.selectionStart ?? 0) === 0 &&
      (event.currentTarget.selectionEnd ?? 0) === 0
    ) {
      // Backspace at the start of the words takes the bot away, as "Send to … instead" does.
      event.preventDefault();
      sendHere();
      return;
    }
    if (
      event.key === "Backspace" &&
      tokens.length > 0 &&
      (event.currentTarget.selectionStart ?? 0) === 0 &&
      (event.currentTarget.selectionEnd ?? 0) === 0
    ) {
      // Backspace at the start of the words takes the last chip away.
      event.preventDefault();
      const last = tokens.at(-1)!;
      setTokens((current) => current.slice(0, -1));
      onAnnounce(MENU_WORDS.removed(last));
      return;
    }
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.shiftKey && !command(event)) return; // a new line
    event.preventDefault();
    // A held Enter that pressed Done, sent a message or opened a link may still be repeating as
    // focus comes here with words in the field: sending them takes a new press.
    if (event.repeat) return;
    // Nor does a second press right after Send or Cancel send the draft that has just come back.
    if (performance.now() - draftBackAt.current < STILL_MS) return;
    if (event.shiftKey && command(event)) void sendAs("new-task");
    // At rest or where the engine only steers, Option-Enter sends as Enter does.
    else if (event.altKey && view.menu !== "idle" && decided !== "steer")
      void sendAs(view.asMessage ? "send" : "queue");
    else void sendAs(view.mode);
  };

  // The reading view sends its own file along with the ones in the box.
  const fileLimit = Math.min(ceilings.files, MAX_ATTACHMENTS_PER_MESSAGE) - (readingFile ? 1 : 0);
  if (batchRefusal && batchRefusal.limit !== fileLimit)
    setAttachments({ files, batchRefusal: null });
  const room = Math.max(0, fileLimit - files.length);
  const pickerOpens = () => void (secretSincePick.current = secretNow.current !== null);
  const openPicker = () => {
    if (press) return;
    pickerOpens();
    fileInput.current?.click();
  };
  useImperativeHandle(pickFiles, () => openPicker);
  const addFiles = useCallback(
    (list: FileList | File[], asked = false, insteadOf?: string) => {
      if (press) return;
      // Added while a secret is asked for (`asked`: since the picker opened), or typed: it may be part of that.
      const beside =
        asked || secretNow.current !== null || isSecretDraft(draftHome(draftNow.current));
      // Take the files while the event still owns them. Never copy an oversized list.
      const added = list.length > fileLimit ? null : attachedOf(list, beside);
      // Check against the latest draft, even for two pastes before a render.
      setAttachments(({ files, batchRefusal }) => {
        const next = added && withAdded(files, added, fileLimit, insteadOf);
        if (!next)
          return {
            files,
            batchRefusal: { limit: fileLimit, attempt: (batchRefusal?.attempt ?? 0) + 1 },
          };
        return { files: limitPreviews(gateway, draftTask, next), batchRefusal: null };
      });
    },
    [press, fileLimit, gateway, draftTask],
  );
  useImperativeHandle(attachFiles, () => (list) => addFiles(list), [addFiles]);
  // A picker still open as this box goes answers the input it was opened from, which React no longer
  // hears (#6789): that input keeps this listener of its own.
  const addLate = useRef<(list: FileList, insteadOf?: string) => void>(() => {});
  useLayoutEffect(() => {
    addLate.current = (list, insteadOf) => {
      const home = draftHome(draftNow.current);
      const task = home.slice(home.indexOf("|") + 1);
      const state = bridge.getState();
      const chat = lateChat(state, gatewayId, bot, task);
      const row = state.tasksByBot[bot.id]?.find((each) => each.key === task);
      const secret =
        secretSincePick.current ||
        isSecretDraft(home) ||
        secretAnswerTo(home) !== null ||
        maySecretAsk(row, [transcript, state.transcripts[task]]);
      const to = { bot: bot.name, limit: fileLimit, secret, chat, insteadOf };
      onLateFiles?.(addLateFiles(home, list, to));
    };
  });
  const pickedLate = (event: Event, insteadOf?: string) => {
    const input = event.currentTarget as HTMLInputElement;
    if (here.current || !input.files?.length) return;
    addLate.current(input.files, insteadOf);
    input.value = "";
  };
  const picked = useRef((event: Event) => pickedLate(event));
  useEffect(() => fileInput.current?.addEventListener("change", picked.current), []);

  // Pictures are drawn one at a time, in the order they are listed: a decode at full size can be
  // large. The next is taken whenever the list changes and none is being drawn, so a picture whose
  // send was refused is drawn again when it comes back; one removed, sent or left takes nothing.
  // `drawn` counts thumbnails, in the same update as each: one being drawn waits for the count it
  // will bring, so a render from before its thumbnail arrived never takes the same picture again.
  const [drawn, setDrawn] = useState(0);
  const drawingOne = useRef<{ count: number } | null>(null);
  useEffect(() => {
    if (drawingOne.current && drawn < drawingOne.current.count) return;
    drawingOne.current = null;
    const next = files.find((each) => each.drawing);
    if (!next?.drawing) return;
    const { key } = next;
    drawingOne.current = { count: drawn + 1 };
    void tileOf(next.drawing)
      .catch(() => ({ preview: null, opened: null }))
      .then(({ preview, opened }) => {
        setDrawn((count) => count + 1);
        setFiles((current) =>
          current.map((each) =>
            // One that can't be decoded is a chip, and has no picture to open.
            each.key === key && each.drawing
              ? {
                  ...each,
                  preview,
                  opened: preview ? opened : null,
                  drawing: null,
                  picture: preview && !opened ? each.drawing : null,
                }
              : each,
          ),
        );
      });
  }, [files, drawn, setFiles]);

  // The host takes a file once the gateway's limits admit it: at once when it is chosen, or
  // after a reconnect brings a policy that does. Its key stays in `handing` until a refusal is drawn:
  // a render between the host's answer and its settle must not hand the file over again.
  const handing = useRef(new Set<string>());
  useEffect(() => {
    for (const chip of files) {
      if (chip.error === TOO_MUCH_WAITING) handing.current.delete(chip.key);
      if (!chip.file || chip.info || chip.error || handing.current.has(chip.key)) continue;
      if (refusalFor({ size: chip.bytes, type: chip.mimeType, name: chip.name }, ceilings))
        continue;
      const { key, file } = chip;
      const settle = (change: Partial<Attached>, taken?: AttachmentInfo) => {
        const settled = (current: Attached[]) => {
          // Removed while it was on its way, or handed over by the composer drawn since as well:
          // what the host took for it here is let go at once. So is a late read of one that could
          // not be read: the person chooses that again, and may be doing so.
          const at = current.find((each) => each.key === key);
          if (at && !at.info && !at.unreadable)
            return current.map((each) => (each === at ? { ...each, ...change } : each));
          if (taken && at?.info?.id !== taken.id) letGoFiles([attachedAs(taken)], bridge);
          return current;
        };
        // Also for a composer that went meanwhile: the file waits with its draft.
        if (here.current && draftHome(draftNow.current) === draftNow.current) setFiles(settled);
        else changeFiles(settled);
      };
      handing.current.add(key);
      // The host keeps a file for the computer in front. One read as another came there waits with
      // its draft: the composer drawn once its chat is open again hands it over. So does one the
      // host refused once another computer was in front.
      const { botHomeId } = bridge.getState();
      const inFront = () => bridge.getState().botHomeId === botHomeId;
      void file.arrayBuffer().then(
        async (data) => {
          if (!inFront()) return;
          const given = { name: file.name, type: chip.mimeType, data };
          try {
            const info = await bridge.attach(given, () => holdsFile(key));
            settle({ info, file: null, error: null }, info);
          } catch (error) {
            if (inFront())
              settle({ error: error instanceof Error ? error.message : String(error) });
          }
        },
        () => settle({ file: null, unreadable: true }),
      );
    }
  }, [files, ceilings, bridge, setFiles, changeFiles]);

  // A link beside the words would make an answer a message, and an answer that is a secret is never
  // looked through. A gateway's bot reads the link in the words by itself.
  const offersLinks =
    engine &&
    connected &&
    secret === null &&
    !isSecretDraft(draftKey) &&
    !(view.mode === "hold" && view.answers !== null);
  const botsById = new Map(bots.map((each) => [each.id, each]));
  const toBot = handTo === null ? undefined : botsById.get(handTo.botId);
  const { linkable, offered, dismissOffer, offer, elsewhere } = usePastedLinks({
    text: offersLinks ? text : "",
    draftKey,
    gateway: gatewayNow,
    taskKey,
    taskKeys,
    listedTask,
    turning,
    bot: (toBot ?? bot).name,
  });
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const { files, text } = pastedFrom(event.clipboardData);
    if (!text) event.preventDefault();
    if (files.length > 0) addFiles(files);
    else if (offersLinks) {
      const pasted = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
      const link = onlyLink(pasted);
      if (link && linkable(link)) {
        setTurning(link.key);
        void turnIntoChip(link.key, pasted, event.currentTarget.selectionStart).finally(() =>
          setTurning(null),
        );
      }
    }
  };
  /**
   * A chat's link, pasted alone at `start`, as its chip. The browser's own paste is let through first
   * and the link then taken out as an edit of its own, so Undo gives the text back and nothing is
   * lost where the chat can't be linked after all, or something was typed into it meanwhile: the
   * text stays then, with the offer for it.
   */
  const turnIntoChip = async (key: string, pasted: string, start: number) => {
    await new Promise((done) => setTimeout(done));
    const listed = await lookUp([key]);
    const home = draftHome(draftNow.current);
    const words = readDraft(home);
    const end = start + pasted.length;
    if (listed.length === 0 || !here.current || words.slice(start, end) !== pasted) return;
    const without = words.slice(0, start) + words.slice(end);
    const field = focusRef.current;
    const caret = field?.selectionStart ?? end;
    caretAt.current = caret >= end ? caret - pasted.length : Math.min(caret, start);
    const how: Written = { answers: secretNow.current, passing: passingNow.current };
    placing.current = how;
    if (field?.value === words) editField(field, start, end, "");
    placing.current = null;
    if (readDraft(home) !== without) setText(without, how);
    if (!readDraftTasks(home).includes(key)) {
      endRedo();
      turned.current.push({ words, without, key, undone: false });
      setTaskKeys((current) => [...current, key]);
    }
    onAnnounce(LINK_OFFER.added(listed));
  };
  /** After any other edit, Redo brings back none that was undone. */
  const endRedo = () => void (turned.current = turned.current.filter(({ undone }) => !undone));
  /**
   * Undo of such a paste takes the chip off as the text comes back, and Redo the other way round:
   * only a chip that Undo took off, since the same words can go and come back by another edit.
   */
  const turnBack = (how: string, value: string) => {
    const undone = how === "historyUndo";
    const paste = turned.current.findLast(
      (each) =>
        each.undone !== undone &&
        (undone
          ? value === each.words && text === each.without
          : value === each.without && text === each.words),
    );
    if (!paste || (undone && !taskKeys.includes(paste.key))) return;
    paste.undone = undone;
    setTaskKeys((current) => {
      const others = current.filter((key) => key !== paste.key);
      return undone ? others : [...others, paste.key];
    });
  };
  // A chat dropped anywhere on the conversation, or linked from its menu or from Search.
  useLayoutEffect(() =>
    showLinkBox({
      bot: (handTo ?? bot).name,
      // Without a connection the client links none.
      takes: (key) =>
        !press &&
        connected &&
        (key === null ||
          (key !== taskKey && !taskKeys.includes(key) && listedTask(key) !== undefined)),
      shown: () => {
        const field = focusRef.current;
        // Settings leaves the chat in its place, hidden.
        return canFocus(field) && field.checkVisibility({ visibilityProperty: true });
      },
      link: (markdown) => {
        // The person goes on typing where the chat went.
        focusRef.current?.focus();
        void addTask(markdown).then((title) => {
          if (title) onAnnounce(`${title} added`);
        });
      },
    }),
  );

  const linkOffered = async () => {
    const listed = await lookUp(offered);
    const keys = listed.map(({ link }) => link.key);
    if (keys.length === 0) return;
    setTaskKeys((current) => [...current, ...keys.filter((key) => !current.includes(key))]);
    onAnnounce(LINK_OFFER.added(listed));
  };

  /**
   * Run an action whose control then goes away (Stop, a row's buttons, a
   * notice's Dismiss): focus moves to the field instead of being lost.
   */
  const act = (action: () => unknown) => {
    const result = action();
    if (result instanceof Promise) result.catch(() => {});
    focusRef.current?.focus();
  };

  // Rows on the shelf, oldest first, newest at the bottom.
  const rows: ReactNode[] = [];
  const asking = view.menu === "hold";
  const holdLabel = view.answers ? "Send answer" : engine ? "Wait" : sendName("hold");
  // Straight to another bot, Send neither steers this task's run nor waits for it.
  const sendAlone = handTo !== null || view.mode === "send";
  const sendLabel =
    team !== null
      ? teamSendName(
          handTo?.name ?? bot.name,
          sendAlone ? "send" : view.mode,
          view.answers !== null,
        )
      : handTo !== null
        ? sendName("send")
        : view.mode === "hold"
          ? holdLabel
          : sendName(view.mode);
  const shelf = shelfMessages(transcript);
  for (const [index, message] of shelf.entries()) {
    rows.push(
      <ShelfRow
        key={message.id}
        message={message}
        teamWait={teamWait}
        by={namedAfter(message, shelf[index - 1])}
        machines={workMachines}
        runsHeld={runsHeld}
        waitsFor={waitsFor}
        taskKey={taskKey}
        stopping={view.stopping}
        asking={asking}
        steers={
          canJoin(message.attachments.length > 0) && waitingApart?.includes(message.id) !== true
        }
        act={act}
        engine={engine}
        offline={!connected}
        keep={(back) => {
          if (!engine) return null;
          if (busy()) throw new Error(EDIT_WORDS.busy);
          const behind = openQuestion(transcript, true)?.id;
          const kept = keepEdit(gateway, taskKey, message, back, behind, { alone: true });
          if (kept === null) return null;
          const settled = () => {
            kept.settled();
            storeDraft();
          };
          return { ...kept, settled };
        }}
        onTakenBack={(back, copy) => {
          if (copy) {
            // With the box taken meanwhile, or no room to set its draft aside, it waits beside it.
            if (busy() || !editInBox(draftHome(draftKey), copy.send)) copy.beside();
            draftBackAt.current = -Infinity;
            focusRef.current?.focus();
            return;
          }
          // Its passages come back as chips, ahead of any added since.
          returnDraftApp(draftHome(draftNow.current), back.app);
          const taken = recalled(back.text);
          putQuotesBack(place, heldAgain(taken.quotes, message.quotes));
          // Unsent words are never lost: an existing draft keeps its place, with them below it.
          restoreMeant({ text: taken.words, handTo: null }, "gateway edit");
          // Kept with the draft wherever it is now, also when this composer has gone meanwhile.
          // One still shown here, sent from another window, is the same file: it is there once.
          const ids = back.attachments.map(({ id }) => id);
          changeFiles((current) => [
            ...current.filter((file) => !file.info || !ids.includes(file.info.id)),
            ...back.attachments.map(attachedAs),
          ]);
        }}
        onNotice={onNotice}
      />,
    );
  }
  // What to remove is all that is said of a question whose secret answer can't go to it yet.
  const asksAbove =
    needsYou?.kind === "question" &&
    (secretStays === SECRET_WORDS.open || secretStays === SECRET_WORDS.choose);
  if (needsYou && !asksAbove) {
    let notice = needsYou.text;
    if (needsYou.kind === "question" && asking) {
      const waiting = shelf.some(
        (message) => message.status === "queued" || message.status === "held",
      );
      if (view.mode === "hold" && view.answers && text.trim() && !waiting)
        notice = `${bot.name} asked a question. What you type here answers it.`;
      else if (engine && !view.asMessage && (hasContent || waiting))
        notice = `${bot.name} asked a question. Queued messages still run if you stop.`;
      else if (!engine && text.trim())
        notice = `${bot.name} asked a question. A message sent now is held until you answer.`;
    }
    rows.push(
      <div
        className="shelf-row"
        data-tone="warn"
        data-wrap={engine && asking ? "" : undefined}
        key="needs-you"
        data-testid="needs-you"
      >
        <span className="glyph" data-state="waiting" aria-hidden="true" />
        <span className="shelf-text">{notice}</span>
        <button type="button" className="button" data-size="sm" onClick={onReview}>
          Review
        </button>
      </div>,
    );
  }
  if (secretStays) {
    rows.push(
      <div
        className="shelf-row"
        data-wrap=""
        data-tone="warn"
        key="secret-stays"
        data-testid="secret-stays"
      >
        <span className="shelf-text" role="status">
          <b data-wrap="">{secretStays.title}</b>{" "}
          {secretStays.text && <span>{secretStays.text}</span>}
        </span>
        {asksAbove && (
          <button type="button" className="button" data-size="sm" onClick={onReview}>
            Review
          </button>
        )}
        <button type="button" className="button" data-size="sm" onClick={() => act(clearSecret)}>
          {SECRET_WORDS.clear}
        </button>
      </div>,
    );
  }
  if (leftOut) {
    rows.push(
      <div className="shelf-row" data-wrap="" key="left-out" data-testid="left-out">
        <span className="shelf-text" role="status">
          <b>{LEFT_OUT.title}</b> <span>{LEFT_OUT.text}</span>
        </span>
        {newTasks && openTask && (
          <button
            type="button"
            className="button"
            data-size="sm"
            aria-disabled={!connected || undefined}
            onClick={() => void exampleInNewTask()}
          >
            {LEFT_OUT.newTask}
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => act(() => setLeftOut(null))}
        >
          <CloseIcon />
        </button>
      </div>,
    );
  }
  if (chooseBot) {
    rows.push(
      <div className="shelf-row" data-wrap="" key="choose-bot">
        <span className="shelf-text" role="status">
          {HAND_TO_WORDS.choose}
        </span>
      </div>,
    );
  }
  if (offer) {
    rows.push(
      <div className="shelf-row" data-wrap="" key="link-offer" data-testid="link-offer">
        <span className="shelf-text" role="status">
          {offer}
        </span>
        <button type="button" className="button" data-size="sm" onClick={() => act(linkOffered)}>
          {LINK_OFFER.link(offered.length)}
        </button>
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => act(dismissOffer)}
        >
          <CloseIcon />
        </button>
      </div>,
    );
  }
  if (elsewhere) {
    rows.push(
      <div className="shelf-row" data-wrap="" key="link-away" data-testid="link-away">
        <span className="shelf-text" role="status">
          {elsewhere}
        </span>
      </div>,
    );
  }
  if (edit !== null) {
    rows.push(
      <div className="shelf-row" data-wrap="" key="editing" data-testid="editing-waiting">
        <span className="shelf-text" role="status">
          {draftBelow(draftKey) ? `${EDIT_WORDS.line} ${EDIT_WORDS.back}` : EDIT_WORDS.line}
        </span>
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={(event) => !isSecondClick(event) && act(cancel)}
        >
          Cancel
        </button>
      </div>,
    );
  }
  if (saysMessage) {
    rows.push(
      <div
        className="shelf-row"
        data-wrap=""
        key={`as-message:${boxAsks}`}
        data-testid="as-message"
      >
        <span className="shelf-text" role="status">
          {MEANT_WORDS.line}
        </span>
        <button type="button" className="button" data-size="sm" onClick={() => act(sendAnswer)}>
          {MEANT_WORDS.answer}
        </button>
      </div>,
    );
  }
  if (handTo) {
    rows.push(
      <div
        className="shelf-row"
        data-wrap=""
        data-tone={handCarries ? "warn" : undefined}
        key="hand-to"
        data-testid="hand-to"
      >
        <span className="shelf-text" role="status">
          {handCarries ? HAND_TO_WORDS.carriesOnly : goesToLine(handTo)}
        </span>
        {/* In a team's open chat the bot's own chip is the way back. */}
        {!openChat && (
          <button type="button" className="button" data-size="sm" onClick={sendHere}>
            {HAND_TO_WORDS.instead(bot.name)}
          </button>
        )}
      </div>,
    );
  } else if (team?.receives && connected)
    rows.push(
      <div className="shelf-row" data-wrap="" key="team-receives" data-testid="team-receives">
        <span className="shelf-text" role={team.paused?.length ? "status" : undefined}>
          {team.receives}
        </span>
      </div>,
    );
  else if (openChat?.empty && connected)
    rows.push(
      <div className="shelf-row" data-wrap="" key="team-first" data-testid="team-first">
        <span className="shelf-text">{TEAM_BOX_WORDS.first(bot.name)}</span>
      </div>,
    );
  if (attached) {
    rows.push(
      <div className="shelf-row" key="skill-attached" data-testid="skill-attached">
        <span className="shelf-text" role="status">
          {attached.phase === "done" ? (
            <>
              <b>Detached</b> <span>{attached.name} from this task.</span>
            </>
          ) : (
            <>
              <b>Attached</b> <span>{attached.name} to this task.</span>
            </>
          )}
        </span>
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={detach}
          aria-disabled={
            !connected ||
            attached.phase !== "ready" ||
            detaching !== null ||
            skillQueued ||
            undefined
          }
          aria-busy={detaching === attached.insert || undefined}
          aria-label={`Undo: attached ${attached.name} to this task`}
        >
          Undo
        </button>
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => act(() => setAttached(null))}
        >
          <CloseIcon />
        </button>
      </div>,
    );
  }
  const noticeRows: ReactNode[] = [];
  for (const notice of notices) {
    const { week } = notice;
    if (week) {
      const drop = () => onDismissNotice(notice.id);
      const original = "how" in week ? week.file : undefined;
      const removed =
        original && !readers.some((file) => file.key === original.key) ? original : null;
      noticeRows.push(
        <WeekLimitRefusal
          key={notice.id}
          shelf
          at={{
            refused: week.refused,
            reason: removed
              ? returned?.name === removed.name
                ? "You removed this message’s copy of the file."
                : `${removed.name} is no longer attached.`
              : (notice.reason ?? ""),
          }}
          title={notice.title}
          hideSend={"how" in week && (chooseFile !== null || (!!removed && !!returned))}
          // Nothing is written while the connection is away or this chat not caught up.
          disabled={!connected || removed !== null || ("how" in week && !canSend)}
          announce={onAnnounce}
          fallbackFocus={focusRef}
          onSend={() => {
            drop();
            focusRef.current?.focus();
            if ("again" in week) week.again();
            // Only past the limit of the bot it names: what now goes to another is sent as ever.
            else void sendAs(week.how, false, (handTo?.botId ?? bot.id) === week.refused.botId);
          }}
          onOver={drop}
          onDismiss={() => act(drop)}
        />,
      );
      continue;
    }
    noticeRows.push(
      <div
        className="shelf-row"
        data-tone={notice.tone ?? "danger"}
        key={notice.id}
        role="alert"
        // A reason says what to do: it is read whole, on as many lines as that takes.
        {...(notice.wrap || notice.reason ? { "data-wrap": "" } : {})}
      >
        <span className="shelf-text">
          <b>{notice.title}</b> {notice.reason && <span>{notice.reason}</span>}
        </span>
        {notice.retry && (
          <button
            type="button"
            className="button"
            data-size="sm"
            // Nothing is written while the connection is away or this chat not caught up.
            {...(connected ? {} : { "aria-disabled": true as const })}
            onClick={() => connected && notice.retry?.()}
          >
            Try again
          </button>
        )}
        {notice.original !== undefined && (
          <button
            type="button"
            className="button"
            data-size="sm"
            // Dictate puts its words where the caret was in the draft as it is now.
            {...(listening ? { "aria-disabled": true as const } : {})}
            onClick={() =>
              !listening &&
              act(() => {
                setText(notice.original!, { answers: null });
                caretAt.current = notice.original!.length;
              })
            }
          >
            {DICTATION_WORDS.left.restore}
          </button>
        )}
        <button
          type="button"
          className="icon-button"
          data-variant="quiet"
          aria-label="Dismiss"
          title="Dismiss"
          onClick={() => act(() => onDismissNotice(notice.id))}
        >
          <CloseIcon />
        </button>
      </div>,
    );
  }
  if (notices.length > 1) {
    noticeRows.push(
      <div className="shelf-clear" key="clear-all">
        <button type="button" className="link-button" onClick={() => act(onClearNotices)}>
          Clear all
        </button>
      </div>,
    );
  }
  if (noticeRows.length > 0) {
    rows.push(
      <div className="shelf-notices" role="group" aria-label="Notifications" key="notices">
        {noticeRows}
      </div>,
    );
  }

  const queues = view.mode === (view.asMessage ? "send" : "queue");
  // To another bot the message is only sent: this task's run is neither steered nor waited for.
  const newTaskRow: SendRow = {
    id: "new-task",
    entry: {
      kind: "item",
      label: "Start as new task",
      hint: shortcutKeys("⇧⌘↵"),
      onSelect: () => pick("new-task"),
    },
  };
  // What a pick of the answer is for, and of a message in its place.
  const pickedFor = [boxAsks, view.queueQuestion].join(" ");
  const sendRows: SendRow[] =
    menu === "send" || view.menu === "idle" || handTo !== null
      ? [
          {
            id: "send",
            entry: {
              kind: "item",
              label: "Send",
              hint: shortcutKeys("↵"),
              onSelect: () => pick("send"),
            },
          },
          ...(handTo !== null || !newTasks ? [] : [newTaskRow]),
        ]
      : [
          ...(view.menu === "hold"
            ? [
                {
                  id: "hold" as const,
                  about: pickedFor,
                  entry: {
                    kind: "radio" as const,
                    label: holdLabel,
                    hint: view.mode === "hold" ? shortcutKeys("↵") : "",
                    checked: view.mode === "hold",
                    onSelect: () => pick("hold"),
                  },
                },
              ]
            : decided === "queue"
              ? []
              : [
                  {
                    id: "steer" as const,
                    about: runId,
                    entry: {
                      kind: "radio" as const,
                      label: sendName("steer"),
                      hint: shortcutKeys("↵"),
                      checked: view.mode === "steer",
                      onSelect: () => pick("steer"),
                    },
                  },
                ]),
          ...(decided === "steer"
            ? []
            : [
                {
                  id: "queue" as const,
                  about: view.menu === "hold" ? pickedFor : runId,
                  entry: {
                    kind: "radio" as const,
                    label: view.asMessage ? "Send as message" : sendName("queue"),
                    hint: shortcutKeys(queues && (asking || decided === "queue") ? "↵" : "⌥↵"),
                    checked: queues,
                    onSelect: () => pick("queue"),
                  },
                },
              ]),
          ...(newTasks ? [newTaskRow] : []),
        ];
  const rowsNow = {
    menu,
    kind: handTo === null ? view.menu : `to ${handTo.botId}`,
    rows: sendRows,
  };
  // As the menu opens, its rows are kept, and go with it.
  if ((menuOpened?.menu ?? null) !== menu) setMenuOpened(menu === null ? null : rowsNow);
  const menuEntries = rowsInPlace(menuOpened, rowsNow, () => {
    setMenu(null);
    focusRef.current?.focus();
  });

  function pick(how: SendMode | "new-task") {
    setMenu(null);
    if (how === "new-task") void sendAs("new-task");
    else if (how === "send") void sendAs("send");
    else if (view.queueQuestion && (how === "hold" || how === "queue")) {
      setQueueFor(how === "queue" ? view.queueQuestion : null);
      if (how === "queue") setDraftAnswers(homeToWrite(), null);
      else if (saysMessage) makeAnswer();
      focusRef.current?.focus();
    } else if ((how === "steer" || how === "queue") && runId) {
      setChosen({ run: runId, mode: how });
      focusRef.current?.focus();
    } else focusRef.current?.focus();
  }

  const closeMenu = useCallback(
    (refocus: boolean) => {
      if (refocus) {
        // The menu still owns the keyboard, so the window's shortcuts are blocked.
        // Try the opener directly. It may have disappeared with the run.
        trigger?.focus();
        if (document.activeElement !== trigger) focusRef.current?.focus();
      }
      setMenuState(null);
    },
    [trigger, focusRef],
  );

  const answerMask = mask(
    privateAnswer,
    text,
    undefined,
    holding !== null
      ? holdingId
      : staysHolding.length > 0
        ? refusedId
        : filesUnsure
          ? unsureId
          : missingFiles.length
            ? missingId
            : undefined,
  );
  const showMode = view.modeWord !== null && text.trim().length > 0 && handTo === null;
  // Only the engine says what a link lets its reader read; a link it refused lets it read nothing.
  const reach = engine
    ? linkReach(
        toBot ?? bot,
        taskKeys.flatMap((key) => (refusedLinks[key] ? [] : (listedTask(key) ?? []))),
        (id) => threadLinks?.bot(id)?.name ?? null,
        handTo !== null,
        transcript,
      )
    : null;
  // In a team's chat the field names the bot chosen with "@", unless it says messages wait offline.
  const fieldName =
    team !== null && handTo !== null
      ? view.offline && !viewOf.holding
        ? view.placeholder
        : TEAM_BOX_WORDS.message(handTo.name)
      : reading
        ? askAboutFile(bot.name)
        : view.placeholder;
  // In a team's open chat Stop ends everyone, and takes Send's place while there is nothing to send.
  const stopsAll = openChat !== null && mayStop && !hasContent;
  // On a phone the menu is a sheet from the foot of the screen.
  const touch =
    typeof document !== "undefined" && document.documentElement.dataset.input === "touch";

  return (
    <footer className="composer" data-testid="composer" data-keeps-words="">
      {connected && quoteWrap && gatewayId && !openFile && (
        <QuoteAction
          wrap={quoteWrap}
          place={place}
          bot={bot.name}
          empty={ready && !hasContent && !text && !missingFiles.length && !taskKeys.length}
          reason={handTo === null ? null : HAND_TO_WORDS.carriesOnly}
          full={quotes.length >= MAX_QUOTES}
          tags={quoteTags}
          send={() => (listening ? finishDictation() : void sendAs(view.mode, true))}
        />
      )}
      <div className="composer-inner">
        <NoticeShelf notesHost={notesHost}>
          <div className="composer-shelf" aria-label="Waiting to send">
            {rows}
            {missingFiles.length > 0 && (
              <div className="shelf-row" data-standing="" data-wrap="" role="status" id={missingId}>
                <span className="shelf-text">{missingFileNote(missingFiles, filesUnsure)}</span>
              </div>
            )}
            {stuckFiles.length > 0 && (
              <div className="shelf-row" data-standing="" data-wrap="" role="status">
                <span className="shelf-text">
                  {stuckNote(stuckFiles.map(({ fileName }) => fileName))}
                </span>
              </div>
            )}
            {refusedSays !== null && (
              <div className="shelf-row" data-standing="" data-wrap="">
                <span className="shelf-text" id={refusedId}>
                  {refusedSays}
                </span>
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => {
                    removeFiles(stillThere);
                  }}
                >
                  Try again
                </button>
                {staysHolding.length > 0 && (
                  <button
                    type="button"
                    className="button"
                    data-size="sm"
                    onClick={() => {
                      const all = stillOn.filter(({ id }) =>
                        staysHolding.some(({ key, info }) => id === (info?.id ?? key)),
                      );
                      keepRefused(draftKey, all);
                      if (staysHolding.some(isOpen)) setReadingOff(false);
                      focusRef.current?.focus();
                    }}
                  >
                    {staysHolding.length === 1 ? "Keep it" : "Keep them"}
                  </button>
                )}
              </div>
            )}
            {filesUnsure && (
              <div className="shelf-row" data-standing="" data-wrap="">
                <span className="shelf-text" role="status" id={unsureId}>
                  {unsureSays.note}
                </span>
                <button
                  type="button"
                  className="button"
                  data-size="sm"
                  onClick={() => {
                    sureOfFiles(draftKey);
                    focusRef.current?.focus();
                  }}
                >
                  {unsureSays.keep}
                </button>
              </div>
            )}
          </div>
        </NoticeShelf>
        <div
          className="composer-box"
          data-drop={chatOver ? "thread" : undefined}
          data-dictating={dictating.phase !== "off" || undefined}
          // The conversation takes a chat or a file anywhere over it; nothing else lands here.
          onDragOver={(event) => {
            if (!event.dataTransfer.types.includes(THREAD_DRAG_TYPE)) event.preventDefault();
          }}
        >
          {pickerOpen && (
            <div
              className="composer-menu"
              data-team={picksBot && picker!.trigger === "@" ? "" : undefined}
              data-testid="composer-menu"
            >
              {menuRows?.trigger !== picker!.trigger ||
              menuRows.rows === null ||
              (menuRows.loading && shownRows.length === 0) ? (
                <p className="composer-menu-note" aria-busy="true">
                  {picker!.trigger === "@" ? DESKTOP_AT_WORDS.loading : MENU_WORDS.loading["/"]}
                </p>
              ) : menuRows.error ? (
                <MenuFailed error={menuRows.error} failure={menuRows.failure} />
              ) : shownRows.length === 0 ? null : (
                <ul
                  id="composer-menu"
                  role="listbox"
                  aria-label={
                    picker!.trigger === "@" ? DESKTOP_AT_WORDS.label : MENU_WORDS.label["/"]
                  }
                >
                  {shownRows.map((row, index) => {
                    const detail = detailOf(row);
                    return (
                      <li
                        key={`${row.kind}:${row.insert}`}
                        id={`composer-menu-${index}`}
                        role="option"
                        aria-selected={index === Math.min(active, shownRows.length - 1)}
                        className="composer-menu-row"
                        data-testid="composer-menu-row"
                        data-kind={row.kind}
                        data-name={row.name}
                        onPointerDown={(event) => event.preventDefault()}
                        onClick={() => choose(row)}
                      >
                        <span className="composer-menu-name">
                          {row.botId !== undefined && botsById.has(row.botId) && (
                            <Avatar bot={botsById.get(row.botId)!} />
                          )}
                          {shown(row)}
                        </span>
                        {(row.description || detail) && (
                          <span
                            className="composer-menu-description"
                            data-apart={detail ? "" : undefined}
                          >
                            {[row.description, detail].filter(Boolean).join(" · ")}
                          </span>
                        )}
                        <MenuRowTag
                          row={row}
                          bot={bot.name}
                          // A Team chat's own rows say it in their description.
                          outside={!picksBot && row.kind === "bot" && outsideTeam(row.botId)}
                        />
                      </li>
                    );
                  })}
                </ul>
              )}
              {atShown?.more && !menuRows?.error && (
                <p
                  className="composer-menu-note composer-menu-more"
                  data-testid="composer-menu-more"
                >
                  {AT_MENU_WORDS.more(MAX_SHOWN)}
                </p>
              )}
              {menuPartial && (
                <p className="composer-menu-note" role="status" data-testid="composer-menu-partial">
                  {AT_MENU_WORDS.partial}
                </p>
              )}
            </div>
          )}
          {app && (
            <AppTag
              key={app}
              id={app}
              onRemove={() => {
                const home = homeToWrite();
                if (readDraft(home)) {
                  writeDraftApp(home, "");
                  draftWritten(home);
                } else setRestoredApp("");
                focusRef.current?.focus();
              }}
            />
          )}
          <QuoteChips
            quotes={quotes}
            refusal={quotesRefused}
            onEdit={(id, comment) => editQuote(place, id, comment)}
            onRemove={(id) => {
              removeQuote(place, id);
              focusRef.current?.focus();
            }}
          />
          {handTo && (
            <ul className="chips composer-tokens" aria-label={HAND_TO_WORDS.chip}>
              <li className="chip" data-kind="hand-to" data-testid="hand-to-chip">
                {toBot && <Avatar bot={toBot} />}
                <b>{handTo.name}</b>
                <button
                  type="button"
                  className="chip-remove"
                  aria-label={HAND_TO_WORDS.instead(bot.name)}
                  onClick={sendHere}
                >
                  <CloseIcon />
                </button>
              </li>
            </ul>
          )}
          {tokens.length > 0 && (
            <ul className="chips composer-tokens" aria-label="Sent first">
              {tokens.map((token, index) => (
                <li
                  key={`${token.insert}:${index}`}
                  className="chip"
                  data-kind={token.kind}
                  data-testid="token-chip"
                  aria-busy={token.attach ? true : undefined}
                >
                  <span className="chip-tag">{chipTag(token.kind, engine)}</span>
                  <b>{shown(token)}</b>
                  <button
                    type="button"
                    className="chip-remove"
                    aria-label={MENU_WORDS.remove(token)}
                    onClick={() => {
                      setTokens((current) => current.filter((_, at) => at !== index));
                      focusRef.current?.focus();
                    }}
                  >
                    <CloseIcon />
                  </button>
                </li>
              ))}
            </ul>
          )}
          {/* What goes with the words, in one row: the tasks linked, then the files. */}
          {(taskKeys.length > 0 || files.length > 0) && (
            <div className="attachments">
              <ul className="chips">
                {taskKeys.map((key) => {
                  const chip = threadChip(
                    { gateway: gatewayNow ?? "", key },
                    "",
                    gatewayNow,
                    threadLinks?.tasks ?? [],
                  );
                  const linkRefusal = refusedLinks[key];
                  // On the engine, a thread the list no longer holds keeps the title it was last
                  // listed with, on its face and its Remove alike. A gateway's chip is as it was.
                  const title =
                    engine && chip.state !== "open" ? (titlesSeen[key] ?? chip.title) : chip.title;
                  const task = chip.state === "open" ? listedTask(key) : undefined;
                  const twin = task && toldApart(task, threadLinks!.tasks);
                  const apart = twin
                    ? [twin.bot && threadLinks!.bot(task.botId)?.name, twin.detail]
                        .filter(Boolean)
                        .join(" · ")
                    : "";
                  return (
                    <li
                      key={key}
                      className="thread-link"
                      data-state={chip.state === "open" ? undefined : chip.state}
                      data-tone={linkRefusal || linksGone.includes(key) ? "danger" : undefined}
                      data-testid="thread-chip"
                    >
                      {linkRefusal?.state ? (
                        <ThreadStateFace title={title} state={linkRefusal.state} />
                      ) : linkRefusal ? (
                        <>
                          <b title={title}>{title}</b>
                          <span className="thread-link-why">{linkRefusal.reason}</span>
                        </>
                      ) : task && key !== taskKey ? (
                        // The way to be sure which task it is: its own chat, the draft kept.
                        <button
                          type="button"
                          className="thread-link-open"
                          data-apart={!!apart || undefined}
                          aria-label={`Open ${title}${apart && `, ${apart}`}`}
                          title={`Open ${title}. Your draft stays.`}
                          onClick={() => threadLinks!.open(task.botId, key, focusRef.current)}
                        >
                          <ThreadChipFace chip={{ ...chip, title }} />
                          {apart && (
                            <>
                              <span className="thread-link-state">{apart}</span>
                              <span className="thread-link-check">Open</span>
                            </>
                          )}
                        </button>
                      ) : (
                        <ThreadChipFace chip={{ ...chip, title }} />
                      )}
                      <button
                        type="button"
                        className="chip-remove"
                        aria-label={`Remove ${title}${apart && `, ${apart}`}`}
                        onClick={() => {
                          setTaskKeys((current) => current.filter((each) => each !== key));
                          setRefusedLinks(({ [key]: _gone, ...rest }) => rest);
                          focusRef.current?.focus();
                        }}
                      >
                        <CloseIcon />
                      </button>
                    </li>
                  );
                })}
                {files.map((file, at) => {
                  const twin = twins[at];
                  const named = twin ? `${file.name}, ${twin.place}` : file.name;
                  const apart = [
                    twin?.place,
                    twin?.changed,
                    chooseFile && file.reading && file.reading.page !== null
                      ? pageChip(file.reading.page)
                      : null,
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  const size = saving(file) ? "Saving…" : attachedSize(file.bytes);
                  return (
                    <li
                      key={file.key}
                      className="chip"
                      data-unread={file.unreadable ? "" : undefined}
                      data-tone={refusalOf(file) ? "danger" : undefined}
                      data-note={!refusalOf(file) && file.unkept ? "" : undefined}
                      data-preview={asTile(file) ? "" : undefined}
                      data-twin={twin ? "" : undefined}
                      aria-busy={pending(file) || saving(file) || undefined}
                    >
                      {asTile(file) ? (
                        <>
                          {file.preview ? (
                            <OpenableAttachment
                              name={named}
                              mimeType={file.mimeType}
                              picture={file.picture}
                              opened={file.opened ?? null}
                              onGone={() => {
                                const title = ARTIFACT_WORDS.failed(named);
                                // Said once, however often it is pressed.
                                if (!notices.some((notice) => notice.title === title))
                                  onNotice({ title, reason: null });
                              }}
                            >
                              <img
                                className="chip-preview"
                                src={file.preview}
                                alt=""
                                // Its title is for the pointer; a screen reader reads the tile's words.
                                aria-hidden="true"
                                title={[file.name, apart, size].filter(Boolean).join(", ")}
                                data-testid="chip-preview"
                              />
                            </OpenableAttachment>
                          ) : (
                            <span className="chip-preview" data-testid="chip-drawing" />
                          )}
                          {saving(file) && (
                            <span className="chip-saving" aria-hidden="true">
                              <Glyph state="working" />
                            </span>
                          )}
                          {twin && (
                            <span className="chip-place" aria-hidden="true">
                              {twin.place}
                            </span>
                          )}
                          <span className="visually-hidden">
                            {[file.name, apart, size].filter(Boolean).join(" ")}
                          </span>
                        </>
                      ) : file.unreadable ? (
                        <>
                          <FileIcon />
                          <div className="chip-unread" role="alert">
                            <b title={named}>{named}</b>
                            {twin?.changed && <span className="chip-apart">{twin.changed}</span>}
                            <span>{refusalOf(file)}</span>
                          </div>
                          <ChooseAgain
                            name={named}
                            onOpen={pickerOpens}
                            choose={(chosen) => {
                              addFiles(chosen, secretSincePick.current, file.key);
                              // The button goes with what it was for.
                              focusRef.current?.focus();
                            }}
                            chooseLate={(event) => pickedLate(event, file.key)}
                          />
                        </>
                      ) : (
                        <>
                          <FileIcon />
                          <b>{file.name}</b>
                          {apart && <span className="chip-apart">{apart}</span>}
                          <span>{refusalOf(file) ?? unkeptNote(file.unkept) ?? size}</span>
                        </>
                      )}
                      <button
                        type="button"
                        className="chip-remove"
                        aria-label={`Remove ${file.name}${apart ? `, ${apart}` : ""}`}
                        onClick={() => {
                          if (removeFiles([file]) && twin) onAnnounce(`Removed ${named}`);
                        }}
                      >
                        <CloseIcon />
                      </button>
                    </li>
                  );
                })}
              </ul>
              {reach && (
                <p className="attachments-reach" role="status">
                  {reach}
                </p>
              )}
              {chooseFile && (
                <p className="attachments-note" role="alert">
                  {chooseFile}
                </p>
              )}
              {linksNote && (
                <p className="attachments-note" role="status">
                  {linksNote}
                </p>
              )}
              {tooMuch && (
                <p className="attachments-note">
                  {linksNote || chooseFile ? whole : refusalReason}
                </p>
              )}
            </div>
          )}
          {batchRefusal?.limit === fileLimit && (
            <p key={batchRefusal.attempt} className="attachments-note" role="alert">
              {room === 0
                ? "No files added. This message is full."
                : `No files added. You can add ${room} more ${room === 1 ? "file" : "files"}.`}
            </p>
          )}
          {readingRefused && <p className="attachments-note">{readingRefused}</p>}
          {(diskFull || wordsUnkept) && text !== "" && secret === null && (
            <p className="attachments-note" role="status">
              {unkeptNote(diskFull ? "full" : "other")}
            </p>
          )}
          {dictating.phase !== "off" && (
            <DictationBar
              view={
                privateAnswer !== null || dictatedAt.current.answers !== null
                  ? { ...dictating, words: "" }
                  : dictating
              }
              doneRef={doneRef}
              onDone={finishDictation}
              onDiscard={() => dictation?.discard()}
            />
          )}
          <div className="composer-row" hidden={dictating.phase !== "off" || undefined}>
            <button
              type="button"
              className="icon-button"
              aria-label="Attach files"
              disabled={!!press}
              title="Attach files"
              onClick={openPicker}
            >
              <PlusIcon />
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(event: ChangeEvent<HTMLInputElement>) => {
                if (event.target.files) addFiles(event.target.files, secretSincePick.current);
                event.target.value = "";
              }}
            />
            <textarea
              ref={focusRef}
              className="composer-input"
              rows={1}
              value={text}
              placeholder={fieldName}
              aria-label={fieldName}
              {...answerMask.field}
              data-testid="composer-input"
              readOnly={!!press || themeCommand.asking || undefined}
              aria-busy={!!press || undefined}
              onChange={(event) => {
                const { value } = event.target;
                if (placing.current) {
                  selected.current = null;
                  return setText(value, placing.current);
                }
                if (swapped.current) {
                  const typed = event.nativeEvent as InputEvent | undefined;
                  if (typed?.inputType === "insertText") swapped.current.typed += typed.data ?? "";
                  return;
                }
                draftBackAt.current = -Infinity;
                const caret = event.target.selectionStart ?? value.length;
                const over = selected.current?.of === text ? selected.current.from : null;
                selected.current = null;
                const how = (event.nativeEvent as InputEvent | undefined)?.inputType;
                if (value === "") hideAnswer();
                if (how?.startsWith("history")) turnBack(how, value);
                else endRedo();
                setText(value, {
                  ...{ answers: secretNow.current, passing: passingNow.current },
                  // Undo or Redo.
                  ...(how?.startsWith("history") && wereSecret.current.get(value)),
                  ...(boxEmpty && how?.startsWith("history") && undoEmptied(value)),
                  at: over !== null && over <= caret ? { from: over, to: caret } : undefined,
                });
                watchCaret(value, caret);
              }}
              onSelect={(event) => {
                const field = event.currentTarget;
                const { selectionStart: from, selectionEnd: to } = field;
                selected.current = from !== to ? { from, of: field.value } : null;
                if (picker) watchCaret(field.value, field.selectionStart ?? field.value.length);
              }}
              onBlur={() => setPicker(null)}
              aria-autocomplete={privateAnswer === null ? "list" : undefined}
              aria-controls={pickerOpen ? "composer-menu" : undefined}
              aria-expanded={pickerOpen}
              aria-activedescendant={
                pickerOpen && shownRows.length > 0
                  ? `composer-menu-${Math.min(active, shownRows.length - 1)}`
                  : undefined
              }
              onKeyDown={onFieldKey}
              onPaste={press ? undefined : onPaste}
            />
            {answerMask.control}
            {holding !== null && (
              <span id={holdingId} hidden>
                {holding}
              </span>
            )}
            {page !== null && (
              <span className="chip page-chip" data-testid="page-chip">
                {pageChip(page)}
                <button
                  type="button"
                  className="chip-remove"
                  aria-label={`Remove ${pageChip(page)}`}
                  onClick={() => {
                    if (returned)
                      setFiles((current) =>
                        current.map((file) =>
                          file.key === returned.key && file.reading
                            ? { ...file, reading: { ...file.reading, page: null } }
                            : file,
                        ),
                      );
                    else dropReadingChip();
                    focusRef.current?.focus();
                  }}
                >
                  <CloseIcon />
                </button>
              </span>
            )}
            {showMode && (
              <button
                ref={modeRef}
                type="button"
                className="send-mode"
                disabled={!!press}
                aria-haspopup="menu"
                aria-expanded={menu === "mode"}
                aria-label={`How to send: ${view.modeWord}`}
                onClick={() => setMenu(menu === "mode" ? null : "mode")}
              >
                {view.modeWord}
                <ChevronIcon />
              </button>
            )}
            {press && (
              <span className="composer-status" role="status">
                Sending…
              </span>
            )}
            {view.stopping && (
              <span className="composer-status">
                {team && !team.atWork ? TEAM_CHAT_WORDS.stopping : "Stopping…"}
              </span>
            )}
            {themeCommand.asking && (
              <>
                <span className="composer-status">Designing…</span>
                <button
                  type="button"
                  className="icon-button stop-button"
                  aria-label="Stop creating theme"
                  title="Stop creating theme"
                  data-testid="theme-stop"
                  onClick={() => act(() => themeCommand.stop())}
                />
              </>
            )}
            {mayStop && (
              <button
                type="button"
                className="icon-button stop-button"
                data-all={stopsAll ? "" : undefined}
                aria-label={stopName}
                title={`${stopName} (${shortcutKeys("⌘.")})`}
                data-testid="stop"
                onClick={() => act(stop)}
              >
                {stopsAll && TEAM_BOX_WORDS.stopAll}
              </button>
            )}
            {dictation && !themeCommand.asking && !onCall && (
              <button
                type="button"
                className="icon-button"
                data-variant="quiet"
                disabled={!!press}
                aria-label={DICTATION_WORDS.dictate}
                title={DICTATION_WORDS.dictate}
                data-testid="dictate"
                onClick={() => {
                  call?.clearLine();
                  startDictation();
                }}
              >
                <MicIcon />
              </button>
            )}
            {call && !themeCommand.asking && (
              <button
                type="button"
                className="call-button"
                aria-label={
                  onCall
                    ? `${CALL_SCREEN_WORDS.onCall}: ${CALL_SCREEN_WORDS.strip(bot.name)}`
                    : CALL_SCREEN_WORDS.call
                }
                aria-disabled={callDisabled || undefined}
                aria-description={(!onCall && callReason) || undefined}
                title={
                  callDisabled ? (callReason ?? undefined) : CALL_SCREEN_WORDS.callTitle(bot.name)
                }
                data-on={onCall || undefined}
                data-testid="call"
                onClick={() => {
                  if (callDisabled) return;
                  if (!onCall) dictation?.clearLine();
                  call.start();
                }}
              >
                {onCall ? <span className="call-button-dot" aria-hidden="true" /> : <CallIcon />}
                <span>{onCall ? CALL_SCREEN_WORDS.onCall : CALL_SCREEN_WORDS.call}</span>
              </button>
            )}
            {/* A bot that is gone has no face: Send names it, and nobody else answers. */}
            {openChat && !stopsAll && (handTo === null || toBot) && (
              <span
                className="composer-answers"
                data-named={handTo ? "" : undefined}
                data-testid="composer-answers"
                aria-hidden="true"
              >
                <Avatar key={(toBot ?? bot).id} bot={toBot ?? bot} />
              </span>
            )}
            <button
              ref={sendRef}
              type="button"
              hidden={stopsAll || undefined}
              className="icon-button send-button"
              aria-label={sendLabel}
              aria-description={refusalReason ?? undefined}
              title={refusalReason ?? sendLabel}
              disabled={!canSend || themeCommand.asking}
              data-testid="send"
              onClick={(event) => {
                // Each press is judged once. A click from the keyboard or a screen reader has no press
                // before it, and most have no detail either.
                const from = pressedAt.current;
                pressedAt.current = null;
                // The release that ends a long press is not a send.
                if (longPressed.current) {
                  longPressed.current = false;
                  return;
                }
                // A fast transcription can put Send under the second click on Done.
                if (event.detail > 1) return;
                if (event.detail > 0 && from !== null && from !== linkWordsIn.current) return;
                // Pressed with the keyboard, Send goes as the message does: the box has the keyboard
                // from this press on, so nothing it moves to meanwhile loses it (#6488).
                if (
                  event.detail === 0 &&
                  document.activeElement === event.currentTarget &&
                  reachable(focusRef.current)
                )
                  focusRef.current?.focus({ preventScroll: true });
                void sendAs(view.mode);
              }}
              onPointerDown={(event) => {
                pressedAt.current = linkWordsIn.current;
                if (event.pointerType !== "touch") return;
                longPressed.current = false;
                endPress();
                const from = event.currentTarget;
                pressTimer.current = setTimeout(() => {
                  longPressed.current = true;
                  setMenu(view.menu === "idle" ? "send" : "mode", from);
                }, LONG_PRESS_MS);
              }}
              onPointerUp={endPress}
              onPointerCancel={endPress}
              onPointerLeave={endPress}
              onContextMenu={(event) => {
                if (view.menu !== "idle" && !touch) return;
                event.preventDefault();
                if (!touch) setMenu("send");
              }}
              onKeyDown={(event) => {
                if (
                  view.menu === "idle" &&
                  ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu")
                ) {
                  event.preventDefault();
                  setMenu("send");
                }
              }}
            >
              <ArrowUpIcon />
            </button>
          </div>
          {(handTo === null || toBot) && (
            <NextRun
              bot={toBot ?? bot}
              taskKey={handTo === null ? taskKey : null}
              answered={answered}
              running={handTo === null && live ? { ...running, runId: live.id } : undefined}
              announce={onAnnounce}
              onNotice={onNotice}
              refocus={() => focusRef.current?.focus()}
            />
          )}
          {menu && !touch && (
            <Menu label="How to send" entries={menuEntries} onClose={closeMenu} trigger={trigger} />
          )}
        </div>
        {kept && !onCall && (
          <div ref={keptRef} data-testid="dictation-kept">
            {kept.kept.service === listensWith ? (
              <DictationNote
                line={
                  kept.message === RECORDING_KEPT
                    ? kept
                    : { ...kept, message: `${kept.message} ${RECORDING_KEPT}` }
                }
                openSettings={undefined}
                again={kept.kept.sent}
                onAgain={() => {
                  markCaret(recordedFor.current);
                  dictation?.again();
                }}
                onDiscard={() => dictation?.drop()}
              />
            ) : (
              <DictationNote
                line={{
                  kind: "failed",
                  message: recordingFor(kept.kept.service),
                  started: true,
                  resumeWith: kept.kept.service,
                }}
                openSettings={undefined}
                onDiscard={() => dictation?.drop()}
              />
            )}
          </div>
        )}
        {dictation && keptElsewhere && waitingRecording && !listening && !onCall && (
          <DictationNote
            line={{ kind: "failed", message: DICTATION_WORDS[waitingRecording], started: false }}
            openSettings={undefined}
            onDiscard={() => {
              keptRecording = null;
              dictation?.drop();
              setKeptElsewhere(false);
            }}
          />
        )}
        {dictationLine && (
          <DictationNote line={dictationLine} openSettings={speech?.openSettings?.bind(speech)} />
        )}
        {!dictationLine && <CallNote />}
      </div>
      {menu && touch && (
        <>
          <div className="sheet-scrim" aria-hidden="true" onPointerDown={() => closeMenu(true)} />
          <div className="composer-sheet" data-testid="send-sheet">
            <Menu label="How to send" entries={menuEntries} onClose={closeMenu} trigger={trigger} />
          </div>
        </>
      )}
    </footer>
  );
}

/**
 * Whether the window's shortcuts may act on this conversation: it is shown,
 * not inert behind a drawer, and neither a menu nor a dialog takes its keys.
 */
export function reachable(element: Element | null): boolean {
  if (!element || !element.isConnected || menuHasKeyboard()) return false;
  if (element.closest("[inert]")) return false;
  if (!element.checkVisibility()) return false;
  return !modalOver(element);
}

/**
 * Puts `words` over `start` to `end` of `field` as an edit of its own, so ⌘Z and Edit › Undo take
 * them back in one step (#6740). A value set from outside ends what a field can undo. Nothing happens
 * where the person can't reach the field: it takes no edit there, and the focus isn't its to take.
 */
function editField(field: HTMLTextAreaElement, start: number, end: number, words: string): void {
  // Dictate's bar still stands in for its row: the next drawing shows the row again.
  if (field.parentElement) field.parentElement.hidden = false;
  if (!reachable(field)) return;
  field.focus();
  // The edit goes where the keyboard is: never into another field that kept it.
  if (document.activeElement !== field) return;
  field.setSelectionRange(start, end);
  if (words === "") document.execCommand("delete");
  else document.execCommand("insertText", false, words);
}

function isLive(run: Run): boolean {
  return run.state === "running" || run.state === "waiting" || run.state === "stopping";
}

/** What a queued message waits for: the run before it, or the update the engine just started on. */
/** The chat's waiting messages that its run can't be told, by whose words it holds (`waitingApart`). */
export const useWaitingApart = (taskKey: string | undefined): string[] | undefined =>
  useClawtrateSelector(
    (state) =>
      Object.values(state.tasksByBot)
        .flat()
        .find((task) => task.key === taskKey)?.waitingApart,
  );

/** What a waiting message asks of the bot of `taskKey` as it is now (`askedWhere`). */
function useAskedWhere(meantFor: MeantFor, taskKey: string) {
  const state = useClawtrateState();
  const { accounts, workMachines, connection } = state;
  return askedWhere(meantFor, botOfChat(state, taskKey), accounts, workMachines, connection);
}

function AskedWhere({ meantFor, taskKey }: { meantFor: MeantFor; taskKey: string }) {
  return useAskedWhere(meantFor, taskKey).line;
}

/** The waiting message's Send, with what its bot runs on now; not there while that is nothing. */
function SendWith({
  message,
  meantFor,
  taskKey,
  offline,
  describedBy,
  act,
  onNotice,
}: {
  message: OutgoingMessage;
  meantFor: MeantFor;
  taskKey: string;
  offline: boolean;
  describedBy: string;
  act: (action: () => unknown) => void;
  onNotice: (notice: Omit<Notice, "id">) => void;
}) {
  const bridge = useBridge();
  const sending = useRef(false);
  const { send: to } = useAskedWhere(meantFor, taskKey);
  if (to === null) return null;
  /** One press, one send; an engine that refuses it says why, as when the bot moved again. */
  const send = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      await bridge.send({ type: "sendQueuedWith", key: taskKey, messageId: message.id, ...to });
    } catch (error) {
      if (unsureSend(error) || error instanceof HostReplyLost) return;
      onNotice({
        title: "Couldn't send this message.",
        reason: error instanceof Error ? error.message : String(error),
      });
    } finally {
      sending.current = false;
    }
  };
  return (
    <button
      type="button"
      className="button"
      data-size="sm"
      aria-disabled={offline || undefined}
      aria-describedby={describedBy}
      onClick={() => !offline && act(send)}
    >
      Send
    </button>
  );
}

/**
 * One unsent message on the shelf, in the same words and with the same recovery wherever it
 * shows: "Not sent" (Send, Remove), "Couldn't start" (Try again, Delete), "Held until you answer"
 * (Edit, Cancel) or "Sends when it's done" (Tell it now, Cancel) (conversation.md, section 15).
 * One that can't run on what it was sent for asks whether to use what its bot runs on now (Send).
 */
export function ShelfRow({
  message,
  teamWait = null,
  by = null,
  machines,
  runsHeld = false,
  waitsFor = null,
  taskKey,
  stopping,
  asking,
  steers,
  act,
  keep,
  onTakenBack,
  onNotice,
  engine = false,
  offline = false,
  closed = false,
  takesBack = true,
}: {
  message: OutgoingMessage;
  teamWait?: string | null;
  /** With a team, someone else's name, over the first of their messages in a row. */
  by?: string | null;
  machines?: readonly WorkMachine[] | undefined;
  /** The engine runs nothing until its update is over (`ClawtrateState.runsHeld`). */
  runsHeld?: boolean;
  /** What it waits for, where nothing else holds it (`useWaitsFor`). */
  waitsFor?: string | null;
  taskKey: string;
  stopping: boolean;
  asking: boolean;
  /** False when the engine says the running turn doesn't take it: it refuses Tell it now then. */
  steers: boolean;
  /**
   * Nothing written now: the connection is away or its chat not caught up. Send, Try again, Send
   * now, Edit and Cancel do nothing and say so; nothing pressed is kept to go later.
   */
  offline?: boolean;
  /**
   * On the engine a queued message offers Edit too, but not a reply in a thread: the composer
   * cannot hold the message it answers, so its words would go back without it.
   */
  engine?: boolean;
  /** The bot takes none of this person's messages: nothing sends one, now or again. */
  closed?: boolean;
  /** False in another person's chat: a message there may be cancelled, never edited. */
  takesBack?: boolean;
  /** Runs an action whose control then goes away, keeping focus somewhere useful. */
  act: (action: () => unknown) => void;
  /**
   * On the engine, keeps a copy of what Edit takes out of the chat, before it does (`keepEdit`).
   * Throws why it can't be edited now.
   */
  keep?: (back: TakenBack) => KeptEdit | null;
  /** Edit: the held message's words and files, held again, back where it was written. */
  onTakenBack: (back: TakenBack, copy: KeptEdit | null) => void;
  onNotice: (notice: Omit<Notice, "id">) => void;
}) {
  const bridge = useBridge();
  const reasonId = useId();
  const steering = useRef(false);
  const recovery = useRef<HTMLButtonElement>(null);
  const canEdit = takesBack && (engine ? !message.replyToId : message.status === "held");
  const wait = waitingComputer(machines, message.waitsFor, canEdit);
  const onceBack = sendsOnceBack(machines, message.waitsFor);
  // Nothing can be told on a computer that isn't connected, nor while it asks where to go.
  const meantFor = message.onItsWay ? undefined : message.meantFor;
  const waits = wait !== undefined || meantFor !== undefined || teamWait !== null;
  const noRoom = useNoRoom(message);
  useLayoutEffect(() => {
    if (waits && steering.current) {
      steering.current = false;
      recovery.current?.focus();
    }
  }, [waits]);
  const writes = (type: string) => type !== "deleteMessage";
  const send = (type: "retryMessage" | "deleteMessage" | "cancelQueued" | "sendQueuedNow") => {
    if (offline && writes(type)) return;
    act(() => bridge.send({ type, key: taskKey, messageId: message.id }));
  };
  /** A write control while nothing is written: shown, not pressable. */
  const writing = offline ? { "aria-disabled": true as const } : {};
  if (message.status === "not-sent") {
    return (
      <div
        className="shelf-row"
        data-kind="not-sent"
        data-testid="shelf-row"
        {...(message.notSentReason ? { "data-reason": message.notSentReason } : {})}
      >
        <span className="glyph" data-state="stopped" aria-hidden="true" />
        <span className="shelf-text">
          <b>Not sent</b> {message.error && <span>{message.error}</span>}{" "}
          <span>{message.text}</span>
        </span>
        {/* Its files are gone: Send could only fail. The words say how to send it again. */}
        {message.notSentReason !== "files-unavailable" && !closed && (
          <button
            type="button"
            className="button"
            data-size="sm"
            {...writing}
            onClick={() => send("retryMessage")}
          >
            Send
          </button>
        )}
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() => send("deleteMessage")}
        >
          Remove
        </button>
      </div>
    );
  }
  if (couldNotStart(message)) {
    return (
      <div
        className="shelf-row"
        data-kind="could-not-start"
        data-tone="danger"
        data-testid="shelf-row"
      >
        <span className="shelf-text" title={message.error ?? undefined}>
          <b>Couldn't start</b> {message.error && <span>{message.error}</span>}{" "}
          <span>{message.text}</span>
        </span>
        {!closed && (
          <button
            type="button"
            className="button"
            data-size="sm"
            {...writing}
            onClick={() => send("retryMessage")}
          >
            Try again
          </button>
        )}
        <button
          type="button"
          className="button"
          data-size="sm"
          data-variant="quiet"
          onClick={() => send("deleteMessage")}
        >
          Delete
        </button>
      </div>
    );
  }
  /** The message comes back as one record: its words and its files. */
  const takeBack = async () => {
    const taking = {
      type: "takeBackMessage",
      key: taskKey,
      messageId: message.id,
      ...(message.quotes?.length && { replyQuotes: true as const }),
    } as const;
    let kept: KeptEdit | null = null;
    let back: TakenBack;
    try {
      if (engine) {
        const copy = await bridge.invoke({ ...taking, look: true });
        kept = requireKeptEdit(keep?.(copy));
      }
      back = await bridge.invoke({ ...taking, ...(kept && { editId: kept.id }) });
    } catch (error) {
      // It may be out of the chat already: its copy stays, to be asked for.
      if ((unsureSend(error) || error instanceof HostReplyLost) && kept?.leaves()) return;
      kept?.settled();
      return onNotice({
        title: "Couldn't take this message back.",
        reason: error instanceof Error ? error.message : String(error),
      });
    }
    onTakenBack(back, kept);
    // On the disk in the draft before it goes from beside it.
    kept?.settled();
  };
  const held = message.status === "held";
  // Until the engine's row arrives, Edit and Cancel would name a local id it has never seen.
  const going = message.onItsWay === true;
  const label = going
    ? message.unanswered
      ? ON_ITS_WAY_WORDS.unconfirmed
      : message.takingBack
        ? "Taking it back…"
        : message.carried === "waiting"
          ? ON_ITS_WAY_WORDS.unconfirmed
          : message.carried === "again"
            ? "Sending again…"
            : "Sending"
    : held
      ? "Held until you answer"
      : meantFor
        ? null
        : (teamWait ?? onceBack ?? wait?.label ?? waitsFor ?? queuedWords(runsHeld));
  const explained = meantFor !== undefined || wait?.removed === true || teamWait !== null;
  const edit = (
    <button
      ref={canEdit ? recovery : undefined}
      aria-describedby={explained ? reasonId : undefined}
      type="button"
      className="button"
      data-size="sm"
      {...writing}
      onClick={() => !offline && act(takeBack)}
    >
      Edit
    </button>
  );
  return (
    <div
      className="shelf-row"
      data-kind={message.status}
      data-testid="shelf-row"
      data-wrap={noRoom ? "" : undefined}
      data-files={message.attachments.length > 0 ? "" : undefined}
    >
      <span className="glyph" data-state="queued" aria-hidden="true" />
      <span className="shelf-text">
        {by !== null && (
          <span className="shelf-from" data-testid="message-from">
            {by}
          </span>
        )}
        {explained ? (
          <b role="status" id={reasonId} data-wrap="">
            {meantFor ? <AskedWhere meantFor={meantFor} taskKey={taskKey} /> : label}
          </b>
        ) : (
          // A computer's name can be long: the line wraps, so its end is never cut off.
          <b data-wrap={onceBack !== undefined && label === onceBack ? "" : undefined}>{label}</b>
        )}{" "}
        {noRoom && <span>{`${NO_ROOM} `}</span>}
        <span>
          {message.quotes?.map((q) => q.comment || q.text).join(" ")} {message.text}
        </span>
      </span>
      {message.attachments.length > 0 && <ShelfFiles files={message.attachments} />}
      {meantFor && !message.cantChange && !closed && (
        <SendWith
          {...{ message, meantFor, taskKey, offline, act, onNotice }}
          describedBy={reasonId}
        />
      )}
      {!going && canEdit && !message.cantChange && edit}
      {!held &&
        !message.cantChange &&
        !stopping &&
        !asking &&
        steers &&
        message.via === undefined &&
        !message.apart &&
        !closed &&
        !waits && (
          <button
            type="button"
            className="button"
            data-size="sm"
            {...writing}
            onFocus={() => {
              steering.current = true;
            }}
            onBlur={() => {
              steering.current = false;
            }}
            onClick={() => send("sendQueuedNow")}
          >
            Tell it now
          </button>
        )}
      {going && message.carried === "waiting" && !message.takingBack && (
        <button
          type="button"
          className="button"
          data-size="sm"
          onClick={() =>
            act(() => bridge.send({ type: "cancelQueued", key: taskKey, messageId: message.id }))
          }
        >
          Take back
        </button>
      )}
      {!going && !message.cantChange && (
        <button
          type="button"
          className="button"
          data-size="sm"
          {...writing}
          ref={canEdit ? undefined : recovery}
          aria-describedby={explained ? reasonId : undefined}
          onClick={(event) => !isSecondClick(event) && send("cancelQueued")}
        >
          Cancel
        </button>
      )}
    </div>
  );
}

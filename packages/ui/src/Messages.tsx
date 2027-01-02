// What a person can do with a message in the transcript (parity F-066, F-067,
// F-283): hovering, focusing or touching and holding a message shows react,
// reply and more beside it; reactions show as small emoji badges under it; a
// reply carries a line naming what it answers, and the thread view assembles
// a message and the replies to it from the gateway's own reply references,
// since the gateway keeps a reply only as a reference with no thread of its own.

import {
  DRAFT_DISCARD_EMOJI,
  drawsDraftCard,
  gatewayStamp,
  HostReplyLost,
  MAX_OUTBOX,
  namesOutgoing,
  newSendId,
  refusedWeekLimit,
  saidErrorRows,
  sameStamp,
  takenBackSend,
  unansweredSend,
  unsureSend,
  type MessageReaction,
  type OutgoingMessage,
  type Task,
  type Transcript,
  type TranscriptItem,
} from "@clawtrate/core";
import { readReplyTags } from "@clawtrate/engine/reply-tags";
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useBridge, useClawtrateSelector, useClawtrateState } from "./bridge.tsx";
import { ControlsContext } from "./announcer.ts";
import { haptic } from "./haptics.ts";
import { composing } from "./held-keys.ts";
import { newDraft, type Draft } from "./routines/draft.ts";
import { Editor, type EditorTarget } from "./routines/Editor.tsx";
import { NEAR_BOTTOM_PX, useHoldPlace } from "./hold-place.ts";
import { pressPlace } from "./press-place.ts";
import { rowAtEdge } from "./reading-line.ts";
import { copyText } from "./clipboard.ts";
import { wordsShown } from "./cards/question-draft.ts";
import { typedMarkup } from "./reply-markup.ts";
import { htmlOfMarkdown } from "./rich-copy.ts";
import { arrivesWhole } from "./whole-reply.ts";
import { messageOfWords, namedAfter, quotedAs, type Sent } from "./whose.ts";
import { ArrowUpIcon, CloseIcon, MoreIcon, ReplyIcon, SmileIcon } from "./icons.tsx";
import { cameBack } from "./came-back.ts";
import {
  CAME_BACK,
  ShelfRow,
  TAKEN_BACK,
  UNCONFIRMED,
  useWhyBack,
  whyCameBack,
  useWaitingApart,
} from "./Composer.tsx";
import { endWhy, sayWhy, whyBack, type Why } from "./draft-why.ts";
import { readDraft, unkeptDrafts, writeDraft } from "./kept-drafts.ts";
import { savedViewer } from "./saved-answers.ts";
import { withoutSent } from "./secret-draft.ts";
import {
  alreadyBack,
  keepSend,
  recoverSends,
  type Became,
  type KeptSend,
  type MarkReturn,
} from "./kept-sends.ts";
import { currentRun, questionPending, shelfMessages } from "./live.ts";
import { useWaitsFor } from "./queued-on.ts";
import { OutgoingBubble } from "./LiveTurn.tsx";
import { SentLinkActionsContext } from "./ThreadLink.tsx";
import { Menu, type MenuEntry } from "./Menu.tsx";
import { MessageWords } from "./MessageBoundary.tsx";
import { sentText } from "./menu-rows.ts";
import { NewerNote } from "./search/found.tsx";
import { ChatOrigin } from "./chat-origin.ts";
import { OpenTaskContext } from "./cards/context.tsx";
import { useMessageFiles } from "./MessageFiles.tsx";
import { WeekLimitRefusal, type AtWeekLimit } from "./usage/WeekLimitRefusal.tsx";
import { saveFilesWord } from "./message-files.ts";
import {
  CUT_WORDS,
  CutMarkdown,
  PersonText,
  CutNotice,
  cutOf,
  useWholeReadsContext,
  wholeMessageText,
} from "./whole-text.tsx";
import {
  itemText,
  MAKE_ROUTINE,
  messageOf,
  REACTIONS,
  reactionName,
  reactionRefused,
  reactionSaid,
  questionQuoteWords,
  replyLineName,
  replyQuoteWords,
  userCut,
  type CutRef,
  BRANCH_TASK,
  branchReplies,
  type MessageRef,
} from "./message-words.ts";
import { wordsToCopy } from "./words-to-copy.ts";

// The words and the message a Copy takes live in `message-words.ts`, which the phone reads too.
export { itemText, messageOf, REACTIONS, userCut, type MessageRef };

/** How long a touch on a message is held before its actions show. */
const LONG_PRESS_MS = 500;
/** How far a held finger may drift and still be a touch and hold, about what iOS and Android allow. */
const LONG_PRESS_SLOP = 10;

type MessageEnv = {
  taskKey: string;
  branchBot?: string | undefined;
  transcript: Transcript;
  botName: string;
  /** This person may write in the chat: reacting and replying are offered. */
  canOperate: boolean;
  /**
   * They may react though they can't write in it: the chat is another person's, or its bot takes
   * none of their messages.
   */
  canReact?: boolean | undefined;
  /** Connected and caught up: a reply on its way is not waiting for a reconnect. */
  connected: boolean;
  openThread: (messageId: string, from: HTMLElement | null) => void;
  announce: (text: string) => void;
  /** The bot a routine made from this person's message is for, where they may (`routineBotOf`). */
  routineBot?: string | null | undefined;
  /** The engine keeps the files a routine is given. */
  keepsFiles?: boolean | undefined;
  /** The chat it is, also while no list has it: whose files such a routine's words may name. */
  task?: Task | undefined;
};

const MessageContext = createContext<MessageEnv | null>(null);
// The toolbar and the speaker's name do not depend on the stream of text in this chat.
// Only quotes and the open thread need the whole transcript.
export type MessageControls = Omit<
  MessageEnv,
  "transcript" | "connected" | "routineBot" | "task"
> & {
  reactions: Transcript["reactions"];
  branch?: ((messageId: string) => Promise<void>) | undefined;
  replies: ReadonlySet<string> | undefined;
  /**
   * Opens the routine editor with these words and the files of the message `filesOf` (#5961); absent
   * where no routine can be made.
   */
  makeRoutine?: ((words: string, filesOf?: string) => void) | undefined;
};
const RepliesContext = createContext<ReadonlyMap<string, Replies> | null>(null);

export function MessageProvider({ env, children }: { env: MessageEnv; children: ReactNode }) {
  const {
    taskKey,
    botName,
    canOperate,
    canReact = canOperate,
    openThread,
    announce,
    routineBot,
    keepsFiles,
    transcript: { reactions },
  } = env;
  const bridge = useBridge();
  const [routine, setRoutine] = useState<EditorTarget | null>(null);
  const press = useRef(0);
  const notice = useContext(SentLinkActionsContext)?.notice;
  const makeRoutine = useMemo(
    () =>
      routineBot
        ? (text: string, filesOf?: string) => {
            const { routines, connection } = bridge.getState();
            const stamp = gatewayStamp(connection);
            const blank = newDraft(
              routineBot,
              routines.routines,
              Date.now(),
              routines.omitted === 0,
            );
            const mine = ++press.current;
            const open = (more: Pick<Draft, "files"> = {}) =>
              setRoutine({
                mode: "new",
                botId: routineBot,
                from: { ...blank, text, ...more },
                source: { chat: taskKey },
              });
            if (filesOf === undefined) return open();
            const failed = (reason: string) => {
              const title = "Couldn't make a routine.";
              if (notice) notice({ title, reason });
              else announce(`${title} ${reason}`);
            };
            bridge
              .invoke({ type: "readMessageFiles", key: taskKey, messageId: filesOf, stamp })
              .then(
                (files) => {
                  if (press.current !== mine) return;
                  // The files are those of the engine that was asked, as it was connected then.
                  const now = bridge.getState().connection;
                  if (!sameStamp(gatewayStamp(now), stamp) || now.hello !== connection.hello)
                    return failed("The connection changed meanwhile. Try again.");
                  open({ files });
                },
                (error: unknown) => {
                  if (press.current === mine)
                    failed(error instanceof Error ? error.message : String(error));
                },
              );
          }
        : undefined,
    [routineBot, bridge, taskKey, announce, notice],
  );
  const open = useContext(OpenTaskContext);
  const captureChat = useContext(ChatOrigin);
  const { branchBot, connected } = env;
  const branching = useRef(false);
  const branch = useMemo(() => {
    if (!branchBot || !connected || !canOperate || !open) return;
    return async (messageId: string) => {
      if (branching.current) return;
      branching.current = true;
      const stillHere = captureChat();
      try {
        const { key } = await bridge.invoke({ type: "branchTask", key: taskKey, messageId });
        if (stillHere()) open(branchBot, key, "compose");
      } catch (error) {
        announce(error instanceof Error ? error.message : String(error));
      } finally {
        branching.current = false;
      }
    };
  }, [branchBot, connected, canOperate, open, bridge, taskKey, announce, captureChat]);
  const replies = useMemo(
    () => branch && branchReplies(env.transcript),
    [branch, env.transcript.items],
  );
  // Another chat, or none: a press that still waits for its files opens nothing.
  useEffect(() => () => void press.current++, [makeRoutine]);
  const closeRoutine = useCallback(() => setRoutine(null), []);
  const controls = useMemo(
    () => ({
      taskKey,
      botName,
      canOperate,
      canReact,
      openThread,
      announce,
      reactions,
      branch,
      replies,
      makeRoutine,
      keepsFiles,
    }),
    [
      taskKey,
      botName,
      canOperate,
      canReact,
      openThread,
      announce,
      reactions,
      makeRoutine,
      branch,
      replies,
      keepsFiles,
    ],
  );
  // Most chats have no threads. Leave their links asleep as each token arrives.
  const threads = threadsOf(env.transcript);
  return (
    <MessageContext.Provider value={env}>
      <ControlsContext.Provider value={controls}>
        <RepliesContext.Provider value={threads.size ? threads : null}>
          {children}
        </RepliesContext.Provider>
      </ControlsContext.Provider>
      {routine && (
        <RoutineFromMessage
          target={routine}
          chat={env.task}
          onClose={closeRoutine}
          announce={announce}
        />
      )}
    </MessageContext.Provider>
  );
}

/**
 * The routine editor as Make routine opens it: a new routine of the chat's bot with the message's
 * words, which the person names, schedules and creates there. Cancel leaves the chat as it was.
 */
function RoutineFromMessage({
  target,
  chat,
  onClose,
  announce,
}: {
  target: EditorTarget;
  /** The message's chat, whose files the words may name. */
  chat: Task | undefined;
  onClose: () => void;
  announce: (text: string) => void;
}) {
  const state = useClawtrateState();
  return (
    <Editor
      state={state}
      target={target}
      openChat={chat ?? null}
      onClose={onClose}
      onSaved={() => {
        onClose();
        haptic("confirm");
        announce("Routine created");
      }}
    />
  );
}

const useMessages = () => useContext(MessageContext);

/** The transcript a message is drawn in; null outside one. */
export const useMessageTranscript = () => useContext(MessageContext)?.transcript ?? null;

/** The task a message is drawn in, and what may be done there; null outside a transcript. */
export const useMessageEnv = () => useContext(ControlsContext);

/**
 * A bubble with what can be done with it: its reactions under it, its replies link, and react,
 * reply and more beside it. Without the gateway's id of its row it is the bubble alone.
 */
export const MessageUnit = memo(function MessageUnit({
  message,
  children,
}: {
  message: MessageRef | null;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // A reply seen being written arrives whole, in one short fade (`whole-reply.ts`).
  const [arrived] = useState(
    () => message?.role === "assistant" && arrivesWhole(message.messageId),
  );
  // The transcript is one Tab stop (TaskTranscript): what a message offers takes Tab only while
  // focus is on that message.
  const [inside, setInside] = useState(false);
  if (!message) return <>{children}</>;
  const unit = (
    <div
      className="msg-unit"
      data-message={message.messageId}
      data-testid="message"
      data-arrived={arrived || undefined}
      ref={ref}
      onFocus={() => setInside(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setInside(false);
      }}
    >
      {children}
      <Reactions message={message} inside={inside} />
      <RepliesLink message={message} inside={inside} />
      <MessageActions id={message.messageId} message={message} unitRef={ref} inside={inside} />
    </div>
  );
  return (
    <>
      {unit}
      <NewerNote message={message.messageId} user={message.role === "user"} />
    </>
  );
});

/**
 * A message with only files, one or several drawn one under the other: with one "…" for all of
 * them, which saves them. `id` is its `MessageFiles.key`.
 */
export function FilesMessage({ id, children }: { id: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const botName = useMessageEnv()?.botName;
  const [inside, setInside] = useState(false);
  return (
    <div
      className="turn files-message"
      data-role="assistant"
      data-testid="files-message"
      role="group"
      aria-label={botName}
      tabIndex={-1}
      ref={ref}
      onFocus={() => setInside(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setInside(false);
      }}
    >
      {/* Ahead of the files, so Tab from the message reaches it before each file's own buttons. */}
      <MessageActions id={id} message={null} unitRef={ref} inside={inside} />
      {children}
    </div>
  );
}

/** What a touch acts on: a link, a button, a field or a disclosure. */
const CONTROLS = "a[href], button, input, select, summary, textarea";
/** The furthest a control's touch area reaches past its box: half the 44 px a touch screen gives. */
const TOUCH_REACH = 22;

/** A box on the screen, by its edges. */
type Area = { top: number; right: number; bottom: number; left: number };

/** Where a control takes a touch: its box, grown to its touch area, centred on it, where larger. */
function touchArea(control: Element): Area {
  const box = control.getBoundingClientRect();
  const after = getComputedStyle(control, "::after");
  // A control with no touch area of its own has an "auto" one, and reaches no further than drawn.
  const x = Math.max(0, Number.parseFloat(after.width) - box.width) / 2 || 0;
  const y = Math.max(0, Number.parseFloat(after.height) - box.height) / 2 || 0;
  return { top: box.top - y, right: box.right + x, bottom: box.bottom + y, left: box.left - x };
}

/** How far a bar's buttons' touch areas reach past its edges, where they are larger than drawn. */
function reachPast(toolbar: HTMLElement): number {
  const bar = toolbar.getBoundingClientRect();
  let reach = 0;
  for (const button of toolbar.querySelectorAll(":scope > button")) {
    const area = touchArea(button);
    reach = Math.max(
      reach,
      bar.left - area.left,
      area.right - bar.right,
      bar.top - area.top,
      area.bottom - bar.bottom,
    );
  }
  return reach;
}

/**
 * Where a transcript's text shows whole: past the fade of its mask under the header and strip,
 * and within what shows on the screen, which a pinch zoom makes a part of the page.
 */
function shownOf(scroller: HTMLElement): Area {
  const box = scroller.getBoundingClientRect();
  const style = getComputedStyle(scroller);
  // The mask's last stop, in px as the browser computes it.
  const fade = /([\d.]+)px\)$/.exec(style.maskImage || style.webkitMaskImage);
  const screen = window.visualViewport;
  const left = screen?.offsetLeft ?? 0;
  const top = screen?.offsetTop ?? 0;
  return {
    top: Math.max(top, box.top + (fade ? Number.parseFloat(fade[1]!) : 0)),
    right: Math.min(screen ? left + screen.width : Infinity, box.right),
    bottom: Math.min(screen ? top + screen.height : Infinity, box.bottom),
    left: Math.max(left, box.left),
  };
}

/** Whether an area, grown by a margin, overlaps another. */
const meets = (area: Area, other: Area, by = 0) =>
  area.bottom + by > other.top &&
  area.top - by < other.bottom &&
  area.right + by > other.left &&
  area.left - by < other.right;

// Include a view on either side for controls outside their message's box.
// Reading a rectangle for every button in the chat forces even offscreen
// messages to lay out as the pointer passes over each reply.
function* nearMessages(scroller: HTMLElement, shown: Area, selector: string) {
  const column = scroller.querySelector(".transcript-inner");
  if (!column) {
    yield* scroller.querySelectorAll(selector);
    return;
  }
  const extra = Math.max(TOUCH_REACH, shown.bottom - shown.top);
  const rows = column.children;
  for (let i = rowAtEdge(rows, shown.top - extra); i < rows.length; i++) {
    const row = rows[i]!;
    if (row.getBoundingClientRect().top > shown.bottom + extra) break;
    if (row.matches(selector)) yield row;
    yield* row.querySelectorAll(selector);
  }
}

/**
 * What takes a touch where a transcript shows while a bar shows, the bar's own buttons apart: the
 * touch area of each control there that takes the pointer, and what is drawn over the transcript:
 * Jump to latest, a thread, the header and the strip.
 */
function takenIn(scroller: HTMLElement, shown: Area, toolbar: HTMLElement): Area[] {
  const conversation = scroller.closest(".conversation") ?? scroller;
  const taken: Area[] = [];
  const selector = `${CONTROLS}, iframe`;
  const outside = conversation.querySelectorAll(`:is(${selector}):not(.transcript *)`);
  for (const each of [...outside, ...nearMessages(scroller, shown, selector)]) {
    if (toolbar.contains(each) || each.closest("details:not([open]) > :not(summary)")) continue;
    const box = each.getBoundingClientRect();
    // Only a control whose touch area can reach where the transcript shows has its style read.
    if (!box.width || !meets(box, shown, TOUCH_REACH)) continue;
    const style = getComputedStyle(each);
    if (style.pointerEvents === "none" || style.visibility !== "visible") continue;
    const areas = style.display === "inline" ? each.getClientRects() : [touchArea(each)];
    for (const area of areas) if (meets(area, shown)) taken.push(area);
  }
  const over = conversation.querySelectorAll(":scope > .status-strip-detail");
  for (const each of [...(scroller.parentElement?.children ?? []), ...over])
    if (each !== scroller) taken.push(each.getBoundingClientRect());
  return taken;
}

type Placement = { top: number; left: number };

/** A file as a message with only files draws it: its row, a document's card, a page, a picture. */
const FILE_ROW = ".bot-file, .bot-document, .inline-delivery, .picture";

// A paragraph or heading can leave space beside its last line. Lists, tables and code own
// their whole box, including the space between their words.
function replyAreas(bubble: HTMLElement): DOMRect[] {
  const range = document.createRange();
  const areas: DOMRect[] = [];
  for (const block of (bubble.querySelector(".md") ?? bubble).children) {
    if (/^(P|H[1-6])$/.test(block.tagName)) {
      range.selectNodeContents(block);
      for (const line of range.getClientRects()) areas.push(line);
    } else areas.push(block.getBoundingClientRect());
  }
  return areas;
}

/** Find the closest free origin along the preferred column or the edges of the blocked areas. */
function nearestFree(
  preferred: Placement,
  leftmost: number,
  rightmost: number,
  first: number,
  last: number,
  blocked: Area[],
): Placement | undefined {
  if (first > last) return;
  const columns = new Set([
    preferred.left,
    leftmost,
    rightmost,
    ...blocked.flatMap(({ left, right }) => [left, right]),
  ]);
  const bands = [...blocked].sort((a, b) => a.top - b.top);
  let best: Placement | undefined;
  let distance = Infinity;
  for (const left of columns) {
    if (left < leftmost || left > rightmost) continue;
    let start = first;
    const consider = (end: number) => {
      if (start > end) return;
      const top = Math.min(end, Math.max(start, preferred.top));
      const away = Math.abs(top - preferred.top) + Math.abs(left - preferred.left);
      if (away >= distance) return;
      best = { top, left };
      distance = away;
    };
    for (const band of bands) {
      if (band.top >= last) break;
      if (left <= band.left || left >= band.right || band.bottom <= start) continue;
      consider(band.top);
      start = band.bottom;
      if (start > last) break;
    }
    consider(last);
  }
  return best;
}

/** Said, and shown under the reply for a moment. */
const ANSWER_SAVED = "Answer saved. It's in Search, under Saved.";
const SAVED_NOTE_MS = 4000;

/**
 * React, reply and more, shown beside a message while it is hovered, while focus is in
 * them, or after a touch and hold. One tab stop: Left and Right move between them. A message with
 * only files (`message` null) has more alone, and a touch and hold on a file opens its menu.
 */
export function MessageActions({
  id,
  message,
  unitRef,
  inside,
}: {
  /** The message's id, or its files' (`MessageFiles.key`). */
  id: string;
  message: MessageRef | null;
  unitRef: RefObject<HTMLDivElement | null>;
  inside: boolean;
}) {
  const turnRef = unitRef;
  const filesOnly = message === null;
  const role = message?.role ?? "assistant";
  const files = useMessageFiles(id);
  const env = useMessageEnv();
  const reads = useWholeReadsContext();
  const bridge = useBridge();
  const [menu, setMenu] = useState<null | "react" | "more">(null);
  const [saveNote, setSaveNote] = useState<null | "saved" | "failed">(null);
  useEffect(() => {
    if (saveNote !== "saved") return;
    const timer = setTimeout(() => setSaveNote(null), SAVED_NOTE_MS);
    return () => clearTimeout(timer);
  }, [saveNote]);
  const [place, setPlace] = useState<Placement | null>(null);
  const [held, setHeld] = useState(false);
  const [hovered, setHovered] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const reactRef = useRef<HTMLButtonElement>(null);
  const moreRef = useRef<HTMLButtonElement>(null);
  const [current, setCurrent] = useState(0);
  /** The button whose menu is open, for focus to go back to. */
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  /** The file the pointer, the finger or focus was last on, which the bar of files stands by. */
  const row = useRef<Element | null>(null);

  // Beside the message's bubble: to its right for the bot's, to its left for yours.
  const measure = useCallback(() => {
    const turn = turnRef.current;
    const toolbar = bar.current;
    if (!turn || !toolbar) return;
    const turnBox = turn.getBoundingClientRect();
    if (filesOnly) {
      const file = row.current?.isConnected ? row.current : turn.querySelector(FILE_ROW);
      if (!file) return;
      const box = file.getBoundingClientRect();
      const top = box.top - turnBox.top;
      const beside = box.right - turnBox.left + 6;
      // Beside the file, or on its top right corner where the column has no room for that.
      setPlace(
        beside + toolbar.offsetWidth <= turnBox.width
          ? { top, left: beside }
          : {
              top: top - toolbar.offsetHeight / 2,
              left: box.right - turnBox.left - toolbar.offsetWidth,
            },
      );
      return;
    }
    // A message with a byline, as a brief's name and time over its title: at the right end of
    // that row, which keeps room for them (brief.css), wherever the row is scrolled.
    const byline = turn.querySelector<HTMLElement>("[data-byline]");
    if (byline) {
      const row = byline.getBoundingClientRect();
      setPlace({
        top: row.top + (row.height - toolbar.offsetHeight) / 2 - turnBox.top,
        left: row.right - turnBox.left - toolbar.offsetWidth,
      });
      return;
    }
    const bubbles = turn.querySelectorAll<HTMLElement>(".msg > .bubble");
    const bubble = bubbles[bubbles.length - 1];
    if (!bubble) return;
    const box = bubble.getBoundingClientRect();
    const words = role === "user" ? [] : replyAreas(bubble);
    // A bot's bubble fills the column, even when its words leave room beside them.
    const end = words.reduce((right, area) => Math.max(right, area.right), box.left);
    const edge = end > box.left ? Math.min(end, box.right) : box.right;
    const width = toolbar.offsetWidth;
    const height = toolbar.offsetHeight;
    // A mouse on a touch screen still gets the larger hit areas. Leave another 2 px because
    // the browser can give a touch within a pixel of an edge to what lies past it.
    const touched = turn.dataset.touchActions === "true";
    const scroller = touched || role !== "user" ? turn.closest<HTMLElement>(".transcript") : null;
    const shown = scroller ? shownOf(scroller) : null;
    const reach = scroller ? reachPast(toolbar) : 0;
    const first = shown ? shown.top + reach + 2 - turnBox.top : -Infinity;
    const last = shown ? shown.bottom - reach - 2 - height - turnBox.top : Infinity;
    const left = role === "user" ? box.left - turnBox.left - width - 6 : edge - turnBox.left + 6;
    const max = turnBox.width - width;
    const leftmost = shown ? Math.max(0, shown.left + reach + 2 - turnBox.left) : 0;
    const screenRight = shown ? shown.right - reach - 2 - width - turnBox.left : max;
    const rightmost = Math.min(max, screenRight);
    const room = left >= leftmost && left <= rightmost;
    const top = box.top - turnBox.top;
    const corner = Math.max(
      leftmost,
      Math.min(rightmost, role === "user" ? box.left - turnBox.left : edge - turnBox.left - width),
    );
    // A reply can carry controls outside its bubble, including a page's Expand and Restart.
    const block = (area: Area, margin: number) => ({
      top: area.top - turnBox.top - height - margin,
      right: area.right - turnBox.left + margin,
      bottom: area.bottom - turnBox.top + margin,
      left: area.left - turnBox.left - width - margin,
    });
    const controls =
      scroller && shown
        ? takenIn(scroller, shown, toolbar).map((area) => block(area, reach + 2))
        : [];
    const blocked = [...controls];
    // Your files sit above your words: the bar goes where it covers none of them.
    if (role === "user")
      for (const each of turn.querySelectorAll(".sent-files > *"))
        blocked.push(block(each.getBoundingClientRect(), 0));
    // The messages after this one, which room left under it moves down.
    const after: Area[] = [];
    if (role !== "user" && scroller && shown) {
      for (const each of nearMessages(scroller, shown, ".msg > .bubble, .bot-files")) {
        const bounds = each.getBoundingClientRect();
        if (!meets(bounds, shown)) continue;
        if (each === bubble && words.length) {
          for (const line of words) if (meets(line, shown)) blocked.push(block(line, 0));
        } else blocked.push(block(bounds, 0));
        if (
          !turn.contains(each) &&
          turn.compareDocumentPosition(each) & Node.DOCUMENT_POSITION_FOLLOWING
        )
          after.push(blocked.at(-1)!);
      }
    }
    const nudged = Math.min(last, Math.max(first, top));
    const above = top - height - 4;
    // Under the bubble: its reactions and replies link, as far as a touch on them reaches. As in
    // takenIn, only one whose touch area can reach where the transcript shows has its style read.
    let under = box.bottom;
    if (touched && shown)
      for (const each of turn.querySelectorAll(CONTROLS)) {
        const at = each.getBoundingClientRect();
        if (toolbar.contains(each) || at.top < box.bottom || !meets(at, shown, TOUCH_REACH))
          continue;
        under = Math.max(under, touchArea(each).bottom);
      }
    const lowest = under - turnBox.top + (touched ? reach + 2 : 0);
    const kept = Number.parseFloat(turn.style.paddingBottom) || 0;
    const below = { top: Math.max(lowest, turnBox.height - kept), left: corner };
    const places = [
      ...(room
        ? [
            { top, left },
            { top: nudged, left },
          ]
        : []),
      // A bot's reply spans the column, so above it is the message before: below it, past its
      // reactions, beside the line of its actions. Flush with the message, so a mouse moving down
      // to the bar never leaves it.
      ...(role === "user" ? [] : [below]),
      { top: above, left: corner },
      { top: box.bottom - turnBox.top + 4, left: corner },
      { top: lowest, left: corner },
      { top: nudged, left: corner },
    ];
    const shows = ({ top }: Placement) => top >= first && top <= last;
    const clear = (place: Placement, areas: Area[]) =>
      areas.every(
        ({ top, right, bottom, left }) =>
          place.top <= top || place.top >= bottom || place.left <= left || place.left >= right,
      );
    const fits = (place: Placement) => shows(place) && clear(place, blocked);
    const free = places.find(fits);
    // A short reply with the next message right under it, as a progress bubble on a phone: room
    // under it for the bar, while the bar shows, moves the next message out of its way.
    const pushed = after.filter((area) => !clear(below, [area]));
    if (
      !free &&
      pushed.length &&
      shows(below) &&
      clear(
        below,
        blocked.filter((area) => !after.includes(area)),
      )
    ) {
      // A multi-line reply can leave room beside a heading or short line. Use a gap
      // inside this reply before moving the next message to fit the toolbar.
      const within = nearestFree(
        below,
        leftmost,
        rightmost,
        Math.max(first, top),
        Math.min(last, box.bottom - turnBox.top - height),
        blocked,
      );
      if (within) {
        setPlace(within);
        return;
      }
      turn.style.paddingBottom = `${kept + Math.max(...pushed.map((area) => below.top - area.top))}px`;
      setPlace(below);
      return;
    }
    // On a narrow screen the gap beside a wrapped line can include the column's padding.
    const right = role === "user" ? rightmost : screenRight;
    setPlace(
      free ??
        nearestFree(places[0]!, leftmost, right, first, last, blocked) ??
        // Even when words fill the view, a control must still take the pointer.
        (role === "user"
          ? (places.find(shows) ?? places[0]!)
          : (nearestFree(places[0]!, leftmost, right, first, last, controls) ?? below)),
    );
  }, [turnRef, role, filesOnly]);

  // Placing the bar measures nearby controls. Coalesce requests from the
  // observers below so they measure those controls just once per frame.
  const frame = useRef<number | null>(null);
  const placeSoon = useCallback(() => {
    if (frame.current !== null) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = null;
      measure();
    });
  }, [measure]);
  useEffect(
    () => () => {
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      frame.current = null;
    },
    [],
  );

  // A bar is placed again while it shows when its width changes, as when write access comes or
  // goes, and when its message's size does, as when reactions come under the bubble. It shows
  // while the stylesheet lets it take the pointer.
  const showing = hovered || inside || held || menu !== null;
  useEffect(() => {
    if (!showing) return;
    const toolbar = bar.current;
    const turn = turnRef.current;
    if (!toolbar) return;
    const observer = new ResizeObserver(() => {
      if (getComputedStyle(toolbar).pointerEvents !== "none") placeSoon();
    });
    observer.observe(toolbar);
    if (turn) observer.observe(turn);
    return () => {
      observer.disconnect();
      turn?.style.removeProperty("padding-bottom");
    };
  }, [showing, turnRef, placeSoon]);

  // Scrolling can make room below a tall reply without resizing it or moving the
  // pointer off it. Only track a bar the pointer has already brought up.
  useEffect(() => {
    if (!hovered || filesOnly || role !== "assistant") return;
    const transcript = turnRef.current?.closest(".transcript");
    if (!transcript) return;
    transcript.addEventListener("scroll", placeSoon);
    return () => transcript.removeEventListener("scroll", placeSoon);
  }, [hovered, filesOnly, role, turnRef, placeSoon]);

  // A finger's bar is placed again when what is drawn over the transcript comes, goes or changes
  // size: Jump to latest when a reply comes, and the status strip, which widens the transcript's
  // mask without resizing it, when the connection drops. Also when the transcript's view or its
  // content changes size, as when a reply under the message grows, and when a pinch zoom moves
  // or resizes what shows on the screen.
  useEffect(() => {
    const transcript = held ? turnRef.current?.closest(".transcript") : null;
    const wrap = transcript?.parentElement;
    if (!transcript || !wrap) return;
    const parents = new Set([wrap, transcript.closest(".conversation") ?? wrap]);
    const resized = new ResizeObserver(placeSoon);
    // Each one is measured once when watched, so one that comes places the bar again.
    const watch = () => {
      resized.disconnect();
      if (transcript.firstElementChild) resized.observe(transcript.firstElementChild);
      for (const parent of parents) for (const each of parent.children) resized.observe(each);
    };
    const changed = new MutationObserver(watch);
    for (const parent of parents) changed.observe(parent, { childList: true });
    watch();
    const screen = window.visualViewport;
    screen?.addEventListener("scroll", placeSoon);
    screen?.addEventListener("resize", placeSoon);
    return () => {
      changed.disconnect();
      resized.disconnect();
      screen?.removeEventListener("scroll", placeSoon);
      screen?.removeEventListener("resize", placeSoon);
    };
  }, [held, turnRef, placeSoon]);

  // After the commit: the turn's own ref is set only once its children's layout effects ran.
  useEffect(() => {
    const turn = turnRef.current;
    if (!turn) return;
    // A mouse, or a pen above the screen, shows the actions while it is over the message: set here,
    // since a tap leaves :hover behind, and a touch screen in tablet mode can report no hover with
    // a mouse attached.
    const hovering = (event: PointerEvent) =>
      event.pointerType === "mouse" || (event.pointerType === "pen" && event.buttons === 0);
    // Loading older messages can put a new reply under a stationary pointer. Wait for
    // movement before showing its actions so their space cannot shift the reading line.
    const onHover = (event: PointerEvent) => {
      if (!hovering(event)) return;
      const file = filesOnly ? (event.target as Element).closest(FILE_ROW) : null;
      // The bar of files goes along to the file the mouse is on.
      const another = file !== null && file !== row.current;
      if (another) row.current = file;
      if (!another && turn.dataset.hover) return;
      measure();
      turn.dataset.hover = "true";
      setHovered(true);
    };
    const onFocus = (event: FocusEvent) => {
      const file = (event.target as Element).closest(FILE_ROW);
      if (file) row.current = file;
    };
    if (filesOnly) turn.addEventListener("focusin", onFocus);
    // A finger lifting is no mouse leaving: a mouse still over the message keeps the actions.
    const onLeave = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      delete turn.dataset.hover;
      setHovered(false);
    };
    turn.addEventListener("pointermove", onHover);
    turn.addEventListener("pointerleave", onLeave);
    // Touch and hold on the message shows its actions; a tap elsewhere hides them. The finger that
    // starts it owns the gesture until it lifts or the browser takes it, which is how WebKit on iOS
    // hands a touch to a long press of its own: it cancels the pointer, with no contextmenu.
    let owner: number | null = null;
    let gesture: AbortController | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let start = { x: 0, y: 0, top: 0 };
    // The press that opened a file's menu has yet to end: its click opens no file.
    let spent = false;
    // Ends the wait, not the gesture: the text stays unselectable until the finger lifts.
    const stop = () => {
      if (timer) clearTimeout(timer);
      timer = null;
    };
    // Holding a reading line across a reflow can round the scroll offset by
    // a fraction of a pixel without the message moving under the finger.
    const moved = () => Math.abs(turn.getBoundingClientRect().top - start.top) >= 1;
    const open = () => {
      stop();
      // The transcript can scroll before its scroll event comes: a message that moved opens nothing.
      if (moved()) return;
      // Size the bar for the finger before measuring it, even on a laptop with a mouse.
      turn.dataset.touchActions = "true";
      measure();
      setHeld(true);
      if (!filesOnly) return;
      spent = true;
      setTrigger(moreRef.current);
      setMenu("more");
    };
    const onClick = (event: MouseEvent) => {
      if (!spent) return;
      spent = false;
      event.preventDefault();
      event.stopPropagation();
    };
    // Any later press, or a key, is its own.
    const onNext = () => (spent = false);
    if (filesOnly) {
      turn.addEventListener("click", onClick, true);
      document.addEventListener("pointerdown", onNext, true);
      document.addEventListener("keydown", onNext, true);
    }
    const end = () => {
      stop();
      gesture?.abort();
      gesture = null;
      owner = null;
      delete turn.dataset.touching;
    };
    // A second finger anywhere ends the wait.
    const onOther = (event: PointerEvent) => {
      if (event.pointerType === "touch" && event.pointerId !== owner) stop();
    };
    // A held finger always drifts a little; only a move past the slop ends the wait.
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== owner) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > LONG_PRESS_SLOP) stop();
    };
    const onEnd = (event: PointerEvent) => {
      if (event.pointerId === owner) end();
    };
    // The message moving under the finger, as when the transcript scrolls, ends the wait.
    const onScroll = () => {
      if (moved()) stop();
    };
    // Chromium's own long press, its contextmenu, can come while this one waits: it opens the
    // actions at once, and Chromium's menu, which would cover them, stays shut. A right-click
    // meanwhile is the mouse's own, and leaves both alone.
    const onMenu = (event: MouseEvent) => {
      if ((event as PointerEvent).pointerType !== "touch") return;
      if (!turn.contains(event.target as Node)) return;
      event.preventDefault();
      // A picture has a menu of its own for this: held, a file opens its message's.
      if (filesOnly) event.stopPropagation();
      if (timer) open();
    };
    const onDown = (event: PointerEvent) => {
      if (event.pointerType !== "touch") return;
      delete turn.dataset.hover;
      setHovered(false);
      // A second finger is no touch and hold, nor the start of one.
      if (owner !== null || !event.isPrimary) return;
      const at = event.target as Element;
      // A picture opened large, or its menu, is its own.
      if (filesOnly && at.closest("dialog, [role='menu']")) return;
      const file = filesOnly ? at.closest(FILE_ROW) : null;
      if (file) row.current = file;
      else if (at.closest(".msg-actions, button, a, summary")) return;
      owner = event.pointerId;
      start = { x: event.clientX, y: event.clientY, top: turn.getBoundingClientRect().top };
      // Until the finger lifts, so the system's own long press, which can come later than this
      // one, neither selects the text nor shows its callout. More has Copy text.
      turn.dataset.touching = "true";
      timer = setTimeout(open, LONG_PRESS_MS);
      // On the document: the finger's later events can land outside the message, as when the
      // text it went down on is replaced and the browser lets go of it.
      gesture = new AbortController();
      const options = { capture: true, signal: gesture.signal };
      document.addEventListener("pointerdown", onOther, options);
      document.addEventListener("pointermove", onMove, options);
      document.addEventListener("pointerup", onEnd, options);
      document.addEventListener("pointercancel", onEnd, options);
      document.addEventListener("lostpointercapture", onEnd, options);
      document.addEventListener("scroll", onScroll, options);
      document.addEventListener("contextmenu", onMenu, options);
    };
    turn.addEventListener("pointerdown", onDown);
    return () => {
      end();
      turn.removeEventListener("pointermove", onHover);
      turn.removeEventListener("pointerleave", onLeave);
      turn.removeEventListener("pointerdown", onDown);
      turn.removeEventListener("focusin", onFocus);
      turn.removeEventListener("click", onClick, true);
      document.removeEventListener("pointerdown", onNext, true);
      document.removeEventListener("keydown", onNext, true);
    };
  }, [turnRef, measure, filesOnly]);

  useEffect(() => {
    if (!held) {
      const turn = turnRef.current;
      if (!turn?.dataset.touchActions) return;
      delete turn.dataset.touchActions;
      // A mouse still over the message, or focus in the bar, keeps it shown: at its usual place.
      if (bar.current && getComputedStyle(bar.current).pointerEvents !== "none") measure();
      return;
    }
    const onDown = (event: PointerEvent) => {
      if (!turnRef.current?.contains(event.target as Node)) setHeld(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [held, turnRef, measure]);

  // On a narrow screen the bar can stand so far right that its menu would pass the screen's edge.
  useLayoutEffect(() => {
    if (menu === null) return;
    const opened = bar.current?.querySelector<HTMLElement>(".msg-actions-menu");
    if (!opened) return;
    opened.style.left = "";
    const past = opened.getBoundingClientRect().right + 8 - document.documentElement.clientWidth;
    if (past > 0) opened.style.left = `${-past}px`;
  }, [menu, place]);

  if (!env || (filesOnly && !files)) return null;
  const messageId = id;
  const answers = env.canOperate && !filesOnly;
  const reacts = env.canReact && !filesOnly;
  const order = [...(reacts ? ["react"] : []), ...(answers ? ["reply"] : []), "more"];
  // The tab stop stays on a button that is there when write access comes or goes.
  const at = Math.min(current, order.length - 1);
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const next = (at + (event.key === "ArrowRight" ? 1 : -1) + order.length) % order.length;
    setCurrent(next);
    event.currentTarget.querySelectorAll<HTMLButtonElement>(":scope > button")[next]?.focus();
  };
  const tab = (name: string) => (inside && order.indexOf(name) === at ? 0 : -1);
  const whose = role === "user" ? messageOfWords(message ?? {}) : `${env.botName}'s message`;

  const reactEntries: MenuEntry[] = REACTIONS.map(({ emoji, name }) => ({
    kind: "item",
    label: `${emoji} ${name}`,
    onSelect: () => {
      setMenu(null);
      reactRef.current?.focus();
      const mine = env.reactions?.[messageId]?.some((each) => each.emoji === emoji && each.mine);
      void bridge
        .invoke({ type: "setReaction", key: env.taskKey, messageId, emoji, remove: mine === true })
        .then(
          () => env.announce(reactionSaid(emoji, mine === true)),
          (error: unknown) => env.announce(reactionRefused(error)),
        );
    },
  }));
  const copy = async (text: string, what: string, html?: string | null) => {
    env.announce((await copyText(text, html)) === "copied" ? `Copied ${what}` : "Couldn't copy.");
  };
  // A message drawn in part is read whole first; one that can't be is said, and nothing is copied.
  const copyWhole = (of: MessageRef) =>
    wholeMessageText(of, reads).then(
      (text) => {
        const words = wordsToCopy(text);
        // Comments are shown as typed, so with them it goes as plain text alone.
        if (of.comments?.length)
          return copy([...of.comments, ...(words.trim() ? [words] : [])].join("\n\n"), "text");
        return copy(
          words,
          "text",
          htmlOfMarkdown(
            text,
            of.role === "user" ? typedMarkup() : readReplyTags,
            of.role === "user",
            true,
          ),
        );
      },
      (error: unknown) =>
        env.announce(`${CUT_WORDS.copyFailed} ${error instanceof Error ? error.message : error}`),
    );
  const more = (label: string, act: () => void): MenuEntry => ({
    kind: "item",
    label,
    onSelect: () => {
      setMenu(null);
      moreRef.current?.focus();
      act();
    },
  });
  // A touch has nothing to point with: who gave each reaction stands in the menu there.
  const touch =
    typeof document !== "undefined" && document.documentElement.dataset.input === "touch";
  const givers = message && touch ? badgesOf(message, env).filter(({ others }) => others) : [];
  const { makeRoutine } = env;
  const filesOf = message?.routineFiles ? messageId : undefined;
  const forRoutine = filesOf === undefined || env.keepsFiles ? message?.routine : undefined;
  const saved: MenuEntry[] = [];
  if (menu === "more" && message?.role === "assistant" && message.text.trim()) {
    const state = bridge.getState();
    const { connection } = state;
    const chat = state.transcripts[env.taskKey];
    const item = chat?.items.find((each) => each.messageId === messageId);
    if (
      savedViewer(state) &&
      connection.canOperate &&
      chat?.status === "ready" &&
      !chat.behind &&
      item?.answerToSave &&
      (item.runId === undefined ||
        chat.runs.some((run) => run.id === item.runId && run.state === "completed"))
    ) {
      const { gatewayId, target, hello } = connection;
      saved.push(
        more("Save answer", () => {
          setSaveNote(null);
          void bridge
            .invoke({
              type: "saveAnswer",
              stamp: { gatewayId, target, hello },
              messageId,
              saved: true,
            })
            .then(
              () => {
                setSaveNote("saved");
                env.announce(ANSWER_SAVED);
              },
              () => setSaveNote("failed"),
            );
        }),
      );
    }
  }
  const moreEntries: MenuEntry[] = [
    ...givers.map((each) => ({ kind: "line" as const, text: reactionName(each, false) })),
    ...(givers.length > 0 ? [{ kind: "rule" as const }] : []),
    ...(message
      ? [
          ...(env.replies?.has(messageId)
            ? [more(BRANCH_TASK, () => void env.branch?.(messageId))]
            : []),
          ...(message.text.trim() || message.comments?.length || message.cut
            ? [more("Copy text", () => void copyWhole(message))]
            : []),
          ...saved,
          ...(forRoutine !== undefined && makeRoutine
            ? [more(MAKE_ROUTINE, () => makeRoutine(forRoutine, filesOf))]
            : []),
          more("Copy message ID", () => void copy(messageId, "message ID")),
        ]
      : []),
    ...(files ? [more(saveFilesWord(files.count), files.save)] : []),
  ];

  const actions = (
    <div
      ref={bar}
      className="msg-actions"
      role="toolbar"
      aria-label={`Actions for ${whose}`}
      data-side={filesOnly ? "files" : role === "user" ? "user" : "bot"}
      data-open={held || menu !== null ? "true" : undefined}
      data-testid="message-actions"
      style={place ? { top: place.top, left: place.left } : undefined}
      onFocus={measure}
      onKeyDown={onKey}
    >
      {reacts && (
        <button
          ref={reactRef}
          type="button"
          className="icon-button"
          aria-label={`Add a reaction to ${whose}`}
          title="Add a reaction"
          aria-haspopup="menu"
          aria-expanded={menu === "react"}
          tabIndex={tab("react")}
          onClick={(event) => {
            setTrigger(event.currentTarget);
            setMenu(menu === "react" ? null : "react");
          }}
        >
          <SmileIcon />
        </button>
      )}
      {answers && (
        <button
          type="button"
          className="icon-button"
          aria-label={`Reply in a thread to ${whose}`}
          title="Reply in a thread"
          tabIndex={tab("reply")}
          onClick={(event) => env.openThread(messageId, event.currentTarget)}
        >
          <ReplyIcon />
        </button>
      )}
      <button
        ref={moreRef}
        type="button"
        className="icon-button"
        aria-label={`More for ${whose}`}
        title="More"
        aria-haspopup="menu"
        aria-expanded={menu === "more"}
        tabIndex={tab("more")}
        onClick={(event) => {
          setTrigger(event.currentTarget);
          setMenu(menu === "more" ? null : "more");
        }}
      >
        <MoreIcon />
      </button>
      {menu && (
        <Menu
          label={menu === "react" ? "Add a reaction" : "More"}
          className="msg-actions-menu"
          entries={menu === "react" ? reactEntries : moreEntries}
          trigger={trigger}
          onClose={(refocus) => {
            if (refocus) trigger?.focus();
            setMenu(null);
            if (filesOnly) setHeld(false);
          }}
        />
      )}
    </div>
  );
  return (
    <>
      {actions}
      {saveNote === "saved" && (
        <p className="load-note" data-tone="quiet" aria-hidden="true">
          {ANSWER_SAVED}
        </p>
      )}
      {saveNote === "failed" && (
        <p className="load-note" role="alert">
          Couldn't save this answer.
        </p>
      )}
    </>
  );
}

/**
 * The reactions drawn as badges. A draft's card shows its discard reaction as its state, not as a
 * badge; only where it draws.
 */
function badgesOf(message: MessageRef, env: Pick<MessageControls, "reactions">): MessageReaction[] {
  const card = drawsDraftCard(message);
  return (env.reactions?.[message.messageId] ?? []).filter(
    (reaction) => reaction.emoji !== DRAFT_DISCARD_EMOJI || !card,
  );
}

/**
 * Puts who gave a reaction below the badges, or above them where the chat ends too soon for it, once
 * a badge the keyboard came to is scrolled into view.
 */
function placeTip({ currentTarget: badge }: { currentTarget: HTMLElement }) {
  requestAnimationFrame(() => {
    const tip = badge.querySelector<HTMLElement>(".reaction-tip");
    const scroller = badge.closest<HTMLElement>(".transcript");
    if (!tip || !scroller) return;
    const under = badge.parentElement!.getBoundingClientRect().bottom + 8 + tip.offsetHeight;
    tip.toggleAttribute("data-below", under <= shownOf(scroller).bottom);
  });
}

/** The reactions on a message, as small emoji badges under it. */
function Reactions({ message, inside }: { message: MessageRef; inside: boolean }) {
  const env = useMessageEnv();
  const bridge = useBridge();
  if (!env) return null;
  const messageId = message.messageId;
  const list = badgesOf(message, env);
  if (list.length === 0) return null;
  return (
    <div
      className="reactions"
      data-side={message.role === "user" ? "user" : "bot"}
      data-testid="reactions"
      role="group"
      aria-label="Reactions"
    >
      {list.map((reaction) => {
        const name = reactionName(reaction, env.canReact === true);
        const badge = (
          <>
            <span aria-hidden="true">{reaction.emoji}</span>
            <span aria-hidden="true">{reaction.count}</span>
            {reaction.others && (
              <span className="reaction-tip" aria-hidden="true">
                {name}
              </span>
            )}
          </>
        );
        return env.canReact ? (
          <button
            key={reaction.emoji}
            type="button"
            className="reaction"
            aria-pressed={reaction.mine}
            aria-label={name}
            // Who gave it shows on keyboard focus too, which a title doesn't.
            title={reaction.others ? undefined : name}
            tabIndex={inside ? 0 : -1}
            data-testid="reaction"
            onPointerEnter={placeTip}
            onFocus={placeTip}
            onClick={() =>
              void bridge
                .invoke({
                  type: "setReaction",
                  key: env.taskKey,
                  messageId,
                  emoji: reaction.emoji,
                  remove: reaction.mine,
                })
                .then(
                  () => env.announce(reactionSaid(reaction.emoji, reaction.mine)),
                  (error: unknown) => env.announce(reactionRefused(error)),
                )
            }
          >
            {badge}
          </button>
        ) : (
          <span
            key={reaction.emoji}
            className="reaction"
            role="img"
            aria-label={name}
            // Nothing to press, but the keyboard comes to it for who gave it.
            tabIndex={reaction.others && (inside ? 0 : -1)}
            data-testid="reaction"
            onPointerEnter={placeTip}
            onFocus={placeTip}
          >
            {badge}
          </span>
        );
      })}
    </div>
  );
}

/** Whether the gateway has an outgoing message: it answered that it took it. */
const accepted = (message: OutgoingMessage) =>
  message.status === "sent" || message.status === "unconfirmed";

type Replies = {
  // Each with its cut mark (#1257): a reply drawn in part says so in the thread too.
  history: Array<
    {
      key: string;
      role: "user" | "assistant";
      text: string;
      cut?: CutRef | undefined;
    } & Sent
  >;
  pending: OutgoingMessage[];
  count: number;
};

// All the links under messages and the open thread read the same immutable snapshot.
// Index it once, without keeping a chat alive after it closes.
const repliesByTranscript = new WeakMap<Transcript, Map<string, Replies>>();

function threadsOf(transcript: Transcript) {
  const cached = repliesByTranscript.get(transcript);
  if (cached) return cached;
  const threads = new Map<string, Replies>();
  const thread = (id: string) => {
    let replies = threads.get(id);
    if (!replies) {
      replies = { history: [], pending: [], count: 0 };
      threads.set(id, replies);
    }
    return replies;
  };
  const hidden = saidErrorRows(transcript);
  for (const item of transcript.items) {
    if (hidden.has(item.id)) continue;
    if (item.role === "user" && item.replyTo)
      thread(item.replyTo.id).history.push({
        key: item.id,
        role: "user",
        text: itemText(item),
        from: item.from,
        via: item.via,
        writerUnknown: item.writerUnknown,
        cut: userCut(item),
      });
    if (item.role !== "assistant") continue;
    item.blocks.forEach((block, index) => {
      if (block.kind === "text" && block.replyToId != null)
        thread(block.replyToId).history.push({
          key: `${item.id}:${index}`,
          role: "assistant",
          text: block.text,
          cut: cutOf(item, index),
        });
    });
  }
  for (const message of transcript.outbox)
    if (message.replyToId != null && message.status !== "cancelled" && message.status !== "handled")
      thread(message.replyToId).pending.push(message);
  for (const replies of threads.values())
    replies.count = replies.history.length + replies.pending.filter(accepted).length;
  repliesByTranscript.set(transcript, threads);
  return threads;
}

/** In writing order, only the bubbles that name this message. Only accepted sends count. */
export function repliesTo(transcript: Transcript, messageId: string): Replies {
  return threadsOf(transcript).get(messageId) ?? { history: [], pending: [], count: 0 };
}

/** "1 reply", "3 replies". */
const repliesWord = (count: number) => (count === 1 ? "1 reply" : `${count} replies`);

/**
 * The message a reply names, as a reply's reference gives it when the loaded history does not
 * show it: the gateway's preview of its text and its sender.
 */
function referenced(transcript: Transcript, messageId: string) {
  for (const item of transcript.items)
    if (item.replyTo?.id === messageId && item.replyTo.text !== null) return item.replyTo;
  return null;
}

/** Above a reply: what it answers. It opens the thread on that message. */
export function ReplyQuote({ item }: { item: TranscriptItem }) {
  const env = useMessages();
  if (!env || !item.replyTo) return null;
  const { id, text, sender } = item.replyTo;
  // Open when the message is shown, or when the gateway gave its text with the reference.
  const open = messageOf(env.transcript, id) !== null || text !== null;
  const words = replyQuoteWords({ text, sender });
  return (
    <button
      type="button"
      className="reply-quote"
      data-side={item.role === "user" ? "user" : "bot"}
      data-testid="reply-quote"
      disabled={!open}
      aria-label={replyLineName(words, open)}
      onClick={(event) => env.openThread(id, event.currentTarget)}
    >
      <ReplyIcon />
      <span>{words}</span>
    </button>
  );
}

/**
 * Above the person's answer to a bot's question: the question, as one muted line in a reply's
 * place, cut with an ellipsis. Pressed, it shows the whole question; pressed again, one line.
 */
export function QuestionQuote({ item }: { item: TranscriptItem }) {
  const [open, setOpen] = useState(false);
  if (!item.answers) return null;
  const question = wordsShown(item.answers.question);
  return (
    <button
      type="button"
      className="reply-quote"
      data-side="user"
      data-testid="question-quote"
      data-open={open || undefined}
      aria-expanded={open}
      aria-label={questionQuoteWords(question)}
      onClick={() => setOpen((was) => !was)}
    >
      <ReplyIcon />
      <span>{question}</span>
    </button>
  );
}

/** Under a message that has replies: how many, opening its thread. */
function RepliesLink({ message, inside }: { message: MessageRef; inside: boolean }) {
  const env = useMessageEnv();
  const count = useContext(RepliesContext)?.get(message.messageId)?.count;
  if (!env || !count) return null;
  const messageId = message.messageId;
  return (
    <button
      type="button"
      className="replies-link"
      data-side={message.role === "user" ? "user" : "bot"}
      data-testid="replies-link"
      tabIndex={inside ? 0 : -1}
      onClick={(event) => env.openThread(messageId, event.currentTarget)}
    >
      {repliesWord(count)}
    </button>
  );
}

type ReplyReceipt = Pick<OutgoingMessage, "id" | "mode" | "runId">;

/** Keep all live receipts and the newest sends missing from the outbox, up to its own limit. */
export function reconcileReplyReceipts(
  receipts: Map<string, ReplyReceipt>,
  transcript: Pick<Transcript, "outbox" | "items">,
): string[] {
  const delivered: string[] = [];
  const absent: string[] = [];
  for (const [id, previous] of receipts) {
    const outgoing = transcript.outbox.find((message) => message.id === id);
    const receipt = outgoing ? { id, mode: outgoing.mode, runId: outgoing.runId } : previous;
    // The outbox can drop a reply before history arrives. Only its gateway key proves delivery.
    if (transcript.items.some((item) => namesOutgoing(item.idempotencyKey ?? null, receipt))) {
      receipts.delete(id);
      delivered.push(id);
    } else if (outgoing) {
      receipts.set(id, receipt);
    } else {
      absent.push(id);
    }
  }
  for (const id of absent.slice(0, Math.max(0, absent.length - MAX_OUTBOX))) receipts.delete(id);
  return delivered;
}

// A refused send can put words back after the thread has closed and reopened.
const threadListeners = new Set<() => void>();
function onThreadDraft(listener: () => void) {
  threadListeners.add(listener);
  return () => threadListeners.delete(listener);
}

/**
 * A message and its replies, with a field to reply from. The gateway keeps no thread, so it is
 * assembled here from its own reply references and nothing else: the message, then each row
 * history marks as a reply to it (yours, or a bot's bubble the gateway delivered as one). A reply on
 * its way shows as the main composer shows it: held, queued, not sent, failed or sent, with the
 * same recovery.
 */
export function ThreadView({
  draftKey,
  messageId,
  onClose,
}: {
  draftKey: string;
  messageId: string;
  onClose: () => void;
}) {
  const env = useMessages();
  const bridge = useBridge();
  const workMachines = useClawtrateSelector((state) => state.workMachines);
  const runsHeld = useClawtrateSelector((state) => state.runsHeld === true);
  const waitingApart = useWaitingApart(env?.taskKey);
  const text = useSyncExternalStore(onThreadDraft, () => readDraft(draftKey));
  const setText = (next: string | ((current: string) => string)) => {
    writeDraft(draftKey, typeof next === "string" ? next : next(readDraft(draftKey)));
    threadListeners.forEach((listener) => listener());
  };
  // As the message box does (#5864): on an engine a reply is kept until it is there, and asked for
  // as its thread is opened after the app ended.
  const engine = draftKey.startsWith('["engine:');
  const why = useWhyBack(draftKey);
  /** A reply that didn't go is ahead of anything typed since, as it was pressed `at`, with why. */
  const putBack = useCallback(
    (at: number, words: string, said: Omit<Why, "id"> | null, mark: (draft: string) => void) => {
      const back = cameBack(draftKey, { at, text: words }, readDraft(draftKey)).text;
      mark(back);
      writeDraft(draftKey, back);
      threadListeners.forEach((listener) => listener());
      if (said) sayWhy(draftKey, said);
    },
    [draftKey],
  );
  const [taskKey, online] = [env?.taskKey, env?.connected === true];
  useEffect(() => {
    if (!engine || taskKey === undefined) return;
    const ask = ({ id }: KeptSend) => bridge.invoke({ type: "findSent", key: taskKey, sendId: id });
    const settle = (send: KeptSend, became: Became, _behind: boolean, mark: MarkReturn) => {
      // Ended before the box was emptied: its words are there still.
      const there = !send.emptied && readDraft(draftKey).startsWith(send.text);
      if (became.found !== "sent") {
        const why = send.said ?? whyCameBack(became);
        if (alreadyBack(send, readDraft(draftKey))) {
          if (
            !whyBack(draftKey).some(
              (line) => line.title === why.title && line.reason === why.reason,
            )
          )
            sayWhy(draftKey, why);
        } else if (there) sayWhy(draftKey, why);
        else putBack(send.at, send.text, why, (draft) => mark(draft, why));
      } else if (there) {
        writeDraft(draftKey, withoutSent(draftKey, send.text));
        threadListeners.forEach((listener) => listener());
      }
      return null;
    };
    const stored = () => writeDraft(draftKey, readDraft(draftKey));
    return recoverSends([draftKey], online, ask, settle, stored);
  }, [engine, online, taskKey, draftKey, bridge, putBack]);
  const [errors, setErrors] = useState<Record<string, string | null>>({});
  const error = errors[draftKey];
  const setError = (next: string | null) => setErrors((all) => ({ ...all, [draftKey]: next }));
  const field = useRef<HTMLTextAreaElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const writable = env?.canOperate;
  useEffect(() => {
    // With no field to reply from (a read-only connection), the thread itself takes focus, so
    // Escape reaches it. Write access ending removes the field, and the focus it held with it.
    (field.current ?? panel.current)?.focus();
  }, [messageId, writable]);
  /** The replies sent from here that history does not hold yet, as the outbox last showed each. */
  const sent = useRef(new Map<string, ReplyReceipt>());
  const [added, setAdded] = useState(0);
  /** By thread, as the errors are: a reply refused at the bot's weekly limit, its words back. */
  const [limits, setLimits] = useState<Record<string, AtWeekLimit | null>>({});
  const atLimit = limits[draftKey];
  const setAtLimit = (next: AtWeekLimit | null) =>
    setLimits((all) => ({ ...all, [draftKey]: next }));
  const watched = env?.transcript;
  const announce = env?.announce;
  useEffect(() => {
    if (!watched || !announce) return;
    reconcileReplyReceipts(sent.current, watched).forEach(() => announce("Reply sent"));
  }, [watched, announce, added]);
  const reads = useWholeReadsContext();
  const rootCut = watched ? messageOf(watched, messageId)?.cut : undefined;
  // Replying to a message drawn in part reads it whole first, once: a failure is said under it.
  useEffect(() => {
    if (rootCut && reads && reads.get(rootCut.itemId) === undefined)
      void reads.read(rootCut.itemId).catch(() => {});
  }, [rootCut?.itemId]); // eslint-disable-line react-hooks/exhaustive-deps
  // At its end the thread follows what is added; scrolled up, the reader keeps their place.
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(false);
  const followTop = useRef<number | null>(null);
  const [press] = useState(pressPlace);
  const toEnd = useCallback(() => {
    const element = scroller.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
    followTop.current = element.scrollTop;
  }, []);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    following.current =
      element.scrollHeight - element.scrollTop - element.clientHeight < NEAR_BOTTOM_PX;
    followTop.current = following.current ? element.scrollTop : null;
  }, [messageId]);
  // The browser reports a scroll a frame late, so an update can arrive before it. A view moved up
  // from where the end was put was scrolled away by the reader, and onScroll will stop following
  // it: so does this, instead of pulling it back (#3489).
  const follow = useCallback(() => {
    const element = scroller.current;
    if (!element || press.holding()) return;
    if (
      followTop.current !== null &&
      followTop.current - element.scrollTop >= 1 &&
      element.scrollHeight - element.scrollTop - element.clientHeight >= 1
    ) {
      following.current = false;
      followTop.current = null;
      return;
    }
    toEnd();
  }, [toEnd, press]);
  useHoldPlace(scroller, following, followTop, follow, press);
  const lastTop = useRef(0);
  const onScroll = () => {
    const element = scroller.current!;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    // Less than a pixel from where the end was put is rounding or a bounce: any more is the
    // reader's, and stops following however near the end it leaves them. Only a scroll down
    // that reaches the end follows it again, not the end coming to the reader (#3489).
    const kept =
      following.current && followTop.current !== null && followTop.current - element.scrollTop < 1;
    const down = element.scrollTop > lastTop.current;
    lastTop.current = element.scrollTop;
    if (kept && distance > 1 && !press.holding()) return toEnd();
    following.current = kept || (distance < 1 && down);
    followTop.current = following.current ? element.scrollTop : null;
  };
  const waitsFor = useWaitsFor(env?.transcript, !env?.connected || !!env.task?.teamChat);
  if (!env) return null;
  const transcript = env.transcript;
  const root = messageOf(transcript, messageId);
  const reference = root ? null : referenced(transcript, messageId);
  const { history, pending, count } = repliesTo(transcript, messageId);
  const run = currentRun(transcript);
  const stopping = run?.state === "stopping";
  const asking = questionPending(transcript, run);
  const send = async (pastWeek = false) => {
    const body = sentText([], text);
    if (!body) return;
    const [sendId, pressed] = [newSendId(), Date.now()];
    const none = { handTo: null, chips: [], tasks: [], files: [], quotes: [] };
    const kept = engine ? keepSend(draftKey, { id: sendId, at: pressed, text, ...none }) : null;
    endWhy(draftKey);
    setText("");
    kept?.emptied();
    setError(null);
    setAtLimit(null);
    // The reply sent goes to the end, wherever the reader was, and the end is followed from there.
    following.current = true;
    toEnd();
    try {
      const answer = await bridge.invoke({
        type: "sendMessage",
        key: env.taskKey,
        text: body,
        mode: "auto",
        attachmentIds: [],
        replyToId: messageId,
        ...(engine && { sendId }),
        ...(kept?.kept() && { kept: true as const }),
        ...(pastWeek && { pastWeekLimit: true as const }),
      });
      sent.current.set(answer.messageId, { id: answer.messageId, mode: "new", runId: null });
      setAdded((count) => count + 1);
    } catch (failure) {
      // The engine took it, or its chat was deleted meanwhile: nothing comes back.
      if (unansweredSend(failure) || kept?.dropped()) return;
      // The browser lost its host, which may have it: it is asked for once that is back.
      const cut = failure instanceof HostReplyLost;
      if (cut && kept?.leaves()) return;
      const reason = failure instanceof Error ? failure.message : String(failure);
      const refused = refusedWeekLimit(failure);
      const title = unsureSend(failure)
        ? UNCONFIRMED
        : takenBackSend(failure)
          ? TAKEN_BACK
          : "Couldn't send this reply:";
      const said = cut ? CAME_BACK.unsure : { title, reason: reason || null };
      putBack(pressed, text, refused ? null : said, (draft) => kept?.returning(draft, said));
      // As on recovery, try again once the copy beside the draft has freed its space.
      if (kept && unkeptDrafts().get(draftKey) === Infinity) {
        kept.settled();
        writeDraft(draftKey, readDraft(draftKey));
      }
      if (refused) setAtLimit({ refused, reason });
    } finally {
      kept?.settled();
    }
  };
  const line = (
    item: {
      role: string;
      text: string;
      author?: string;
      cut?: CutRef | undefined;
    } & Sent,
    key: string,
  ) => {
    const role = item.role === "user" ? "user" : "assistant";
    const inBubble = (words: ReactNode) => <div className="bubble">{words}</div>;
    return (
      <div
        className="thread-msg"
        data-role={item.role}
        key={key}
        // Not a transcript id, and with no trailing `:n`, which `itemIdentity` reads as a page place.
        data-item={`${key}@thread`}
        data-testid="thread-message"
      >
        <p className="thread-author">
          {item.author ?? (role === "user" ? quotedAs(item) : env.botName)}
        </p>
        <MessageWords text={item.text} person={role === "user"} bubble={inBubble}>
          {role === "user" ? (
            <PersonText text={item.text} cut={item.cut} bubble={inBubble} />
          ) : (
            inBubble(<CutMarkdown text={item.text} cut={item.cut} role={role} />)
          )}
        </MessageWords>
        <CutNotice text={item.text} cut={item.cut} role={role} />
      </div>
    );
  };
  const act = (action: () => unknown) => {
    const result = action();
    if (result instanceof Promise) result.catch(() => {});
    field.current?.focus();
  };
  return (
    <div
      ref={panel}
      className="thread"
      tabIndex={-1}
      role="dialog"
      aria-label="Thread"
      data-testid="thread"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          // An input method's Escape ends its suggestion, not the thread (#7272).
          if (!composing(event)) onClose();
        }
      }}
    >
      <div className="thread-head">
        <h2>Thread</h2>
        <button
          type="button"
          className="icon-button"
          aria-label="Close the thread"
          title="Close the thread"
          onClick={onClose}
        >
          <CloseIcon />
        </button>
      </div>
      <div
        ref={scroller}
        className="thread-body"
        tabIndex={0}
        role="region"
        aria-label="Messages in the thread"
        onScroll={onScroll}
      >
        <div>
          {root ? (
            line(root, "root")
          ) : reference ? (
            line(
              { role: "reference", text: reference.text!, author: reference.sender ?? "A message" },
              "root",
            )
          ) : (
            <p className="raw-state">This message is no longer in the loaded history.</p>
          )}
          <p className="thread-count" data-testid="thread-count">
            {count === 0 ? "No replies yet" : repliesWord(count)}
          </p>
          {history.map((reply) => line(reply, reply.key))}
          {pending.map((message, index) =>
            shelfMessages({ ...transcript, outbox: [message] }).length > 0 ? (
              <ShelfRow
                key={message.id}
                message={message}
                by={namedAfter(message, pending[index - 1])}
                closed={!env.canOperate}
                machines={workMachines}
                runsHeld={runsHeld}
                waitsFor={waitsFor}
                taskKey={env.taskKey}
                stopping={stopping}
                asking={asking}
                steers={run?.steerable !== false && waitingApart?.includes(message.id) !== true}
                act={act}
                onTakenBack={(back) =>
                  setText((current) => (current.trim() ? `${current}\n${back.text}` : back.text))
                }
                onNotice={(notice) => setError(`${notice.title} ${notice.reason ?? ""}`.trim())}
              />
            ) : (
              <OutgoingBubble
                key={message.id}
                message={message}
                taskKey={env.taskKey}
                connected={env.connected}
              />
            ),
          )}
        </div>
      </div>
      {env.canOperate && (
        <div className="thread-reply">
          {error && (
            <p className="thread-error" role="alert">
              Couldn't send this reply: {error}
            </p>
          )}
          {why.map(({ id, title, reason }) => (
            <p className="thread-error" role="alert" key={id}>
              {title} {reason}
            </p>
          ))}
          {atLimit && (
            <WeekLimitRefusal
              key={draftKey}
              at={atLimit}
              title="Couldn't send this reply."
              disabled={!env.connected || !text.trim()}
              announce={env.announce}
              fallbackFocus={field}
              onSend={() => {
                field.current?.focus();
                void send(true);
              }}
              onOver={() => setAtLimit(null)}
            />
          )}
          <div className="thread-field">
            <textarea
              ref={field}
              rows={1}
              value={text}
              placeholder="Reply…"
              aria-label="Reply in this thread"
              data-testid="thread-input"
              data-keeps-words=""
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || composing(event)) return;
                event.preventDefault();
                // A held key sends nothing (#5578), such as words that came back refused.
                if (!event.repeat) void send();
              }}
            />
            <button
              type="button"
              className="icon-button send-button"
              aria-label="Send reply"
              title="Send reply"
              disabled={!text.trim()}
              onClick={() => void send()}
            >
              <ArrowUpIcon />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

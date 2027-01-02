// Touching and holding a message in a task's chat (F-067's reply, F-243, F-283): the system's
// context menu (#3417), the bubble lifted as its preview, headed by when the message was stored,
// with Reply, React, Copy, Select Text and Make routine as presentation/message-actions.ts orders
// them; React is a submenu of the desktop's reactions (VoiceOver's React, a sheet of them). Under
// the message, its reactions as small badges with their counts: pressing one adds yours or takes
// yours away, and a refused one goes back, with the gateway's words. Above a reply, the line naming
// what it answers, from any device; above the composer, the bar naming the message being replied
// to, with Clear. Your messages read their ">" lines as block quotes (F-260). VoiceOver has the
// menu's choices as custom actions on the message. The system opens no menu for a hold the
// conversation scrolled during; a link in the bubble keeps its own touch and hold, and file rows
// their presses. A choice acts only where it was made: once the chat has gone or left the front, or
// one that writes once the connection no longer does or isn't known to be with the gateway the chat
// was opened on, it does nothing. Copy and Select Text read a shortened message on request. A reply
// names the same bubble, with the excerpt the composer already shows.
import {
  DRAFT_DISCARD_EMOJI,
  draftDiscarded,
  GATEWAY_CUT_NOTE,
  gatewayStamp,
  readsRightToLeft,
  sameStamp,
  unansweredSend,
  WHOLE_READ_TASK_CHANGED,
  type ConnectionState,
  type GatewayStamp,
  type Transcript,
} from "@clawtrate/core";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  Keyboard,
  Pressable,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { inlineText, sentThreadLinks, shownSource } from "../markdown.ts";
import { draftKey } from "../drafts.ts";
import { SECRET_IN_BOX } from "../question-drafts.ts";
import type { ChatShownRow } from "../presentation/questions.ts";
import {
  CUT_WORDS,
  messageOf,
  REACTIONS,
  reactionName,
  reactionRefused,
  reactionSaid,
  questionQuoteWords,
  replyQuoteWords,
  branchReplies,
  routineWords,
  wholeMessageText,
} from "../../../../packages/ui/src/message-words.ts";
import { wordsToCopy } from "../../../../packages/ui/src/words-to-copy.ts";
import { quotedAs } from "../../../../packages/ui/src/whose.ts";
import { elsewhere, refusalWords, sendWait, waitWords } from "../presentation/composer.ts";
import { useView } from "../../../../packages/ui/src/actions/view-state.ts";
import { addQuote, bringBack, quotesAt } from "../../../../packages/ui/src/quotes.ts";
import { passageRange, quickSendOffered, QUOTE_WORDS, type Passage } from "../reply-quotes.ts";
import { GATEWAY_APPEARANCE } from "../presentation/gateway-state.ts";
import { createLast, useCurrent } from "../presentation/kept.ts";
import { incomingMessageOf, wholeIncomingText } from "../presentation/messaged.ts";
import { ThreadLine } from "./ThreadLink.tsx";
import { ThreadLinksContext } from "../thread-links.ts";
import {
  MESSAGE_ACTION_WORDS as W,
  messageActions,
  messageMenu,
  messageTime,
  outboxQuoteWords,
  quoteParts,
  reactsIn,
  replyingTo,
  replyQuoteInside,
  replyTarget,
  shownReactions,
  withQuote,
  type MessageAction,
  type PendingReaction,
  type ReplyTarget,
} from "../presentation/message-actions.ts";
import { reactionBadges } from "../presentation/draft-card.ts";
import { replyThreads, threadRowWords } from "../presentation/reply-thread.ts";
import { Markdown } from "./Markdown.tsx";
import {
  HeldPress,
  HeldText,
  ReplyThread,
  useHeldText,
  type Press,
  type Spoken,
} from "../screens/ReplyThread.tsx";
export { useHeldPress, useHeldText } from "../screens/ReplyThread.tsx";
export { HeldContent } from "./Markdown.tsx";
import { VerticalBarHost } from "./VerticalBar.tsx";
import { ChatMenuButton, HeldMenu } from "./ChatMenuButton.tsx";
import type { MenuActions } from "../presentation/chat-menu.ts";
import { InlineQuoteBar, passageFill } from "./ReplyQuotes.tsx";
import { useRuntime } from "../runtime.ts";
import { copyAndSay, SelectText } from "../screens/SelectText.tsx";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { CheckIcon, ChevronIcon, CloseIcon, CopyIcon } from "./icons.tsx";
import { RIGHT_TO_LEFT, Txt, foldState } from "./ui.tsx";

/** How long a finger holds a message before its menu opens, as iOS's own long press. */
export const HOLD_MS = 500;

/**
 * What the messages of a task's chat act in (`useMessageActions`): one object while the chat is
 * open, whose fields are the chat's last draw (`createCurrent`), so a message kept from an earlier
 * draw reads, and acts on, the chat as it is now, and holds nothing of it as it was.
 */
export type MessageEnv = {
  taskKey: string;
  transcript: Transcript;
  botName: string;
  /** The connection writes: Reply, React and Add to Chat can be offered. */
  writes: boolean;
  /** The composer can show what a reply answers: Reply can be offered. */
  replies: boolean;
  /** How many times the conversation has scrolled: a hold it scrolled during opens nothing. */
  scrolls: () => number;
  reply: (target: ReplyTarget) => void;
  openThread: (messageId: string) => void;
  threads: ReturnType<typeof replyThreads>;
  /**
   * What each reply sent from here names, by its message's id in the outbox: the bubble it was
   * chosen on as Send was pressed, of a row that shows several, for the line above it there.
   */
  quoted: ReadonlyMap<string, ReplyTarget>;
  copy: (messageId: string, text: string, bubbleKey?: string) => void;
  canReadWhole: boolean;
  /** Whether a bot reply can offer Quote on an in-place text selection (#5845). */
  canQuote: boolean;
  /** Opens the in-place quote comment card while highlighting the chosen passage in the reply. */
  quotePassage: (
    messageId: string,
    bubbleKey: string | undefined,
    text: string,
    passage: Passage,
  ) => void;
  select: (messageId: string, text: string, bubbleKey?: string) => void;
  selectIncoming: (itemId: string, text: string) => void;
  branch?: ((messageId: string) => Promise<void>) | undefined;
  repliesToBranch?: ReadonlySet<string> | undefined;
  makeRoutine?: ((words: string) => void) | undefined;
  /** Show the system's sheet, titled when `title` isn't empty; a choice acts only where opened. */
  sheet: (title: string, choices: SheetChoice[]) => void;
  /** A write may go now, as a sheet's choice that writes would: a reaction's badge pressed. */
  writable: () => boolean;
  /** The chat is still here and in front, as a choice that only reads needs. */
  shown: () => boolean;
  /**
   * The same object while what a message draws from this is the same: the bot's name, whether
   * the connection writes, the reactions, and the replies chosen here. A message is drawn again
   * only when this or its row changes (`Chat`).
   */
  drawn: object;
};

/** A choice in a sheet: its words, whether it writes, and what it does. */
type SheetChoice = { label: string; writes: boolean; act: () => void };

type ReadResult = { text: string; failure?: string };
type MessageRead = {
  visit: object;
  current: () => boolean;
  shownStart: () => string;
  read: () => Promise<ReadResult | null>;
};
type Selection = {
  draft: string;
  messageId: string;
  bubbleKey?: string | undefined;
  incoming?: boolean;
  result: ReadResult | null;
  whole?: MessageRead;
};
type InlineQuote = {
  draft: string;
  messageId: string;
  bubbleKey?: string | undefined;
  passage: Passage;
  mark: { start: number; end: number } | null;
  sends: boolean;
};

const say = (words: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });

/**
 * A task's chat's message actions: what its messages act in, the message being replied to, and
 * the Select Text sheet. Both belong to the composer's draft (`Drafts.place`), one task on one
 * gateway: chosen for another, they are not this one's, so moving to another task or gateway
 * drops them, as leaving the chat does, and Add to Chat writes only into the draft it was opened
 * for. The words of a draft stay (`drafts.ts`).
 */
export function useMessageActions({
  tightQuote,
  taskKey,
  transcript,
  botName,
  writes,
  connection,
  opened,
  covered,
  replies,
  composer,
  branched,
  makeRoutine,
}: {
  tightQuote: boolean;
  taskKey: string;
  transcript: Transcript | undefined;
  botName: string;
  writes: boolean;
  /** Make routine's, where this person may make a routine for the chat's bot. */
  makeRoutine?: ((words: string) => void) | undefined;
  /**
   * The composer can show a reply's parent: not while a question's answer bar or Answer holds its
   * top, where a reply would go unseen or be sent as the answer.
   */
  replies: boolean;
  /** The chat has its message box, for Add to Chat and Quote: not in someone else's chat. */
  composer: boolean;
  branched?: ((key: string) => void) | undefined;
  /** The connection, whose gateway the composer's draft belongs to, and whether it takes quotes. */
  connection: Pick<ConnectionState, "gatewayId" | "target" | "status" | "replyQuotes">;
  /** The gateway the chat was opened on (`useOpenedOn`): the one its sheets act on. */
  opened: GatewayStamp;
  covered: boolean;
}) {
  const { client, drafts, attached, redact, redactExcerpt, send, engine } = useRuntime();
  const { scheme } = useTheme();
  const scrolls = useRef(0);
  // Where the chat is now, for a sheet whose choice comes later; whether it is still here; and
  // whether a sheet is open.
  const [lastVisit] = useState(() => createLast<object>());
  const visit = lastVisit(
    [taskKey, covered, connection.target, connection.gatewayId, transcript?.sessionId],
    () => ({}),
  );
  const [replying, setReplying] = useState<{ draft: string; target: ReplyTarget } | null>(null);
  const [quoting, setQuoting] = useState<InlineQuote | null>(null);
  const where = {
    taskKey,
    connection,
    transcript,
    opened,
    writes,
    replies,
    composer,
    replying,
    scheme,
    covered,
    visit,
  };
  const latest = useRef(where);
  const [selecting, setSelecting] = useState<Selection | null>(null);
  const mounted = useRef(false);
  // The owner of this chat's sheets: putting them away never closes the task list's.
  const owner = useRef({});
  const dismiss = () => dismissSheet(owner.current);
  // During the commit, so a sheet's choice made before the passive effects run sees this one.
  useLayoutEffect(() => {
    latest.current = where;
  });
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      dismiss();
    };
  }, []);
  // Another gateway is named than the one the chat was opened on, or the transcript is gone and
  // with it what a choice acts in (`useCurrent`): an open sheet goes. A reconnect whose gateway
  // hasn't said who it is yet closes nothing.
  const left = elsewhere(opened, gatewayStamp(connection)) || !transcript;
  useEffect(() => {
    if (left) dismiss();
  }, [left]);
  /**
   * The chat is still here and in front; a choice that writes also needs the gateway the sheet
   * opened on, named, and write still held. Copy and Select Text only take words on screen.
   */
  const still = (at: { taskKey: string; stamp: GatewayStamp }, write: boolean) => {
    const now = latest.current;
    return (
      mounted.current &&
      AppState.currentState === "active" &&
      now.taskKey === at.taskKey &&
      (!write ||
        (now.writes &&
          sameStamp(at.stamp, now.opened) &&
          sameStamp(at.stamp, gatewayStamp(now.connection))))
    );
  };
  const sheet = (title: string, choices: SheetChoice[]) => {
    const now = latest.current;
    const at = { taskKey: now.taskKey, stamp: now.opened };
    showSheet(
      owner.current,
      {
        ...(title ? { title } : {}),
        options: [...choices.map((choice) => choice.label), W.cancel],
        cancelButtonIndex: choices.length,
        userInterfaceStyle: now.scheme,
      },
      (index) => {
        const choice = choices[index];
        if (choice && still(at, choice.writes)) choice.act();
      },
    );
  };
  const items = transcript?.items;
  const outbox = transcript?.outbox;
  const [lastThreads] = useState(() => createLast<ReturnType<typeof replyThreads>>());
  const threads = lastThreads([items, outbox], () => replyThreads(items ?? [], outbox ?? []));
  const [thread, setThread] = useState<{
    id: string;
    taskKey: string;
    sessionId: Transcript["sessionId"];
  } | null>(null);
  // The loaded thread stays readable while the same target identifies itself again.
  const openThread =
    thread?.taskKey === taskKey && thread.sessionId === transcript?.sessionId && !left && !covered
      ? thread
      : null;
  if (thread && !openThread) setThread(null);
  const sameGateway = sameStamp(opened, gatewayStamp(connection));
  const copyInFlight = useRef<object | null>(null);
  const [copying, setCopying] = useState<object | null>(null);
  const [quoted, setQuoted] = useState<ReadonlyMap<string, ReplyTarget>>(() => new Map());
  // A reply's chosen bubble goes with its message, once that has left the outbox.
  const wanted = (id: string) => !!transcript?.outbox.some((each) => each.id === id);
  if (![...quoted.keys()].every(wanted))
    setQuoted(new Map([...quoted].filter(([id]) => wanted(id))));
  // The composer's draft, where the chat is now; asked only while a reply or the sheet is open.
  const here = (at = { connection, taskKey }) => drafts.place(at.connection, at.taskKey).key;
  const canQuote = writes && composer && Boolean(connection.replyQuotes);
  const staleSelection =
    selecting !== null &&
    (!transcript ||
      !(selecting.incoming
        ? incomingMessageOf(transcript, selecting.messageId)
        : messageOf(transcript, selecting.messageId, selecting.bubbleKey)) ||
      (selecting.whole !== undefined && selecting.whole.visit !== visit));
  if (staleSelection) setSelecting(null);
  const staleQuoting =
    quoting !== null &&
    (!canQuote ||
      covered ||
      left ||
      !transcript ||
      quoting.draft !== here() ||
      messageOf(transcript, quoting.messageId, quoting.bubbleKey)?.role !== "assistant");
  if (staleQuoting) setQuoting(null);
  const open = selecting && !staleSelection && selecting.draft === here() ? selecting : null;
  const openQuote = quoting && !staleQuoting ? quoting : null;
  const retry = open?.whole;

  const messageAtPress = (
    messageId: string,
    bubbleKey: string | undefined,
    lookup: typeof messageOf | typeof incomingMessageOf = messageOf,
  ) => {
    const at = latest.current;
    const state = client.store.get();
    const live = state.transcripts[at.taskKey];
    if (
      !at.transcript ||
      !live ||
      live.sessionId !== at.transcript.sessionId ||
      elsewhere(at.opened, gatewayStamp(state.connection)) ||
      !lookup(live, messageId, bubbleKey)
    )
      return null;
    return lookup(at.transcript, messageId, bubbleKey);
  };

  const prepareRead = (
    messageId: string,
    bubbleText: string,
    bubbleKey: string | undefined,
    priority?: "low",
    incoming?: boolean,
  ): MessageRead | { text: string } | null => {
    const at = latest.current;
    const lookup = incoming ? incomingMessageOf : messageOf;
    const message = messageAtPress(messageId, bubbleKey, lookup);
    if (!message) return null;
    if (!message.cut) return { text: shownSource(bubbleText, redact) };
    const cut = message.cut;
    const shownStart = () => {
      const marker = cut.clipped && bubbleText.endsWith(GATEWAY_CUT_NOTE) ? GATEWAY_CUT_NOTE : "";
      const text = bubbleText.slice(0, bubbleText.length - marker.length);
      return shownSource(redactExcerpt(text) + marker, redact);
    };
    const matches = (transcript: Transcript | undefined) => {
      if (transcript === undefined || transcript.sessionId !== at.transcript?.sessionId)
        return false;
      if (transcript === at.transcript) return true;
      const shown = lookup(transcript, messageId, bubbleKey);
      return (
        shown?.role === message.role &&
        shown.text === message.text &&
        shown.cut?.itemId === cut.itemId &&
        shown.cut.messageId === cut.messageId &&
        shown.cut.clipped === cut.clipped
      );
    };
    const current = () => {
      const now = latest.current;
      // The store can move before the chat draws its next snapshot.
      const state = client.store.get();
      return (
        still({ taskKey: at.taskKey, stamp: at.opened }, false) &&
        now.visit === at.visit &&
        !now.covered &&
        sameStamp(at.opened, gatewayStamp(now.connection)) &&
        sameStamp(at.opened, gatewayStamp(state.connection)) &&
        matches(now.transcript) &&
        matches(state.transcripts[at.taskKey])
      );
    };
    return {
      visit: at.visit,
      current,
      shownStart,
      read: async () => {
        if (!current()) return null;
        try {
          const reads = {
            engine,
            read: (itemId: string) =>
              send({
                type: "readHistoryItem",
                key: at.taskKey,
                itemId,
                ...(priority ? { priority } : {}),
              }),
          };
          const text =
            message.role === "incoming"
              ? await wholeIncomingText(message, reads)
              : await wholeMessageText(message, reads);
          return current() ? { text: shownSource(text, redact) } : null;
        } catch (error: unknown) {
          const reason = error instanceof Error ? error.message : String(error);
          if (!current() || reason === WHOLE_READ_TASK_CHANGED) return null;
          return { text: shownStart(), failure: refusalWords(reason, redact) };
        }
      },
    };
  };

  const copy = async (messageId: string, text: string, bubbleKey?: string) => {
    const whole = prepareRead(messageId, text, bubbleKey);
    if (!whole) return;
    if ("text" in whole) return copyAndSay(wordsToCopy(whole.text));
    if (copyInFlight.current === whole.visit) return;
    if (!whole.current()) {
      if (connection.gatewayId === null && !left && !covered) say(GATEWAY_APPEARANCE.idle.label);
      return;
    }
    copyInFlight.current = whole.visit;
    setCopying(whole.visit);
    say(W.reading);
    try {
      const result = await whole.read();
      if (!result || !whole.current()) return;
      if (result.failure === undefined) {
        await copyAndSay(wordsToCopy(result.text));
      } else {
        const failure = `${CUT_WORDS.copyFailed} ${result.failure} ${CUT_WORDS.notice}`;
        say(failure);
        sheet(failure, [
          {
            label: W.copyShown,
            writes: false,
            act: () => {
              if (whole.current()) void copyAndSay(wordsToCopy(whole.shownStart()), W.copiedShown);
            },
          },
        ]);
      }
    } finally {
      if (copyInFlight.current === whole.visit) {
        copyInFlight.current = null;
        if (mounted.current) setCopying(null);
      }
    }
  };

  const readSelection = (selection: Selection, whole: MessageRead) => {
    const pending = { ...selection, result: null, whole };
    setSelecting(pending);
    void whole.read().then((result) => {
      if (mounted.current)
        setSelecting((now) => (now === pending ? (result ? { ...now, result } : null) : now));
    });
  };
  const select = (messageId: string, text: string, bubbleKey?: string, incoming = false) => {
    const draft = here(latest.current);
    const whole = prepareRead(messageId, text, bubbleKey, undefined, incoming);
    if (!whole) return;
    const selection = { draft, messageId, bubbleKey, incoming, result: null };
    if ("text" in whole) setSelecting({ ...selection, result: whole });
    else if (whole.current()) readSelection(selection, whole);
  };
  // Quote (#3224, #5845): a bot's reply, on an engine that takes quotes, in a chat with its box.
  const makeQuoteOps = (draft: string, messageId: string) => {
    const place = { gatewayId: connection.gatewayId, taskKey };
    const reply = (passage: Passage, comment: string) => ({
      messageId,
      at: passage.at,
      text: passage.text,
      comment,
      ...(passage.cut && { cut: true }),
    });
    const quoteOf = (passage: Passage, comment: string) => ({
      title: botName,
      where: null,
      text: passage.text,
      cut: passage.cut,
      reply: { messageId, at: passage.at, comment },
    });
    const add = (passage: Passage, comment: string) =>
      addQuote(place, quoteOf(passage, comment)) === "added";
    return {
      bot: redact(botName),
      offersSend: () =>
        quickSendOffered({
          text: drafts.get(draft),
          files: attached.get(draft).length,
          chip: drafts.chip(draft) !== null,
          taskKeys: drafts.taskKeys(draft).length,
          quotes: quotesAt(place).length,
          replying: replying?.draft === draft,
        }),
      onAdd: (passage: Passage, comment: string) =>
        drafts.secret(draft) ? SECRET_IN_BOX : add(passage, comment) ? null : QUOTE_WORDS.full,
      // A quote left unsent waits in the box, or over an answer typed for a secret, with the words
      // set aside for that question, to come back with them (#5864, #5923).
      keep: (passage: Passage, comment: string) => {
        drafts.commenting(null);
        const answer = drafts.questionId(draft);
        if (!drafts.secret(draft) || !answer) return void add(passage, comment);
        const aside = withQuote(drafts.aside(draft), passage.text) + comment;
        drafts.set(draft, drafts.get(draft), undefined, undefined, { answer, aside });
      },
      typed: (passage: Passage, comment: string) => {
        const { gatewayId } = place;
        drafts.commenting(
          gatewayId && comment.trim() ? { gatewayId, taskKey } : null,
          quoteOf(passage, comment),
        );
      },
      // Only the passage and its comment go: no words, files or links of the draft. `shown`: the
      // bar or sheet it was sent from is still there to say why it didn't go.
      onSend: async (passage: Passage, comment: string, shown: () => boolean) => {
        const waits = sendWait(opened, client.store.get());
        if (waits) return waitWords(waits, client.store.get().connection);
        if (!still({ taskKey, stamp: opened }, true)) return QUOTE_WORDS.cantSend;
        const quote = reply(passage, comment);
        // Kept as the draft's words until the engine takes it, so iOS ending the app loses none
        // (`drafts.hold`); never over words that came back to the draft meanwhile.
        const held =
          drafts.get(draft) || drafts.chip(draft)
            ? null
            : drafts.hold(draft, withQuote("", passage.text) + comment);
        try {
          const { messageId } = await send({
            type: "sendMessage",
            key: taskKey,
            text: "",
            mode: "auto",
            attachmentIds: [],
            quotes: [quote],
          });
          held?.sent(taskKey, messageId);
          return null;
        } catch (error) {
          // Sent with no answer: it stays in the chat on its way, never offered to go twice.
          if (unansweredSend(error)) {
            held?.went();
            return null;
          }
          held?.release();
          // No bar left to say so: it waits in its own chat's box, as a refused send's quotes do.
          if (!shown()) bringBack(place, [], [{ ...quote, from: botName }]);
          return refusalWords(error, redact);
        }
      },
    };
  };
  const quoteIn = (at: Selection) => {
    const message = transcript && messageOf(transcript, at.messageId, at.bubbleKey);
    if (at.incoming || message?.role !== "assistant" || !canQuote) return null;
    return makeQuoteOps(at.draft, at.messageId);
  };
  const quotePassage = (
    messageId: string,
    bubbleKey: string | undefined,
    text: string,
    passage: Passage,
  ) => {
    const now = latest.current;
    if (!now.writes || !now.composer || !now.connection.replyQuotes || now.covered) return;
    const message = messageAtPress(messageId, bubbleKey);
    if (message?.role !== "assistant") return;
    const draft = here(now);
    const place = { gatewayId: now.connection.gatewayId, taskKey: now.taskKey };
    const sends = quickSendOffered({
      text: drafts.get(draft),
      files: attached.get(draft).length,
      chip: drafts.chip(draft) !== null,
      taskKeys: drafts.taskKeys(draft).length,
      quotes: quotesAt(place).length,
      replying: now.replying?.draft === draft,
    });
    setQuoting({
      draft,
      messageId,
      bubbleKey,
      passage,
      mark: passageRange(text, passage),
      sends,
    });
  };
  const inlineOps = openQuote ? makeQuoteOps(openQuote.draft, openQuote.messageId) : null;
  const [last] = useState(() => createLast<object>());
  const canReadWhole = sameGateway && connection.status === "connected";
  const branching = useRef(false);
  const [lastReplies] = useState(() => createLast<Set<string>>());
  const repliesToBranch =
    branched && transcript && lastReplies([transcript.items], () => branchReplies(transcript));
  const drawn = last(
    [
      botName,
      writes,
      replies,
      canReadWhole,
      canQuote,
      transcript?.reactions,
      quoted,
      !makeRoutine,
      repliesToBranch,
    ],
    () => ({}),
  );
  const env = useCurrent<MessageEnv>(
    transcript
      ? {
          taskKey,
          transcript,
          botName,
          writes,
          replies,
          scrolls: () => scrolls.current,
          reply: (target) => {
            if (latest.current.replies) setReplying({ draft: here(latest.current), target });
          },
          threads,
          openThread: (id) => {
            if (covered || left || !threads.has(id)) return;
            Keyboard.dismiss();
            setThread({ id, taskKey, sessionId: transcript.sessionId });
          },
          quoted,
          copy: (id, text, key) => void copy(id, text, key),
          canReadWhole,
          canQuote,
          quotePassage,
          select,
          selectIncoming: (id, text) => select(id, text, undefined, true),
          makeRoutine,
          branch:
            branched &&
            (async (messageId) => {
              const at = { taskKey, stamp: opened };
              if (branching.current || !still(at, true)) return;
              branching.current = true;
              try {
                const { key } = await send({ type: "branchTask", key: taskKey, messageId });
                if (still(at, false) && latest.current.visit === visit) branched(key);
              } finally {
                branching.current = false;
              }
            }),
          repliesToBranch,
          sheet,
          writable: () => still({ taskKey, stamp: opened }, true),
          shown: () => still({ taskKey, stamp: opened }, false),
          drawn,
        }
      : null,
  );
  return {
    env,
    threads,
    renderThread: (rows: readonly ChatShownRow[]) =>
      openThread && (
        <ReplyThread
          renderMarkdown={(text) => <Markdown text={text} />}
          chatRows={rows}
          taskReadKey={draftKey(opened, taskKey)}
          messageId={openThread.id}
          thread={threads.get(openThread.id)}
          botName={botName}
          connected={connection.status === "connected"}
          hasMore={transcript?.hasMore ?? false}
          prepareRead={
            sameGateway && connection.status === "connected"
              ? (id, text, key) => {
                  const read = prepareRead(id, text, key, "low");
                  return read && "read" in read ? read : null;
                }
              : null
          }
          onClose={() => setThread(null)}
          onReply={
            sameGateway && writes && replies
              ? (target) => {
                  if (
                    latest.current.visit !== visit ||
                    !env?.writable() ||
                    !messageAtPress(target.messageId, undefined)
                  )
                    return;
                  env.reply(target);
                  setThread(null);
                }
              : null
          }
        />
      ),
    /** The message the composer replies to, where the connection writes. */
    replying: writes && replies && replying && replying.draft === here() ? replying.target : null,
    /** A reply went into the outbox as this message, naming what was chosen as Send was pressed. */
    sent: (messageId: string, target: ReplyTarget) =>
      setQuoted((all) => new Map(all).set(messageId, target)),
    /** The conversation scrolled, by the reader or by itself. */
    scrolled: () => {
      scrolls.current += 1;
    },
    /** Clear the reply; with an id, only if it still names that message. */
    clearReply: (messageId?: string) =>
      setReplying((now) =>
        messageId === undefined || now?.target.messageId === messageId ? null : now,
      ),
    copying: copying === visit && !left,
    /** Highlighted passage in the conversation while the in-place quote bar is open (#5845). */
    quotingMark:
      openQuote && openQuote.mark
        ? { messageId: openQuote.messageId, range: openQuote.mark }
        : null,
    /** In-place quote comment card docked above the keyboard while the passage stays highlighted. */
    inlineQuote: openQuote && inlineOps && (
      <InlineQuoteBar
        key={`${openQuote.messageId}:${openQuote.passage.at}:${openQuote.passage.text.length}`}
        short={tightQuote}
        bot={inlineOps.bot}
        passage={openQuote.passage}
        sends={openQuote.sends}
        canUse={() => !!messageAtPress(openQuote.messageId, openQuote.bubbleKey)}
        onAdd={(comment) => inlineOps.onAdd(openQuote.passage, comment)}
        onKeep={(comment) => inlineOps.keep(openQuote.passage, comment)}
        onTyped={(comment) => inlineOps.typed(openQuote.passage, comment)}
        onSend={(comment, shown) => inlineOps.onSend(openQuote.passage, comment, shown)}
        onCancel={() => setQuoting(null)}
      />
    ),
    sheet: open && (!open.whole || !left) && (
      <SelectText
        result={open.result}
        whole={open.whole !== undefined}
        canUse={open.whole?.current ?? (() => !!messageAtPress(open.messageId, open.bubbleKey))}
        onRetry={retry && (() => readSelection(open, retry))}
        onAddToChat={
          writes && composer
            ? (words) => {
                if (drafts.secret(open.draft)) return SECRET_IN_BOX;
                drafts.set(open.draft, withQuote(drafts.get(open.draft), words));
                return null;
              }
            : null
        }
        quote={quoteIn(open)}
        onClose={() => setSelecting(null)}
      />
    ),
  };
}

/**
 * A bubble that can be held, drawn with `style`: a message with the gateway's id of its row, in
 * a chat with its transcript. Its reactions come under it. Any other bubble is drawn as it is.
 * `text` is what this bubble shows, which Copy, Select Text and Reply take.
 */
export function HeldMessage(
  props: Omit<Held, "env" | "messageId"> & {
    env: MessageEnv | null | undefined;
    messageId: string | undefined;
  },
) {
  const { env, messageId, testID, style, children } = props;
  if (!env || !messageId)
    return (
      <View testID={testID} style={style}>
        {children}
      </View>
    );
  return <HeldBubble {...props} env={env} messageId={messageId} />;
}

type DraftControls = {
  discarded: boolean;
  busy: boolean;
  change?: ((remove: boolean) => void) | undefined;
};

export const DraftReaction = createContext<DraftControls | undefined>(undefined);

type Held = {
  env: MessageEnv;
  messageId: string;
  bubbleKey?: string;
  text: string;
  /** What a reply names when the message has no words: its files' names. */
  quote?: string;
  /** Its parts keep their own presses and VoiceOver elements, each with the actions: a bot's. */
  parts?: boolean;
  side: "user" | "bot";
  testID: string;
  style: ViewStyle;
  children: ReactNode;
  hasDraft?: boolean;
};

function HeldBubble(props: Held) {
  const {
    env,
    messageId,
    bubbleKey,
    text: bubbleText,
    quote,
    side,
    testID,
    style,
    children,
    hasDraft = false,
  } = props;
  const parts = props.parts ?? side === "bot";
  const { send, redact } = useRuntime();
  const [pending, setPending] = useState<PendingReaction[]>([]);
  const [refused, setRefused] = useState<{ words: string; label: string } | null>(null);
  const counter = useRef(0);
  const writingDraft = useRef(false);
  // What this bubble does as last drawn, for a sheet's choice made after: a reaction added or
  // taken away by what the message shows then, the words Copy takes then.
  const live = useRef<{ act: (action: MessageAction) => void; react: (emoji: string) => void }>(
    null,
  );
  // The task's own entry only: a row id such as "constructor" names none.
  const reactions = env.transcript.reactions;
  const listed =
    reactions && Object.hasOwn(reactions, messageId) ? reactions[messageId] : undefined;
  const shown = shownReactions(listed, pending);
  const reacts = env.writes && reactsIn(env.transcript);
  const item =
    side === "user" && env.makeRoutine
      ? env.transcript.items.find((each) => each.role === "user" && each.messageId === messageId)
      : undefined;
  const routine = item && routineWords(item);
  const actions = messageActions({
    writes: env.writes,
    reacts: reactsIn(env.transcript),
    replies: env.replies,
    words: bubbleText.trim() !== "",
    routine: !!routine,
    branch: side === "bot" && env.repliesToBranch?.has(messageId) === true,
  });
  const text = () => shownSource(bubbleText, redact);

  const react = (
    emoji: string,
    remove = shown.some((reaction) => reaction.emoji === emoji && reaction.mine),
    done?: () => void,
  ) => {
    const id = (counter.current += 1);
    setRefused(null);
    setPending((all) => [...all, { id, emoji, remove }]);
    const settled = () => {
      done?.();
      setPending((all) => all.filter((each) => each.id !== id));
    };
    send({ type: "setReaction", key: env.taskKey, messageId, emoji, remove }).then(
      () => {
        settled();
        say(reactionSaid(emoji, remove));
      },
      (error: unknown) => {
        settled();
        const words = redact(reactionRefused(error));
        setRefused({ words, label: `${W.reactionFailed}. ${words}` });
        say(words);
      },
    );
  };
  const chooseReaction = () =>
    env.sheet(
      "",
      REACTIONS.map(({ emoji, name }) => ({
        label: `${emoji} ${name}`,
        writes: true,
        act: () => live.current?.react(emoji),
      })),
    );
  const changeDraft = (remove: boolean) => {
    if (writingDraft.current || !env.writable()) return;
    writingDraft.current = true;
    react(DRAFT_DISCARD_EMOJI, remove, () => {
      writingDraft.current = false;
    });
  };
  const act = (action: MessageAction) => {
    if (action === "reply") {
      const target = replyTarget(env.transcript, messageId, env.botName);
      if (target)
        env.reply({ ...target, sender: redact(target.sender), text: text() || (quote ?? "") });
    } else if (action === "react") chooseReaction();
    else if (action === "copy") env.copy(messageId, bubbleText, bubbleKey);
    else if (action === "branch") {
      void env.branch?.(messageId).catch((error: unknown) => {
        const words = redact(error instanceof Error ? error.message : String(error));
        setRefused({ words, label: words });
        say(words);
      });
    } else if (action === "routine") {
      if (routine) env.makeRoutine?.(routine);
    } else env.select(messageId, bubbleText, bubbleKey);
  };
  const menu = messageMenu(messageTime(env.transcript, messageId), actions);
  const context: MenuActions = {
    menu: { offer: 0, ...menu },
    choose: ({ id }) => {
      const writes = id.startsWith("react:") || id === "message:reply" || id === "message:branch";
      if (!(writes ? env.writable() : env.shown())) return;
      if (id.startsWith("react:")) return live.current?.react(id.slice("react:".length));
      const action = actions.find((each) => id === `message:${each}`);
      if (action) live.current?.act(action);
    },
  };
  useLayoutEffect(() => {
    live.current = { act, react };
  });
  // The system's context menu takes the hold; the parts keep their own presses.
  const press: Press = {};
  // The menu lifts the bubble as it looks; the bubble's own box, padding and gap are its Pressable's.
  const { alignSelf, maxWidth, backgroundColor, borderRadius, ...inner } = style;
  const spoken: Spoken = {
    accessibilityActions: actions.map((action) => ({ name: action, label: W[action] })),
    onAccessibilityAction: ({ nativeEvent }) => {
      const action = actions.find((each) => each === nativeEvent.actionName);
      if (action) act(action);
    },
  };

  const body = (
    <HeldText.Provider value={parts ? spoken : null}>
      <HeldPress.Provider value={parts ? press : null}>
        {hasDraft ? (
          <DraftReaction.Provider
            value={{
              discarded: draftDiscarded(listed),
              busy: pending.some(({ emoji }) => emoji === DRAFT_DISCARD_EMOJI),
              change: reacts ? changeDraft : undefined,
            }}
          >
            {children}
          </DraftReaction.Provider>
        ) : (
          children
        )}
      </HeldPress.Provider>
    </HeldText.Provider>
  );
  // Finished bot replies stay unwrapped so a long press selects words in place (#5845); whole-message
  // actions sit on a quiet row below the reply (1-tap Copy and the system menu).
  const inlineSelectable = side === "bot" && bubbleText.trim() !== "";

  return (
    <>
      {inlineSelectable ? (
        <View testID={testID} accessible={false} style={style}>
          {body}
          {actions.length > 0 && (
            <BotMessageActions
              hasDraft={hasDraft}
              canCopy={actions.includes("copy")}
              context={context}
              onCopy={() => {
                if (env.shown()) live.current?.act("copy");
              }}
            />
          )}
        </View>
      ) : (
        <HeldMenu
          context={context}
          // A bot's words have no bubble: the radius only rounds the part of a long reply the menu lifts.
          style={{
            alignSelf,
            maxWidth,
            backgroundColor,
            borderRadius: borderRadius ?? S["radius-lg"],
          }}
        >
          <Pressable
            testID={testID}
            style={inner}
            // Your words are one element; a bot's message, or your files, keep their parts, each with
            // the same actions.
            accessible={!parts}
            {...(parts ? {} : spoken)}
          >
            {body}
          </Pressable>
        </HeldMenu>
      )}
      <Reactions
        shown={reactionBadges(shown, hasDraft)}
        side={side}
        reacts={reacts}
        onPress={(emoji) => env.writable() && react(emoji)}
      />
      {refused && (
        <Txt
          testID="reaction-refused"
          accessibilityLabel={refused.label}
          size={S["text-sm"]}
          color="danger"
          style={{ alignSelf: side === "user" ? "flex-end" : "flex-start", paddingHorizontal: 14 }}
        >
          {refused.words}
        </Txt>
      )}
    </>
  );
}

/** Quiet whole-message actions below a selectable bot reply: 1-tap Copy and the system menu. */
function BotMessageActions({
  hasDraft,
  canCopy,
  context,
  onCopy,
}: {
  hasDraft: boolean;
  canCopy: boolean;
  context: MenuActions;
  onCopy: () => void;
}) {
  const { c } = useTheme();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return (
    <View
      testID="bot-message-actions"
      style={{
        flexDirection: "row",
        alignItems: "center",
        // Center the 16pt Copy icon flush with the left edge of the bot's text (14pt inset).
        marginLeft: hasDraft ? 0 : -14,
      }}
    >
      {canCopy && (
        <Pressable
          testID="message-copy"
          accessibilityRole="button"
          accessibilityLabel={W.copy}
          onPress={() => {
            onCopy();
            setCopied(true);
            if (timer.current) clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 1500);
          }}
          style={({ pressed }) => ({
            width: TOUCH.taskRow,
            height: TOUCH.taskRow,
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.5 : 1,
          })}
        >
          {copied ? (
            <CheckIcon color={c.accent} size={15} />
          ) : (
            <CopyIcon color={c["text-faint"]} size={15} />
          )}
        </Pressable>
      )}
      <ChatMenuButton
        buttonId="message-actions"
        buttonLabel="Message actions"
        tint={c["text-faint"]}
        focus={false}
        menu={context.menu}
        onChoose={({ nativeEvent }) => context.choose(nativeEvent)}
        style={{ width: TOUCH.taskRow, height: TOUCH.taskRow }}
      />
    </View>
  );
}

/**
 * The reactions on a message, as small badges under it: its emoji and its count, yours on the
 * accent's soft fill, 28 points tall. Where the connection writes and the gateway takes
 * reactions, each is a button 44 points each way around its badge that adds yours or takes yours
 * away.
 */
function Reactions({
  shown,
  side,
  reacts,
  onPress,
}: {
  shown: ReturnType<typeof shownReactions>;
  side: "user" | "bot";
  reacts: boolean;
  onPress: (emoji: string) => void;
}) {
  const { c } = useTheme();
  // The badge, not its 44-point button, shows the press, so it is kept here rather than in a style.
  const [held, setHeld] = useState<string | null>(null);
  if (shown.length === 0) return null;
  return (
    <View
      testID="reactions"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: side === "user" ? "flex-end" : "flex-start",
        columnGap: S["space-1"],
        // A button's own bounds hold the room around its badge.
        marginTop: reacts ? 0 : S["space-1"],
      }}
    >
      {shown.map((reaction) => {
        const pill: ViewStyle = {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
          gap: S["space-1"],
          minHeight: 28,
          minWidth: TOUCH.taskRow,
          paddingHorizontal: S["space-2"],
          borderRadius: 999,
          borderWidth: 1,
          borderColor: reaction.mine ? c["accent-line"] : c.border,
          backgroundColor: c[reaction.mine ? "accent-soft" : reacts ? "button-fill" : "bg-bubble"],
          ...(held === reaction.emoji && { backgroundColor: c["bg-inset"] }),
        };
        const inside = (
          <>
            <Txt size={S["text-sm"]}>{reaction.emoji}</Txt>
            <Txt size={S["text-sm"]} color={reaction.mine ? "text" : "text-muted"}>
              {String(reaction.count)}
            </Txt>
          </>
        );
        return reacts ? (
          <Pressable
            key={reaction.emoji}
            testID="reaction"
            accessibilityRole="button"
            accessibilityLabel={reactionName(reaction, true)}
            accessibilityState={{ selected: reaction.mine }}
            onPress={() => onPress(reaction.emoji)}
            onPressIn={() => setHeld(reaction.emoji)}
            onPressOut={() => setHeld(null)}
            style={{ minHeight: TOUCH.taskRow, minWidth: TOUCH.taskRow, justifyContent: "center" }}
          >
            <View style={pill}>{inside}</View>
          </Pressable>
        ) : (
          <View
            key={reaction.emoji}
            testID="reaction"
            accessible
            accessibilityRole="image"
            accessibilityLabel={reactionName(reaction, false)}
            style={pill}
          >
            {inside}
          </View>
        );
      })}
    </View>
  );
}

/** Above a reply: what it answers, in the desktop's words. */
export function ReplyQuote({
  reference,
  env,
}: {
  reference: { id: string; text: string | null; sender: string | null };
  env: MessageEnv | null | undefined;
}) {
  const { redact, redactExcerpt = redact } = useRuntime();
  const parent = reference.text === null ? env?.threads.get(reference.id)?.parent[0] : undefined;
  let text = reference.text === null ? null : shownSource(redactExcerpt(reference.text), redact);
  let sender = reference.sender;
  let writerUnknown: true | undefined;
  if (parent && env) {
    const words = threadRowWords(parent, redact, redactExcerpt);
    text = words.text || words.files.join(", ") || null;
    if (sender === null) {
      writerUnknown = parent.item.writerUnknown;
      sender = parent.item.role === "user" ? quotedAs(parent.item) : env.botName;
    }
  }
  const quoted = { text, sender: sender && redactExcerpt(sender), writerUnknown };
  return (
    <QuoteLine
      words={replyQuoteWords(quoted)}
      spoken={replyQuoteInside(quoted)}
      onPress={() => env?.openThread(reference.id)}
    />
  );
}

/** Above a reply still in the outbox: what it answers, as this device shows that message. */
export function OutboxQuote({
  env,
  messageId,
}: {
  env: MessageEnv | null | undefined;
  messageId: string;
}) {
  const { redact } = useRuntime();
  const replyToId = env?.transcript.outbox.find((each) => each.id === messageId)?.replyToId;
  if (!env || !replyToId) return null;
  const shown = (text: string) => shownSource(text, redact);
  const chosen = env.quoted.get(messageId);
  const say = (words: typeof replyQuoteInside) =>
    redact(
      chosen
        ? words(chosen)
        : outboxQuoteWords(env.transcript, replyToId, env.botName, shown, words),
    );
  return (
    <QuoteLine
      onPress={() => env.openThread(replyToId)}
      words={say(replyQuoteWords)}
      spoken={say(replyQuoteInside)}
    />
  );
}

/**
 * Above the person's answer to a bot's question: the question, as one muted line in a reply's
 * place. Pressed, it shows the whole question; pressed again, one line.
 */
export function QuestionQuote({
  taskKey,
  rowKey,
  question,
  onToggle,
}: {
  taskKey: string;
  rowKey: string;
  question: string;
  /** Told as it opens or closes, so the chat holds the reader's place (`toggled`). */
  onToggle?: (open: boolean) => void;
}) {
  const [open, setOpen] = useView<boolean>(taskKey, `question-quote:${rowKey}`, false);
  const toggle = () => {
    setOpen(!open);
    onToggle?.(!open);
  };
  return <QuoteLine words={question} open={open} onPress={toggle} />;
}

/** A reply's line, opening its thread; or, with `open`, a question's, unfolding in place. */
function QuoteLine({
  words,
  spoken = words,
  open,
  onPress,
}: {
  words: string;
  /** A reply's `words` inside the sentence VoiceOver says. */
  spoken?: string;
  open?: boolean;
  onPress: () => void;
}) {
  const { c } = useTheme();
  const unfolds = open !== undefined;
  return (
    <Pressable
      testID={unfolds ? "question-quote" : "reply-quote"}
      accessibilityRole="button"
      accessibilityLabel={unfolds ? questionQuoteWords(words) : `Replying to ${spoken}`}
      {...(unfolds ? foldState(open) : { accessibilityHint: "Opens the thread" })}
      onPress={() => onPress()}
      style={{
        alignSelf: "flex-end",
        flexDirection: "row",
        alignItems: "center",
        gap: S["space-1"],
        minHeight: TOUCH.taskRow,
        maxWidth: "78%",
      }}
    >
      <View
        style={{
          flexShrink: 1,
          borderLeftWidth: 2,
          borderLeftColor: c["border-strong"],
          paddingLeft: S["space-2"],
        }}
      >
        <Txt size={S["text-sm"]} color="text-muted" numberOfLines={unfolds ? (open ? 0 : 1) : 2}>
          {words}
        </Txt>
      </View>
      <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
        <ChevronIcon size={14} color={c["text-muted"]} />
      </View>
    </Pressable>
  );
}

/** Above the composer while a reply is written: the message it answers, and Clear. */
export function ReplyBar({
  target,
  answer,
  disabled = false,
  onClear,
}: (
  | {
      target: ReplyTarget;
      answer?: never;
    }
  | { answer: { title: string; text?: string | undefined }; target?: never }
) & { onClear: () => void; disabled?: boolean }) {
  const shape = useContext(VerticalBarHost)?.shape;
  const folded = shape?.hasHinge && shape.sizeClass === "compact";
  const { fontScale } = useWindowDimensions();
  const title = answer ? answer.title : replyingTo(target);
  // On its one line at the largest text sizes there, "Replying to" left no room for the name.
  const shown =
    answer || !(folded && stacked(fontScale))
      ? title
      : target.writerUnknown
        ? "Message"
        : target.sender;
  const text = answer ? answer.text : target.text;
  const { c } = useTheme();
  return (
    <View
      testID={answer ? "answer-bar-row" : "reply-bar"}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: S["space-2"],
      }}
    >
      <View
        accessible
        testID={answer ? "answer-bar" : undefined}
        accessibilityLabel={text === undefined ? title : `${title}: ${text}`}
        style={answer ? { flex: 1 } : { flex: 1, ...passageFill(c) }}
      >
        <Txt
          size={S["text-sm"]}
          weight="medium"
          color={answer ? "text" : "text-muted"}
          // At the largest text size on the folded Duo, a second line took the last of the chat
          // above the keyboard, and with it the way to drag to the question's choices (#3824). A
          // reply's bar is as tall there, and its fill would be cut under the header.
          numberOfLines={folded ? 1 : undefined}
        >
          {shown}
        </Txt>
        {text !== undefined && (
          <Txt
            testID="reply-bar-text"
            size={S["text-sm"]}
            color={answer ? "text-muted" : "text-faint"}
            numberOfLines={folded ? 1 : 2}
          >
            {text}
          </Txt>
        )}
      </View>
      <Pressable
        testID={answer ? "answer-clear" : "reply-clear"}
        disabled={disabled}
        accessibilityState={{ disabled }}
        accessibilityRole="button"
        accessibilityLabel={answer ? "Send a separate message" : W.clearReply}
        hitSlop={(TOUCH.taskRow - 32) / 2}
        onPress={() => onClear()}
        style={({ pressed }) => ({
          width: 32,
          height: 32,
          borderRadius: 16,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
        })}
      >
        <CloseIcon color={c[disabled ? "text-faint" : "text-muted"]} />
      </Pressable>
    </View>
  );
}

/** Your words as they read: lines that start with ">" as block quotes, the rest as written. */
export function SentText({
  text,
  color,
  selectable = false,
}: {
  text: string;
  color: ColorToken;
  selectable?: boolean;
}) {
  const parts = quoteParts(text);
  if (parts.length === 1 && !parts[0]!.quote)
    return <SentTextBody text={text} color={color} selectable={selectable} />;
  return (
    <View style={{ gap: S["space-2"] }}>
      {parts.map((part, index) =>
        part.quote ? (
          <View key={index} testID="sent-quote">
            <QuotedBody text={part.text} color={color} selectable={selectable} />
          </View>
        ) : (
          <SentTextBody key={index} text={part.text} color={color} selectable={selectable} />
        ),
      )}
    </View>
  );
}

/** A block quote inside your bubble: a rule in the bubble's text colour, the words beside it. */
function QuotedBody({
  text,
  color,
  selectable,
}: {
  text: string;
  color: ColorToken;
  selectable: boolean;
}) {
  const { c } = useTheme();
  return (
    <View
      style={{
        borderStartWidth: 2,
        borderStartColor: c[color],
        paddingStart: S["space-3"],
        opacity: 0.85,
        ...(readsRightToLeft(text) && { direction: "rtl" }),
      }}
    >
      <SentTextBody text={text} color={color} selectable={selectable} />
    </View>
  );
}

function SentTextBody({
  text,
  color,
  selectable,
}: {
  text: string;
  color: ColorToken;
  selectable: boolean;
}) {
  const links = useContext(ThreadLinksContext);
  const held = useHeldText();
  const rightToLeft = readsRightToLeft(text);
  const direction = rightToLeft && RIGHT_TO_LEFT;
  const nodes = links && color === "bubble-user-text" ? sentThreadLinks(text) : null;
  return nodes ? (
    <ThreadLine
      nodes={nodes}
      mine
      rightToLeft={rightToLeft}
      spoken={held}
      renderText={(nodes) => (
        <Txt
          size={TOUCH.bodyText}
          color={color}
          style={direction}
          selectable={selectable}
          {...held}
        >
          {inlineText(nodes)}
        </Txt>
      )}
    />
  ) : (
    <Txt size={TOUCH.bodyText} color={color} style={direction} selectable={selectable} {...held}>
      {text}
    </Txt>
  );
}

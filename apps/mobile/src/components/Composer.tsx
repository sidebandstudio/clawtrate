// The composer at the foot of a chat (visual-language.md, sections 8 and 12; conversation.md,
// section 15): one rounded bar with the field, "Ask <Bot>", that grows to a limit, Stop beside
// Send while a run this device can stop goes on, "Stopping…" once it is asked, and the Send
// arrow once there is text. Send is the one send operation, as the desktop's: it takes the words
// at once and leaves the field to the next ones; if core refuses them, they come back, ahead of
// anything typed since, with why. Return adds a line. The draft is kept per task on each gateway
// (`drafts.ts`), and the field shows the draft of where it is in the same render; words sent
// stay kept until the gateway accepts them, and words iOS ended the app on come back marked as
// maybe sent. Focus stays in the field after a send, for VoiceOver too, and VoiceOver hears each
// message's own state as it changes: Sending, Sends when reconnected, Sent. A new task's first
// message, once core keeps a record of its creation, says what became of it in the new task's
// chat (`NewTask`). Send goes only to the gateway the screen was opened on, once its list came
// from it (`sendWait`); pressed before then, it says it waits, and sends the words and files it
// was pressed for once it may, or nothing if they have changed. A reply carries the id of the
// message it answers, as the desktop's does, and choosing Reply puts the focus in the field; a
// waiting Send keeps the reply it was pressed with too, and "Stop now" written as a reply is sent
// as one, as in the desktop's thread. In a task, "+" adds files (`Attach.tsx`) once the gateway
// has named itself, and so does pasting images into the field; they go with the words, and Send
// stays disabled, saying why, while one can't go. "/" at the start of a task's message and "@" anywhere open the desktop's menus on the
// composer (`ComposerMenu`), once the gateway has named itself; a new task, not made yet, has "@"
// only, since what "/" lists is a task's. A skill or command chosen becomes the draft's chip,
// drawn above the field, which stays the system's own, so the caret, a keyboard's marked text and
// dictation are its as ever; it is kept with the words (`drafts.ts`) and sent in front of them.
// What the chip shows and says is scrubbed of any credential this device holds (`scrubbedRow`).
// The menu closes on choosing, once the trigger is gone, on a tap outside the composer
// (`outside`), on "+", on sending, with the chat, and while the connection is on another gateway
// than the one the chat was opened on. During a run, with something to send, the mode word
// ("Now", "After" or "Wait") stands before Stop and opens the send menu in the system's sheet
// (presentation/send-menu.ts), as a touch and hold on Send does, which with no run offers Send
// and Start as new task; VoiceOver has the items as actions on both. A mode chosen from the mode
// word lasts for the rest of the run, then Now again; After sends with core's queue mode. One
// chosen from Send sends this message so, and leaves the mode as it was; opening or dismissing
// the sheet sends nothing. On the engine a message waits beside a running turn that takes none
// (`runningTurn`), and the sheet says why; an engine from before `queue` steers into one that
// does, so there only Tell it now is offered. While this chat's last message is still on its way
// (its files sent, say), the next one may be pressed: it shows at once as waiting, with Edit, Tell
// it now and Cancel, goes after it, never into its turn, and comes back with it if that one's
// words do (`ahead`). A reply goes only with the message it was chosen for. Start as new task makes
// a task under the same bot with the message, and this one stays open with its draft cleared. A
// choice acts only while the composer is still where the sheet opened. Above it, under
// "Notifications", are the notices of what didn't go as asked (F-103, F-300), as the desktop's
// shelf has them: why a send or a Stop didn't go, and a Stop the engine refused, "Couldn't stop
// Otto.", or never answered, "Otto may still be working.", with Try again, which asks again where
// the chat was opened, with write held, once per press. Each has Dismiss, and two or more Clear
// all. A draft of three lines or more can be tucked into one, by its grabber or its chevron, to read
// the chat under it; opened again, the caret or selection is where it was, or on the blank left to
// fill in (`draftPlace`). The bar is the system's glass, and the chat passes under it (`Glass`).
// Dictation is not here yet.

import {
  atMenuRows,
  isStopNow,
  isTerminal,
  menuRowsOf,
  parseThreadLinkMarkdown,
  rowsReadOn,
  sameStamp,
  takenBackSend,
  trimTyped,
  THREAD_LINK_WORDS,
  TICK_MS,
  unansweredSend,
  UNSURE_MS,
  unsureSend,
  withThreadLinks,
  type Bot,
  type ConnectionState,
  type GatewayStamp,
  type MenuRow,
  type TeamChat,
  type BotTeam,
  type QuestionCard,
  type Transcript,
} from "@clawtrate/core";
import { CameBack, runningTurn, Withdrawn } from "@clawtrate/engine-client";
import * as Haptics from "expo-haptics";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  LayoutAnimation,
  Pressable,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
} from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import { scheduleOnRN } from "react-native-worklets";
import { canOperate } from "../../../../packages/ui/src/access.ts";
import { currentRun, sendName, unconfirmedNewTask } from "../../../../packages/ui/src/live.ts";
import {
  chosenText,
  leadingCommand,
  MENU_WORDS,
  menuAt,
  tasksRefusal,
} from "../../../../packages/ui/src/menu-rows.ts";
import { LINK_OFFER, onlyLink, usePastedLinks } from "../../../../packages/ui/src/pasted-links.ts";
import { goneLinksNote, tooManyLinks } from "../../../../packages/ui/src/thread-links.ts";
import {
  backTitle,
  chatStop,
  COMPOSER_WORDS as W,
  composerView,
  draftExcerpt,
  draftPlace,
  fieldMaxHeight,
  refusalWords,
  sendWait,
  tuckable,
  waitWords,
  yieldingFieldHeight,
  type SendWait,
} from "../presentation/composer.ts";
import { engineMachine, machineName } from "../../../../packages/ui/src/format.ts";
import { WORKS_ON_WORDS } from "../../../../packages/ui/src/bots/works-on-words.ts";
import { ATTACH_WORDS } from "../presentation/attachments.ts";
import { menuMaxHeight, scrubbedRow, shownRows } from "../presentation/composer-menus.ts";
import { NOTICE_WORDS, stopNotices, type Notice } from "../presentation/endings.ts";
import { holdsOf, OUTBOX_WORDS, spokenState } from "../presentation/outbox.ts";
import { TASK_ACTION_WORDS } from "../presentation/task-actions.ts";
import { tasksToCome } from "../presentation/access.ts";
import { TASK_WORDS } from "../presentation/summary.ts";
import {
  MODE_WORD_MAX,
  SEND_MENU_WORDS as M,
  sendMenu,
  sendMenuNote,
  sendsAs,
  sheetLabel,
  type Chosen,
  type SendAs,
  type SendChoice,
} from "../presentation/send-menu.ts";
import { useRuntime } from "../runtime.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { putEditBack } from "../take-out.ts";
import { accessibilitySize, FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { Forgotten, type Chip } from "../attached.ts";
import { CLOSED_SECRET, questionKey } from "../question-drafts.ts";
import { bodyOf, named, type DraftNotice, type Drafts } from "../drafts.ts";
import { ThreadLinksContext } from "../thread-links.ts";
import type { ReplyTarget } from "../presentation/message-actions.ts";
import { AttachButton, AttachedFiles, useAttach } from "./Attach.tsx";
import { useComposerSkill } from "./useComposerSkill.ts";
import { HAND_TO_WORDS, handToOf } from "../../../../packages/ui/src/hand-to.ts";
import {
  teamAtRows,
  TEAM_BOX_WORDS,
  teamSendName,
  whoMaySee,
} from "../../../../packages/ui/src/team-chat/at-team.ts";
import { TEAM_CHAT_WORDS } from "../../../../packages/ui/src/team-chat/words.ts";
import { takesChats } from "../../../../packages/ui/src/whose.ts";
import { FixedParts, noPart } from "./ComposerLine.tsx";
import { ComposerMenu, SkillLine, TokenChip, useMenuRead, type Outside } from "./ComposerMenu.tsx";
import { AppTag } from "./AppTile.tsx";
import { DraftTaskChip } from "./ThreadLink.tsx";
import { ComposerQuotes } from "./ReplyQuotes.tsx";
import { QUOTE_WORDS } from "../reply-quotes.ts";
import {
  editQuote,
  removeQuote,
  takeQuotes,
  useQuotes,
  type HeldQuote,
} from "../../../../packages/ui/src/quotes.ts";
import { Glass } from "./Glass.tsx";
import { ArrowUpIcon, ChevronDownIcon, ChevronUpIcon, CloseIcon, PencilIcon } from "./icons.tsx";
import { useReduceMotion } from "./motion.ts";
import { Button, say, secondaryLine, Txt, useSpoken } from "./ui.tsx";

/** A round control in the bar: 40 points, its hit area 44. */
function Round({
  label,
  fill,
  testID,
  onPress,
  disabled = null,
  menu,
  children,
}: {
  label: string;
  fill: ColorToken;
  testID: string;
  onPress: () => void;
  /** Why it can't be pressed now, said as its hint; grey then. */
  disabled?: string | null;
  /** The send menu: a touch and hold opens it, and VoiceOver has its items as actions. */
  menu?: Menu | null;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={disabled === null ? undefined : { disabled: true }}
      accessibilityHint={disabled ?? undefined}
      accessibilityActions={menu?.actions}
      onAccessibilityAction={menu?.onAction}
      disabled={disabled !== null}
      hitSlop={(TOUCH.taskRow - TOUCH.roundButton) / 2}
      onPress={() => onPress()}
      onLongPress={menu ? () => menu.open() : undefined}
      style={({ pressed }) => ({
        width: TOUCH.roundButton,
        height: TOUCH.roundButton,
        borderRadius: TOUCH.roundButton / 2,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: c[disabled === null ? fill : "bg-bubble"],
        opacity: pressed ? 0.7 : 1,
      })}
    >
      {children}
    </Pressable>
  );
}

/** Above a long draft: a drag down on it, or its chevron, tucks the draft away. */
function TuckGrip({ onTuck }: { onTuck: () => void }) {
  const { c } = useTheme();
  const pan = usePanGesture({
    activeOffsetY: 10,
    onActivate: () => {
      "worklet";
      scheduleOnRN(onTuck);
    },
  });
  return (
    <GestureDetector gesture={pan}>
      <View
        testID="draft-grip"
        style={{ height: 28, alignItems: "center", justifyContent: "center" }}
      >
        <View
          style={{ width: 36, height: 5, borderRadius: 2.5, backgroundColor: c["text-faint"] }}
        />
        <Pressable
          testID="draft-tuck"
          accessibilityRole="button"
          accessibilityLabel={W.tuck}
          hitSlop={{ top: 8, bottom: 8 }}
          onPress={() => onTuck()}
          style={{
            position: "absolute",
            right: 0,
            top: 0,
            bottom: 0,
            width: TOUCH.taskRow,
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <ChevronDownIcon color={c["text-muted"]} size={14} />
        </Pressable>
      </View>
    </GestureDetector>
  );
}

/** The send menu as a control offers it: the sheet, and its items as VoiceOver's actions. */
type Menu = {
  open: () => void;
  actions: AccessibilityActionInfo[];
  onAction: (event: AccessibilityActionEvent) => void;
};

/** Why a message with tasks waits: their links are made from the connected gateway's list. */
export const TASK_LINKS_OFFLINE = "Tasks go with a message once you reconnect.";

/** The chips' tasks a send links, only when there are any: a send without chips is unchanged. */
const linksOf = (linkKeys: string[]) => (linkKeys.length > 0 ? { linkKeys } : {});
// The task a new task's Send made before its first message was refused, by draft: Send
// again goes into it, with or without files, also once New task has been closed and opened again.
// shortcut: forgotten when the app ends, so a Send after a relaunch makes another task; keep it
// with the draft if that matters.
const madeFor = new Map<string, string>();
// Each task's messages still on their way, in the order pressed, by their draft's key, in the
// drafts that hold their words. One pressed after another is handed to the engine client once that
// one was (`handed`), and waits there, shown, until that one went; or it comes back with it. Those
// pressed later come back first (`ended`), so the earlier one's words land in front. One coming
// back after it was handed over says so (`back`) to one still reading its files.
type Ahead = { handed: Promise<boolean>; ended: Promise<void>; back?: true };
const aheadIn = new WeakMap<Drafts, Map<string, readonly Ahead[]>>();
// How long each Edit whose answer was lost has been asked for with a connection, by its id.
const unanswered = new Map<string, number>();

/** Under a message that came back: `plain`, or, set aside, that it isn't in the box yet. */
const reasonBack = (drafts: Drafts, key: string, plain: string | null, unsure = false) =>
  !drafts.setAside(key) ? plain : unsure ? `${W.mayHaveArrived} ${W.afterAnswer}` : W.afterAnswer;

/** What the composer says above its field of a send or a Stop that didn't go as asked. */
export type ComposerNotice = DraftNotice & { answer?: { id: string; words: string } };

export type AppEdit = { id: string; remove: () => void };

export function Composer({
  edit: routeEdit,
  bot,
  team,
  firstMessage,
  taskKey,
  transcript,
  connected,
  connection,
  opened,
  wait,
  draft,
  answersHere = false,
  answer = null,
  asMessage = null,
  onSeparate,
  autoFocus = false,
  replyToId = null,
  quote = null,
  focusAt = 0,
  asideAt = 0,
  outside,
  replyPreview,
  over,
  onFixed = noPart,
  fieldLines,
  fieldShortfall,
  notice: kept = null,
  onNotice,
  onSent,
  onReply,
  onCreated,
  onStarted,
}: (
  | { bot: Bot; firstMessage?: never }
  | {
      bot?: never;
      firstMessage: {
        name: string;
        disabled: string | null;
        busy: boolean;
        send: (text: string) => void;
      };
    }
) & {
  /** The task it sends to; null for a new task, which the first message creates. */
  taskKey: string | null;
  transcript: Transcript | undefined;
  connected: boolean;
  /** The connection: whose gateway its draft belongs to (`Drafts.place`), and what it may send. */
  team?: { chat: TeamChat; info: BotTeam; bots: readonly Bot[] } | undefined;
  connection: Pick<
    ConnectionState,
    | "gatewayId"
    | "target"
    | "sendLimits"
    | "hello"
    | "status"
    | "canOperate"
    | "engine"
    | "computer"
    | "replyQuotes"
    | "queueSends"
    | "handTo"
  >;
  /** The gateway the screen was opened on (`useOpenedOn`): the one its messages go to. */
  opened: GatewayStamp;
  /** Why Send waits, or null when it goes (`sendWait`). */
  wait: SendWait | null;
  /** The task its draft is kept for, or `new:<bot>`. */
  draft: string;
  edit?: AppEdit | undefined;
  /** The chat draws a question this phone can answer: a held message says to answer it there. */
  answersHere?: boolean;
  answer?: QuestionCard | null;
  /** The open question the box's words go past as a message (#5923); they may go to it instead. */
  asMessage?: QuestionCard | null;
  onSeparate?: (() => void) | undefined;
  autoFocus?: boolean;
  /** The message the next one sent replies to (`MessageActions`); the field takes the focus. */
  replyToId?: string | null;
  /** A message went into the task's outbox, replying to this message or to none. */
  onSent?: (replyToId: string | null, messageId: string, quote: ReplyTarget | null) => void;
  /**
   * A reply left the field with its message, so the next one replies to none (`back` null); or it
   * came back with the message's words (`back`).
   */
  onReply?: (replyToId: string, back: ReplyTarget | null) => void;
  /** What a reply's line in the outbox says it answers, kept from the press (`MessageActions`). */
  quote?: ReplyTarget | null;
  /** The first message created this task. */
  onCreated?: (key: string) => void;
  /** Edit or Own answer asks for the focus, even if the draft did not change. */
  focusAt?: number;
  /** Counts the messages Edit took back that were set aside for an answer (`Drafts.setAside`). */
  asideAt?: number;
  /** Start as new task started one with the draft; the reply chosen as it was pressed. */
  onStarted?: (replied: string | null) => void;
  /** Taps on the screen outside the composer: an open "/" or "@" menu closes on one. */
  outside?: Outside;
  /** The reply bar in the attachments area above the field. */
  replyPreview?: ReactNode;
  /** The chat's own lines over everything else here (`ComposerLine`), told once Send waits. */
  over?: (asked: boolean) => ReactNode;
  /** Told how tall each part here is that can't scroll: the box, and what stands of `over`. */
  onFixed?: ((part: string, height: number) => void) | undefined;
  /** How many draft lines can fit before the field itself should scroll. */
  fieldLines?: number | undefined;
  /** How much room the chat above needs back from the field, or below zero has to spare. */
  fieldShortfall?: number | undefined;
  /**
   * The notice as the screen keeps it (`onNotice`): it outlives the composer while the connection
   * is down, when a lost answer ends.
   */
  notice?: ComposerNotice | null;
  onNotice?: (notice: ComposerNotice | null) => void;
}) {
  const { client, send, redact, readOn, drafts, attached, questions, sample, work } = useRuntime();
  const links = useContext(ThreadLinksContext);
  const { c, scheme } = useTheme();
  const { fontScale, height } = useWindowDimensions();
  const stack = stacked(fontScale);
  // Leave room for a drag above the answer bar even at the largest text size.
  const fieldPadding = fieldLines === 1 ? S["space-1"] : 10;
  const oneLine = fieldMaxHeight(fontScale, height, 1) + 2 * fieldPadding;
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const [fieldHeight, setFieldHeight] = useState(0);
  // Where its draft is (`Drafts.place`).
  const { key: draftKey } = drafts.place(connection, draft);
  // The draft of where the composer is, read in the render that draws it (`drafts.ts`).
  const text = useSyncExternalStore(drafts.subscribe, () => drafts.get(draftKey));
  const app = useSyncExternalStore(drafts.subscribe, () => drafts.app(draftKey));
  const edit =
    routeEdit?.id ?? (app && client.store.get().apps?.some((each) => each.id === app) ? app : null);
  const removeApp = () => {
    routeEdit?.remove();
    if (app) drafts.set(draftKey, drafts.get(draftKey), undefined, undefined, undefined, null);
  };
  const returned = useSyncExternalStore(drafts.subscribe, () => drafts.returned(draftKey));
  const lost = useSyncExternalStore(drafts.subscribe, () => drafts.lostFiles(draftKey));
  // The skill or command chosen from "/", kept with the words (`drafts.ts`).
  const chip = useSyncExternalStore(drafts.subscribe, () => drafts.chip(draftKey));
  const taskKeys = useSyncExternalStore(drafts.subscribe, () => drafts.taskKeys(draftKey));
  // As the screen and VoiceOver have it (`scrubbedRow`).
  const skill = useComposerSkill(taskKey, draftKey, opened, connection);
  const visibleChip = chip ?? skill.pendingChip;
  const chipShown = visibleChip && scrubbedRow(visibleChip, redact);
  const savedAnswer = useSyncExternalStore(
    drafts.subscribe,
    () => connection.engine && drafts.questionId(draftKey),
  );
  const questionId = answer?.id ?? savedAnswer;
  const secret = useSyncExternalStore(drafts.subscribe, () => drafts.secret(draftKey));
  const setText = (next: string) =>
    drafts.set(
      draftKey,
      next,
      !next && chooseBot ? null : undefined,
      undefined,
      questionId && answer?.questions.some((each) => each.secret)
        ? { answer: questionId, secret: true }
        : questionId || undefined,
    );
  const entryKey = questionKey(draftKey, answer?.id ?? "");
  const answering = useSyncExternalStore(
    answer ? questions.subscribe : drafts.subscribe,
    () => answer && questions.get(entryKey).sending,
  );
  const [focused, setFocused] = useState(false);
  const [own, setNotice] = useState(kept);
  // A message that came back says why with its draft, also after the chat was left (`Drafts.notice`).
  const cameBack = useSyncExternalStore(drafts.subscribe, () => drafts.notice(draftKey));
  const notice: ComposerNotice | null = own ?? cameBack;
  useEffect(() => onNotice?.(own), [onNotice, own]);
  // Edit's too: the field takes the focus with nothing in it, so VoiceOver hears why.
  const asideSaid = useRef(asideAt);
  useEffect(() => {
    if (asideAt === asideSaid.current) return;
    asideSaid.current = asideAt;
    // Another one's words are those already shown, which `useSpoken` takes as heard.
    if (notice?.title === W.takenBack && notice.reason === W.afterAnswer)
      say(`${W.takenBack} ${W.afterAnswer}`);
    setNotice({ title: W.takenBack, reason: W.afterAnswer, quiet: true });
  }, [asideAt, notice]);
  // One send at a time: while one is handed over, another press does nothing. A task's message
  // lets go once its words leave the field, and the next waits behind it (`ahead`).
  const sending = useRef(false);
  const [, aheadChanged] = useReducer((n: number) => n + 1, 0);
  const ahead = aheadIn.get(drafts) ?? new Map<string, readonly Ahead[]>();
  aheadIn.set(drafts, ahead);
  // A Send pressed while it waits (`wait`): where, and the words and files it was pressed for.
  // Once the wait ends the tap is released, while rendering, and sent from an effect (`sentFor`).
  // The reply it was pressed with goes with them, and what Send said it would do (`as`); a press
  // that was Stop stays Stop.
  type Pressed = {
    key: string;
    text: string;
    replyTo: string | null;
    quote: ReplyTarget | null;
    files: readonly Chip[];
    chip: MenuRow | null;
    taskKeys: readonly string[];
    quotes: readonly HeldQuote[];
    stopNow: boolean;
    as: SendAs;
  };
  const [asked, setAsked] = useState<Pressed | null>(null);
  const [released, setReleased] = useState<Pressed | null>(null);
  if (asked !== null && wait === null) {
    setAsked(null);
    setReleased(asked);
    setNotice(null);
  }
  const sentFor = useRef<Pressed | null>(null);
  const replyTo = taskKey ? replyToId : null;
  // The mode chosen from the menu lasts for the run it was chosen in, then Steer again. On the
  // engine a running turn that takes no message makes it wait, as does a message of this chat still
  // on its way; an engine from before `queue` steers into one that takes it.
  const run = currentRun(transcript);
  const [chosenMode, setChosenMode] = useState<Chosen | null>(null);
  const steers = work && run && taskKey ? runningTurn(work.record(taskKey))?.steers === true : null;
  const behind = connection.queueSends === true && ahead.has(draftKey);
  const decided: Chosen["mode"] | null =
    steers === null ? null : !steers || behind ? "queue" : connection.queueSends ? null : "steer";
  const chosen: Chosen | null =
    run && decided
      ? { run: run.id, mode: decided }
      : chosenMode && chosenMode.run === run?.id
        ? chosenMode
        : null;
  const name = bot ? bot.name : firstMessage.name;
  // The engine keeps no message for later: while it is away, Send waits with the words here.
  const engineAway = connection.engine === true && !connected;
  const view = composerView(
    transcript,
    name,
    connected,
    answersHere,
    chosen?.mode ?? null,
    engineAway,
  );
  const pending =
    connection.engine &&
    (transcript?.questions.some((card) => card.status === "pending") ||
      transcript?.approvals.some((card) => card.status === "pending"));
  const namedBot = chip?.kind === "bot" ? chip : null;
  const chooseBot = namedBot !== null && !namedBot.botId;
  const to = namedBot && team?.bots.find((each) => each.id === namedBot.botId && takesChats(each));
  const members = team?.info.members.map((member) => member.botId) ?? [];
  const picksBot = team?.chat.route === "open" && connection.handTo && (!visibleChip || !!namedBot);
  const action =
    taskKey && (view.stoppable || (team?.chat.atWork && connected && !wait))
      ? chatStop(taskKey, name, view.stoppable?.id ?? null, team?.info.name)
      : null;
  const teamLine =
    team && !answer && !chooseBot
      ? namedBot
        ? team.chat.route === "open"
          ? TEAM_BOX_WORDS.goesTo(to?.name ?? namedBot.name, whoMaySee(team.chat.botIds, members))
          : HAND_TO_WORDS.line(to?.name ?? namedBot.name, name)
        : TEAM_BOX_WORDS.answers(name)
      : null;
  const placeholder =
    team && !answer
      ? TEAM_BOX_WORDS.message(to?.name ?? name)
      : answer
        ? "Your answer"
        : pending
          ? `Ask ${name}`
          : view.placeholder;
  // What a press of Send now is for: it goes so, or is pressed again (`sendsAs`).
  const pressedAs: SendAs = { mode: view.mode, chosen, run: run?.id ?? null };
  // The task's history, as shown, was read from the gateway its messages go to.
  const historyRead =
    transcript?.status === "ready" &&
    opened.gatewayId !== null &&
    readOn(transcript.items).gatewayId === opened.gatewayId;
  // A link's label is the title its chip shows: a credential this device holds stays out of it.
  const linkTasks = (keys: readonly string[]) =>
    client.linkTasks(keys).map((task) => ({ ...task, title: redact(task.title) }));
  // The files chosen for this draft, against the gateway's limits; a new task takes none.
  const previewBody = withThreadLinks(
    bodyOf(chip, text),
    taskKeys.length > 0 ? linkTasks(taskKeys) : [],
  );
  // Files go only into a named gateway's draft: one named later doesn't take them along. A new
  // task takes them only on the engine, which makes the task and then sends them into it.
  const attaches =
    !sample && !firstMessage && (taskKey !== null || connection.engine === true) && named(draftKey);
  const attach = useAttach(
    draftKey,
    { taskKey, text: previewBody, steer: view.mode === "steer", replyToId: replyTo },
    connection.sendLimits,
    // Beside words typed for a secret it listens too, to say a pasted image can't go with them.
    focused && attaches && (!answering || secret),
  );
  // How tall the attachments area is: the "/" and "@" menus leave it room.
  const [attachmentsHeight, setAttachmentsHeight] = useState(0);
  // The answer bar keeps the question above the keyboard (F-704). With the keyboard down the card
  // shows it, so the bar would say it twice.
  const reply = answer && !focused ? null : replyPreview;
  // Passages quoted from this task's replies (#3224), kept per engine and task as on the desktop;
  // none on an engine that doesn't take them, in a new task, or while answering a question.
  const quotePlace = {
    gatewayId: connection.replyQuotes && taskKey && !answer ? connection.gatewayId : null,
    taskKey: taskKey ?? "",
  };
  const quotes = useQuotes(quotePlace);
  const attachmentsShown =
    !!asMessage ||
    !!reply ||
    attach.view.rows.length > 0 ||
    attach.line !== null ||
    taskKeys.length > 0 ||
    quotes.length > 0;
  const hasContent =
    text.trim() !== "" ||
    attach.count > 0 ||
    (visibleChip !== null && !namedBot) ||
    taskKeys.length > 0 ||
    quotes.length > 0;
  // A new task's draft emptied by the person lets go of the task its refused first message made.
  useEffect(() => {
    if (!taskKey && !hasContent && !sending.current) madeFor.delete(draftKey);
  }, [taskKey, hasContent, draftKey]);
  // What VoiceOver last said of each message sent from here, until it is Sent or taken away. A
  // task just created follows its first message.
  const machines = client.store.get().workMachines;
  const holds = taskKey ? holdsOf(client.store.get(), taskKey) : undefined;
  const told = useRef<Map<string, string> | null>(null);
  told.current ??= new Map(
    autoFocus
      ? (transcript?.outbox ?? []).map((m) => [
          m.id,
          spokenState(
            m,
            connected,
            null,
            false,
            answersHere,
            engineMachine(connection),
            machines,
            holds,
          )!,
        ])
      : [],
  );
  useEffect(() => {
    for (const [id, said] of told.current!) {
      const now = spokenState(
        transcript?.outbox.find((m) => m.id === id),
        connected,
        said,
        historyRead,
        answersHere,
        engineMachine(connection),
        machines,
        holds,
      );
      if (now !== null && now !== said) say(redact(now));
      if (now === null || now === OUTBOX_WORDS.sent) told.current!.delete(id);
      else told.current!.set(id, now);
    }
  });

  // The field's own autoFocus acts only as it mounts; one that turns on later focuses it here.
  const focusLater = useRef(!autoFocus);
  useEffect(() => {
    if (autoFocus && focusLater.current) field.current?.focus();
  }, [autoFocus]);

  // The "/" and "@" menus (F-071, F-070): what the words before the caret open (`menuAt`), only
  // for a gateway that has named itself, so a list or a chip never lands under a name it may not
  // keep, and only while it is the one the chat was opened on. A tap outside, "+" or Send closes
  // the menu until the next typing, as the desktop's Escape.
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [closed, setClosed] = useState(false);
  const caret =
    selection !== null && selection.start === selection.end
      ? Math.min(selection.end, text.length)
      : null;
  const writingMessage =
    bot && !sample && !questionId && !secret && named(draftKey) && sameStamp(opened, connection);
  const typed =
    writingMessage && focused && !closed && caret !== null
      ? menuAt(text.slice(0, caret), visibleChip !== null)
      : null;
  const at = typed && (typed.trigger === "@" || taskKey !== null) ? typed : null;
  const menu = useMenuRead(
    taskKey,
    draftKey,
    at?.trigger ?? null,
    skill.hello,
    skill.writes,
    at?.query ?? "",
  );
  const slashRows = at?.trigger === "/" ? menu.rows : null;
  const rows =
    bot && menu.rows && at?.trigger === "@" && links && links.gatewayId === connection.gatewayId
      ? atMenuRows(
          menu.rows,
          bot.id,
          links.tasks,
          links.gatewayId,
          taskKey ?? "",
          (id) => links.bots.find((each) => each.id === id)?.name ?? null,
          redact,
        )
      : menu.rows;
  const menuRows =
    team && picksBot && rows && at?.trigger === "@"
      ? teamAtRows(rows, team.chat.botIds, members, team.bots.filter(takesChats), at.query)
      : rows;
  useEffect(() => outside?.subscribe(() => setClosed(true)), [outside]);
  // Where the caret goes once the field shows the text a choice set, or shows again after a tuck.
  const caretAt = useRef<{ start: number; end: number } | null>(null);
  useLayoutEffect(() => {
    if (caretAt.current === null) return;
    // iOS gives no focus to a field out of sight, so an opened draft takes it here.
    field.current?.focus();
    field.current?.setSelection(caretAt.current.start, caretAt.current.end);
    caretAt.current = null;
  });
  const offersLinks =
    writingMessage &&
    connection.engine &&
    connected &&
    links?.read &&
    links.gatewayId === opened.gatewayId;
  const { linkable, offered, dismissOffer, offer, elsewhere } = usePastedLinks({
    text,
    available: !!offersLinks,
    draftKey,
    gateway: opened.gatewayId,
    taskKey,
    taskKeys,
    listedTask: (key) => links?.tasks.find((task) => task.key === key),
    bot: to?.name ?? name,
  });
  const linkOffer = offer && redact(offer);
  const linkAway = elsewhere && redact(elsewhere);
  // At the largest text sizes a link fills the field and would push its own offer off the screen.
  // Settled or gone from the list: the chat's own line says so over the box (`SettledChat`).
  const away = wait === "settled" || wait === "unlisted";
  const mostLines =
    (linkOffer || linkAway || away) && accessibilitySize(fontScale) ? 1 : fieldLines;
  useEffect(() => {
    if (linkOffer) say(linkOffer);
  }, [linkOffer]);
  useEffect(() => {
    if (linkAway) say(linkAway);
  }, [linkAway]);

  // A task may have disappeared between drawing the menu or offer and the press.
  const addTasks = (keys: string[], words: string) => {
    if (
      !sameStamp(opened, client.store.get().connection) ||
      drafts.get(draftKey) !== text ||
      drafts.questionId(draftKey)
    )
      return false;
    const listed = linkTasks(keys).filter(({ link }) => linkable(link));
    if (!listed.length) return false;
    const current = drafts.taskKeys(draftKey);
    const added = listed.map(({ link }) => link.key).filter((key) => !current.includes(key));
    drafts.set(draftKey, words, undefined, [...current, ...added]);
    say(LINK_OFFER.added(listed));
    return true;
  };
  const choose = (picked: MenuRow) => {
    // The host may have learned a credential since this row was drawn.
    const [row] = shownRows([picked], "", redact);
    if (!row || at === null || caret === null || !skill.available(row)) return;
    if (row.attach && !skill.choose(row)) return;
    if (
      team &&
      row.kind === "bot" &&
      row.botId &&
      (picksBot || handToOf(row, at, text, !!connection.handTo && !visibleChip))
    ) {
      const to = row.botId === bot?.id ? null : row;
      const start = picksBot ? at.start : 0;
      drafts.set(draftKey, text.slice(0, start) + text.slice(caret).trimStart(), to);
      setSelection({ start, end: start });
      caretAt.current = { start, end: start };
      setClosed(true);
      say(to ? TEAM_BOX_WORDS.only(row.name) : TEAM_BOX_WORDS.answers(name));
      return;
    }
    const chosen = chosenText(text, at, caret, row);
    const next = chosen.caret ?? 0;
    // The words and the chip in one store change.
    if (row.kind === "thread") {
      const task = parseThreadLinkMarkdown(row.insert)?.link;
      if (!task || !linkable(task) || !addTasks([task.key], chosen.text)) return;
    } else {
      drafts.set(draftKey, chosen.text, chosen.caret === null && !row.attach ? row : undefined);
      say(MENU_WORDS.added(row));
    }
    setSelection({ start: next, end: next });
    caretAt.current = { start: next, end: next };
    field.current?.focus();
  };
  const removeChip = () => {
    if (!chipShown || chooseBot) return;
    if (skill.pendingChip) skill.removePending();
    if (chip) drafts.setChip(draftKey, null);
    say(MENU_WORDS.removed(chipShown));
    field.current?.focus();
  };

  // The draft tucked into one line, by its key, so another draft here isn't; one with no words is
  // never tucked. An answer has its question above it, and a field of one line gives nothing back.
  const [tuckedDraft, setTuckedDraft] = useState<string | null>(null);
  const [long, setLong] = useState(false);
  const tucked = tuckedDraft === draftKey && text.trim() !== "";
  const canTuck = long && !questionId && fieldLines !== 1 && text.trim() !== "";
  const tuckedRow = useRef<ComponentRef<typeof Pressable>>(null);
  const reduceMotion = useReduceMotion(canTuck || tucked);
  const place = draftPlace(text, selection);
  const moveTuck = (to: string | null) => {
    if (!reduceMotion)
      LayoutAnimation.configureNext({
        duration: 250,
        update: { type: LayoutAnimation.Types.easeInEaseOut },
      });
    setTuckedDraft(to);
  };
  // Hidden while it has the focus, the field would drop the bar behind the keyboard: it lets go
  // first, and the bar rides down with the keyboard.
  const tucking = useRef(false);
  const tuck = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    setClosed(true);
    if (!focused) return moveTuck(draftKey);
    tucking.current = true;
    field.current?.blur();
  };
  const untuck = () => {
    caretAt.current = place;
    setSelection(place);
    moveTuck(null);
    if (field.current) AccessibilityInfo.sendAccessibilityEvent(field.current, "focus");
  };
  useEffect(() => {
    if (tucked && tuckedRow.current)
      AccessibilityInfo.sendAccessibilityEvent(tuckedRow.current, "focus");
  }, [tucked]);
  // Reply was chosen, or Edit put a message back: the field takes the focus, VoiceOver's too.
  useEffect(() => {
    if (!replyToId && !focusAt) return;
    if (tucked) return untuck();
    field.current?.focus();
    if (field.current) AccessibilityInfo.sendAccessibilityEvent(field.current, "focus");
  }, [replyToId, quote, focusAt]); // eslint-disable-line react-hooks/exhaustive-deps

  // The notices above the composer: a Stop that didn't go through, until dismissed, then the
  // composer's own. A refusal dismissed is kept by its run and when it came, so the next one is
  // said again, also in the same words.
  const [dismissedStops, setDismissedStops] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );
  const letGo = (runId: string) =>
    setDismissedStops((was) => {
      if (!was.has(runId)) return was;
      const next = new Map(was);
      next.delete(runId);
      return next;
    });
  // Try again only for the run Stop stops now, on the gateway the chat was opened on.
  const stoppable = wait === null ? (view.stoppable?.id ?? null) : null;
  const notices: Notice[] = [
    ...stopNotices(transcript, name, dismissedStops, stoppable),
    ...(notice &&
    (!notice.answer || (notice.answer.id === answer?.id && notice.answer.words === text))
      ? [{ id: "composer", ...notice }]
      : []),
  ];
  useSpoken(
    attach.line,
    attach.notKept,
    attach.view.sendReason,
    ...notices.map(({ title, reason }) =>
      reason === null ? redact(title) : `${redact(title)} ${refusalWords(reason, redact)}`,
    ),
  );
  const dismiss = (shown: readonly Notice[]) => {
    if (shown.some((each) => each.stop === undefined)) {
      setNotice(null);
      if (!own) drafts.setNotice(draftKey, null);
    }
    const stops = shown.filter((each) => each.stop !== undefined);
    if (stops.length > 0)
      setDismissedStops(
        (was) => new Map([...was, ...stops.map((each) => [each.stop!, each.id] as const)]),
      );
  };

  // The run's own lifecycle says "Stopping" once core has it stopping (`useRunAnnouncement`).
  const stop = () => {
    if (!action) return;
    if (team) {
      const state = client.store.get();
      if (sendWait(opened, state) || !canOperate(state.connection)) return;
      say(redact(TEAM_CHAT_WORDS.stoppingSaid(team.info.name)));
      void send(action.command).catch((error) =>
        setNotice({
          title: redact(TEAM_CHAT_WORDS.notStopped(team.info.name, error)),
          reason: refusalWords(error, redact),
        }),
      );
      return;
    }
    if (view.stoppable) letGo(view.stoppable.id);
    void send(action.command).catch(() => {});
  };
  // A Stop asked again, once per press, where the chat was opened and with write held.
  const asking = useRef(false);
  const stopAgain = (runId: string) => {
    if (!taskKey || asking.current || AppState.currentState !== "active") return;
    const state = client.store.get();
    const waits = sendWait(opened, state);
    if (waits) return setNotice({ title: W.stopNow, reason: waitWords(waits, state.connection) });
    if (!canOperate(state.connection))
      return setNotice({ title: W.stopNow, reason: TASK_ACTION_WORDS.connectionChanged });
    asking.current = true;
    letGo(runId);
    void send({ type: "stopRun", key: taskKey, runId })
      .catch(() => {})
      .finally(() => {
        asking.current = false;
      });
  };

  // "Stop now" typed during a run is Stop, as the button is: it is not sent as words. Written as
  // a reply, with files or behind a chip, it is a message.
  const stopNow =
    taskKey !== null &&
    !edit &&
    !replyTo &&
    attach.count === 0 &&
    chip === null &&
    taskKeys.length === 0 &&
    (!!currentRun(transcript) || !!team?.chat.atWork) &&
    isStopNow(text);
  /** Send, as it says now, or as `as` says: an idle sheet's Send is a Send. */
  const commandRefusal = chooseBot
    ? HAND_TO_WORDS.choose
    : namedBot && (!to || !connection.handTo)
      ? W.changed
      : namedBot && (attach.count || quotes.length || edit || replyTo)
        ? HAND_TO_WORDS.carriesOnly
        : (tooManyLinks(taskKeys.length) ??
          tasksRefusal(chip ? [chip] : [], taskKeys.length, text, slashRows));
  const sendReason =
    firstMessage?.disabled ??
    (questionId && !answer
      ? secret
        ? CLOSED_SECRET.text
        : "This question is unavailable. Close the preview to send a message."
      : answer
        ? answering || answer.submitting
          ? "Sending…"
          : wait || !connected
            ? waitWords(wait ?? "waiting", connection)
            : null
        : skill.pendingChip
          ? `Waiting for ${engineMachine(connection) ?? "the gateway"} to confirm the skill change.`
          : engineAway
            ? waitWords(wait ?? "waiting", connection)
            : bot?.needsSubscription
              ? redact(WORKS_ON_WORDS.needsSubscription(bot.name, machineName(connection)))
              : (commandRefusal ?? attach.view.sendReason));
  const sendAnswer = async (card: QuestionCard) => {
    const entryKey = questionKey(draftKey, card.id);
    const state = client.store.get();
    if (!state.connection.canAnswer || sendWait(opened, state) !== null) return;
    if (!taskKey || questions.get(entryKey).sending || drafts.questionId(draftKey) !== card.id)
      return;
    const words = drafts.get(draftKey);
    if (!words.trim()) return;
    const asker = transcript?.runs.find((each) => each.id === card.runId);
    questions.update(entryKey, (now) => ({
      ...now,
      sending: true,
      waiting: false,
      attempt: null,
      refused: null,
    }));
    setNotice(null);
    try {
      await send({
        type: "answerQuestion",
        key: taskKey,
        stamp: opened,
        questionId: card.id,
        answers: { [card.questions[0]!.id]: [trimTyped(words)] },
        // A run stopped by the time this arrives isn't started again by its answer.
        ...(asker && !isTerminal(asker.state) && { liveOnly: true as const }),
      });
      questions.update(entryKey, (now) => ({ ...now, sent: true }));
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
      if (drafts.questionId(draftKey) === card.id && drafts.get(draftKey) === words)
        drafts.set(draftKey, "");
    } catch (error) {
      setNotice({
        title: "Couldn't send your answer.",
        reason: refusalWords(error, redact),
        answer: { id: card.id, words },
      });
    } finally {
      if (questions.get(entryKey).sending)
        questions.update(entryKey, (now) => ({ ...now, sending: false }));
    }
  };
  const shownReply = asMessage ? (
    <View
      style={{
        flexDirection: stack ? "column" : "row",
        alignItems: stack ? "flex-start" : "center",
        gap: S["space-3"],
      }}
    >
      <Txt testID="as-message" size={S["text-sm"]} color="text-muted" style={!stack && { flex: 1 }}>
        This goes as a message, not as the answer.
      </Txt>
      <Button
        testID="send-as-answer"
        small
        label="Send as the answer"
        disabled={asMessage.submitting}
        onPress={() => {
          if (drafts.get(draftKey) !== text || drafts.questionId(draftKey)) return;
          drafts.set(draftKey, text, undefined, undefined, asMessage.id);
          void sendAnswer(asMessage);
        }}
      />
    </View>
  ) : (
    reply
  );
  // A last edit may arrive before React draws it. Only send what the field was checked for.
  const unchanged = () =>
    drafts.get(draftKey) === text &&
    drafts.chip(draftKey) === chip &&
    drafts.taskKeys(draftKey) === taskKeys &&
    attached.get(draftKey) === attach.chips;
  const submit = (as: SendAs = pressedAs) => {
    if (!hasContent || sending.current || sendReason !== null || !unchanged()) return;
    setClosed(true);
    if (firstMessage) return firstMessage.send(text);
    if (answer) return void sendAnswer(answer);
    if (connection.engine && drafts.questionId(draftKey)) return;
    if (wait !== null) {
      setAsked({
        key: draftKey,
        text,
        replyTo,
        quote,
        files: attach.chips,
        chip,
        taskKeys,
        quotes,
        stopNow,
        as,
      });
      return;
    }
    setNotice(null);
    // Send does something else now than when it was pressed: nothing goes, and the words stay.
    // Behind a message still on its way, it waits after it whatever Send said (`deliver`).
    const behindNow = connection.queueSends === true && ahead.has(draftKey);
    if (taskKey && !namedBot && !behindNow && !sendsAs(as, client.store.get().transcripts[taskKey]))
      return setNotice({ title: W.notSent, reason: W.changed });
    if (stopNow) {
      if (!action) {
        setNotice({ title: W.stopNow, reason: W.stopNowWhy });
        return;
      }
      setText("");
      stop();
      return;
    }
    void deliver(text, chip, replyTo, quote, as);
  };

  const needsCommandRead =
    taskKeys.length > 0 && leadingCommand(chip ? [chip] : [], text, slashRows)?.kind === "unknown";
  /** A typed command may have closed the "/" list, or the gateway only supplied partial rows. */
  const confirmTaskCommand = async (title: string) => {
    try {
      let refusal = commandRefusal;
      if (refusal === null) {
        // A new task has no metadata of its own yet. Read commands from a listed task. A list that
        // can't be read names no command, as on the desktop: the engine decides what one is.
        const known = links?.tasks.find((task) => task.botId === bot?.id) ?? links?.tasks[0];
        const rows = taskKey
          ? await send({ type: "readComposerMenu", key: taskKey, trigger: "/" }).then(
              menuRowsOf,
              () => null,
            )
          : known
            ? await client.readComposerMenu(known.key, "/").then(menuRowsOf, () => null)
            : null;
        refusal = tasksRefusal([], taskKeys.length, text, rows);
      }
      if (refusal) {
        setNotice({ title, reason: refusal });
        return false;
      }
      const waits = sendWait(opened, client.store.get());
      if (waits) {
        setNotice({ title, reason: waitWords(waits, connection) });
        return false;
      }
      return true;
    } catch (error) {
      setNotice({ title, reason: refusalWords(error, redact) });
      return false;
    }
  };
  const linkedBody = (token: MenuRow | null, words: string, hasFiles: boolean) => {
    const plain = bodyOf(token, words);
    if (taskKeys.length === 0) return { body: plain, keys: [] };
    // Offline, no list can make the links: the words wait with their tasks, never go without them.
    if (client.store.get().connection.status !== "connected") throw new Error(TASK_LINKS_OFFLINE);
    const stillHere = drafts.taskKeys(draftKey);
    const wanted = taskKeys.filter((key) => stillHere.includes(key));
    const linked = linkTasks(wanted);
    // Left behind, a chip would go with a later message once its chat is back.
    const gone = wanted.length - linked.length;
    if (gone > 0)
      throw new Error(
        rowsReadOn(client.store.get()) === null
          ? tasksToCome(client.store.get())
            ? TASK_WORDS.stillLoading
            : TASK_LINKS_OFFLINE
          : goneLinksNote(Array(gone).fill(undefined))!,
      );
    const body = withThreadLinks(plain, linked);
    if (!body.trim() && !hasFiles) throw new Error(THREAD_LINK_WORDS.gone);
    return { body, keys: linked.map(({ link }) => link.key) };
  };

  /**
   * Hand the words to core, their chip's text in front, as the reply they were pressed as or
   * none, and as Send said it would (`as`): nothing else on screen changes until core answers.
   */
  const deliver = async (
    words: string,
    token: MenuRow | null,
    replyTo: string | null,
    chosen: ReplyTarget | null,
    as: SendAs,
  ) => {
    if (!bot) return;
    sending.current = true;
    const where = draftKey;
    if (
      ((commandRefusal || needsCommandRead) && !(await confirmTaskCommand(W.notSent))) ||
      !unchanged()
    ) {
      sending.current = false;
      return;
    }
    // This task's last message still on its way: this one goes after it, to wait. An engine from
    // before `queue` could steer it into that one's turn, so there it stays here.
    const before = taskKey ? ahead.get(where)?.at(-1) : undefined;
    if (before && !connection.queueSends) {
      sending.current = false;
      return setNotice({ title: W.notSent, reason: M.stillSending });
    }
    // Kept until the gateway accepts what they become, so iOS ending the app loses none; the
    // field and the chip empty in the same change. Their files stay kept with the draft until the
    // engine has them, and then how many went (`drafts.ts`).
    const held = drafts.hold(
      where,
      words,
      taskKey ? undefined : bot.id,
      attach.count,
      token,
      replyTo ? chosen : null,
      edit,
    );
    attach.sent();
    if (replyTo) latest.current.onReply?.(replyTo, null);
    let handed = (_ok: boolean) => {};
    let ended = () => {};
    const mine: Ahead | null = taskKey
      ? {
          handed: new Promise<boolean>((resolve) => (handed = resolve)),
          ended: new Promise<void>((resolve) => (ended = resolve)),
        }
      : null;
    if (mine) {
      ahead.set(where, [...(ahead.get(where) ?? []), mine]);
      sending.current = false;
    }
    /** It went, or came back: the one pressed after it no longer waits for it here. */
    const settle = (ok: boolean) => {
      if (!mine) return;
      handed(ok);
      const rest = ahead.get(where)?.filter((each) => each !== mine) ?? [];
      if (rest.length > 0) ahead.set(where, rest);
      else ahead.delete(where);
      aheadChanged();
    };
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const pressedOn = opened;
    const saved = madeFor.get(where);
    // A task deleted since is not sent into: Send makes another.
    if (saved && !client.store.get().tasksByBot[bot.id]?.some((each) => each.key === saved))
      madeFor.delete(where);
    // With any chip, even one only gone, so the chips leave the box with the message.
    const makeThenSend = !taskKey && (!!edit || attach.chips.length > 0 || madeFor.has(where));
    // What `attached.send` takes now, before any wait: a file picked meanwhile is the next message's.
    const taken = attached.get(where);
    const O = OUTBOX_WORDS;
    const first = !connected ? O.reconnect : O.sending;
    let settleQuotes = (_went: boolean) => {};
    try {
      if (taskKey) {
        // One send of the task's quotes at a time, or one behind it; one that doesn't go brings
        // them back.
        const quoted = takeQuotes(quotePlace, before !== undefined);
        if (!quoted) throw new Error(QUOTE_WORDS.stillSending);
        settleQuotes = quoted.settle;
        const replies = quoted.quotes.flatMap(({ reply, text, cut }) =>
          reply ? [{ ...reply, text, ...(cut && { cut }) }] : [],
        );
        // Behind the last one, its linked tasks leave the field now, with its words.
        const links = before ? linkedBody(token, words, taken.length > 0) : null;
        if (links) held.linked(links.keys, links.body);
        // The files leave the draft with the words, and come back with them if refused.
        const { messageId } = await attached.send(where, async (attachmentIds, engineFiles) => {
          // Behind the last one: once it was handed over, and only to wait, never into its turn.
          if (before && (!(await before.handed) || before.back)) throw new CameBack();
          // Files take a moment to read: they go only if core says Send still goes now, to the
          // gateway it was pressed on, whether or not this chat is still on screen.
          const waits = sendWait(pressedOn, client.store.get());
          if (waits !== null) throw new Error(waitWords(waits, connection));
          // As it was pressed, or not at all: a run that started or ended meanwhile asks again.
          const how =
            token?.kind === "bot"
              ? { mode: "auto" as const }
              : before
                ? { mode: "queue" as const }
                : sendsAs(as, client.store.get().transcripts[taskKey]);
          if (!how) throw new Error(W.changed);
          const { body, keys } = links ?? linkedBody(token, words, attachmentIds.length > 0);
          held.linked(keys, body);
          const going = send({
            type: "sendMessage",
            key: taskKey,
            text: body,
            mode: how.mode,
            ...(token?.kind === "bot" && token.botId && { handTo: token.botId }),
            attachmentIds,
            ...(engineFiles.length > 0 && { engineFiles }),
            ...(edit && { app: edit }),
            ...(replyTo ? { replyToId: replyTo } : {}),
            ...(replies.length > 0 && { quotes: replies }),
            ...linksOf(keys),
          });
          handed(true);
          return going;
        });
        settleQuotes(true);
        settle(true);
        if (sample) held.went();
        else {
          held.sent(taskKey, messageId);
          const said =
            token?.kind === "bot"
              ? redact(HAND_TO_WORDS.sent(token.name))
              : before || as.mode === "queue"
                ? O.queued
                : as.mode === "hold"
                  ? `${O.held}. ${answersHere ? O.answerAbove : O.answerElsewhere}`
                  : first;
          say(said);
          told.current!.set(messageId, said);
        }
        routeEdit?.remove();
        onSent?.(replyTo, messageId, replyTo ? chosen : null);
      } else if (makeThenSend) {
        say(first);
        // A bot switch while the files are read must leave these links with this send.
        const { body, keys } = linkedBody(token, words, true);
        held.linked(keys, body);
        await attached.send(where, async (attachmentIds) => {
          // createTask takes neither files nor an app.
          const key =
            madeFor.get(where) ?? (await send({ type: "newTask", botId: bot.id, label: null })).key;
          madeFor.set(where, key);
          // A message goes only to a task open in this view; its chat opens it again for itself.
          await send({ type: "openSession", key });
          // Refused, the task made for it stays, and Send again goes into it: a delete sent by
          // itself could go again after a reconnect, once someone wrote in it elsewhere.
          try {
            return await send({
              type: "sendMessage",
              key,
              text: body,
              mode: "auto",
              attachmentIds,
              ...(edit && { app: edit }),
              ...linksOf(keys),
            });
          } finally {
            void send({ type: "closeSession", key }).catch(() => {});
          }
        });
        const key = madeFor.get(where)!;
        madeFor.delete(where);
        // The bot New task starts with next, once its first message went, on the engine it went to.
        const now = client.store.get().connection;
        if (now.engine && now.gatewayId && now.gatewayId === connection.gatewayId)
          drafts.started(now.gatewayId, bot.id);
        held.went();
        onCreated?.(key);
      } else {
        say(first);
        const { body, keys } = linkedBody(token, words, false);
        held.linked(keys, body);
        const { key } = await send({
          type: "createTask",
          botId: bot.id,
          text: body,
          label: null,
          ...linksOf(keys),
        });
        // The engine acknowledges creation directly, without a pending creation in core.
        if (connection.engine) held.went();
        onCreated?.(key);
      }
    } catch (error) {
      const made = makeThenSend ? madeFor.get(where) : undefined;
      // Sent, and no answer came: it stays in the chat, on its way, and isn't given back to be
      // sent twice, nor are the files `attached.send` gave back to the draft. A new task's files
      // went only once its task was made, so that task opens.
      // Sent with no answer, the quotes went with it; refused, they come back with the words.
      if (unansweredSend(error) || error instanceof Withdrawn) settleQuotes(true);
      if (unansweredSend(error) && (made !== undefined || !makeThenSend)) {
        settle(true);
        held.went();
        for (const chip of taken) attached.remove(where, chip.key);
        if (made !== undefined) {
          madeFor.delete(where);
          onCreated?.(made);
        }
      }
      // Cancelled, or taken back by Edit, while it waited behind the last one: nothing comes back.
      else if (error instanceof Withdrawn) {
        held.release();
        for (const chip of taken) attached.remove(where, chip.key);
      }
      // A creation core keeps says itself what became of it, with its ways on (`NewTask`); one
      // that Use another gateway overtook brings nothing back.
      else if (!held.tracked() && !(error instanceof Forgotten)) {
        // Those pressed after it come back first, so its words land in front of theirs.
        const list = ahead.get(where) ?? [];
        const after = mine ? list.slice(list.indexOf(mine) + 1) : [];
        if (mine) mine.back = true;
        settle(false);
        await Promise.all(after.map((each) => each.ended));
        // The words come back first in the field, with their chip, in the same store change; their
        // passages and reply with them.
        settleQuotes(false);
        const back = held.back();
        if (replyTo && chosen) latest.current.onReply?.(replyTo, chosen);
        // Behind one that came back, they follow its words, and its notice says why.
        if (!(error instanceof CameBack)) {
          const quiet = takenBackSend(error);
          if (mounted.current && !quiet)
            void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
          drafts.setNotice(back, {
            title: backTitle(error, taskKey ? W.notSent : W.notStarted),
            reason: reasonBack(
              drafts,
              back,
              refusalWords(error, redact) || null,
              unsureSend(error),
            ),
            ...(quiet && { quiet }),
          });
        }
      }
    } finally {
      settleQuotes(false);
      settle(false);
      ended();
      if (!mine) sending.current = false;
    }
    // Send goes with the words: the focus, VoiceOver's too, stays in the field.
    field.current?.focus();
    if (field.current) AccessibilityInfo.sendAccessibilityEvent(field.current, "focus");
  };

  // A Send pressed while it waited: once Send goes, the words it was pressed for go, where they
  // were pressed, as the reply they were pressed as; words, reply or gateway changed meanwhile,
  // nothing goes and Send is pressed again. A waiting "Stop now", pressed as Stop or Stop now,
  // is not sent as words, nor taken as Stop: it is pressed again, even once the run has ended.
  // Written as a reply, it goes as one. Files the Send refuses now don't go, nor start reading.
  useEffect(() => {
    if (released === null || sentFor.current === released) return;
    sentFor.current = released;
    if (
      !questionId &&
      released.key === draftKey &&
      released.text === text &&
      released.replyTo === replyTo &&
      released.quote === quote &&
      released.files === attach.chips &&
      released.chip === chip &&
      released.taskKeys === taskKeys &&
      released.quotes === quotes &&
      !skill.pendingChip &&
      !bot?.needsSubscription &&
      attach.view.sendReason === null &&
      !sending.current &&
      !released.stopNow &&
      !stopNow
    )
      void deliver(text, chip, replyTo, quote, released.as);
  });

  /**
   * Start as new task (F-282): a task under the same bot, with the words and their chip as its
   * first message, kept as a new task's first message is (`Drafts.hold`). This task stays open and
   * its draft clears; refused, the words come back with why. Files don't go: core's `createTask`
   * takes none, so the menu doesn't offer it with files.
   */
  const startNewTask = async () => {
    if (
      !bot ||
      bot.needsSubscription ||
      !hasContent ||
      sending.current ||
      skill.pendingChip ||
      attach.count > 0 ||
      quotes.length > 0 ||
      attach.view.sendReason !== null
    )
      return;
    if (wait !== null)
      return setNotice({ title: M.notStarted, reason: waitWords(wait, connection) });
    sending.current = true;
    setClosed(true);
    setNotice(null);
    if (
      ((commandRefusal || needsCommandRead) && !(await confirmTaskCommand(M.notStarted))) ||
      !unchanged()
    ) {
      sending.current = false;
      return;
    }
    const where = draftKey;
    const words = text;
    const token = chip;
    let body = "";
    // The reply chosen as it was pressed: only that one clears once the task is made.
    const replied = replyTo;
    const held = drafts.hold(where, words, bot.id, 0, token);
    // Refused for certain, now or once core has checked, the words come back to this draft; while
    // core still finds out whether the task was made, they stay with that creation.
    held.backIfRefused();
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    try {
      const linked = linkedBody(token, words, false);
      body = linked.body;
      held.linked(linked.keys, body);
      const { key } = await send({
        type: "createTask",
        botId: bot.id,
        text: body,
        label: null,
        ...linksOf(linked.keys),
      });
      if (connection.engine) held.went();
      // The new task runs on its own; this viewer stays on this one.
      void send({ type: "closeSession", key }).catch(() => {});
      say(M.started);
      onStarted?.(replied);
    } catch (error) {
      // The words are back here, so the refused creation doesn't wait on the bot's New task too.
      const refused = client.store
        .get()
        .creations.find(
          (each) =>
            each.status === "failed" &&
            each.botId === bot.id &&
            each.text === body &&
            each.label === null,
        );
      if (refused) void send({ type: "dismissCreation", creationId: refused.id }).catch(() => {});
      // Sent, and no answer came: the new task may hold it, so it isn't given back to go twice.
      if (unansweredSend(error)) {
        held.went();
        const unconfirmed = unconfirmedNewTask(error, bot.name);
        // It ends while the connection is down, and this composer with it.
        onNotice?.(unconfirmed);
        setNotice(unconfirmed);
      }
      // Not asked of the gateway: back first in the field. Refused, they already are.
      else if (!held.tracked()) {
        const back = held.back();
        const quiet = takenBackSend(error);
        if (mounted.current && !quiet)
          void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => {});
        drafts.setNotice(back, {
          title: backTitle(error, M.notStarted),
          reason: reasonBack(drafts, back, refusalWords(error, redact) || null, unsureSend(error)),
          ...(quiet && { quiet }),
        });
      } else {
        // Its answer didn't come: core checks whether it was made, and the words wait with it, so
        // the line says where they are until it knows (`checking`). Forgotten or dropped since,
        // there is no creation to wait for, and nothing to say.
        const pending = client.store
          .get()
          .creations.find(
            (each) => each.botId === bot.id && each.text === body && each.label === null,
          );
        if (pending) {
          setNotice({ title: M.notSure, reason: M.checking });
          setChecking({ id: pending.id, replied });
        }
      }
    } finally {
      sending.current = false;
    }
    field.current?.focus();
    if (field.current) AccessibilityInfo.sendAccessibilityEvent(field.current, "focus");
  };

  // A new task whose answer didn't come: once core knows, made, the line goes, VoiceOver hears it
  // started and the reply it was pressed with clears; refused, the words are back in the field and
  // the line says why, and its record goes; not established, the line gives core's warning.
  const [checking, setChecking] = useState<{ id: string; replied: string | null } | null>(null);
  useEffect(() => {
    if (checking === null) return;
    const settle = () => {
      const creation = client.store.get().creations.find((each) => each.id === checking.id);
      if (creation?.status === "checking" || creation?.status === "creating") return;
      setChecking(null);
      if (creation?.status === "failed") {
        void send({ type: "dismissCreation", creationId: creation.id }).catch(() => {});
        setNotice({ title: M.notStarted, reason: refusalWords(creation.error ?? "", redact) });
      } else if (creation?.status === "unknown") {
        setNotice({ title: M.notSure, reason: refusalWords(creation.error ?? "", redact) });
      } else {
        setNotice(null);
        if (creation?.status === "created") {
          say(M.started);
          onStarted?.(checking.replied);
        }
      }
    };
    settle();
    return client.store.subscribe(settle);
  }, [checking, client, send, redact, onStarted]);

  // An Edit whose answer was lost, here or before iOS ended the app (#5884), is asked for under its
  // own id once the chat may send: taken out, by then or by this asking, its words come back first
  // in the box, once; one that began to run stays in the chat. Unanswered, it is asked for again on
  // the next connection, and after `UNSURE_MS` of asking with a connection its words come back as
  // one that may have arrived, as the Mac's do, and it is asked for no more.
  // One at a time, the newest message first, so an answer that comes late can't change their order.
  const lostEdit = useSyncExternalStore(drafts.subscribe, () => drafts.lostEdits(draftKey)[0]?.id);
  useEffect(() => {
    const edit = drafts.lostEdits(draftKey)[0];
    if (!taskKey || !connected || wait !== null || !edit || edit.id !== lostEdit) return;
    const { id, message } = edit;
    const place = { gatewayId: connection.gatewayId, taskKey };
    void send({ type: "findSent", key: taskKey, sendId: id, edit: message }).then(
      ({ found }) => {
        // Over already after the wait ran out, or no longer the first: then it is asked for again.
        if (drafts.lostEdits(draftKey)[0]?.id !== id) return;
        if (found === "sent") drafts.editEnded(id);
        else if (putEditBack({ drafts, attached }, draftKey, place, id))
          setNotice({
            title: W.takenBack,
            reason: reasonBack(drafts, draftKey, null),
            quiet: true,
          });
      },
      () => {},
    );
    const clock = setInterval(() => {
      const waited = (unanswered.get(id) ?? 0) + TICK_MS;
      unanswered.set(id, waited);
      if (waited < UNSURE_MS || !putEditBack({ drafts, attached }, draftKey, place, id)) return;
      setNotice({
        title: W.unsure,
        reason: reasonBack(drafts, draftKey, W.mayHaveArrived, true),
      });
    }, TICK_MS);
    return () => clearInterval(clock);
  }, [taskKey, connected, connection.gatewayId, wait, draftKey, lostEdit, drafts, attached, send]);

  // The send menu (conversation.md, section 15): a task's alone, since a new task's first message
  // is what makes it. Its sheet is this composer's own, and goes with it.
  const items =
    !namedBot && !questionId && !sample && taskKey !== null && !bot?.needsSubscription
      ? sendMenu(view, !!edit || attach.count > 0 || quotes.length > 0, decided)
      : [];
  const [owner] = useState(() => ({}));
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      dismissSheet(owner);
    };
  }, [owner]);
  // Why the sheet leaves out Tell it now or Send when it's done; and why it has no new task.
  const note = [
    sendMenuNote(view, decided, behind, name),
    attach.count > 0 ? M.noFiles : quotes.length > 0 ? M.noQuotes : null,
  ]
    .filter((line) => line !== null)
    .join("\n");
  /**
   * A choice: Send, Start as new task, or a mode for the rest of this run; or, from Send (`sent`),
   * this message as that mode, pressed in the run the sheet opened in, and the mode left as it was.
   */
  const pick = (choice: SendChoice, sent?: { run: string | null }) => {
    if (choice === "new-task") return void startNewTask();
    if (choice === "send") return submit({ mode: "send", chosen: null, run: run?.id ?? null });
    if (sent) {
      const chosen =
        choice === "hold" || sent.run === null ? null : { run: sent.run, mode: choice };
      // While a question holds Send, Send when it's done goes as held does, chosen to wait.
      const mode = choice === "queue" && view.mode === "hold" ? "hold" : choice;
      return submit({ mode, chosen, run: sent.run });
    }
    if ((choice === "steer" || choice === "queue") && run)
      setChosenMode({ run: run.id, mode: choice });
    // Hold sends nothing now, so it only takes back a Queue chosen for this run.
    if (choice === "hold") setChosenMode(null);
    field.current?.focus();
  };
  // Where the composer is now, and what a choice does now, for a sheet opened before: a choice
  // acts as a press would now, whether it may send included (`wait`).
  const latest = useRef({ draftKey, opened, pick, onReply });
  useLayoutEffect(() => {
    latest.current = { draftKey, opened, pick, onReply };
  });
  /** The send menu from the mode word, or from Send (`sends`), whose choice sends this message. */
  const menuOf = (sends: boolean): Menu => ({
    open: () => {
      const at = { draftKey, opened, run: run?.id ?? null };
      showSheet(
        owner,
        {
          title: M.title,
          ...(note ? { message: note } : {}),
          options: [...items.map(sheetLabel), M.cancel],
          cancelButtonIndex: items.length,
          userInterfaceStyle: scheme,
        },
        (index) => {
          const item = items[index];
          const now = latest.current;
          // Only while the composer is still on screen, in front and where it was opened.
          if (!item || !mounted.current || AppState.currentState !== "active") return;
          if (now.draftKey !== at.draftKey || !sameStamp(now.opened, at.opened)) return;
          now.pick(item.choice, sends ? { run: at.run } : undefined);
        },
      );
    },
    actions: items.map((item) => ({ name: item.choice, label: item.label })),
    onAction: ({ nativeEvent }) => {
      const item = items.find((each) => each.choice === nativeEvent.actionName);
      if (item) pick(item.choice, sends ? { run: run?.id ?? null } : undefined);
    },
  });
  const modeMenu = menuOf(false);
  const skillCommand = skill.state?.insert;
  const skillQueued =
    !!skillCommand &&
    transcript?.outbox.some(
      (message) =>
        !["sent", "handled", "cancelled"].includes(message.status) &&
        (message.text === skillCommand || message.text.startsWith(skillCommand + " ")),
    );
  const showMode = view.modeWord !== null && hasContent && items.length > 0;
  const saysWait = asked !== null && wait !== null && !away;
  // What stands above the bar keeps the screen's own ground: only the bar floats over the chat.
  const above =
    !!teamLine ||
    !!linkOffer ||
    !!linkAway ||
    !!edit ||
    saysWait ||
    returned ||
    lost ||
    notices.length > 0 ||
    skill.state !== null ||
    at !== null ||
    attachmentsShown ||
    !!chipShown ||
    commandRefusal !== null;
  const stopping = view.stopping && (
    <Txt
      testID="stopping"
      size={S["text-sm"]}
      color="text-muted"
      style={{ alignSelf: "center", paddingHorizontal: S["space-1"] }}
    >
      {W.stopping}
    </Txt>
  );
  const stopButton = action && (
    <Round
      // A press held while the next run starts must not stop that one.
      key={view.stoppable?.id}
      testID="stop"
      label={redact(action.name)}
      fill="bg-bubble"
      onPress={stop}
    >
      <View style={{ width: 10, height: 10, borderRadius: 2.5, backgroundColor: c.text }} />
    </Round>
  );

  return (
    <View style={{ flexShrink: 1, paddingBottom: S["space-2"] }}>
      {over && <FixedParts value={onFixed}>{over(asked !== null)}</FixedParts>}
      <ScrollView
        testID="composer-above"
        alwaysBounceVertical={false}
        keyboardShouldPersistTaps="always"
        // What the bar leaves no room for scrolls, so the field and Send stay in reach.
        style={{ flexGrow: 0, flexShrink: 1, ...(above && { backgroundColor: c.bg }) }}
        contentContainerStyle={{
          paddingHorizontal: S["space-4"],
          ...(above && { gap: S["space-2"], paddingBottom: S["space-2"] }),
        }}
      >
        {saysWait && (
          <View testID="composer-waits" style={{ gap: S["space-2"] }}>
            <Txt size={S["text-sm"]} color="text-muted">
              {waitWords(wait, connection)}
            </Txt>
            {wait === "naming" && (
              <Button
                testID="composer-retry"
                label={W.retry}
                onPress={() => void send({ type: "retry" }).catch(() => {})}
              />
            )}
          </View>
        )}
        {returned && (
          <Txt testID="composer-returned" size={S["text-sm"]} color="text-muted">
            {W.returned}
          </Txt>
        )}
        {lost && (
          <Txt testID="composer-files-lost" size={S["text-sm"]} color="text-muted">
            {ATTACH_WORDS.filesNotKept}
          </Txt>
        )}
        {attach.notKept !== null && (
          <Txt testID="composer-files-gone" size={S["text-sm"]} color="text-muted">
            {attach.notKept}
          </Txt>
        )}
        {notices.length > 0 && (
          <View
            testID="notices"
            accessibilityLabel={NOTICE_WORDS.group}
            style={{ gap: S["space-2"] }}
          >
            {notices.map((each) => (
              <View
                key={each.id}
                testID={each.stop === undefined ? "composer-notice" : "stop-notice"}
                accessibilityRole="alert"
                style={{
                  flexDirection: "row",
                  alignItems: "flex-start",
                  gap: S["space-2"],
                  backgroundColor:
                    each.id === "composer" && notice?.quiet ? c["bg-inset"] : c["danger-soft"],
                  borderRadius: S["radius-md"],
                  padding: S["space-3"],
                }}
              >
                <View style={{ flex: 1, gap: S["space-2"] }}>
                  <View>
                    <Txt size={S["text-sm"]} weight="medium">
                      {redact(each.title)}
                    </Txt>
                    {each.reason !== null && (
                      <Txt size={S["text-sm"]} color="text-muted">
                        {refusalWords(each.reason, redact)}
                      </Txt>
                    )}
                  </View>
                  {each.id === "composer" && notice?.answer && answer && (
                    <Button
                      testID="answer-try-again"
                      label={NOTICE_WORDS.tryAgain}
                      disabled={sendReason !== null}
                      onPress={() => {
                        if (drafts.get(draftKey) === text) void sendAnswer(answer);
                      }}
                    />
                  )}
                  {each.again && (
                    <Button
                      testID="stop-notice-retry"
                      label={NOTICE_WORDS.tryAgain}
                      onPress={() => stopAgain(each.stop!)}
                    />
                  )}
                </View>
                <Pressable
                  testID="notice-dismiss"
                  accessibilityRole="button"
                  accessibilityLabel={NOTICE_WORDS.dismiss}
                  hitSlop={(TOUCH.taskRow - 28) / 2}
                  onPress={() => dismiss([each])}
                  style={{
                    width: 28,
                    height: 28,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <CloseIcon color={c["text-muted"]} size={14} />
                </Pressable>
              </View>
            ))}
            {notices.length > 1 && (
              <Pressable
                testID="notices-clear"
                accessibilityRole="button"
                onPress={() => dismiss(notices)}
                style={{
                  minHeight: TOUCH.taskRow,
                  justifyContent: "center",
                  alignSelf: "flex-end",
                }}
              >
                <Txt size={S["text-sm"]} weight="medium" color="accent">
                  {NOTICE_WORDS.clearAll}
                </Txt>
              </Pressable>
            )}
          </View>
        )}
        {(linkOffer || linkAway) && (
          <ScrollView
            style={{ maxHeight: menuMaxHeight(height) }}
            contentContainerStyle={{ gap: S["space-2"] }}
            keyboardShouldPersistTaps="handled"
          >
            {linkOffer && (
              <View
                style={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  alignItems: "center",
                  gap: S["space-1"],
                }}
              >
                <Txt
                  testID="link-offer"
                  size={S["text-sm"]}
                  style={{
                    flexGrow: 1,
                    flexShrink: 1,
                    ...(accessibilitySize(fontScale) && { width: "100%" }),
                  }}
                >
                  {linkOffer}
                </Txt>
                <Button
                  small
                  testID="link-chat"
                  label={LINK_OFFER.link(offered.length)}
                  // A link on its own becomes the chip, as on the Mac. Kept, it would be sent twice.
                  onPress={() => addTasks(offered, onlyLink(text) ? "" : text)}
                />
                <Round
                  testID="link-dismiss"
                  label={NOTICE_WORDS.dismiss}
                  fill="bg-bubble"
                  onPress={dismissOffer}
                >
                  <CloseIcon color={c["text-muted"]} size={14} />
                </Round>
              </View>
            )}
            {linkAway && (
              <Txt testID="link-away" size={S["text-sm"]} color="text-muted">
                {linkAway}
              </Txt>
            )}
          </ScrollView>
        )}
        {skill.state && (
          <SkillLine
            state={skill.state}
            undo={() => {
              if (!sending.current && !skillQueued) skill.undo();
            }}
            undoDisabled={!!skillQueued}
            dismiss={skill.dismiss}
          />
        )}
        {at && (
          <ComposerMenu
            bot={name}
            trigger={at.trigger}
            query={at.query}
            rows={menuRows?.filter(skill.available) ?? null}
            error={menu.error}
            search={menu.search}
            onChoose={choose}
            onRetry={menu.retry}
            taken={attachmentsShown ? attachmentsHeight : 0}
          />
        )}
        <AttachedFiles
          view={attach.view}
          line={attach.line}
          onRemove={attach.remove}
          onCameraAgain={attach.cameraAgain}
          onHeight={setAttachmentsHeight}
          reply={
            quotes.length > 0 ? (
              <>
                {shownReply}
                <ComposerQuotes
                  quotes={quotes}
                  onRemove={(id) => {
                    removeQuote(quotePlace, id);
                    drafts.setNotice(draftKey, null);
                  }}
                  onEdit={(id, comment) => {
                    editQuote(quotePlace, id, comment);
                    drafts.setNotice(draftKey, null);
                  }}
                />
              </>
            ) : (
              shownReply
            )
          }
          tasks={taskKeys.map((key) => (
            <DraftTaskChip
              key={key}
              taskKey={key}
              gateway={opened.gatewayId}
              onRemove={() => drafts.removeTask(draftKey, key)}
            />
          ))}
        />
        {edit && <AppTag id={edit} remove={removeApp} />}
        {teamLine && (
          <Txt size={S["text-sm"]} color="text-muted">
            {redact(teamLine)}
          </Txt>
        )}
        {chooseBot ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap" }}>
            {teamAtRows(
              [],
              team?.chat.botIds ?? (bot ? [bot.id] : []),
              members,
              (team?.bots ?? (bot ? [bot] : [])).filter(takesChats),
              "",
            ).map((row) => (
              <Button
                key={row.botId}
                testID={"draft-recipient:" + row.botId}
                variant="quiet"
                label={redact(row.name)}
                onPress={() => drafts.setChip(draftKey, row.botId === bot?.id ? null : row)}
              />
            ))}
          </View>
        ) : (
          chipShown && <TokenChip chip={chipShown} onRemove={removeChip} />
        )}
        {commandRefusal && (
          <Txt testID="task-command-refusal" size={S["text-sm"]} color="text-muted">
            {commandRefusal}
          </Txt>
        )}
      </ScrollView>
      <View
        testID="composer"
        onLayout={({ nativeEvent }) =>
          onFixed("composer", nativeEvent.layout.height + S["space-2"])
        }
        style={{
          marginHorizontal: S["space-4"],
          minHeight: 48,
          borderRadius: 24,
          borderWidth: 1,
          borderColor: focused ? c["accent-line"] : c["border-strong"],
          overflow: "hidden",
        }}
      >
        <Glass radius={24} />
        {tucked ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              paddingRight: view.stoppable ? 3 : 0,
            }}
          >
            <Pressable
              ref={tuckedRow}
              testID="draft-tucked"
              accessibilityRole="button"
              accessibilityLabel={`${W.draft}. ${draftExcerpt(text, place.start)}`}
              accessibilityHint={W.untuck}
              onPress={() => untuck()}
              style={({ pressed }) => ({
                flex: 1,
                flexDirection: "row",
                alignItems: "center",
                gap: S["space-2"],
                minHeight: 46,
                paddingHorizontal: S["space-4"],
                opacity: pressed ? 0.7 : 1,
              })}
            >
              <PencilIcon color={c.accent} />
              <Txt weight="medium" color="accent">
                {W.draft}
              </Txt>
              <Txt numberOfLines={1} color="text-muted" style={{ flex: 1 }}>
                {draftExcerpt(text, place.start)}
              </Txt>
              <ChevronUpIcon color={c["text-muted"]} size={14} />
            </Pressable>
            {stopping}
            {stopButton}
          </View>
        ) : (
          canTuck && <TuckGrip onTuck={tuck} />
        )}
        {/* Kept while tucked, out of sight: its undo and its place are the system's. */}
        <View
          testID="composer-row"
          style={{
            display: tucked ? "none" : "flex",
            flexDirection: "row",
            alignItems: "flex-end",
            paddingLeft: attaches ? 3 : S["space-4"],
            paddingRight: 3,
            paddingVertical: 2,
            gap: S["space-1"],
          }}
        >
          {attaches && (
            // At the largest text sizes, centred on the field's last line rather than under it.
            <View
              style={
                stack && {
                  // A one-line field is often shorter than the estimate: then its own height.
                  height: fieldHeight > 0 ? Math.min(oneLine, fieldHeight) : oneLine,
                  justifyContent: "center",
                }
              }
            >
              <AttachButton
                menu={
                  // Files would make words typed for a secret a message.
                  answering || secret
                    ? { menu: { offer: 0, rows: [] }, choose: () => {} }
                    : attach.menu(() => {
                        setClosed(true);
                        onSeparate?.();
                      })
                }
              />
            </View>
          )}
          <TextInput
            ref={field}
            testID="composer-field"
            editable={!firstMessage?.busy}
            // VoiceOver names the empty field by its placeholder; a label too would say it twice.
            placeholder={redact(placeholder)}
            placeholderTextColor={c["text-faint"]}
            value={text}
            // Undo and dictation also insert whole links. Only a press grants read access.
            onChangeText={(next) => {
              setClosed(false);
              if (notice?.answer) setNotice(null);
              setText(next);
            }}
            onSelectionChange={({ nativeEvent }) => setSelection(nativeEvent.selection)}
            // Backspace at the start of the words takes the chip away, as on the desktop.
            onKeyPress={({ nativeEvent }) => {
              if (nativeEvent.key === "Backspace" && selection?.start === 0 && selection.end === 0)
                removeChip();
            }}
            multiline
            // Return, on the screen's keyboard or a hardware one, adds a line.
            submitBehavior="newline"
            autoFocus={autoFocus}
            onFocus={() => {
              setFocused(true);
              // A tucked draft that was sent is over: the next one starts open.
              setTuckedDraft(null);
            }}
            onBlur={() => {
              setFocused(false);
              if (tucking.current) setTuckedDraft(draftKey);
              tucking.current = false;
            }}
            onLayout={({ nativeEvent }) => {
              const { height } = nativeEvent.layout;
              if (height === 0) return;
              setFieldHeight(height);
              // iOS says a text's size only as it changes: a draft kept from before is long by this.
              if (tuckable(height - 2 * fieldPadding, fontScale)) setLong(true);
            }}
            onContentSizeChange={({ nativeEvent: { contentSize } }) => {
              if (contentSize.width > 0)
                setLong(tuckable(contentSize.height - 2 * fieldPadding, fontScale));
            }}
            style={{
              flex: 1,
              minHeight: TOUCH.roundButton,
              // A long draft gives way before Jump to latest leaves the chat above.
              maxHeight: yieldingFieldHeight(
                fieldMaxHeight(fontScale, height, mostLines) +
                  (mostLines === undefined ? 0 : 2 * fieldPadding),
                oneLine,
                fieldHeight,
                fieldShortfall,
              ),
              paddingTop: fieldPadding,
              paddingBottom: fieldPadding,
              fontFamily: FONTS.regular,
              fontSize: TOUCH.bodyText,
              color: c.text,
            }}
          />
          {showMode && (
            <Pressable
              testID="mode-word"
              accessibilityRole="button"
              accessibilityLabel={M.modeWord(view.modeWord!)}
              accessibilityActions={modeMenu.actions}
              onAccessibilityAction={modeMenu.onAction}
              hitSlop={(TOUCH.taskRow - TOUCH.roundButton) / 2}
              onPress={() => modeMenu.open()}
              style={({ pressed }) => ({
                height: TOUCH.roundButton,
                minWidth: TOUCH.roundButton,
                maxWidth: MODE_WORD_MAX,
                paddingHorizontal: S["space-3"],
                borderRadius: TOUCH.roundButton / 2,
                alignItems: "center",
                justifyContent: "center",
                backgroundColor: c[pressed ? "bg-selected" : "button-fill"],
                ...secondaryLine(c),
              })}
            >
              {/* One line in its pill at every text size, so the composer stays one row. */}
              <Txt
                size={S["text-sm"]}
                weight="medium"
                numberOfLines={1}
                maxFontSizeMultiplier={1.5}
                adjustsFontSizeToFit
                minimumFontScale={0.6}
              >
                {view.modeWord}
              </Txt>
            </Pressable>
          )}
          {stopping}
          {stopButton}
          {hasContent && (
            <Round
              testID="send"
              label={
                questionId
                  ? "Send answer"
                  : team
                    ? redact(
                        teamSendName(to?.name ?? name, namedBot ? "send" : view.mode, answersHere),
                      )
                    : sendName(view.mode)
              }
              fill="bg-inverse"
              disabled={sendReason}
              onPress={() => submit()}
              menu={items.length > 0 ? menuOf(true) : null}
            >
              <ArrowUpIcon color={c[sendReason === null ? "text-inverse" : "text-faint"]} />
            </Round>
          )}
        </View>
      </View>
    </View>
  );
}

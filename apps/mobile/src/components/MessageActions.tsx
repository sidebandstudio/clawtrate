// Touching and holding a message in a task's chat (F-067's reply, F-243, F-283): the system's own
// sheet, headed by when the message was stored, with Reply, React, Copy and Select Text as
// presentation/message-actions.ts orders them; React opens a second sheet with the desktop's
// reactions. Under the message, its reactions as small badges with their counts: pressing one
// adds yours or takes yours away, and a refused one goes back, with the gateway's words. Above
// a reply, the line naming what it answers, from any device; above the composer, the bar naming
// the message being replied to, with Clear. Your messages read their ">" lines as block quotes
// (F-260). VoiceOver has the menu's choices as custom actions on the message. A hold opens the
// sheet only when the conversation stayed still under the finger, and never moves it; the hold
// is on the bubble alone, and a link in it takes its own touch first, so links and file rows
// keep their own presses.

import type { Transcript } from "@clawtrate/core";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  ActionSheetIOS,
  Pressable,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import {
  messageOf,
  REACTIONS,
  reactionName,
  reactionRefused,
  reactionSaid,
  replyQuoteWords,
} from "../../../../packages/ui/src/message-words.ts";
import {
  MESSAGE_ACTION_WORDS as W,
  messageActions,
  messageTime,
  outboxQuoteWords,
  quoteParts,
  reactsIn,
  replyingTo,
  replyTarget,
  shownReactions,
  withQuote,
  type MessageAction,
  type PendingReaction,
  type ReplyTarget,
} from "../presentation/message-actions.ts";
import { useRuntime } from "../runtime.ts";
import { copyAndSay, SelectText } from "../screens/SelectText.tsx";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { CloseIcon } from "./icons.tsx";
import { Txt } from "./ui.tsx";

/** How long a finger holds a message before its menu opens, as iOS's own long press. */
export const HOLD_MS = 500;

/** What the messages of a task's chat act in (`useMessageActions`). */
export type MessageEnv = {
  taskKey: string;
  transcript: Transcript;
  botName: string;
  /** The connection writes: Reply, React and Add to Chat can be offered. */
  writes: boolean;
  /** How many times the conversation has scrolled: a hold it scrolled during opens nothing. */
  scrolls: { readonly current: number };
  reply: (target: ReplyTarget) => void;
  select: (text: string) => void;
};

const say = (words: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });

/**
 * A task's chat's message actions: what its messages act in, the message being replied to, and
 * the Select Text sheet. Both belong to one draft (`draftKey`), one task on one gateway: chosen
 * for another, they are not this one's, so moving to another task or gateway drops them, as
 * leaving the chat does, and Add to Chat writes only into the draft it was opened for. The
 * words of a draft stay (`drafts.ts`).
 */
export function useMessageActions({
  taskKey,
  transcript,
  botName,
  writes,
  draftKey,
}: {
  taskKey: string;
  transcript: Transcript | undefined;
  botName: string;
  writes: boolean;
  /** The composer's draft (`draftKey`). */
  draftKey: string;
}) {
  const { drafts } = useRuntime();
  const scrolls = useRef(0);
  const [replying, setReplying] = useState<{ draft: string; target: ReplyTarget } | null>(null);
  const [selecting, setSelecting] = useState<{ draft: string; text: string } | null>(null);
  const open = selecting?.draft === draftKey ? selecting : null;
  const env: MessageEnv | null = transcript
    ? {
        taskKey,
        transcript,
        botName,
        writes,
        scrolls,
        reply: (target) => setReplying({ draft: draftKey, target }),
        select: (text) => setSelecting({ draft: draftKey, text }),
      }
    : null;
  return {
    env,
    /** The message the composer replies to, where the connection writes. */
    replying: writes && replying?.draft === draftKey ? replying.target : null,
    /** The conversation scrolled, by the reader or by itself. */
    scrolled: () => {
      scrolls.current += 1;
    },
    /** Clear the reply; with an id, only if it still names that message. */
    clearReply: (messageId?: string) =>
      setReplying((now) =>
        messageId === undefined || now?.target.messageId === messageId ? null : now,
      ),
    sheet: open && (
      <SelectText
        text={open.text}
        onAddToChat={
          writes
            ? (words) => drafts.set(open.draft, withQuote(drafts.get(open.draft), words))
            : null
        }
        onClose={() => setSelecting(null)}
      />
    ),
  };
}

/** A message's choices as VoiceOver offers them on the message, and what each does. */
type Spoken = {
  accessibilityActions: AccessibilityActionInfo[];
  onAccessibilityAction: (event: AccessibilityActionEvent) => void;
};

/**
 * Inside a bot's bubble that can be held: VoiceOver's custom actions for each part it reads, so
 * its links stay parts of their own (`Markdown`).
 */
const HeldText = createContext<Spoken | null>(null);

export const useHeldText = () => useContext(HeldText);

/**
 * A bubble that can be held, drawn with `style`: a message with the gateway's id of its row, in
 * a chat with its transcript. Its reactions come under it. Any other bubble is drawn as it is.
 */
export function HeldMessage({
  env,
  messageId,
  side,
  testID,
  style,
  children,
}: {
  env: MessageEnv | null | undefined;
  messageId: string | undefined;
  side: "user" | "bot";
  testID: string;
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  const { send, redact } = useRuntime();
  const { scheme } = useTheme();
  const [pending, setPending] = useState<PendingReaction[]>([]);
  const [refused, setRefused] = useState<string | null>(null);
  const counter = useRef(0);
  // How far the conversation had scrolled when the finger went down.
  const heldAt = useRef<number | null>(null);
  const current = env?.transcript.reactions;
  // The reactions drawn last: an answer that comes before they change is drawn over them.
  const drawn = useRef(current);
  useEffect(() => {
    drawn.current = current;
    setPending((all) => {
      const kept = all.filter((each) => !each.answered || each.after === current);
      return kept.length === all.length ? all : kept;
    });
  }, [current]);
  if (!env || !messageId) {
    return (
      <View testID={testID} style={style}>
        {children}
      </View>
    );
  }
  const shown = shownReactions(current?.[messageId], pending, current);
  const reacts = env.writes && reactsIn(env.transcript);
  const actions = messageActions({ writes: env.writes, reacts: reactsIn(env.transcript) });
  const text = () => redact(messageOf(env.transcript, messageId)?.text ?? "");

  const react = (emoji: string) => {
    const remove = shown.some((reaction) => reaction.emoji === emoji && reaction.mine);
    const id = (counter.current += 1);
    setRefused(null);
    setPending((all) => [...all, { id, emoji, remove, answered: false }]);
    send({ type: "setReaction", key: env.taskKey, messageId, emoji, remove }).then(
      () => {
        setPending((all) =>
          all.map((each) =>
            each.id === id ? { ...each, answered: true, after: drawn.current } : each,
          ),
        );
        say(reactionSaid(emoji, remove));
      },
      (error: unknown) => {
        setPending((all) => all.filter((each) => each.id !== id));
        const words = redact(reactionRefused(error));
        setRefused(words);
        say(words);
      },
    );
  };
  const chooseReaction = () =>
    ActionSheetIOS.showActionSheetWithOptions(
      {
        options: [...REACTIONS.map(({ emoji, name }) => `${emoji} ${name}`), W.cancel],
        cancelButtonIndex: REACTIONS.length,
        userInterfaceStyle: scheme,
      },
      (chosen) => {
        const reaction = REACTIONS[chosen];
        if (reaction) react(reaction.emoji);
      },
    );
  const act = (action: MessageAction) => {
    if (action === "reply") {
      const target = replyTarget(env.transcript, messageId, env.botName);
      if (target)
        env.reply({ ...target, sender: redact(target.sender), text: redact(target.text) });
    } else if (action === "react") chooseReaction();
    else if (action === "copy") void copyAndSay(text());
    else env.select(text());
  };
  const openMenu = () => {
    const time = messageTime(env.transcript, messageId);
    ActionSheetIOS.showActionSheetWithOptions(
      {
        ...(time ? { title: time } : {}),
        options: [...actions.map((action) => W[action]), W.cancel],
        cancelButtonIndex: actions.length,
        userInterfaceStyle: scheme,
      },
      (chosen) => {
        const action = actions[chosen];
        if (action) act(action);
      },
    );
  };
  const spoken: Spoken = {
    accessibilityActions: actions.map((action) => ({ name: action, label: W[action] })),
    onAccessibilityAction: ({ nativeEvent }) => {
      const action = actions.find((each) => each === nativeEvent.actionName);
      if (action) act(action);
    },
  };

  return (
    <>
      <Pressable
        testID={testID}
        // Your message is one element; a bot's keeps its parts, each with the same actions.
        accessible={side === "user"}
        {...(side === "user" ? spoken : {})}
        delayLongPress={HOLD_MS}
        onPressIn={() => {
          heldAt.current = env.scrolls.current;
        }}
        onLongPress={() => {
          // The conversation moved under the finger: no menu, and it stays where it went.
          if (heldAt.current === env.scrolls.current) openMenu();
        }}
        style={style}
      >
        <HeldText.Provider value={side === "bot" ? spoken : null}>{children}</HeldText.Provider>
      </Pressable>
      <Reactions shown={shown} side={side} reacts={reacts} onPress={react} />
      {refused && (
        <Txt
          testID="reaction-refused"
          accessibilityLabel={`${W.reactionFailed}. ${refused}`}
          size={S["text-sm"]}
          color="danger"
          style={{ alignSelf: side === "user" ? "flex-end" : "flex-start", paddingHorizontal: 14 }}
        >
          {refused}
        </Txt>
      )}
    </>
  );
}

/**
 * The reactions on a message, as small badges under it: its emoji and its count, yours on the
 * accent's soft fill. Where the connection writes and the gateway takes reactions, each is a
 * button with a 44-point target that adds yours or takes yours away.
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
  if (shown.length === 0) return null;
  // Drawn 28 points tall and at least 44 wide; a pressed one reaches 44 points tall.
  const reach = (TOUCH.taskRow - 28) / 2;
  return (
    <View
      testID="reactions"
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: side === "user" ? "flex-end" : "flex-start",
        columnGap: S["space-1"],
        rowGap: reach * 2 + 2,
        marginTop: S["space-1"],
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
          backgroundColor: reaction.mine ? c["accent-soft"] : c["bg-bubble"],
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
            hitSlop={{ top: reach, bottom: reach }}
            onPress={() => onPress(reaction.emoji)}
            style={pill}
          >
            {inside}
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

/** A quote's rule and text, beside each other. */
function Quoted({
  words,
  color,
  rule,
  lines,
}: {
  words: string;
  color: ColorToken;
  rule: ColorToken;
  lines?: number;
}) {
  const { c } = useTheme();
  return (
    <View style={{ borderLeftWidth: 2, borderLeftColor: c[rule], paddingLeft: S["space-2"] }}>
      <Txt size={S["text-sm"]} color={color} numberOfLines={lines}>
        {words}
      </Txt>
    </View>
  );
}

/** Above a reply: what it answers, in the desktop's words. */
export function ReplyQuote({
  reference,
}: {
  reference: { text: string | null; sender: string | null };
}) {
  const { redact } = useRuntime();
  const words = redact(replyQuoteWords(reference));
  return <QuoteLine words={words} />;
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
  return <QuoteLine words={redact(outboxQuoteWords(env.transcript, replyToId, env.botName))} />;
}

function QuoteLine({ words }: { words: string }) {
  return (
    <View
      testID="reply-quote"
      accessible
      accessibilityLabel={`Replying to ${words}`}
      style={{ alignSelf: "flex-end", maxWidth: "78%", marginBottom: 2 }}
    >
      <Quoted words={words} color="text-faint" rule="border-strong" lines={2} />
    </View>
  );
}

/** Above the composer while a reply is written: the message it answers, and Clear. */
export function ReplyBar({ target, onClear }: { target: ReplyTarget; onClear: () => void }) {
  const { c } = useTheme();
  return (
    <View
      testID="reply-bar"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: S["space-2"],
        marginHorizontal: S["space-4"],
        marginBottom: S["space-2"],
      }}
    >
      <View
        accessible
        accessibilityLabel={`${replyingTo(target)}: ${target.text}`}
        style={{
          flex: 1,
          borderLeftWidth: 2,
          borderLeftColor: c["accent-line"],
          paddingLeft: S["space-2"],
        }}
      >
        <Txt size={S["text-sm"]} weight="medium" color="text-muted">
          {replyingTo(target)}
        </Txt>
        <Txt testID="reply-bar-text" size={S["text-sm"]} color="text-faint" numberOfLines={2}>
          {target.text}
        </Txt>
      </View>
      <Pressable
        testID="reply-clear"
        accessibilityRole="button"
        accessibilityLabel={W.clearReply}
        hitSlop={(TOUCH.taskRow - 32) / 2}
        onPress={onClear}
        style={({ pressed }) => ({
          width: 32,
          height: 32,
          borderRadius: 16,
          alignItems: "center",
          justifyContent: "center",
          backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
        })}
      >
        <CloseIcon color={c["text-muted"]} />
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
    return (
      <Txt size={TOUCH.bodyText} color={color} selectable={selectable}>
        {text}
      </Txt>
    );
  return (
    <View style={{ gap: S["space-2"] }}>
      {parts.map((part, index) =>
        part.quote ? (
          <View key={index} testID="sent-quote">
            <QuotedBody text={part.text} color={color} selectable={selectable} />
          </View>
        ) : (
          <Txt key={index} size={TOUCH.bodyText} color={color} selectable={selectable}>
            {part.text}
          </Txt>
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
        borderLeftWidth: 2,
        borderLeftColor: c[color],
        paddingLeft: S["space-3"],
        opacity: 0.85,
      }}
    >
      <Txt size={TOUCH.bodyText} color={color} selectable={selectable}>
        {text}
      </Txt>
    </View>
  );
}

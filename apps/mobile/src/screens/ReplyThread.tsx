// A reply thread is a view of this task's loaded history. Its native sheet keeps the chat and
// its draft mounted, and iOS handles a swipe to dismiss the same way as the close button.
import {
  createContext,
  useContext,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import {
  Modal,
  ScrollView,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type PressableProps,
} from "react-native";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { CUT_WORDS } from "../../../../packages/ui/src/message-words.ts";
import { quotedAs } from "../../../../packages/ui/src/whose.ts";
import { CloseIcon } from "../components/icons.tsx";
import { useSheetAnimation } from "../components/motion.ts";
import { Button, RoundButton, SHEET_TURNS, Txt } from "../components/ui.tsx";
import { shownSource } from "../markdown.ts";
import { CONVERSATION_WORDS } from "../presentation/conversation-words.ts";
import { outgoingRow } from "../presentation/outbox.ts";
import {
  replyCount,
  threadRowWords,
  type ReplyThread as Thread,
  type ThreadRow,
} from "../presentation/reply-thread.ts";
import { useRuntime } from "../runtime.ts";
import { useMachine } from "../machine.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import type { ChatShownRow } from "../presentation/questions.ts";
import type { ReplyTarget } from "../presentation/message-actions.ts";

/** A message's choices as VoiceOver offers them on the message, and what each does. */
export type Spoken = {
  accessibilityActions: AccessibilityActionInfo[];
  onAccessibilityAction: (event: AccessibilityActionEvent) => void;
};

/**
 * Inside a bot's bubble that can be held: VoiceOver's custom actions for each part it reads, so
 * its links stay parts of their own (`Markdown`).
 */
export const HeldText = createContext<Spoken | null>(null);

export const useHeldText = () => useContext(HeldText);

/** A held bubble's press: how long, and what the finger going down and staying does. */
export type Press = Pick<PressableProps, "delayLongPress" | "onPressIn" | "onLongPress">;
export const HeldPress = createContext<Press | null>(null);

/** Inside a message of files alone that can be held: the hold, for a picture's own press. */
export const useHeldPress = () => useContext(HeldPress);

// One expanded message at a time. The same guarded whole read serves Copy and Select Text.
type WholeRead = {
  current: () => boolean;
  read: () => Promise<{ text: string; failure?: string } | null>;
};

function Message({
  author,
  text,
  note,
  testID,
  role,
  markdown,
  files = [],
}: {
  role?: "user" | "assistant";
  markdown?: ReactElement | undefined;
  files?: string[];
  author: string;
  text: string;
  note?: string | undefined;
  testID: string;
}) {
  const { c } = useTheme();
  // Only a loaded bot bubble has interactive Markdown. Whole reads and file names stay literal.
  const formatted = markdown !== undefined;
  const plain = [formatted ? "" : text, ...files].filter(Boolean).join("\n\n");
  return (
    <View style={{ gap: S["space-1"] }}>
      <Txt size={S["text-sm"]} weight="strong" color="text-muted">
        {author}
      </Txt>
      <View
        testID={formatted ? testID : undefined}
        style={{
          gap: S["space-2"],
          backgroundColor: c[role === "user" ? "bubble-user" : "bg-bubble"],
          borderRadius: S["radius-lg"],
          padding: S["space-3"],
        }}
      >
        {markdown}
        {(plain.length > 0 || !formatted) && (
          <Txt
            testID={formatted ? undefined : testID}
            color={role === "user" ? "bubble-user-text" : "text"}
            size={TOUCH.bodyText}
            selectable
          >
            {plain || "No message text available."}
          </Txt>
        )}
      </View>
      {note && (
        <Txt size={S["text-sm"]} color="text-muted">
          {note}
        </Txt>
      )}
    </View>
  );
}

export function ReplyThread({
  renderMarkdown,
  chatRows,
  taskReadKey,
  messageId,
  thread,
  botName,
  connected,
  hasMore,
  prepareRead,
  onReply,
  onClose,
}: {
  renderMarkdown: (text: string) => ReactElement;
  chatRows: readonly ChatShownRow[];
  taskReadKey: string;
  messageId: string;
  thread: Thread | undefined;
  botName: string;
  connected: boolean;
  hasMore: boolean;
  prepareRead: ((id: string, text: string, key?: string) => WholeRead | null) | null;
  onReply: ((target: ReplyTarget) => void) | null;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const { redact, redactExcerpt = redact, threadReads } = useRuntime();
  const machine = useMachine();
  const busy = useSyncExternalStore(threadReads.subscribe, () =>
    threadReads.get().includes(taskReadKey),
  );
  // With a team, someone else's message names them where one's own says You.
  const author = (row: ThreadRow) =>
    row.item.role === "user" ? redact(quotedAs(row.item)) : redact(botName);
  const [expanded, setExpanded] = useState<{
    key: string;
    read: WholeRead;
    result: { text: string; failure?: string } | null;
  } | null>(null);
  // Chat can replace an assistant text block with a failure card. Only its actual bubbles offer links.
  const botBubbles = new Map<string, string>();
  for (const row of chatRows) {
    if (row.kind === "bot") botBubbles.set(row.id, row.text);
  }
  const line = (row: ThreadRow, testID: string) => {
    const { text, files, shortened } = threadRowWords(row, redact, redactExcerpt);
    const block = row.block === undefined ? undefined : row.item.blocks[row.block];
    const id = block?.kind === "text" ? block.messageId : row.item.messageId;
    const reading = expanded?.key === row.key && expanded.read.current() ? expanded : null;
    const result = reading?.result;
    const whole = result && !result.failure;
    const busyLabel = reading && !result ? "Reading…" : "Waiting…";
    const idleLabel = result?.failure ? "Try again" : CUT_WORDS.showAll;
    const body = whole ? shownSource(result.text, redact) : text;
    // A bot item groups several rows. Its item-level truncation can belong to another reply or tool.
    let note: string | undefined;
    if (result?.failure) note = `${CUT_WORDS.readFailed} ${redact(result.failure)}`;
    else if (!whole && shortened) note = CUT_WORDS.notice;
    else if (!whole && row.item.role === "user" && row.item.truncated)
      note = CONVERSATION_WORDS.truncated;
    const readAll = async () => {
      if (!id || threadReads.get().includes(taskReadKey)) return;
      const read = prepareRead?.(id, text, row.block === undefined ? undefined : row.key);
      if (!read || !read.current()) return;
      const pending = { key: row.key, read, result: null };
      threadReads.update((keys) => [...keys, taskReadKey]);
      try {
        setExpanded(pending);
        const answer = await read.read();
        setExpanded((now) =>
          now !== pending ? now : answer ? { ...pending, result: answer } : null,
        );
      } finally {
        threadReads.update((keys) => keys.filter((key) => key !== taskReadKey));
      }
    };
    return (
      <View key={row.key}>
        <Message
          testID={testID}
          author={author(row)}
          role={row.item.role === "user" ? "user" : "assistant"}
          text={body}
          markdown={
            row.item.role === "assistant" &&
            !whole &&
            body.length > 0 &&
            botBubbles.get(row.key) === body
              ? renderMarkdown(body)
              : undefined
          }
          files={files}
          note={note}
        />
        {shortened && !whole && id && prepareRead && (
          <Button
            variant="quiet"
            testID="thread-show-all"
            label={busy ? busyLabel : idleLabel}
            disabled={busy}
            onPress={() => void readAll()}
          />
        )}
      </View>
    );
  };
  const parents = thread?.parent ?? [];
  const parent = parents[0];
  const preview = thread?.preview;
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      presentationStyle="pageSheet"
      allowSwipeDismissal
      animationType={sheet}
      onRequestClose={onClose}
    >
      <ScreenFrame
        top={false}
        onAccessibilityEscape={onClose}
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        <ClockRow style={{ flexDirection: "row", alignItems: "center", padding: S["space-4"] }}>
          <Txt size={22} weight="strong" accessibilityRole="header" style={{ flex: 1 }}>
            Thread
          </Txt>
          <RoundButton label="Close thread" testID="thread-close" onPress={onClose}>
            <CloseIcon color={c.text} />
          </RoundButton>
        </ClockRow>
        <ScrollView
          testID="reply-thread"
          contentContainerStyle={{ padding: S["space-4"], paddingTop: 0, gap: S["space-3"] }}
        >
          <ClockRow style={{ gap: S["space-3"] }}>
            {parent ? (
              parents.map((row) => line(row, "thread-parent"))
            ) : (
              <>
                <Txt color="text-muted">This message is no longer in the loaded history.</Txt>
                {preview?.text && (
                  <Message
                    testID="thread-preview"
                    author={redactExcerpt(preview.sender ?? "A message")}
                    text={shownSource(redactExcerpt(preview.text), redact)}
                    note="Quoted excerpt"
                  />
                )}
              </>
            )}
          </ClockRow>
          <Txt accessibilityRole="header" weight="strong" color="text-muted">
            {replyCount(thread?.count ?? 0)}
          </Txt>
          {hasMore && (
            <Txt size={S["text-sm"]} color="text-muted">
              Older replies may be outside the loaded history.
            </Txt>
          )}
          {thread?.replies.map((row) => line(row, "thread-reply"))}
          {thread?.pending.map((message) => {
            const shown = chatRows.find((row) => row.kind === "outgoing" && row.id === message.id);
            const row =
              shown?.kind === "outgoing"
                ? shown
                : outgoingRow(message, connected, true, false, false, machine);
            return (
              <Message
                key={message.id}
                testID="thread-outgoing"
                author={redact(quotedAs(message))}
                role="user"
                text={shownSource(row.text, redact)}
                files={row.files.map((file) => redactExcerpt(file.fileName))}
                note={row.caption ?? row.status}
              />
            );
          })}
        </ScrollView>
        {onReply && parent && (
          <View style={{ padding: S["space-4"] }}>
            <Button
              label="Reply"
              testID="thread-write"
              onPress={() => {
                const { text, files } = threadRowWords(parent, redact, redactExcerpt);
                onReply({
                  messageId,
                  sender: author(parent),
                  text: text || files.join(", "),
                  writerUnknown: parent.item.writerUnknown,
                });
              }}
            />
          </View>
        )}
      </ScreenFrame>
    </Modal>
  );
}

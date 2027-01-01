// Quotes of a bot's replies (#3224): in the composer until they are sent, each a slim bar with the
// bot's name, one line of the passage and its comment under it, with Edit and Remove; on the
// person's sent message, each a bar that jumps back to the passage in its reply.

import { MAX_QUOTE_CHARS, QUOTE_CUT_WORDS, type ReplyQuote } from "@clawtrate/core";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Pressable, TextInput, useWindowDimensions, View } from "react-native";
import type { HeldQuote } from "../../../../packages/ui/src/quotes.ts";
import { QUOTE_WORDS, type Passage } from "../reply-quotes.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { CloseIcon } from "./icons.tsx";
import { Button, lineHeight, Txt, useSpoken } from "./ui.tsx";
import { VerticalBarHost } from "./VerticalBar.tsx";

/** The chat's jump to a sent quote's passage, and what it says under the quote it couldn't open. */
export const QuoteJumpContext = createContext<{
  open: (quote: ReplyQuote, anchor: string) => void;
  status: { anchor: string; words: string } | null;
  /** The reply whose passage is highlighted now, and where in its Markdown. */
  marked: { messageId: string; range: { start: number; end: number } } | null;
} | null>(null);

/** A passage being quoted, or the message a reply answers: a quiet fill, no coloured edge. */
export const passageFill = (c: { "bg-selected": string }) => ({
  // See-through, so it shows as much on the bar's raised card as on the chat and the sheet.
  backgroundColor: c["bg-selected"],
  borderRadius: S["radius-md"],
  paddingHorizontal: 10,
  paddingVertical: 6,
});

export const useQuoteMark = (messageId: string | undefined) => {
  const marked = useContext(QuoteJumpContext)?.marked;
  return marked && marked.messageId === messageId ? marked.range : null;
};

export function ComposerQuotes({
  quotes,
  onRemove,
  onEdit,
}: {
  quotes: readonly HeldQuote[];
  onRemove: (id: string) => void;
  onEdit: (id: string, comment: string) => void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  if (quotes.length === 0) return null;
  return (
    <View testID="composer-quotes" style={{ gap: S["space-2"] }}>
      {quotes.map((quote) => (
        <DraftQuote
          key={quote.id}
          quote={quote}
          editing={editing === quote.id}
          onToggle={() => setEditing(editing === quote.id ? null : quote.id)}
          onEdit={(comment) => onEdit(quote.id, comment)}
          onRemove={() => onRemove(quote.id)}
        />
      ))}
    </View>
  );
}

function DraftQuote({
  quote,
  editing,
  onToggle,
  onEdit,
  onRemove,
}: {
  quote: HeldQuote;
  editing: boolean;
  onToggle: () => void;
  onEdit: (comment: string) => void;
  onRemove: () => void;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const comment = quote.reply?.comment ?? "";
  const bot = redact(quote.title);
  return (
    <View style={{ gap: S["space-1"] }}>
      <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
        <View
          accessible
          testID="composer-quote"
          accessibilityLabel={`${bot}: ${redact(quote.text)}`}
          style={{ flex: 1, ...passageFill(c) }}
        >
          <Txt size={S["text-sm"]} weight="medium" color="text-muted" numberOfLines={1}>
            {bot}
          </Txt>
          <Txt size={S["text-sm"]} color="text-faint" numberOfLines={1}>
            {redact(quote.text)}
          </Txt>
        </View>
        <Button
          testID="composer-quote-edit"
          label={editing ? QUOTE_WORDS.done : QUOTE_WORDS.edit}
          onPress={() => onToggle()}
        />
        <Pressable
          testID="composer-quote-remove"
          accessibilityRole="button"
          accessibilityLabel={QUOTE_WORDS.remove(bot)}
          hitSlop={(TOUCH.taskRow - 32) / 2}
          onPress={() => onRemove()}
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
      {editing ? (
        <TextInput
          testID="composer-quote-comment"
          autoFocus
          multiline
          value={comment}
          maxLength={MAX_QUOTE_CHARS}
          placeholder={QUOTE_WORDS.comment}
          placeholderTextColor={c["text-faint"]}
          accessibilityLabel="Edit comment"
          onChangeText={onEdit}
          style={{
            fontFamily: FONTS.regular,
            fontSize: S["text-sm"],
            lineHeight: lineHeight(S["text-sm"]),
            color: c.text,
            paddingLeft: S["space-2"] + 2,
          }}
        />
      ) : (
        comment !== "" && (
          <Txt
            testID="composer-quote-note"
            size={S["text-sm"]}
            numberOfLines={2}
            style={{ paddingLeft: S["space-2"] + 2 }}
          >
            {redact(comment)}
          </Txt>
        )
      )}
    </View>
  );
}

export function SentReplyQuotes({
  messageKey,
  quotes,
}: {
  messageKey: string;
  quotes: readonly ReplyQuote[];
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const jump = useContext(QuoteJumpContext);
  return (
    <View style={{ alignSelf: "flex-end", maxWidth: "78%", gap: S["space-2"] }}>
      {quotes.map((quote, i) => {
        const anchor = `${messageKey}:${i}`;
        const bot = redact(quote.from ?? "Bot");
        const status = jump?.status?.anchor === anchor ? jump.status.words : null;
        return (
          <View key={anchor} style={{ gap: S["space-1"] }}>
            <Pressable
              testID="quoted-passage"
              accessibilityRole="button"
              accessibilityLabel={`Quoting ${bot}: ${redact(quote.text)}`}
              accessibilityHint="Shows it in the reply"
              disabled={!jump}
              onPress={() => jump?.open(quote, anchor)}
              style={{
                minHeight: TOUCH.taskRow,
                justifyContent: "center",
                borderLeftWidth: 2,
                borderLeftColor: c["border-strong"],
                paddingLeft: S["space-2"],
              }}
            >
              <Txt size={S["text-sm"]} weight="medium" color="text-muted">
                {quote.cut ? `${bot} · ${QUOTE_CUT_WORDS}` : bot}
              </Txt>
              <Txt size={S["text-sm"]} color="text-muted" numberOfLines={3}>
                {redact(quote.text)}
              </Txt>
            </Pressable>
            {quote.comment !== "" && (
              <Txt testID="quoted-passage-comment" size={S["text-sm"]}>
                {redact(quote.comment)}
              </Txt>
            )}
            {status && (
              <Txt
                testID="quoted-passage-status"
                accessibilityRole="text"
                accessibilityLiveRegion="polite"
                size={S["text-sm"]}
                color="text-muted"
              >
                {status}
              </Txt>
            )}
          </View>
        );
      })}
    </View>
  );
}

/**
 * In-place quote comment card docked above the keyboard while the quoted words stay highlighted in
 * the conversation above (#5845). Keeps any existing draft intact; Cancel leaves the reader in place.
 */
export function InlineQuoteBar({
  short = false,
  bot,
  passage,
  sends,
  canUse,
  onAdd,
  onKeep,
  onTyped,
  onSend,
  onCancel,
}: {
  short?: boolean;
  bot: string;
  passage: Passage;
  sends: boolean;
  canUse?: (() => boolean) | undefined;
  /** Why the draft didn't take it, or null once added. */
  onAdd: (comment: string) => string | null;
  /** Where an unsent comment and its passage wait once the bar goes. */
  onKeep: (comment: string) => void;
  /** The comment as it stands, for when iOS closes the app; "" once it is added, sent or given up. */
  onTyped: (comment: string) => void;
  /** Why it didn't go, or null once sent; `shown` says whether this bar is still there. */
  onSend: (comment: string, shown: () => boolean) => Promise<string | null>;
  onCancel: () => void;
}) {
  const { c } = useTheme();
  const shape = useContext(VerticalBarHost)?.shape;
  const { fontScale } = useWindowDimensions();
  // The passage stays marked in chat and read out with the field when the keyboard leaves little room.
  const tight = short || (!!shape?.hasHinge && shape.sizeClass === "compact" && stacked(fontScale));
  const [comment, setComment] = useState("");
  const [note, setNote] = useState<string | null>(null);
  useSpoken(note);
  const [sending, setSending] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A comment typed here is kept with its passage (`onKeep`) if the bar goes while it holds it, as
  // when the chat is left (#5864). Cancel, Add to draft and Send end it.
  const unsent = useRef<(() => void) | null>(null);
  useEffect(() => () => unsent.current?.(), []);
  const hold = (text: string) => {
    unsent.current = text.trim() ? () => onKeep(text) : null;
    onTyped(text);
  };

  const send = sends && (
    <Button
      testID="quote-send"
      label={QUOTE_WORDS.send}
      disabled={sending}
      small={tight}
      style={{ minHeight: TOUCH.taskRow }}
      onPress={() => {
        if (canUse?.() === false) return;
        setSending(true);
        setNote(null);
        hold("");
        void onSend(comment, () => mounted.current).then((refused) => {
          if (!mounted.current) return;
          setSending(false);
          if (refused === null) return onCancel();
          hold(comment);
          setNote(refused);
        });
      }}
    />
  );
  return (
    <View style={{ paddingHorizontal: S["space-3"], paddingBottom: S["space-2"] }}>
      <View
        testID="inline-quote-bar"
        style={{
          backgroundColor: c["bg-raised"],
          borderRadius: S["radius-lg"],
          borderWidth: 1,
          borderColor: c["border-strong"],
          padding: 10,
          gap: S["space-2"],
        }}
      >
        {!tight && (
          <View
            testID="quote-excerpt"
            accessible
            accessibilityLabel={`${bot}: ${passage.text}`}
            style={passageFill(c)}
          >
            <Txt size={S["text-sm"]} weight="medium" color="text-muted" numberOfLines={1}>
              {bot}
            </Txt>
            <Txt size={S["text-sm"]} color="text-muted" numberOfLines={2}>
              {passage.text}
            </Txt>
          </View>
        )}
        {note && (
          <Txt testID="quote-note" size={S["text-sm"]} color="text-muted">
            {note}
          </Txt>
        )}
        <TextInput
          testID="quote-comment"
          autoFocus
          multiline
          value={comment}
          // The bar closes once it is sent: words typed meanwhile would go with it.
          editable={!sending}
          maxLength={MAX_QUOTE_CHARS}
          // VoiceOver hears the label, then the placeholder: tight, the label keeps the longer words.
          placeholder={tight ? "Comment" : QUOTE_WORDS.comment}
          placeholderTextColor={c["text-faint"]}
          accessibilityLabel={tight ? QUOTE_WORDS.comment : "Comment"}
          {...(tight && { accessibilityHint: `${bot}: ${passage.text}` })}
          onChangeText={(text) => {
            setComment(text);
            hold(text);
          }}
          style={{
            maxHeight: 84,
            fontFamily: FONTS.regular,
            fontSize: TOUCH.bodyText,
            lineHeight: lineHeight(TOUCH.bodyText),
            color: c.text,
            borderRadius: S["radius-md"],
            borderWidth: 1,
            borderColor: c.border,
            paddingHorizontal: S["space-3"],
            paddingVertical: 6,
          }}
        />
        <View
          style={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "flex-end",
            alignItems: "center",
            gap: S["space-2"],
          }}
        >
          <Button
            testID="quote-cancel"
            label="Cancel"
            variant="quiet"
            disabled={sending}
            small={tight}
            style={{ minHeight: TOUCH.taskRow }}
            onPress={() => {
              hold("");
              onCancel();
            }}
          />
          {tight && send}
          <Button
            testID="quote-add"
            label={QUOTE_WORDS.add}
            variant="primary"
            disabled={sending}
            small={tight}
            style={{ minHeight: TOUCH.taskRow }}
            onPress={() => {
              if (canUse?.() === false) return;
              const refused = onAdd(comment);
              if (refused !== null) return setNote(refused);
              hold("");
              onCancel();
            }}
          />
          {!tight && send}
        </View>
      </View>
    </View>
  );
}

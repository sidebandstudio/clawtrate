// Select Text (F-243): a message's text in a sheet of its own, to select with the system's
// handles, with Copy and, where the connection writes, Add to Chat, which puts what is selected
// (all of it when nothing is) into the composer as a block quote (F-260). For a shortened message,
// it waits for the whole read and offers a retry if only the start is available. Under Reduce Motion, and
// until it is known to be off, the sheet fades in rather than sliding.
// In a bot's reply on an engine that takes quotes, Quote beside Copy turns the sheet to the passage
// and a comment above the keyboard, with Add to draft, and Send when the composer holds nothing
// else (#3224). The sheet keeps the selection and the comment while the chat stays (a Duo fold).

import { taskLinkMarkdown, type Task } from "@clawtrate/core";
import { placeOfWord, wordsToCopy } from "../../../../packages/ui/src/words-to-copy.ts";
import { CUT_WORDS } from "../../../../packages/ui/src/message-words.ts";
import * as Clipboard from "expo-clipboard";
import { useEffect, useMemo, useRef, useState } from "react";
import { MAX_QUOTE_CHARS } from "@clawtrate/core";
import { AccessibilityInfo, Modal, ScrollView, TextInput, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { passageAt, QUOTE_WORDS, type Passage } from "../reply-quotes.ts";
import { ClockRow, ScreenFrame, ScreenScrollHeader } from "../components/ScreenFrame.tsx";
import { useSheetAnimation } from "../components/motion.ts";
import { CloseIcon } from "../components/icons.tsx";
import { passageFill } from "../components/ReplyQuotes.tsx";
import { Button, lineHeight, RoundButton, SHEET_TURNS, Txt } from "../components/ui.tsx";
import { MESSAGE_ACTION_WORDS as W, selectedText } from "../presentation/message-actions.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";

/** Put text on the clipboard, and say whether it went there, as the desktop's copy does. */
export async function copyAndSay(text: string, success: string = W.copied): Promise<boolean> {
  const copied = await Clipboard.setStringAsync(text).catch(() => false);
  AccessibilityInfo.announceForAccessibilityWithOptions(copied ? success : W.notCopied, {
    queue: true,
  });
  return copied;
}

/** A task link goes to the clipboard only if it carries none of the credentials held here. */
export async function copyTaskLink(
  task: Pick<Task, "key" | "title">,
  gatewayId: string | null,
  redact: (text: string) => string,
): Promise<void> {
  const safe = redact(task.title) === task.title && redact(task.key) === task.key;
  const link = safe ? taskLinkMarkdown(task, gatewayId) : null;
  if (link && redact(link) === link) {
    await copyAndSay(link, "Copied link");
  } else {
    AccessibilityInfo.announceForAccessibilityWithOptions(W.notCopied, { queue: true });
  }
}

export function SelectText({
  result,
  whole,
  canUse,
  onRetry,
  onAddToChat,
  quote = null,
  onClose,
}: {
  result: { text: string; failure?: string } | null;
  whole: boolean;
  canUse?: (() => boolean) | undefined;
  onRetry?: (() => void) | undefined;
  /**
   * Where the connection writes: the words go into the composer as a block quote, or nothing
   * does and it says why.
   */
  onAddToChat: ((words: string) => string | null) | null;
  /** In a bot's reply, where the engine takes quotes and the connection writes. */
  quote?: {
    bot: string;
    /** The composer holds nothing else: Send may go with the passage alone. */
    offersSend: () => boolean;
    /** Why the draft didn't take it, or null once added. */
    onAdd: (passage: Passage, comment: string) => string | null;
    /** Where an unsent comment and its passage wait once the sheet goes. */
    keep: (passage: Passage, comment: string) => void;
    /** The comment as it stands, for when iOS closes the app; "" once it is added or sent. */
    typed: (passage: Passage, comment: string) => void;
    /** Why it didn't go, or null once sent; `shown` says whether this sheet is still there. */
    onSend: (passage: Passage, comment: string, shown: () => boolean) => Promise<string | null>;
  } | null;
  onClose: () => void;
}) {
  const { c } = useTheme();
  const sheet = useSheetAnimation();
  const [selection, setSelection] = useState<{ start: number; end: number } | null>(null);
  const [quoting, setQuoting] = useState<{ passage: Passage; sends: boolean } | null>(null);
  const [comment, setComment] = useState("");
  const [quoteNote, setQuoteNote] = useState<string | null>(null);
  const [addNote, setAddNote] = useState<string | null>(null);
  const [quoteSending, setQuoteSending] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A comment typed for a quote is kept with its passage (`keep`) once the sheet goes while it
  // holds it, by Done or with the chat (#5864). Add to draft and Send end it.
  const unsent = useRef<(() => void) | null>(null);
  useEffect(() => () => unsent.current?.(), []);
  // As Copy gives it: a link that opens only in Clawtrate is its words alone.
  const shown = useMemo(() => result && wordsToCopy(result.text), [result]);
  const hold = (text: string) => {
    if (!quoting || !quote) return;
    const { passage } = quoting;
    unsent.current = text.trim() ? () => quote.keep(passage, text) : null;
    quote.typed(passage, text);
  };
  // Only a whole reply's words can be checked against the engine's.
  const passage =
    quote && result && result.failure === undefined && selection
      ? passageAt(result.text, {
          start: placeOfWord(result.text, selection.start),
          end: placeOfWord(result.text, selection.end),
        })
      : null;
  // Write access lost while the sheet is open: Select Text again, until it is back.
  if (quoting && quote)
    return (
      <Modal
        supportedOrientations={SHEET_TURNS}
        visible
        animationType={sheet}
        presentationStyle="pageSheet"
        onRequestClose={onClose}
      >
        <ScreenFrame testID="quote-sheet" top={false} style={{ flex: 1, backgroundColor: c.bg }}>
          <ClockRow
            style={{
              flexDirection: "row",
              alignItems: "center",
              padding: S["space-4"],
              gap: S["space-3"],
            }}
          >
            <Txt size={22} weight="strong" accessibilityRole="header" style={{ flex: 1 }}>
              {QUOTE_WORDS.title}
            </Txt>
            <RoundButton label={W.done} onPress={onClose} testID="quote-close">
              <CloseIcon color={c.text} />
            </RoundButton>
          </ClockRow>
          <KeyboardAwareScrollView
            bottomOffset={S["space-3"]}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{
              paddingHorizontal: S["space-4"],
              paddingBottom: S["space-4"],
              gap: S["space-3"],
            }}
          >
            {/* On iPhone Duo folded the clock and connection mark run down one side: the rows
                keep clear of them. */}
            <ClockRow style={{ gap: S["space-3"] }}>
              <View
                testID="quote-excerpt"
                accessible
                accessibilityLabel={`${quote.bot}: ${quoting.passage.text}`}
                style={passageFill(c)}
              >
                <Txt size={S["text-sm"]} weight="medium" color="text-muted">
                  {quote.bot}
                </Txt>
                <Txt size={S["text-sm"]} color="text-muted" numberOfLines={6}>
                  {quoting.passage.text}
                </Txt>
              </View>
              {quoteNote && (
                <Txt testID="quote-note" size={S["text-sm"]} color="text-muted">
                  {quoteNote}
                </Txt>
              )}
              <TextInput
                testID="quote-comment"
                autoFocus
                multiline
                value={comment}
                // The sheet closes once it is sent: words typed meanwhile would go with it.
                editable={!quoteSending}
                maxLength={MAX_QUOTE_CHARS}
                placeholder={QUOTE_WORDS.comment}
                placeholderTextColor={c["text-faint"]}
                accessibilityLabel="Comment"
                onChangeText={(text) => {
                  setComment(text);
                  hold(text);
                }}
                style={{
                  maxHeight: 120,
                  fontFamily: FONTS.regular,
                  fontSize: TOUCH.bodyText,
                  lineHeight: lineHeight(TOUCH.bodyText),
                  color: c.text,
                  borderRadius: S["radius-lg"],
                  borderWidth: 1,
                  borderColor: c.border,
                  paddingHorizontal: S["space-3"],
                  paddingVertical: S["space-2"],
                }}
              />
              <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
                <Button
                  testID="quote-add"
                  label={QUOTE_WORDS.add}
                  variant="primary"
                  disabled={quoteSending}
                  style={{ minHeight: TOUCH.taskRow }}
                  onPress={() => {
                    if (canUse?.() === false) return;
                    const refused = quote.onAdd(quoting.passage, comment);
                    if (refused !== null) return setQuoteNote(refused);
                    hold("");
                    onClose();
                  }}
                />
                {quoting.sends && (
                  <Button
                    testID="quote-send"
                    label={QUOTE_WORDS.send}
                    disabled={quoteSending}
                    style={{ minHeight: TOUCH.taskRow }}
                    onPress={() => {
                      if (canUse?.() === false) return;
                      setQuoteSending(true);
                      setQuoteNote(null);
                      hold("");
                      void quote
                        .onSend(quoting.passage, comment, () => mounted.current)
                        .then((refused) => {
                          if (!mounted.current) return;
                          setQuoteSending(false);
                          if (refused === null) return onClose();
                          hold(comment);
                          setQuoteNote(refused);
                        });
                    }}
                  />
                )}
              </View>
            </ClockRow>
          </KeyboardAwareScrollView>
        </ScreenFrame>
      </Modal>
    );
  const field = shown !== null && (
    <TextInput
      testID="select-text-field"
      value={shown}
      editable={false}
      multiline
      scrollEnabled={whole}
      onSelectionChange={({ nativeEvent }) => setSelection(nativeEvent.selection)}
      style={{
        ...(whole ? { flex: 1, textAlignVertical: "top" } : {}),
        fontFamily: FONTS.regular,
        fontSize: TOUCH.bodyText,
        lineHeight: lineHeight(TOUCH.bodyText),
        color: c.text,
        padding: 0,
      }}
    />
  );
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
      visible
      animationType={sheet}
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <ScreenFrame
        testID="select-text-frame"
        top={false}
        style={{ flex: 1, backgroundColor: c.bg }}
      >
        <ScreenScrollHeader bodyID="select-text">
          <ClockRow
            style={{
              flexDirection: "row",
              alignItems: "center",
              padding: S["space-4"],
              gap: S["space-3"],
            }}
          >
            <Txt size={22} weight="strong" accessibilityRole="header" style={{ flex: 1 }}>
              {W.select}
            </Txt>
            <RoundButton label={W.done} onPress={onClose} testID="select-text-done">
              <CloseIcon color={c.text} />
            </RoundButton>
          </ClockRow>
        </ScreenScrollHeader>
        {result === null ? (
          <Txt
            testID="select-reading"
            size={S["text-base"]}
            color="text-muted"
            style={{ paddingHorizontal: S["space-4"] }}
          >
            {W.reading}
          </Txt>
        ) : (
          <>
            {result.failure !== undefined && (
              <View style={{ paddingHorizontal: S["space-4"], gap: S["space-2"] }}>
                <Txt testID="select-partial" size={S["text-base"]} color="text-muted">
                  {`${CUT_WORDS.notice} ${CUT_WORDS.readFailed} ${result.failure}`}
                </Txt>
                {onRetry && (
                  <Button
                    testID="select-retry"
                    label={W.tryAgain}
                    style={{ alignSelf: "flex-start", minHeight: TOUCH.taskRow }}
                    onPress={() => {
                      if (canUse?.() === false) return;
                      setSelection(null);
                      onRetry();
                    }}
                  />
                )}
              </View>
            )}
            {whole ? (
              <View testID="select-text" style={{ flex: 1, paddingHorizontal: S["space-4"] }}>
                {field}
              </View>
            ) : (
              <ScrollView
                testID="select-text"
                contentContainerStyle={{ paddingHorizontal: S["space-4"] }}
              >
                {field}
              </ScrollView>
            )}
          </>
        )}
        {addNote && (
          <Txt
            testID="add-to-chat-note"
            size={S["text-sm"]}
            color="text-muted"
            style={{ paddingHorizontal: S["space-4"] }}
          >
            {addNote}
          </Txt>
        )}
        {result && shown !== null && (
          <View
            style={{
              flexDirection: "row",
              flexWrap: "wrap",
              gap: S["space-2"],
              padding: S["space-4"],
            }}
          >
            {onAddToChat && (
              <Button
                testID="add-to-chat"
                label={W.addToChat}
                variant="primary"
                style={{ minHeight: TOUCH.taskRow }}
                onPress={() => {
                  if (canUse?.() === false) return;
                  const refused = onAddToChat(selectedText(shown, selection));
                  if (refused === null) return onClose();
                  setAddNote(refused);
                  AccessibilityInfo.announceForAccessibilityWithOptions(refused, { queue: true });
                }}
              />
            )}
            {passage && (
              <Button
                testID="select-quote"
                label={QUOTE_WORDS.quote}
                style={{ minHeight: TOUCH.taskRow }}
                onPress={() => {
                  if (canUse?.() === false) return;
                  setQuoting({ passage, sends: quote!.offersSend() });
                }}
              />
            )}
            <Button
              testID="select-copy"
              label={result.failure === undefined ? W.copy : W.copyShown}
              style={{ minHeight: TOUCH.taskRow }}
              onPress={() => {
                if (canUse?.() === false) return;
                void copyAndSay(
                  selectedText(shown, selection),
                  result.failure === undefined ? W.copied : W.copiedShown,
                );
              }}
            />
          </View>
        )}
      </ScreenFrame>
    </Modal>
  );
}

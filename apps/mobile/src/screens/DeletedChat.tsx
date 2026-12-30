// In place of an open chat that another device deleted, or whose bot went (#8479): what became of
// it, and what the person had not sent. Nothing of that goes into another chat by itself. Copy takes
// the words and leaves them here; only Discard lets go of them. Home offers the same for a chat
// that wasn't open, by a line of its own.

import type { ClawtrateState, QuestionCard } from "@clawtrate/core";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { AccessibilityInfo, ScrollView, View } from "react-native";
import {
  GONE_WORDS as W,
  goneLine,
  useGoneChat,
  type GoneChat,
  type OpenChat,
} from "../../../../packages/ui/src/gone-chat.ts";
import { onQuotes } from "../../../../packages/ui/src/quotes.ts";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { ClockRow, ScreenFrame, type ScreenPane } from "../components/ScreenFrame.tsx";
import { TaskNotice } from "../components/TaskActions.tsx";
import { BackButton } from "../components/Top.tsx";
import { Button, Txt } from "../components/ui.tsx";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { COMPOSER_WORDS } from "../presentation/composer.ts";
import { barBack } from "../presentation/vertical-bar.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { discardUnsent, leaveMessage, unsentAt, type Place } from "../unsent.ts";
import { copyAndSay } from "./SelectText.tsx";

const say = (words: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });

type ScreenProps = {
  state: ClawtrateState;
  onBack: () => void;
  backLabel: string;
  covered: boolean;
  pane?: ScreenPane | undefined;
};

/** `children` draws the chat, told what became of it once it left the list. */
export function HeldChat({
  taskKey,
  held,
  children,
  ...screen
}: ScreenProps & {
  taskKey: string;
  held: OpenChat | null;
  children: (gone: GoneChat | null) => ReactNode;
}) {
  const { send } = useRuntime();
  const bridge = useMemo(() => ({ invoke: send }), [send]);
  const gone = useGoneChat(held, screen.state, bridge);
  // The engine says it of the open chat alone, and it is open no more once this has said so.
  const [deleted, setDeleted] = useState<GoneChat | null>(null);
  if (held === null ? deleted !== null : gone?.how === "deleted" && deleted === null)
    setDeleted(held && gone);
  // Which answer is private goes with the transcript, before the chat is known to be deleted.
  const transcript = held === null ? screen.state.transcripts[taskKey] : undefined;
  const cards = useRef<readonly QuestionCard[] | undefined>(undefined);
  useEffect(() => {
    if (transcript?.status === "ready") cards.current = transcript.questions;
  }, [transcript]);
  if (held === null || deleted === null) return children(gone);
  return (
    <DeletedChat
      {...screen}
      gone={deleted}
      cards={cards.current}
      place={{ gatewayId: deleted.gatewayId, taskKey }}
    />
  );
}

export function DeletedChat({
  gone = null,
  cards,
  place: { gatewayId, taskKey },
  state,
  onBack,
  backLabel,
  covered,
  pane,
}: ScreenProps & {
  /** Null for a chat that wasn't open as it went. */
  gone?: GoneChat | null;
  /** Its questions, as this phone last read them. */
  cards?: readonly QuestionCard[] | undefined;
  place: Place;
}) {
  const runtime = useRuntime();
  const { drafts, attached, redact } = runtime;
  const { c } = useTheme();
  const navBar = useNavBar();
  const rail = useVerticalBar();
  const vertical = rail && !navBar;
  const place = useMemo(() => ({ gatewayId, taskKey }), [gatewayId, taskKey]);
  useLayoutEffect(() => leaveMessage(runtime, place, cards), [runtime, place, cards]);
  const titleOf = (key: string) =>
    Object.values(state.tasksByBot)
      .flat()
      .find((task) => task.key === key)?.title;
  // Followed as it comes back later too: a message on its way that the engine refused.
  const read = () => JSON.stringify(unsentAt(runtime, place, titleOf));
  const [follow] = useState(() => (changed: () => void) => {
    const stops = [drafts, attached, drafts.questions].map((each) => each.subscribe(changed));
    stops.push(onQuotes(changed));
    return () => stops.forEach((stop) => stop());
  });
  const { text, files, answer } = JSON.parse(useSyncExternalStore(follow, read)) as ReturnType<
    typeof unsentAt
  >;
  const unsent = text !== "" || files.length > 0 || answer;
  const line = redact(gone ? goneLine(gone) : W.wasDeleted);
  const said = useRef(false);
  useEffect(() => {
    if (covered || said.current || !gone) return;
    said.current = true;
    say(line);
  }, [covered, gone, line]);
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  const small = { size: S["text-sm"], color: "text-muted" } as const;
  return (
    <ScreenFrame
      testID="deleted-chat"
      top={!navBar}
      rail={rail}
      pane={pane}
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      {vertical && <VerticalBar actions={[barBack(backLabel, onBack)]} />}
      {navBar && (
        <NavBar
          title={redact(gone ? (gone.task.isMain ? gone.bot.name : gone.task.title) : W.label)}
        />
      )}
      {!navBar && !vertical && (
        <ClockRow style={{ flexDirection: "row", padding: S["space-3"] }}>
          <BackButton label={backLabel} onPress={onBack} />
        </ClockRow>
      )}
      <ScrollView
        contentContainerStyle={{
          flexGrow: 1,
          justifyContent: "center",
          gap: S["space-4"],
          padding: S["space-4"],
        }}
      >
        <View style={{ gap: S["space-1"] }}>
          <Txt weight="strong" accessibilityRole="header">
            {line}
          </Txt>
          {gone && unsent && <Txt color="text-muted">{W.unsent}</Txt>}
        </View>
        {text !== "" && (
          <Txt
            testID="unsent-words"
            selectable
            style={{
              padding: S["space-4"],
              borderRadius: S["radius-lg"],
              backgroundColor: c["bg-bubble"],
            }}
          >
            {redact(text)}
          </Txt>
        )}
        {answer && (
          <View style={{ gap: S["space-1"] }}>
            <Txt>{COMPOSER_WORDS.unsentAnswer}</Txt>
            <Txt {...small}>{COMPOSER_WORDS.questionGone}</Txt>
          </View>
        )}
        {files.length > 0 && (
          <View style={{ gap: S["space-1"] }}>
            <Txt {...small}>{W.files}</Txt>
            <Txt>{redact(files.join(", "))}</Txt>
            <Txt {...small}>{text === "" ? W.onlyFiles : W.filesNote}</Txt>
          </View>
        )}
        {unsent && (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}>
            {text !== "" && (
              <Button
                testID="unsent-copy"
                variant="primary"
                label={copied ? "Copied" : W.copy}
                spoken={W.copy}
                style={{ minHeight: TOUCH.taskRow }}
                onPress={() =>
                  void copyAndSay(redact(text), W.copied).then(
                    (done) => done && setCopied((presses) => presses + 1),
                  )
                }
              />
            )}
            <Button
              testID="unsent-discard"
              label={W.discard}
              style={{ minHeight: TOUCH.taskRow }}
              onPress={() => {
                discardUnsent(runtime, place);
                onBack();
              }}
            />
          </View>
        )}
      </ScrollView>
    </ScreenFrame>
  );
}

/** Home's line for words in a deleted chat that isn't open. */
export function LeftWordsNotice({
  onShow,
  onDismiss,
}: {
  onShow: () => void;
  onDismiss: () => void;
}) {
  useEffect(() => say(W.left), []);
  return (
    <ScreenFrame top={false} style={{ paddingHorizontal: S["space-2"] }}>
      <TaskNotice
        pinned
        notice={{ text: W.left, tone: "info" }}
        undo={{ label: W.show, spoken: `${W.show}: ${W.label}`, onPress: onShow }}
        onDismiss={onDismiss}
      />
    </ScreenFrame>
  );
}

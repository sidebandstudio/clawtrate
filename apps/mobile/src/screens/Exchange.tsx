import type { Bot, ClawtrateState } from "@clawtrate/core";
import { ScrollView, View } from "react-native";
import { olderMessages, replyGone } from "../../../../packages/ui/src/cards/exchange-pages.ts";
import { stampTime } from "../../../../packages/ui/src/format.ts";
import { CUT_WORDS } from "../../../../packages/ui/src/message-words.ts";
import { Avatar } from "../components/Avatar.tsx";
import { useEngineUpdate } from "../components/EngineUpdateSheet.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { MessageFiles, type FileOpening } from "../components/MessageFiles.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { SwipeBack, type BackReveal } from "../components/SwipeBack.tsx";
import { BackButton } from "../components/Top.tsx";
import { Button, PageTitle, Txt } from "../components/ui.tsx";
import { VerticalBar, useVerticalBar } from "../components/VerticalBar.tsx";
import { useExchange } from "../exchange.ts";
import { useMachine } from "../machine.ts";
import { scrubText } from "../presentation/action-details.ts";
import { notConnected } from "../presentation/gateway-state.ts";
import { updateExchange } from "../presentation/messaged.ts";
import { barBack } from "../presentation/vertical-bar.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH } from "../theme/index.ts";

export function Exchange({
  state,
  taskKey,
  me,
  other,
  files,
  onBack,
  left,
  onPreviewChat,
}: {
  state: ClawtrateState;
  taskKey: string;
  me: Bot;
  other: Bot;
  files: FileOpening | undefined;
  onBack: () => void;
  left: number;
  onPreviewChat: ((reveal: BackReveal | null) => void) | undefined;
}) {
  const { redact, redactExcerpt } = useRuntime();
  const machine = useMachine();
  const update = useEngineUpdate(state.connection);
  const { held, online, failed, busy, earlier, retry } = useExchange(
    taskKey,
    other.id,
    state.connection,
  );
  const navBar = useNavBar();
  const rail = useVerticalBar();
  const meName = scrubText(me.name, redact);
  const otherName = scrubText(other.name, redact);
  const title = `${meName} and ${otherName}`;
  const notice = () => {
    if (!online) return notConnected(machine);
    if (failed === "unsupported") return updateExchange(machine);
    if (failed) return "Couldn't load this exchange.";
    if (!held) return "Loading messages…";
    if (held.older) return olderMessages(otherName);
    return held.messages.length ? null : "No messages in this exchange.";
  };
  const note = notice();
  return (
    <View
      testID="exchange"
      accessibilityViewIsModal
      style={{ position: "absolute", top: 0, bottom: 0, left: 0, right: 0 }}
    >
      {navBar && <NavBar title={title} inner={{ back: "Chat", onBack }} />}
      {rail && !navBar && <VerticalBar actions={[barBack("Back to chat", onBack)]} />}
      <SwipeBack page="exchange" left={left} onBack={onBack} onPreview={onPreviewChat}>
        <ScreenFrame top={!navBar} rail={rail} pane={left > 0 ? "detail" : undefined}>
          {!navBar && (
            <ClockRow
              style={{
                flexDirection: "row",
                alignItems: "center",
                gap: S["space-2"],
                paddingHorizontal: S["space-3"],
              }}
            >
              {!rail && <BackButton label="Back to chat" onPress={onBack} />}
              <PageTitle style={{ flex: 1 }}>{title}</PageTitle>
            </ClockRow>
          )}
          <ScrollView
            testID="exchange-list"
            maintainVisibleContentPosition={{ minIndexForVisible: 1 }}
            contentContainerStyle={{
              padding: S["space-4"],
              gap: S["space-4"],
              ...(!held?.messages.length && { flexGrow: 1, justifyContent: "center" }),
            }}
          >
            <View collapsable={false} style={{ gap: S["space-2"] }}>
              {note && (
                <Txt
                  color="text-muted"
                  accessibilityRole={failed ? "alert" : undefined}
                  style={!held?.messages.length && { textAlign: "center" }}
                >
                  {scrubText(note, redact)}
                </Txt>
              )}
              {online &&
                (failed ? (
                  failed === "unsupported" ? (
                    <View style={{ alignSelf: "center" }}>{update.button}</View>
                  ) : (
                    <Button
                      testID="exchange-retry"
                      label="Try again"
                      onPress={retry}
                      style={{ alignSelf: "center" }}
                    />
                  )
                ) : (
                  held?.earlier && (
                    <Button
                      testID="exchange-earlier"
                      label={busy ? "Loading messages…" : "Show earlier messages"}
                      disabled={busy}
                      onPress={earlier}
                      style={{ alignSelf: "center" }}
                    />
                  )
                ))}
            </View>
            {held?.messages.map((message) => {
              const writer = message.botId === me.id ? me : other;
              const name = writer === me ? meName : otherName;
              const time = stampTime(message.at);
              return (
                <View key={message.id} collapsable={false} style={{ gap: S["space-2"] }}>
                  <View
                    testID="exchange-writer"
                    accessible
                    accessibilityLabel={`${name}, ${time}`}
                    style={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      alignItems: "center",
                      gap: S["space-2"],
                    }}
                  >
                    <Avatar bot={writer} size={24} />
                    <Txt weight="strong" size={TOUCH.bodyText}>
                      {name}
                    </Txt>
                    <Txt color="text-muted" size={S["text-sm"]}>
                      {time}
                    </Txt>
                  </View>
                  {!!message.text && (
                    <Markdown
                      text={scrubText(
                        message.cut ? redactExcerpt(message.text) : message.text,
                        redact,
                      )}
                      onScreen
                      selectable
                    />
                  )}
                  {message.cut && <Txt color="text-muted">{CUT_WORDS.notice}</Txt>}
                  <MessageFiles
                    taskKey={message.taskKey}
                    files={message.files.map((file) => ({
                      ...file,
                      name: scrubText(file.name, redact),
                    }))}
                    opening={files}
                  />
                  {message.replyGone && <Txt color="text-muted">{replyGone(otherName)}</Txt>}
                </View>
              );
            })}
          </ScrollView>
        </ScreenFrame>
      </SwipeBack>
      {update.sheet}
    </View>
  );
}

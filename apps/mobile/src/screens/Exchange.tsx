import type { Bot, ClawtrateState, ExchangePlace } from "@clawtrate/core";
import { NotAvailable } from "@clawtrate/engine-client";
import { useCallback, useEffectEvent, useLayoutEffect, useState } from "react";
import { ScrollView, View } from "react-native";
import {
  backTo,
  exchangeSignal,
  olderMessages,
  replyGone,
  withEarlier,
  withNewest,
  type HeldExchange,
} from "../../../../packages/ui/src/cards/exchange-pages.ts";
import { stampTime } from "../../../../packages/ui/src/format.ts";
import { sameShown } from "../../../../packages/ui/src/stamp.ts";
import { CUT_WORDS } from "../../../../packages/ui/src/message-words.ts";
import { Avatar } from "../components/Avatar.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { MessageFiles, type FileOpening } from "../components/MessageFiles.tsx";
import { NavBar, useNavBar } from "../components/NavBar.tsx";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { SwipeBack, type BackReveal } from "../components/SwipeBack.tsx";
import { BackButton } from "../components/Top.tsx";
import { Button, PageTitle, Txt } from "../components/ui.tsx";
import { VerticalBar, useVerticalBar } from "../components/VerticalBar.tsx";
import { useMachine } from "../machine.ts";
import { scrubText } from "../presentation/action-details.ts";
import { notConnected } from "../presentation/gateway-state.ts";
import { updateExchange } from "../presentation/messaged.ts";
import { barBack } from "../presentation/vertical-bar.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH } from "../theme/index.ts";

function useExchange(state: ClawtrateState, taskKey: string, botId: string) {
  const { send, client } = useRuntime();
  const { gatewayId, target, connectedAt } = state.connection;
  const signal = exchangeSignal(state, taskKey, botId);
  const online = signal !== null;
  const [held, setHeld] = useState<HeldExchange | null>(null);
  const [failed, setFailed] = useState<"newest" | "earlier" | "unsupported" | null>(null);
  const [again, setAgain] = useState(0);
  const [before, setBefore] = useState<ExchangePlace | null>(null);
  const current = useCallback(() => {
    const { connection } = client.store.get();
    return (
      connection.status === "connected" && sameShown({ gatewayId, target, connectedAt }, connection)
    );
  }, [client, gatewayId, target, connectedAt]);
  const read = useCallback(
    async (place?: ExchangePlace) => {
      const page = await send({
        type: "readExchange",
        key: taskKey,
        botId,
        stamp: { gatewayId, target },
        ...(place && { before: place }),
      });
      if (!current()) throw new Error("Connection changed");
      if (page.status === "unsupported") throw new NotAvailable();
      return page;
    },
    [send, taskKey, botId, gatewayId, target, current],
  );
  const known = useEffectEvent(() => new Set(held?.messages.map((each) => each.id)));

  useLayoutEffect(() => {
    if (signal === null) return;
    let live = true;
    const ids = known();
    const newest = async () => {
      const page = await read();
      if (!live) return;
      const joined = ids.size
        ? await backTo(ids, page, async (place) => {
            const earlier = await read(place);
            if (!live) throw new Error("Closed");
            return earlier;
          })
        : page;
      if (!live) return;
      setHeld((now) => withNewest(now, joined));
      setFailed((now) => (now === "earlier" ? now : null));
    };
    void newest().catch((error) => {
      if (live && current()) setFailed(error instanceof NotAvailable ? "unsupported" : "newest");
    });
    return () => {
      live = false;
    };
  }, [signal, read, again, current]);

  // A new message changes the newest read, but not the cursor an earlier page was asked for.
  useLayoutEffect(() => {
    if (!before || !online) return;
    let live = true;
    void read(before).then(
      (page) => {
        if (!live) return;
        setHeld((now) => withEarlier(now, page));
        setBefore(null);
      },
      (error) => {
        if (!live || !current()) return;
        setBefore(null);
        setFailed(error instanceof NotAvailable ? "unsupported" : "earlier");
      },
    );
    return () => {
      live = false;
    };
  }, [before, online, current, read]);

  return {
    held,
    online,
    failed,
    busy: !!before,
    earlier: () => setBefore(held?.earlier ?? null),
    retry: () => {
      setFailed(null);
      if (failed === "earlier") setBefore(held?.earlier ?? null);
      else setAgain((n) => n + 1);
    },
  };
}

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
  const { held, online, failed, busy, earlier, retry } = useExchange(state, taskKey, other.id);
  const navBar = useNavBar();
  const rail = useVerticalBar();
  const title = redact(`${me.name} and ${other.name}`);
  const notice = () => {
    if (!online) return notConnected(machine);
    if (failed === "unsupported") return updateExchange(machine);
    if (failed) return "Couldn't load this exchange.";
    if (!held) return "Loading messages…";
    if (held.older) return olderMessages(other.name);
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
                  {note}
                </Txt>
              )}
              {online &&
                (failed
                  ? failed !== "unsupported" && (
                      <Button
                        testID="exchange-retry"
                        label="Try again"
                        onPress={retry}
                        style={{ alignSelf: "center" }}
                      />
                    )
                  : held?.earlier && (
                      <Button
                        testID="exchange-earlier"
                        label={busy ? "Loading messages…" : "Show earlier messages"}
                        disabled={busy}
                        onPress={earlier}
                        style={{ alignSelf: "center" }}
                      />
                    ))}
            </View>
            {held?.messages.map((message) => {
              const writer = message.botId === me.id ? me : other;
              const name = redact(writer.name);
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
                      text={message.cut ? redactExcerpt(message.text) : redact(message.text)}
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
                  {message.replyGone && <Txt color="text-muted">{replyGone(other.name)}</Txt>}
                </View>
              );
            })}
          </ScrollView>
        </ScreenFrame>
      </SwipeBack>
    </View>
  );
}

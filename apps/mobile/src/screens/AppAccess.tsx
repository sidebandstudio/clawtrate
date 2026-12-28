// "Who can use it": the bot an app is of reads and changes it, and each other bot does what the
// person chooses here.

import {
  gatewayStamp,
  type AppAccess as Access,
  type AppSummary,
  type ClawtrateState,
} from "@clawtrate/core";
import { Host, LabeledContent, List, Picker, Section, Text as UIText } from "@expo/ui/swift-ui";
import {
  background,
  disabled,
  font,
  foregroundStyle,
  listRowBackground,
  listStyle,
  pickerStyle,
  scrollContentBackground,
  tag,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { useEffect, useState } from "react";
import { Alert } from "react-native";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { Button, Name } from "../components/ui.tsx";
import { appRights, APPS_WORDS as W } from "../presentation/apps.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";

type Level = Access["level"] | "none";
const LEVELS: Level[] = ["none", "read", "change"];

export function AppAccess({
  state,
  app,
  onClose,
}: {
  state: ClawtrateState;
  app: AppSummary;
  onClose: () => void;
}) {
  const { c, scheme } = useTheme();
  const { client, send, redact } = useRuntime();
  const [levels, setLevels] = useState<ReadonlyMap<string, Level> | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const { connectedAt } = state.connection;
  const connected = state.connection.status === "connected";
  // Read again after a reconnect: it may have changed on another device meanwhile.
  useEffect(() => {
    if (!connected) return;
    let shown = true;
    send({ type: "readApp", appId: app.id, stamp: gatewayStamp(client.store.get().connection) })
      .then(({ access }) => {
        if (!shown) return;
        setLevels(new Map(access.map(({ botId, level }) => [botId, level])));
        setFailed(null);
      })
      .catch((error: unknown) => shown && setFailed(refusalWords(error, redact)));
    return () => {
      shown = false;
    };
  }, [app.id, connected, connectedAt, client, send, redact]);
  const choose = (botId: string, level: Level) => {
    const was = levels?.get(botId) ?? "none";
    if (level === was) return;
    const put = (next: Level) => setLevels((now) => new Map(now).set(botId, next));
    put(level);
    send({
      type: "setAppAccess",
      appId: app.id,
      botId,
      level,
      stamp: gatewayStamp(client.store.get().connection),
    }).catch((error: unknown) => {
      put(was);
      Alert.alert(refusalWords(error, redact), undefined, undefined, {
        userInterfaceStyle: scheme,
      });
    });
  };
  const owner = state.bots.find((bot) => bot.id === app.botId);
  const words = (text: string, color: "text" | "text-muted" = "text-muted") => (
    <UIText modifiers={[font({ textStyle: "body" }), foregroundStyle(c[color])]}>{text}</UIText>
  );
  return (
    <ScreenFrame top={false} testID="app-access" style={{ flex: 1, backgroundColor: c.bg }}>
      <ClockRow
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-3"],
          padding: S["space-4"],
        }}
      >
        <Name accessibilityRole="header" size={TOUCH.bodyText} weight="strong" style={{ flex: 1 }}>
          {W.who}
        </Name>
        <Button label={W.done} testID="app-access-done" onPress={onClose} />
      </ClockRow>
      <Host style={{ flex: 1 }} colorScheme={scheme}>
        <List
          modifiers={[
            listStyle("insetGrouped"),
            scrollContentBackground("hidden"),
            background(c.bg),
          ]}
        >
          <Section
            modifiers={[listRowBackground(c["bg-bubble"])]}
            footer={
              <UIText
                modifiers={[font({ textStyle: "footnote" }), foregroundStyle(c["text-muted"])]}
              >
                {failed ?? W.whoWhy}
              </UIText>
            }
          >
            {owner && <LabeledContent label={redact(owner.name)}>{words(W.own)}</LabeledContent>}
            {state.bots
              .filter((bot) => bot.id !== app.botId)
              .map((bot) => (
                <Picker
                  key={bot.id}
                  testID={`app-access-${bot.id}`}
                  label={redact(bot.name)}
                  selection={levels?.get(bot.id) ?? "none"}
                  onSelectionChange={(next) => next !== null && choose(bot.id, next as Level)}
                  modifiers={[
                    pickerStyle("menu"),
                    disabled(!levels || !appRights(state).manage),
                    tint(c["text-muted"]),
                  ]}
                >
                  {LEVELS.map((level) => (
                    <UIText key={level} modifiers={[tag(level)]}>
                      {W.levels[level]}
                    </UIText>
                  ))}
                </Picker>
              ))}
          </Section>
        </List>
      </Host>
    </ScreenFrame>
  );
}

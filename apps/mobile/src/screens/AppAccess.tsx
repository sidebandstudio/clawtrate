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
import { Alert, View } from "react-native";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { Button, Name, Txt } from "../components/ui.tsx";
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
  const [saving, setSaving] = useState<string[]>([]);
  const [reads, setReads] = useState(0);
  const { connectedAt } = state.connection;
  const connected = state.connection.status === "connected";
  // Read again after a reconnect: it may have changed on another device meanwhile.
  useEffect(() => {
    setFailed(null);
    if (!connected) {
      setLevels(null);
      return;
    }
    let shown = true;
    send({ type: "readApp", appId: app.id, stamp: gatewayStamp(client.store.get().connection) })
      .then(({ access }) => {
        if (!shown) return;
        setLevels(new Map(access.map(({ botId, level }) => [botId, level])));
        setFailed(null);
      })
      .catch((error: unknown) => {
        if (!shown) return;
        setLevels(null);
        setFailed(refusalWords(error, redact));
      });
    return () => {
      shown = false;
    };
  }, [app.id, app.updatedAt, connected, connectedAt, client, send, redact, reads]);
  const choose = async (botId: string, level: Level) => {
    if (level === (levels?.get(botId) ?? "none")) return;
    setSaving((ids) => [...ids, botId]);
    try {
      await send({
        type: "setAppAccess",
        appId: app.id,
        botId,
        level,
        stamp: gatewayStamp(client.store.get().connection),
      });
      setLevels((now) => now && new Map(now).set(botId, level));
      // A read started before the save may still have the previous choice.
      setReads((n) => n + 1);
    } catch (error) {
      Alert.alert(refusalWords(error, redact), undefined, undefined, {
        userInterfaceStyle: scheme,
      });
    } finally {
      setSaving((ids) => ids.filter((id) => id !== botId));
    }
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
      {!connected || !levels ? (
        <View style={{ padding: S["space-4"], gap: S["space-3"] }}>
          <Txt color="text-muted" accessibilityLiveRegion="polite">
            {connected ? (failed ?? W.loading) : W.notConnected}
          </Txt>
          {connected && failed && (
            <Button
              testID="app-access-retry"
              label={W.tryAgain}
              onPress={() => setReads((n) => n + 1)}
            />
          )}
        </View>
      ) : (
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
                  {W.whoWhy}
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
                    selection={levels.get(bot.id) ?? "none"}
                    onSelectionChange={(next) => next !== null && choose(bot.id, next as Level)}
                    modifiers={[
                      pickerStyle("menu"),
                      disabled(saving.includes(bot.id) || !appRights(state).manage),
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
      )}
    </ScreenFrame>
  );
}

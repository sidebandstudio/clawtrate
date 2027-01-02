import {
  gatewayStamp,
  type AppDetail,
  type BridgeCommand,
  type ClawtrateState,
  type RemovedApp,
} from "@clawtrate/core";
import {
  Button as UIButton,
  Host,
  HStack,
  List,
  Section,
  Text as UIText,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityLabel,
  background,
  buttonStyle,
  controlSize,
  disabled,
  font,
  foregroundStyle,
  frame,
  listRowBackground,
  listStyle,
  scrollContentBackground,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Alert, ScrollView, useWindowDimensions, View } from "react-native";
import {
  REFRESH_FAILED,
  useActivityUpdates,
  type Activity,
} from "../../../../packages/ui/src/apps/activity.ts";
import {
  activityValue,
  entryFacts,
  purgeBody,
  verb,
  who,
} from "../../../../packages/ui/src/apps/words.ts";
import { clockTime, listDay } from "../../../../packages/ui/src/format.ts";
import { ClockRow, ScreenFrame } from "../components/ScreenFrame.tsx";
import { Button, Name, Txt } from "../components/ui.tsx";
import { activityDays, appRights, APPS_WORDS as W } from "../presentation/apps.ts";
import { refusalWords } from "../presentation/composer.ts";
import { useRuntime } from "../runtime.ts";
import { accessibilitySize, S, stacked, TOUCH, useTheme } from "../theme/index.ts";

const AppFrame = lazy(() => import("../components/AppFrame.tsx"));

export type HistoryParams = {
  page: typeof W.designs | typeof W.activity | typeof W.recentlyDeleted;
  appId: string | null;
  previewing?: boolean;
};

type History = AppDetail | Activity | RemovedApp[];

export function AppHistory({
  state,
  page,
  appId,
  previewing,
  onClose,
}: HistoryParams & { state: ClawtrateState; onClose: () => void }) {
  const { c, scheme } = useTheme();
  const { send, redact, openApps } = useRuntime();
  const { use, manage } = appRights(state);
  const { gatewayId, target, connectedAt, status } = state.connection;
  const connected = status === "connected";
  const { version, changed } = state.apps?.find((app) => app.id === appId) ?? {};
  const [data, setData] = useState<History | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [reads, setReads] = useState(0);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<number | null>(null);
  const refresh = () => setReads((n) => n + 1);
  useEffect(() => {
    setData(null);
    setFailed(null);
    if (!connected) return;
    let shown = true;
    const stamp = { gatewayId, target };
    const read =
      appId === null
        ? send({ type: "listRemovedApps", stamp })
        : page === W.activity
          ? send({ type: "readAppActivity", appId, stamp })
          : send({ type: "readApp", appId, stamp });
    void read.then(
      (result) => {
        if (shown) setData(result);
      },
      (error) => {
        if (shown) setFailed(refusalWords(error, redact));
      },
    );
    return () => {
      shown = false;
    };
  }, [send, redact, connected, connectedAt, gatewayId, target, version, appId, page, reads]);

  const stamp = gatewayStamp(state.connection);
  const readActivity = (before?: number) =>
    send({
      type: "readAppActivity",
      appId: appId!,
      stamp,
      ...(before !== undefined && { before }),
    });
  useActivityUpdates(data && "changes" in data ? data : null, changed, busy, readActivity, setData);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const run = async (
    command: Extract<
      BridgeCommand,
      { type: "undoAppChange" | "useAppVersion" | "restoreApp" | "purgeApp" }
    >,
  ) => {
    setBusy(true);
    try {
      if (command.type === "purgeApp") await openApps.purge(command);
      else await send(command);
      if (!mounted.current) return;
      if (command.type === "useAppVersion") onClose();
      else refresh();
    } catch (error) {
      if (!mounted.current) return;
      Alert.alert(refusalWords(error, redact), undefined, undefined, {
        userInterfaceStyle: scheme,
      });
      if (command.type === "undoAppChange") {
        const latest = await readActivity().catch(() => null);
        if (latest?.changes.some((row) => row.change === command.change))
          setData((current) => (current === data ? latest : current));
      } else refresh();
    } finally {
      setBusy(false);
    }
  };
  const purge = async (app: RemovedApp, confirmed?: number | null) => {
    const pending = await openApps.waitingEntries(app.id);
    if (!mounted.current) return;
    if (pending === confirmed)
      return run({ type: "purgeApp", appId: app.id, removedAt: app.removedAt, stamp });
    Alert.alert(
      W.purgeTitle(redact(app.name)),
      purgeBody(app, pending),
      [
        { text: W.cancel, style: "cancel" },
        {
          text: W.purge,
          style: "destructive",
          onPress: () => void purge(app, pending),
        },
      ],
      { userInterfaceStyle: scheme },
    );
  };

  const { fontScale } = useWindowDimensions();
  const large = stacked(fontScale);
  const Instructions = large ? ScrollView : View;
  const spacing = {
    paddingHorizontal: S["space-4"],
    gap: S["space-2"],
    paddingBottom: S["space-2"],
  };
  const Row = accessibilitySize(fontScale) ? VStack : HStack;
  const details = [frame({ maxWidth: Infinity, alignment: "leading" })];
  const section = [listRowBackground(c["bg-bubble"])];
  const title = (text: string) => (
    <UIText modifiers={[font({ textStyle: "body", weight: "semibold" }), foregroundStyle(c.text)]}>
      {text}
    </UIText>
  );
  const line = (text: string, key?: number) => (
    <UIText
      key={key}
      modifiers={[font({ textStyle: "subheadline" }), foregroundStyle(c["text-muted"])]}
    >
      {redact(text)}
    </UIText>
  );
  const button = (id: string, label: string, subject: string, onPress: () => void) => (
    <UIButton
      testID={id}
      label={label}
      onPress={onPress}
      modifiers={[
        buttonStyle("bordered"),
        tint(label === W.purge ? c.danger : c.accent),
        disabled(busy),
        controlSize("large"),
        accessibilityLabel([label, subject].filter(Boolean).join(", ")),
      ]}
    />
  );
  const rows = (data: History) => {
    if (Array.isArray(data))
      return data.length === 0
        ? line(W.noDeleted)
        : data.map((app) => {
            const name = redact(app.name);
            return (
              <Section key={app.id} modifiers={section}>
                <VStack alignment="leading" spacing={6}>
                  {title(name)}
                  {line(W.expires(listDay(app.purgedAt)))}
                  {use && manage && !app.readOnly && (
                    <Row spacing={8}>
                      {button(
                        `app-restore-${app.id}`,
                        W.restore,
                        name,
                        () =>
                          void run({
                            type: "restoreApp",
                            appId: app.id,
                            removedAt: app.removedAt,
                            stamp,
                          }),
                      )}
                      {button(`app-purge-${app.id}`, W.purge, name, () => void purge(app))}
                    </Row>
                  )}
                </VStack>
              </Section>
            );
          });
    if ("changes" in data) {
      const { changes, next, earlierFailed, refreshFailed = false } = data;
      if (!changes.length) return line(refreshFailed ? REFRESH_FAILED : W.noChanges);
      const earlier = async (before: number) => {
        setBusy(true);
        const more = await readActivity(before).catch(() => null);
        setData((current) =>
          current !== data
            ? current
            : more
              ? {
                  changes: [...changes, ...more.changes],
                  next: more.next,
                  refreshFailed,
                }
              : { ...data, earlierFailed: true },
        );
        setBusy(false);
      };
      return (
        <>
          {refreshFailed && line(REFRESH_FAILED)}
          {Array.from(activityDays(changes), ([day, group]) => (
            <Section key={day} title={day} modifiers={section}>
              {group.map(({ change, at, by, op, restored, title: entry, fields, undoable }) => {
                const name = redact(`${restored ? "Restored" : verb[op]} ${entry}`);
                return (
                  <Row key={change} spacing={12}>
                    <VStack alignment="leading" spacing={4} modifiers={details}>
                      {title(name)}
                      {op === "update"
                        ? fields.map(({ label, type, before, value }, index) =>
                            line(
                              `${label} from ${activityValue(type, before!, value)} to ${activityValue(type, value, before)}`,
                              index,
                            ),
                          )
                        : fields.length > 0 && line(entryFacts(fields))}
                      {line(`${who(by)} · ${clockTime(at)}`)}
                    </VStack>
                    {use &&
                      !previewing &&
                      undoable &&
                      button(
                        `app-undo-${change}`,
                        W.undo,
                        name,
                        () => void run({ type: "undoAppChange", appId: appId!, change, stamp }),
                      )}
                  </Row>
                );
              })}
            </Section>
          ))}
          {next !== null && (
            <Section modifiers={section}>
              {earlierFailed && line(W.earlierFailed)}
              {button(
                "app-earlier",
                earlierFailed ? W.tryAgain : W.earlier,
                "",
                () => void earlier(next),
              )}
            </Section>
          )}
        </>
      );
    }
    const used = data.versions.filter((v) => v.state === "used");
    return (
      <Section modifiers={section}>
        {used.map(({ n, note, madeAt, madeBy, current }) => {
          const name = redact(note || W.design(n));
          return (
            <Row key={n} spacing={12}>
              <VStack alignment="leading" spacing={4} modifiers={details}>
                {title(name)}
                {line(`${who(madeBy)} · ${listDay(madeAt)}, ${clockTime(madeAt)}`)}
              </VStack>
              {current
                ? line(W.current)
                : button(`app-preview-${n}`, W.preview, name, () => setPreview(n))}
            </Row>
          );
        })}
        {used.length < 2 && line(W.noDesigns)}
      </Section>
    );
  };
  return (
    <ScreenFrame
      top={false}
      bottom={false}
      testID="app-history"
      style={{ flex: 1, backgroundColor: c.bg }}
    >
      <ClockRow
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-3"],
          padding: S["space-4"],
        }}
      >
        <Name accessibilityRole="header" size={TOUCH.bodyText} weight="strong" style={{ flex: 1 }}>
          {preview === null ? page : W.preview}
        </Name>
        <Button
          style={{ minHeight: 44 }}
          label={preview === null ? W.done : W.designs}
          testID="app-history-done"
          onPress={preview === null ? onClose : () => setPreview(null)}
        />
      </ClockRow>
      {!connected || !data ? (
        <View style={{ padding: S["space-4"], gap: S["space-3"] }}>
          <Txt color="text-muted" accessibilityLiveRegion="polite">
            {connected ? (failed ?? W.loading) : W.notConnected}
          </Txt>
          {connected && failed && (
            <Button large label={W.tryAgain} testID="app-history-retry" onPress={refresh} />
          )}
        </View>
      ) : preview !== null && "versions" in data ? (
        <>
          <Instructions
            style={large ? { flexGrow: 0, maxHeight: "40%" } : spacing}
            contentContainerStyle={large ? spacing : undefined}
          >
            <Txt>{preview === data.version ? W.nowCurrent : W.previewCopy}</Txt>
            {use && manage && preview !== data.version && (
              <Button
                large
                label={W.useDesign}
                variant="primary"
                disabled={busy}
                testID="app-use-design"
                onPress={() =>
                  void run({ type: "useAppVersion", appId: data.id, n: preview, stamp })
                }
              />
            )}
          </Instructions>
          <Suspense fallback={<Txt>{W.loading}</Txt>}>
            <AppFrame trial appId={data.id} title={redact(data.name)} version={preview} />
          </Suspense>
        </>
      ) : (
        <Host style={{ flex: 1 }} colorScheme={scheme}>
          <List
            modifiers={[
              listStyle("insetGrouped"),
              scrollContentBackground("hidden"),
              background(c.bg),
            ]}
          >
            {rows(data)}
          </List>
        </Host>
      )}
    </ScreenFrame>
  );
}

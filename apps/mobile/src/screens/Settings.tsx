import { barAction, barBack } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import {
  gatewayStamp,
  type ClawtrateState,
  type ConnectionState,
  type UsagePeriod,
} from "@clawtrate/core";
import { isCleartext, scopeWords } from "../presentation/connect-words.ts";
import {
  accessWords,
  addressWords,
  DEVICE_SWITCHES,
  engineVersionWords,
  GATEWAY_APPEARANCE,
  gatewayActions,
  gatewayProblem,
  gatewayState,
  grantedWords,
  MACHINE_WORDS as M,
  phoneMachine,
  reachWords,
  serverWords,
  settingsGatewayName,
  SETTINGS_WORDS as W,
  type DeviceSwitch,
} from "../presentation/gateway-state.ts";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentRef,
  type ReactNode,
  type Ref,
} from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Image,
  Linking,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  useWindowDimensions,
  View,
  type Text,
} from "react-native";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import { NameValueRow } from "../components/NameValueRow.tsx";
import MARK from "../../assets/logo-mark.png";
import { Access } from "../components/Access.tsx";
import { BackIcon, CheckIcon, CloseIcon, CopyIcon } from "../components/icons.tsx";
import {
  SettingsDivider,
  SettingsGroup,
  SettingsHeader,
  SettingsRow,
  settingsColumn,
  settingsRowStyle,
} from "../components/SettingsRows.tsx";
import { DESKTOP_LICENSES, FONT_LICENSES, THIRD_PARTY_LICENSES } from "../font-licenses.ts";
import { GatewaysPage, useGatewayStatus } from "./Gateways.tsx";
import { Cleartext, ForgetComputer, UseAnotherGateway } from "./Connect.tsx";
import {
  Button,
  Choice,
  lineHeight,
  Name,
  PageTitle,
  RoundButton,
  Txt,
} from "../components/ui.tsx";
import { APP_VERSION, DEVICE_NAME } from "../host/index.ts";
import { useRuntime } from "../runtime.ts";
import type { Push } from "../push.ts";
import { Usage, USAGE_TITLE, type UsageSnapshot } from "./Usage.tsx";
import type { Panes } from "../presentation/panes.ts";
import { BackLayer, SwipeBack, type BackReveal } from "../components/SwipeBack.tsx";
import { useReduceMotion, useSheetAnimation } from "../components/motion.ts";
import { FONTS, S, stacked, type BubblePreference, useTheme } from "../theme/index.ts";

const LICENSES_TITLE = "Licenses";
const NOTIFICATIONS = "Notifications";
/** Clawtrate's own notification page in iOS Settings (`openNotificationSettingsURLString`). */
const NOTIFICATION_SETTINGS_URL = "app-settings:notifications";
const MESSAGES = "Your messages";

const sheetBody = {
  ...settingsColumn,
  paddingBottom: S["space-6"],
  gap: S["space-5"],
} as const;

const HEADING_SIZE = 22;
const HEADING_MAX_SCALE = 3;

/**
 * A header button at the largest text sizes: in a box as tall as the title's first line, so it
 * sits level with that line when the title wraps, and centred beside a title of one line.
 */
function FirstLine({ children }: { children: ReactNode }) {
  const { fontScale } = useWindowDimensions();
  if (!stacked(fontScale)) return children;
  const line = lineHeight(HEADING_SIZE) * Math.min(fontScale, HEADING_MAX_SCALE);
  return <View style={{ height: line, justifyContent: "center" }}>{children}</View>;
}

const SHOW_WORDS = "Show what bots say";
const SHOW_WORDS_NOTE =
  "A notification shows the start of the bot's reply, which only this iPhone can read.";

/**
 * "Show what bots say" (docs/design/push.md, 3.4): this iPhone's own, and off until turned on. It
 * sits under Notifications, On alone, since the words it chooses show only in notifications.
 */
function ShowWordsRow({ push }: { push: Push }) {
  const { c } = useTheme();
  const on = useSyncExternalStore(push.showWords.subscribe, push.showWords.get);
  if (on === null) return null;
  return (
    <>
      <SettingsDivider />
      <Pressable accessible={false} onPress={() => push.setShowWords(!on)} style={settingsRowStyle}>
        <View
          style={{ flex: 1, gap: 2 }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Txt>{SHOW_WORDS}</Txt>
          <Txt size={S["text-sm"]} color="text-muted">
            {SHOW_WORDS_NOTE}
          </Txt>
        </View>
        <Switch
          testID="notifications-show-words"
          accessibilityLabel={SHOW_WORDS}
          accessibilityHint={SHOW_WORDS_NOTE}
          value={on}
          onValueChange={push.setShowWords}
          trackColor={{ false: c["border-strong"], true: c["bg-inverse"] }}
          ios_backgroundColor={c["border-strong"]}
          thumbColor={on ? c["text-inverse"] : undefined}
        />
      </Pressable>
    </>
  );
}

/** What iOS says about Clawtrate's notifications (docs/design/push.md, 4.2), once it has said. */
function NotificationsGroup({ push }: { push: Push }) {
  const permission = useSyncExternalStore(push.permission.subscribe, push.permission.get);
  if (permission === null) return null;
  if (permission === "denied")
    return (
      <SettingsGroup>
        <SettingsRow label="Notifications are off" testID="notifications-off" />
        <View style={{ paddingHorizontal: S["space-4"], paddingBottom: S["space-3"] }}>
          <Button
            label="Open Settings"
            testID="notifications-open-settings"
            onPress={() => void Linking.openURL(NOTIFICATION_SETTINGS_URL).catch(() => {})}
            small
            style={{ alignSelf: "flex-start" }}
          />
        </View>
      </SettingsGroup>
    );
  return (
    <SettingsGroup>
      {permission === "granted" ? (
        <>
          <SettingsRow label={NOTIFICATIONS} value="On" testID="notifications" />
          <ShowWordsRow push={push} />
        </>
      ) : (
        <SettingsRow
          label={NOTIFICATIONS}
          value="Not asked yet"
          testID="notifications"
          onPress={push.ask}
          navigates={false}
        />
      )}
    </SettingsGroup>
  );
}

function SettingsHeading({
  title,
  testID,
  ref,
}: {
  title: string;
  testID?: string | undefined;
  ref?: Ref<ComponentRef<typeof Text>>;
}) {
  const { fontScale } = useWindowDimensions();
  // At the largest text sizes, beside Back and Close, the title wraps between its words; a word
  // too long for a line is made smaller, never broken.
  if (stacked(fontScale))
    return (
      <View
        ref={ref ?? null}
        testID={testID}
        accessible
        accessibilityRole="header"
        accessibilityLabel={title}
        style={{ flex: 1 }}
      >
        <Name
          size={HEADING_SIZE}
          weight="strong"
          maxFontSizeMultiplier={HEADING_MAX_SCALE}
          minimumFontScale={0.5}
          adjustsFontSizeToFit
        >
          {title}
        </Name>
      </View>
    );
  return (
    <PageTitle testID={testID} ref={ref ?? null} style={{ flex: 1 }}>
      {title}
    </PageTitle>
  );
}

const factPadding = { paddingHorizontal: S["space-4"], paddingVertical: S["space-3"] };
const factLabel = { size: S["text-sm"], color: "text-muted" } as const;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={[factPadding, { gap: 2 }]}>
      <Txt size={S["text-sm"]} color="text-muted">
        {label}
      </Txt>
      {children}
    </View>
  );
}

function DeviceSwitchRow({ setting, shown }: { setting: DeviceSwitch; shown: boolean }) {
  const { saves } = useRuntime();
  const { c } = useTheme();
  const { asked, saving, error } = useSyncExternalStore(saves.subscribe, () =>
    saves.get(setting.id),
  );
  // Keep a pending choice until core reports it, even when the person leaves and comes back.
  useEffect(() => {
    if (!saving) saves.settle(setting.id, shown);
  }, [saves, setting.id, shown, asked, saving]);
  const value = asked ?? shown;
  const toggle = (on: boolean) => saves.toggle(setting, on);
  return (
    <>
      <Pressable
        accessible={false}
        disabled={saving}
        onPress={() => toggle(!value)}
        style={settingsRowStyle}
      >
        <View
          style={{ flex: 1, gap: 2 }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <Txt>{setting.label}</Txt>
          <Txt testID={`${setting.id}-note`} size={S["text-sm"]} color="text-muted">
            {setting.note}
          </Txt>
        </View>
        <Switch
          testID={setting.id}
          accessibilityLabel={setting.label}
          accessibilityHint={setting.note}
          value={value}
          disabled={saving}
          onValueChange={toggle}
          trackColor={{ false: c["border-strong"], true: c["bg-inverse"] }}
          ios_backgroundColor={c["border-strong"]}
          thumbColor={value ? c["text-inverse"] : undefined}
        />
      </Pressable>
      {error && (
        <View
          testID={`${setting.id}-error`}
          accessibilityRole="alert"
          style={{ backgroundColor: c["danger-soft"], padding: S["space-4"] }}
        >
          <Txt size={S["text-md"]}>{error}</Txt>
        </View>
      )}
    </>
  );
}

function GatewayDetails({
  connection,
  onGateways,
  onForget,
  busy,
}: {
  connection: ConnectionState;
  onGateways: () => void;
  onForget: () => void;
  busy: boolean;
}) {
  const { c } = useTheme();
  const { send, redact, engine, engineSession } = useRuntime();
  const { label: status, dot } = GATEWAY_APPEARANCE[gatewayState(connection)];
  // On the engine this is the machine's own page, under Machines.
  const machine = engine ? redact(phoneMachine(connection, engineSession)) : undefined;
  const problem = gatewayProblem(connection, machine);
  const actions = gatewayActions(connection);
  const server = serverWords(connection);
  const stamp = gatewayStamp(connection);
  const deviceId = connection.deviceId && redact(connection.deviceId);
  const copyDeviceId = async (id: string) => {
    const { copyAndSay } = await import("./SelectText.tsx");
    await copyAndSay(id, "Copied device ID");
  };

  return (
    <ScrollView testID="gateway-details" contentContainerStyle={sheetBody}>
      {(actions.reconnect || !engine) && (
        <SettingsGroup>
          {actions.reconnect && (
            <SettingsRow
              label={W.reconnect}
              testID="reconnect"
              onPress={() => void send({ type: "retry", stamp }).catch(() => {})}
              disabled={busy}
              navigates={false}
              strong
            />
          )}
          {actions.reconnect && !engine && <SettingsDivider />}
          {!engine && <SettingsRow label="Gateways" testID="gateways-open" onPress={onGateways} />}
        </SettingsGroup>
      )}
      {problem && (
        <View
          testID="gateway-problem"
          accessibilityRole="alert"
          style={{
            backgroundColor: c["danger-soft"],
            borderRadius: S["radius-md"],
            padding: S["space-4"],
            gap: S["space-1"],
          }}
        >
          <Txt weight="medium">{problem.title}</Txt>
          <Txt size={S["text-md"]}>{redact(problem.message)}</Txt>
        </View>
      )}
      <SettingsGroup title="Connection">
        {engine && (
          <>
            <SettingsRow label={reachWords(connection.gatewayUrl)} testID="machine-reach" />
            <SettingsDivider />
          </>
        )}
        <NameValueRow
          style={factPadding}
          label={W.address}
          labelProps={{ ...factLabel, testID: "gateway-address-label" }}
          value={redact(engineSession ? engineSession.host : addressWords(connection.gatewayUrl))}
          valueProps={{ testID: "gateway-address", selectable: true }}
          testID="gateway-address-row"
        />
        <SettingsDivider />
        <NameValueRow
          style={factPadding}
          label={W.state}
          labelProps={factLabel}
          state={{ label: status, tone: dot === "disconnected" ? "off" : dot }}
          stateID="gateway-state"
          valueProps={{ testID: "gateway-state-text" }}
        />
        {server && (
          <>
            <SettingsDivider />
            <NameValueRow
              style={factPadding}
              label={engineSession ? W.version : "Software"}
              labelProps={{ ...factLabel, testID: "gateway-version-label" }}
              value={redact(
                engineSession ? engineVersionWords(connection.serverVersion ?? "") : server,
              )}
              valueProps={{ testID: "gateway-version", selectable: true }}
            />
          </>
        )}
      </SettingsGroup>
      {isCleartext(connection.gatewayUrl) && <Cleartext />}
      <SettingsGroup title={W.device}>
        <NameValueRow
          style={factPadding}
          label="Name"
          labelProps={factLabel}
          value={engineSession ? engineSession.name : DEVICE_NAME}
          valueProps={{ testID: "gateway-device" }}
        />
        {deviceId && (
          <>
            <SettingsDivider />
            <NameValueRow
              style={factPadding}
              label="Device ID"
              labelProps={factLabel}
              value={deviceId.slice(0, 8)}
              valueProps={{ testID: "gateway-device-id" }}
              valueAccessory={
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Copy device ID"
                  testID="gateway-device-copy"
                  hitSlop={S["space-2"]}
                  onPress={() => void copyDeviceId(deviceId)}
                  style={({ pressed }) => ({
                    width: 28,
                    height: 28,
                    alignItems: "center",
                    justifyContent: "center",
                    borderRadius: S["radius-sm"],
                    backgroundColor: pressed ? c["bg-selected"] : "transparent",
                  })}
                >
                  <CopyIcon color={c["text-muted"]} />
                </Pressable>
              }
            />
          </>
        )}
        <SettingsDivider />
        {engineSession ? (
          <NameValueRow
            style={factPadding}
            label={W.access}
            labelProps={factLabel}
            value={accessWords(connection)}
            valueProps={{ testID: "engine-access" }}
          />
        ) : (
          <Fact label={W.scopes}>
            <Txt testID="granted-scopes" selectable>
              {redact(grantedWords(connection))}
            </Txt>
            {connection.status === "connected" &&
              connection.scopes.map((scope) => (
                <Txt key={scope} size={S["text-sm"]} color="text-muted">
                  {redact(scopeWords(scope))}
                </Txt>
              ))}
          </Fact>
        )}
      </SettingsGroup>
      <Access
        connection={connection}
        testID="settings-access"
        cleartextShown
        stamp={stamp}
        disabled={busy}
        briefReadOnly
      />
      {engineSession ? (
        <ForgetComputer computer={machine!} destructive disabled={busy} />
      ) : (
        actions.forget && (
          <UseAnotherGateway
            gatewayUrl={connection.gatewayUrl}
            label="Forget"
            testID="gateway-forget"
            onForgotten={onForget}
            destructive
            confirm={stamp}
            disabled={busy}
          />
        )
      )}
    </ScrollView>
  );
}

type Page = "gateway" | "gateways" | "messages" | "conversation" | "licenses";

export function Settings({
  appearance,
  state,
  now,
  visible,
  onClose,
  onForget,
  onAddGateway,
  layout,
  fullScreen = false,
}: {
  appearance: BubblePreference;
  state: Pick<ClawtrateState, "connection" | "discovery" | "bots" | DeviceSwitch["stateKey"]>;
  now: number;
  layout?: Panes;
  fullScreen?: boolean;
  visible: boolean;
  onClose: () => void;
  /** After Use another gateway: the address screen. */
  onForget: () => void;
  onAddGateway: () => void;
}) {
  const { connection } = state;
  const { busy } = useGatewayStatus();
  const { send, redact, sample, engine, engineSession, push } = useRuntime();
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [page, setPage] = useState<Page | null>(null);
  const gatewayRow = useRef<ComponentRef<typeof Pressable>>(null);
  const gatewayHeading = useRef<ComponentRef<typeof Text>>(null);
  const headingWasShown = useRef<Page | null>(null);
  const [bubbleSaveFailed, setBubbleSaveFailed] = useState(false);
  const [usage, setUsage] = useState<{
    botId: string | null;
    botName?: string;
    period: UsagePeriod;
    overview?: UsageSnapshot;
  } | null>(null);
  const [settingsReveal, setSettingsReveal] = useState<BackReveal | null>(null);
  const [progress] = useState(() => new Animated.Value(1));
  const [direction, setDirection] = useState(1);
  const reduceMotion = useReduceMotion(visible);
  const sheet = useSheetAnimation();
  const vertical = useVerticalBar();
  const inline = fullScreen || vertical;
  const indexUsesBar = vertical && layout?.kind !== "split";
  const railActions = vertical && (indexUsesBar || usage !== null);
  if (!visible && (usage || page)) {
    setPage(null);
    setUsage(null);
  }
  useEffect(() => {
    if (!visible || reduceMotion) {
      progress.setValue(1);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 170,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [page, progress, reduceMotion, visible]);
  const split = layout?.kind === "split" && usage !== null ? layout : null;
  const leftCovered = usage !== null && !split;
  const settingsShown = page === null && !leftCovered;
  // The page the Settings row opens, and on the engine the machine's page under it: VoiceOver goes
  // to the page's heading, and back to the row on Back.
  const headingShown =
    visible && !leftCovered && (page === "gateway" || (engine && page === "gateways"))
      ? page
      : null;
  useEffect(() => {
    if (headingWasShown.current === headingShown) return;
    headingWasShown.current = headingShown;
    const node = headingShown ? gatewayHeading.current : settingsShown ? gatewayRow.current : null;
    if (visible && node) AccessibilityInfo.sendAccessibilityEvent(node, "focus");
  }, [headingShown, settingsShown, visible]);
  const close = () => {
    setPage(null);
    setUsage(null);
    setBubbleSaveFailed(false);
    onClose();
  };
  const openPage = (next: Page) => {
    progress.setValue(reduceMotion ? 1 : 0);
    setDirection(1);
    setPage(next);
  };
  const goBack = (animate = true) => {
    progress.setValue(animate && !reduceMotion ? 0 : 1);
    setDirection(-1);
    setPage(under);
  };
  const backFromUsage = () => {
    if (usage?.botId) setUsage({ ...usage, botId: null });
    else setUsage(null);
  };
  const leftPageUsesBar = indexUsesBar && !split;
  const { label: status, dot } = GATEWAY_APPEARANCE[gatewayState(connection)];
  const actions = gatewayActions(connection);
  // Each page's parent: on the engine, Machines under a machine's page; on a gateway, Gateway.
  const machine = engine ? redact(phoneMachine(connection, engineSession)) : undefined;
  const under: Page | null = engine
    ? page === "gateway"
      ? "gateways"
      : null
    : page === "gateways"
      ? "gateway"
      : null;
  const header = (
    title: string,
    usesBar: boolean,
    back?: { label: string; id: string; press: () => void },
    canClose = true,
    titleId?: string,
    heading?: ReactNode,
  ) => (
    <SettingsHeader top={stacked(fontScale)}>
      {!usesBar && back && (
        <FirstLine>
          <RoundButton label={back.label} onPress={back.press} testID={back.id}>
            <BackIcon color={c.text} />
          </RoundButton>
        </FirstLine>
      )}
      {heading ?? <SettingsHeading title={title} testID={titleId} />}
      {!usesBar && canClose && (
        <FirstLine>
          <RoundButton label={W.close} onPress={close} testID="settings-close">
            <CloseIcon color={c.text} />
          </RoundButton>
        </FirstLine>
      )}
    </SettingsHeader>
  );
  const leftPane = split ? { left: split.list.x, width: split.list.width } : undefined;
  const settingsPage = (
    <ScreenFrame
      rail={indexUsesBar}
      pane={split ? "list" : undefined}
      top={fullScreen || !!split}
      style={{ flex: 1 }}
    >
      {header(W.title, indexUsesBar, undefined, !split, "settings-title")}
      <ScrollView
        testID="settings"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={sheetBody}
      >
        <SettingsGroup {...(!engine && { title: W.gateway })}>
          <SettingsRow
            label={
              machine === undefined || sample ? redact(settingsGatewayName(connection)) : M.machines
            }
            rowRef={gatewayRow}
            {...(machine !== undefined && !sample
              ? {
                  line: M.line(machine, connection.status === "connected"),
                  lineID: "settings-machine-line",
                }
              : !sample && {
                  value: status,
                  valueID: "settings-gateway-state",
                  valueDot: dot === "disconnected" ? "off" : dot,
                })}
            testID="gateway-details-open"
            onPress={sample ? undefined : () => openPage(engine ? "gateways" : "gateway")}
            strong
          />
          {(sample || (!engine && (actions.disconnect || actions.forget))) && (
            <View
              testID="settings-gateway-actions"
              style={{
                flexDirection: sample || stacked(fontScale) ? "column" : "row",
                alignItems: "stretch",
                gap: S["space-2"],
                paddingHorizontal: S["space-4"],
                paddingBottom: S["space-3"],
              }}
            >
              {sample ? (
                <Button
                  label="Connect to your computer"
                  testID="settings-leave-sample-bots"
                  onPress={sample.leave}
                  variant="primary"
                  style={{ alignSelf: "stretch" }}
                />
              ) : (
                <>
                  {actions.disconnect && (
                    <Button
                      label={W.disconnect}
                      testID="disconnect"
                      onPress={() =>
                        void send({ type: "suspend", stamp: gatewayStamp(connection) }).catch(
                          () => {},
                        )
                      }
                      disabled={busy}
                      small
                      // As wide as its word beside "Use another gateway", which takes the rest of the row on one line;
                      // its own height when that one grows an error line.
                      style={
                        stacked(fontScale)
                          ? { alignSelf: "stretch" }
                          : { alignSelf: "flex-start", ...(!actions.forget && { flexGrow: 1 }) }
                      }
                    />
                  )}
                  {actions.forget && (
                    <UseAnotherGateway
                      gatewayUrl={connection.gatewayUrl}
                      label={W.useAnother}
                      testID="forget"
                      onForgotten={onForget}
                      confirm={gatewayStamp(connection)}
                      disabled={busy}
                      pill
                    />
                  )}
                </>
              )}
            </View>
          )}
        </SettingsGroup>
        <SettingsGroup title="Tools">
          <SettingsRow
            label={USAGE_TITLE}
            testID="usage-open"
            onPress={() => setUsage({ botId: null, period: "week" })}
          />
        </SettingsGroup>
        <SettingsGroup title="Appearance">
          <SettingsRow
            label={MESSAGES}
            value={appearance.bubbles === "accent" ? "Accent" : "Neutral"}
            testID="bubbles-open"
            onPress={sample ? undefined : () => openPage("messages")}
          />
        </SettingsGroup>
        {push && <NotificationsGroup push={push} />}
        {!sample && !engine && (
          <SettingsGroup title="Chats">
            <SettingsRow
              label={W.conversation}
              testID="conversation-open"
              onPress={() => openPage("conversation")}
            />
          </SettingsGroup>
        )}
        <SettingsGroup>
          <SettingsRow
            label={LICENSES_TITLE}
            testID="licenses-open"
            onPress={() => openPage("licenses")}
          />
        </SettingsGroup>
        <View style={{ alignItems: "center", gap: S["space-1"], marginTop: S["space-4"] }}>
          <Image
            source={MARK}
            style={{ width: 34, height: 34, marginBottom: S["space-1"] }}
            accessibilityElementsHidden
          />
          <Txt weight="strong">Clawtrate</Txt>
          <Txt testID="settings-version" size={S["text-sm"]} color="text-muted">
            {APP_VERSION}
          </Txt>
        </View>
      </ScrollView>
    </ScreenFrame>
  );
  const usagePage = (selection: NonNullable<typeof usage>, preview?: UsageSnapshot) => (
    <ScreenFrame
      rail={vertical}
      pane={split ? "detail" : undefined}
      top={fullScreen || !!split}
      style={{ flex: 1 }}
    >
      {header(USAGE_TITLE, vertical, {
        label: selection.botId === null ? W.title : USAGE_TITLE,
        id: "usage-back",
        press: backFromUsage,
      })}
      <Usage
        state={state}
        now={now}
        botId={selection.botId}
        botName={selection.botName}
        period={selection.period}
        {...(preview ? { preview } : {})}
        onPeriod={(period) => setUsage({ ...selection, period })}
        onBot={(botId, botName, overview) => setUsage({ ...selection, botId, botName, overview })}
      />
    </ScreenFrame>
  );
  const detail =
    page &&
    {
      gateway: { title: machine ?? W.gateway, back: "gateway-details-back" },
      gateways: { title: engine ? M.machines : "Gateways", back: "gateways-back" },
      messages: { title: MESSAGES, back: "messages-settings-back" },
      conversation: { title: W.conversation, back: "conversation-settings-back" },
      licenses: { title: LICENSES_TITLE, back: "licenses-back" },
    }[page];
  const gatewayPage = (heading?: ReactNode) => (
    <ScreenFrame rail={leftPageUsesBar} top={fullScreen} style={{ flex: 1 }}>
      {header(
        machine ?? W.gateway,
        leftPageUsesBar,
        {
          label: engine ? M.backToMachines : W.title,
          id: "gateway-details-back",
          press: () => goBack(),
        },
        !split,
        "gateway-details-heading",
        heading,
      )}
      <GatewayDetails
        connection={connection}
        onGateways={() => openPage("gateways")}
        onForget={onForget}
        busy={busy}
      />
    </ScreenFrame>
  );
  const machinesPage = (heading?: ReactNode) => (
    <ScreenFrame rail={leftPageUsesBar} top={fullScreen} style={{ flex: 1 }}>
      {header(
        M.machines,
        leftPageUsesBar,
        { label: M.backToSettings, id: "gateways-back", press: () => goBack() },
        !split,
        "machines-title",
        heading,
      )}
      <ScrollView testID="machines" contentContainerStyle={sheetBody}>
        <SettingsGroup>
          <SettingsRow
            label={machine ?? ""}
            line={reachWords(connection.gatewayUrl)}
            testID="machine-open"
            onPress={() => openPage("gateway")}
          />
        </SettingsGroup>
      </ScrollView>
    </ScreenFrame>
  );
  const backLabel: Partial<Record<Page, string>> = engine
    ? { gateway: M.backToMachines, gateways: M.backToSettings }
    : { gateways: "Back to Gateway" };
  const backAction = usage
    ? barBack(usage.botId === null ? W.title : USAGE_TITLE, backFromUsage, "usage-back")
    : detail
      ? barBack((page && backLabel[page]) ?? W.title, () => goBack(), detail.back)
      : null;
  const content = (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }]}
      accessibilityViewIsModal={inline}
      onAccessibilityEscape={inline ? close : undefined}
    >
      {railActions && (
        <VerticalBar
          actions={[
            ...(backAction ? [backAction] : []),
            ...(page !== "gateways" || engine || !leftPageUsesBar
              ? [
                  barAction(
                    "settings-close",
                    "xmark",
                    W.close,
                    backAction ? "pinned" : "leading",
                    close,
                  ),
                ]
              : []),
          ]}
        />
      )}
      <Animated.View
        accessibilityElementsHidden={leftCovered}
        importantForAccessibility={leftCovered ? "no-hide-descendants" : "auto"}
        pointerEvents={leftCovered ? "none" : "auto"}
        style={[
          StyleSheet.absoluteFill,
          leftPane,
          !reduceMotion && {
            opacity: progress.interpolate({ inputRange: [0, 1], outputRange: [0.84, 1] }),
            transform: [
              {
                translateX: progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [8 * direction, 0],
                }),
              },
            ],
          },
        ]}
      >
        <BackLayer shown={settingsShown} reveal={settingsReveal}>
          {settingsPage}
        </BackLayer>
        {page && detail && (
          <SwipeBack
            page={page}
            onBack={() => goBack(false)}
            onPreview={under ? undefined : setSettingsReveal}
            preview={under ? () => (under === "gateway" ? gatewayPage() : machinesPage()) : null}
          >
            {page === "gateways" && engine ? (
              machinesPage(
                <SettingsHeading title={M.machines} testID="machines-title" ref={gatewayHeading} />,
              )
            ) : page === "gateways" ? (
              <GatewaysPage
                connection={connection}
                inSettings
                fullScreen={fullScreen}
                vertical={leftPageUsesBar}
                settingsBackLabel="Back to Gateway"
                onBack={() => goBack()}
                onSwitch={close}
                onAdd={onAddGateway}
              />
            ) : page === "gateway" ? (
              gatewayPage(
                <SettingsHeading
                  title={machine ?? W.gateway}
                  testID="gateway-details-heading"
                  ref={gatewayHeading}
                />,
              )
            ) : (
              <ScreenFrame rail={leftPageUsesBar} top={fullScreen} style={{ flex: 1 }}>
                {header(
                  detail.title,
                  leftPageUsesBar,
                  { label: W.title, id: detail.back, press: () => goBack() },
                  !split,
                  page === "conversation" ? "settings-conversation" : undefined,
                )}
                {page === "messages" && (
                  <ScrollView testID="messages-settings" contentContainerStyle={sheetBody}>
                    <SettingsGroup>
                      <View
                        accessibilityRole="radiogroup"
                        accessibilityLabel={MESSAGES}
                        style={{ padding: S["space-2"], gap: S["space-1"] }}
                      >
                        {(["accent", "neutral"] as const).map((choice) => (
                          <Choice
                            key={choice}
                            label={choice === "accent" ? "Accent" : "Neutral"}
                            selected={choice === appearance.bubbles}
                            selectedAccessory={<CheckIcon color={c.text} />}
                            onPress={() => {
                              try {
                                appearance.chooseBubbles(choice);
                                setBubbleSaveFailed(false);
                              } catch {
                                setBubbleSaveFailed(true);
                              }
                            }}
                            testID={`bubbles-${choice}`}
                          />
                        ))}
                      </View>
                    </SettingsGroup>
                    {bubbleSaveFailed && (
                      <Txt accessibilityRole="alert" color="danger">
                        This iPhone couldn't save the message color.
                      </Txt>
                    )}
                  </ScrollView>
                )}
                {page === "conversation" && (
                  <ScrollView testID="conversation-settings" contentContainerStyle={sheetBody}>
                    <SettingsGroup>
                      {DEVICE_SWITCHES.map((setting, i) => (
                        <View key={setting.id}>
                          {i > 0 && <SettingsDivider />}
                          <DeviceSwitchRow
                            setting={setting}
                            shown={state[setting.stateKey] === true}
                          />
                        </View>
                      ))}
                    </SettingsGroup>
                  </ScrollView>
                )}
                {page === "licenses" && (
                  <ScrollView testID="licenses" contentContainerStyle={sheetBody}>
                    {[...FONT_LICENSES, ...DESKTOP_LICENSES, ...THIRD_PARTY_LICENSES].map(
                      (license) => (
                        <SettingsGroup key={license.name}>
                          <View style={{ padding: S["space-4"], gap: S["space-2"] }}>
                            <Txt weight="medium" accessibilityRole="header">
                              {license.name}
                            </Txt>
                            <Txt size={S["text-sm"]} selectable style={{ fontFamily: FONTS.mono }}>
                              {license.text}
                            </Txt>
                          </View>
                        </SettingsGroup>
                      ),
                    )}
                  </ScrollView>
                )}
              </ScreenFrame>
            )}
          </SwipeBack>
        )}
      </Animated.View>
      {visible && usage && (
        <View
          style={[
            StyleSheet.absoluteFill,
            split && { left: split.chat.x, width: split.chat.width },
            split &&
              !split.atFold && {
                borderLeftWidth: StyleSheet.hairlineWidth,
                borderLeftColor: c.border,
              },
          ]}
        >
          <SwipeBack
            page={usage.botId === null ? "usage" : `bot:${usage.botId}`}
            left={split?.chat.x ?? 0}
            onBack={backFromUsage}
            onPreview={!split && usage.botId === null ? setSettingsReveal : undefined}
            preview={
              usage.botId !== null
                ? usagePage({ ...usage, botId: null }, usage.overview ?? { key: "", read: null })
                : null
            }
          >
            {usagePage(usage)}
          </SwipeBack>
        </View>
      )}
    </View>
  );
  // Keep the same Settings tree while the Duo moves its controls into or out of the rail.
  if (inline) return visible ? content : null;
  return (
    <Modal
      visible={visible}
      animationType={sheet}
      presentationStyle="pageSheet"
      allowSwipeDismissal
      onRequestClose={close}
    >
      {content}
    </Modal>
  );
}

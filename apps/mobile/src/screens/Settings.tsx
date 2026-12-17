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
import { FastModeRow } from "../components/FastModeRow.tsx";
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
import { Cleartext, ForgetComputer } from "./Connect.tsx";
import {
  Button,
  Choice,
  lineHeight,
  Name,
  PageTitle,
  RoundButton,
  SHEET_TURNS,
  Txt,
} from "../components/ui.tsx";
import { APP_VERSION, DEVICE_NAME } from "../host/index.ts";
import { useRuntime } from "../runtime.ts";
import type { Push, PushKind } from "../push.ts";
import { NOT_YET } from "../not-available.ts";
import { Providers, PROVIDERS_TITLE } from "./Providers.tsx";
import { EngineUpdateSheet } from "../components/EngineUpdateSheet.tsx";
import {
  UPDATE_ENGINE,
  updateView,
  workingBots,
  type UpdatePress,
} from "../presentation/engine-update.ts";
import { Usage, USAGE_TITLE, type UsageSnapshot } from "./Usage.tsx";
import type { Panes } from "../presentation/panes.ts";
import { BackLayer, SwipeBack, type BackReveal } from "../components/SwipeBack.tsx";
import { useReduceMotion, useSheetAnimation } from "../components/motion.ts";
import { FONTS, S, stacked, type Appearance, useTheme } from "../theme/index.ts";

const LICENSES_TITLE = "Licenses";
const NOTIFICATIONS = "Notifications";
/** Clawtrate's own notification page in iOS Settings (`openNotificationSettingsURLString`). */
const NOTIFICATION_SETTINGS_URL = "app-settings:notifications";
const MESSAGES = "Message color";
const NOTIFICATION_KINDS: { kind: PushKind; label: string; line: string | null }[] = [
  { kind: "finished", label: "Task completed", line: null },
  { kind: "question", label: "Bot asks a question", line: null },
  { kind: "approval", label: "Approval required", line: null },
  { kind: "failed", label: "Task failed", line: null },
  { kind: "routine", label: "Scheduled routines", line: "When a routine's run ends with a reply." },
];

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

/** What iOS says about Clawtrate's notifications (docs/design/push.md, 4.2), once it has said. */
function NotificationsGroup({ push, onOpen }: { push: Push; onOpen: () => void }) {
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
        <SettingsRow label={NOTIFICATIONS} value="On" testID="notifications" onPress={onOpen} />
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

const switchRow = { paddingHorizontal: S["space-4"], paddingVertical: 4 } as const;

function ShowWordsRow({ showWords }: { showWords: NonNullable<Push["showWords"]> }) {
  const on = useSyncExternalStore(showWords.on.subscribe, showWords.on.get);
  return (
    <SettingsGroup>
      <View style={switchRow}>
        <FastModeRow
          id="notifications-words"
          label="Show what bots say"
          on={on}
          line="Shows replies, questions and approval requests. Only this phone can read them."
          disabled={false}
          onSwitch={showWords.set}
        />
      </View>
    </SettingsGroup>
  );
}

/**
 * The page the Notifications row opens once they are on: what reaches this phone. An engine whose
 * welcome lacks `pushKinds` can't take the kinds, so their switches keep the phone's saved values
 * but can't be changed, and they are sent once a newer engine connects.
 */
function NotificationsPage({ push, pushKinds }: { push: Push; pushKinds: boolean }) {
  const { offKinds } = useSyncExternalStore(push.choices.subscribe, push.choices.get);
  return (
    <ScrollView testID="notifications-settings" contentContainerStyle={sheetBody}>
      {push.showWords && <ShowWordsRow showWords={push.showWords} />}
      <SettingsGroup>
        {NOTIFICATION_KINDS.map(({ kind, label, line }, i) => (
          <View key={kind}>
            {i > 0 && <SettingsDivider />}
            <View style={switchRow}>
              <FastModeRow
                id={`notifications-${kind}`}
                label={label}
                on={!offKinds.includes(kind)}
                line={line}
                disabled={!pushKinds}
                onSwitch={(on) => push.setKind(kind, on)}
              />
            </View>
          </View>
        ))}
      </SettingsGroup>
      {!pushKinds && (
        <Txt
          testID="notifications-kinds-not-yet"
          size={S["text-sm"]}
          color="text-muted"
          style={{ paddingHorizontal: S["space-4"] }}
        >
          {NOT_YET.pushKinds}
        </Txt>
      )}
    </ScrollView>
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

function GatewayDetails({ connection }: { connection: ConnectionState }) {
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
      {actions.reconnect && (
        <SettingsGroup>
          <SettingsRow
            label={W.reconnect}
            testID="reconnect"
            onPress={() => void send({ type: "retry", stamp }).catch(() => {})}
            navigates={false}
            strong
          />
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
        briefReadOnly
      />
      {engineSession && <ForgetComputer computer={machine!} destructive />}
    </ScrollView>
  );
}

type Page =
  | "gateway"
  | "gateways"
  | "messages"
  | "notifications"
  | "conversation"
  | "licenses"
  | "providers";

export function Settings({
  appearance,
  state,
  now,
  visible,
  onClose,
  onOpenBot,
  layout,
  fullScreen = false,
  onStack = false,
}: {
  appearance: Appearance;
  state: Pick<
    ClawtrateState,
    | "connection"
    | "discovery"
    | "bots"
    | "tasksByBot"
    | "accounts"
    | "engineUpdate"
    | DeviceSwitch["stateKey"]
  >;
  now: number;
  layout?: Panes;
  fullScreen?: boolean;
  /** A sheet screen on the app's stack, not a modal of its own. */
  onStack?: boolean;
  visible: boolean;
  onClose: () => void;
  /** A bot tapped on Providers: Settings closes on it. */
  onOpenBot: (botId: string) => void;
}) {
  const { connection } = state;
  const { redact, send, sample, engine, engineSession, push } = useRuntime();
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [page, setPage] = useState<Page | null>(null);
  const gatewayRow = useRef<ComponentRef<typeof Pressable>>(null);
  const gatewayHeading = useRef<ComponentRef<typeof Text>>(null);
  const headingWasShown = useRef<Page | null>(null);
  const [bubbleSaveFailed, setBubbleSaveFailed] = useState(false);
  const [recentSaveFailed, setRecentSaveFailed] = useState(false);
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
  const update = state.engineUpdate;
  const phase = update?.phase;
  const manage = engine === true && !sample && connection.canAdmin;
  // Whether an update was asked for: only that says why it failed, never a check alone.
  const asked =
    update?.phase === "failed" || update?.phase === "current"
      ? update.asked === true
      : phase !== undefined && phase !== "checking" && phase !== "available";
  const result =
    asked &&
    (phase === "failed" || phase === "current" || phase === "updated" || phase === "rolled-back");
  const machine = engine ? redact(phoneMachine(connection, engineSession)) : undefined;
  const updateWords =
    manage && machine !== undefined && update && (phase !== "failed" || asked)
      ? updateView(update, {
          computer: machine,
          working: workingBots(state).map(redact),
        })
      : null;
  const [updateOpen, setUpdateOpen] = useState(false);
  if (updateOpen && (!visible || !updateWords)) setUpdateOpen(false);
  // Once an opening, and not over an update under way or an end not yet seen.
  const checked = useRef(false);
  const connected = connection.status === "connected";
  useEffect(() => {
    if (!visible) checked.current = false;
    else if (manage && connected && !checked.current) {
      checked.current = true;
      if (!asked && phase !== "checking") void send({ type: "checkEngineUpdate" }).catch(() => {});
    }
  }, [visible, manage, connected, phase, asked, send]);
  const pressUpdate = (press: UpdatePress) => void send(press).catch(() => {});
  // An end, once shown, goes: the next opening asks the engine again.
  const seen = () => {
    if (result) void send({ type: "dismissEngineUpdate" }).catch(() => {});
  };
  // On the stack a swipe closes the sheet without `close`: the update's result is seen all the same.
  useEffect(
    () =>
      onStack && result
        ? () => void send({ type: "dismissEngineUpdate" }).catch(() => {})
        : undefined,
    [onStack, result, send],
  );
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
  // The page the Settings row opens and, on the engine, a machine's page opened from Machines:
  // VoiceOver goes to the shown page's heading when it opens, so Back from a machine goes to the
  // Machines heading; Back from the page the row opened goes to that row in Settings.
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
    setRecentSaveFailed(false);
    seen();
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
  // Each page's parent: on the engine, Machines under a machine's page.
  const under: Page | null = engine && page === "gateway" ? "gateways" : null;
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
          {updateWords && update && (
            <>
              <SettingsDivider />
              <SettingsRow
                label={UPDATE_ENGINE}
                {...(update.phase === "available"
                  ? { value: update.newest, valueID: "engine-update-version" }
                  : { line: updateWords.title, lineID: "engine-update-row-line" })}
                testID="engine-update-open"
                onPress={() => setUpdateOpen(true)}
              />
            </>
          )}
          {sample && (
            <View
              testID="settings-gateway-actions"
              style={{
                flexDirection: "column",
                alignItems: "stretch",
                gap: S["space-2"],
                paddingHorizontal: S["space-4"],
                paddingBottom: S["space-3"],
              }}
            >
              <Button
                label="Connect to your computer"
                testID="settings-leave-sample-bots"
                onPress={sample.leave}
                variant="primary"
                style={{ alignSelf: "stretch" }}
              />
            </View>
          )}
        </SettingsGroup>
        <SettingsGroup title="Tools">
          <SettingsRow
            label={USAGE_TITLE}
            testID="usage-open"
            onPress={() => setUsage({ botId: null, period: "week" })}
          />
          {engine && !sample && (
            <>
              <SettingsDivider />
              <SettingsRow
                label={PROVIDERS_TITLE}
                testID="providers-open"
                onPress={() => openPage("providers")}
              />
            </>
          )}
        </SettingsGroup>
        <SettingsGroup title="Appearance">
          <SettingsRow
            label={MESSAGES}
            value={appearance.bubbles === "accent" ? "Accent" : "Neutral"}
            testID="bubbles-open"
            onPress={() => openPage("messages")}
          />
          <SettingsDivider />
          <View style={switchRow}>
            <FastModeRow
              id="recent-on-home"
              label="Recent on Home"
              on={appearance.recent}
              line={null}
              failure={recentSaveFailed ? "This iPhone couldn't save this choice." : undefined}
              disabled={false}
              onSwitch={(on) => {
                try {
                  appearance.chooseRecent(on);
                  setRecentSaveFailed(false);
                } catch {
                  setRecentSaveFailed(true);
                }
              }}
            />
          </View>
        </SettingsGroup>
        {push && <NotificationsGroup push={push} onOpen={() => openPage("notifications")} />}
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
      gateways: { title: M.machines, back: "gateways-back" },
      messages: { title: MESSAGES, back: "messages-settings-back" },
      notifications: { title: NOTIFICATIONS, back: "notifications-back" },
      conversation: { title: W.conversation, back: "conversation-settings-back" },
      licenses: { title: LICENSES_TITLE, back: "licenses-back" },
      providers: { title: PROVIDERS_TITLE, back: "providers-back" },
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
      <GatewayDetails connection={connection} />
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
  const backLabel: Partial<Record<Page, string>> = {
    gateway: M.backToMachines,
    gateways: M.backToSettings,
  };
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
            barAction("settings-close", "xmark", W.close, backAction ? "pinned" : "leading", close),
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
            preview={under ? () => machinesPage() : null}
          >
            {page === "gateways" ? (
              machinesPage(
                <SettingsHeading title={M.machines} testID="machines-title" ref={gatewayHeading} />,
              )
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
                {page === "notifications" && push && (
                  <NotificationsPage push={push} pushKinds={connection.pushKinds === true} />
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
                {page === "providers" && (
                  <Providers
                    state={state}
                    now={now}
                    contentStyle={sheetBody}
                    onOpenBot={(botId) => {
                      close();
                      onOpenBot(botId);
                    }}
                  />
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
      {updateOpen && updateWords && (
        <EngineUpdateSheet
          view={updateWords}
          onPress={pressUpdate}
          onClose={() => {
            seen();
            setUpdateOpen(false);
          }}
        />
      )}
    </View>
  );
  // Keep the same Settings tree while the Duo moves its controls into or out of the rail.
  if (inline || onStack) return visible ? content : null;
  return (
    <Modal
      supportedOrientations={SHEET_TURNS}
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

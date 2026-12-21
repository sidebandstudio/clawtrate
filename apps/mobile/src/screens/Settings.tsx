import { barAction, barBack } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import {
  gatewayStamp,
  type ClawtrateState,
  type ConnectionState,
  type UsagePeriod,
} from "@clawtrate/core";
import {
  Button as UIButton,
  Form,
  HStack,
  Host,
  Image as UIImage,
  LabeledContent,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  RNHostView,
  Section,
  Spacer,
  Text as UIText,
  Toggle,
  Toolbar,
  ToolbarItem,
  VStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityHidden,
  accessibilityHint,
  accessibilityLabel,
  background,
  buttonStyle,
  disabled,
  font,
  foregroundStyle,
  ignoreSafeArea,
  labelStyle,
  labelsHidden,
  listRowBackground,
  listRowInsets,
  navigationBarTitleDisplayMode,
  navigationTitle,
  onAppear,
  onGeometryChange,
  scrollContentBackground,
  textSelection,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import * as Haptics from "expo-haptics";
import { isCleartext, PRIVACY_POLICY, scopeWords } from "../presentation/connect-words.ts";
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
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { AccessibilityInfo, Image, Linking, Modal, StyleSheet, View } from "react-native";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import MARK from "../../assets/logo-mark.png";
import { Access } from "../components/Access.tsx";
import { settingsColumn } from "../components/SettingsRows.tsx";
import { DESKTOP_LICENSES, FONT_LICENSES, THIRD_PARTY_LICENSES } from "../font-licenses.ts";
import { Cleartext, ForgetComputer } from "./Connect.tsx";
import { dotColor, SHEET_TURNS, Txt, type DotTone } from "../components/ui.tsx";
import { APP_VERSION, DEVICE_NAME } from "../host/index.ts";
import { machineLabel, sharedMachineLabel, useMachines } from "../machine.ts";
import { RuntimeContext, useRuntime } from "../runtime.ts";
import type { Push, PushKind } from "../push.ts";
import { NOT_YET } from "../not-available.ts";
import { Providers, PROVIDERS_TITLE } from "./Providers.tsx";
import { EngineUpdateSheet } from "../components/EngineUpdateSheet.tsx";
import {
  updateOn,
  updateAsked,
  updateEnded,
  updateView,
  workingBots,
  type UpdatePress,
} from "../presentation/engine-update.ts";
import { Usage, USAGE_TITLE } from "./Usage.tsx";
import {
  noPlanLimits,
  planCard,
  plansOf,
  PLAN_SECTION,
} from "../../../../packages/ui/src/usage/words.ts";
import type { Panes } from "../presentation/panes.ts";
import { useSheetAnimation } from "../components/motion.ts";
import { FONTS, S, type Appearance, useTheme } from "../theme/index.ts";
import type { ModifierConfig } from "@expo/ui/swift-ui/modifiers";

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

type Tone = "text" | "text-muted" | "danger";

function Words({
  children,
  color = "text",
  style = "body",
  weight,
  mono = false,
  selectable = false,
  testID,
}: {
  children: string;
  color?: Tone;
  style?: "body" | "subheadline" | "footnote";
  weight?: "semibold";
  mono?: boolean;
  selectable?: boolean;
  testID?: string | undefined;
}) {
  const { c } = useTheme();
  const text = (
    <UIText
      modifiers={[
        font({
          textStyle: style,
          ...(weight ? { weight } : {}),
          ...(mono ? { family: FONTS.mono } : {}),
        }),
        foregroundStyle(c[color]),
        ...(selectable ? [textSelection(true)] : []),
      ]}
    >
      {children}
    </UIText>
  );
  // A SwiftUI text drops its own id in a list row; a stack around it hands the id down.
  return testID ? <HStack testID={testID}>{text}</HStack> : text;
}

/** SwiftUI text has no alert role: a failure is read out when it appears. */
function useSaid(words: string | null | undefined) {
  useEffect(() => {
    if (words) AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  }, [words]);
}

/** One group of rows on the app's own surface colour. */
function Group({
  title,
  footer,
  children,
}: {
  title?: string | undefined;
  footer?: ReactNode;
  children: ReactNode;
}) {
  const { c } = useTheme();
  return (
    <Section
      {...(title ? { title } : {})}
      {...(footer ? { footer } : {})}
      modifiers={[listRowBackground(c["bg-bubble"])]}
    >
      {children}
    </Section>
  );
}

/** React Native content in a row of its own, with no surface behind it. */
function Hosted({ children }: { children: ReactNode }) {
  return (
    <Section modifiers={[listRowBackground("transparent"), listRowInsets({})]}>
      <RNHostView matchContents={{ vertical: true }}>
        <View>{children}</View>
      </RNHostView>
    </Section>
  );
}

type Row = {
  label: string;
  line?: string | undefined;
  lineID?: string | undefined;
  value?: string | undefined;
  valueID?: string | undefined;
  dot?: DotTone | undefined;
  strong?: boolean;
};

const spoken = ({ label, line, value }: Row) => [label, line, value].filter(Boolean).join(", ");

function Value({ value, id, dot }: { value: string; id?: string | undefined; dot?: DotTone }) {
  const { c } = useTheme();
  const text = (
    <Words color="text-muted" testID={id}>
      {value}
    </Words>
  );
  if (!dot) return text;
  return (
    <HStack spacing={6}>
      <UIImage
        systemName="circle.fill"
        size={8}
        color={dotColor(c, dot)}
        {...(id ? { testID: `${id}-dot` } : {})}
      />
      {text}
    </HStack>
  );
}

function RowContent(row: Row) {
  const name = <Words {...(row.strong ? { weight: "semibold" as const } : {})}>{row.label}</Words>;
  const label = row.line ? (
    <VStack alignment="leading" spacing={2}>
      {name}
      <Words style="subheadline" color="text-muted" testID={row.lineID}>
        {row.line}
      </Words>
    </VStack>
  ) : (
    name
  );
  if (row.value === undefined) return label;
  return (
    <LabeledContent label={label}>
      <Value value={row.value} id={row.valueID} {...(row.dot ? { dot: row.dot } : {})} />
    </LabeledContent>
  );
}

/** A row with the system's disclosure chevron: it pushes `to` on Settings' stack. */
function LinkRow({ to, testID, ...row }: Row & { to: string; testID: string }) {
  return (
    <NavigationLink value={to} testID={testID} modifiers={[accessibilityLabel(spoken(row))]}>
      <RowContent {...row} />
    </NavigationLink>
  );
}

function ButtonRow({ testID, onPress, ...row }: Row & { testID: string; onPress: () => void }) {
  return (
    <UIButton testID={testID} onPress={onPress} modifiers={[accessibilityLabel(spoken(row))]}>
      <RowContent {...row} />
    </UIButton>
  );
}

function SwitchRow({
  id,
  label,
  line,
  failure,
  on,
  off = false,
  onSwitch,
}: {
  id: string;
  label: string;
  line: string | null;
  failure?: string | undefined;
  on: boolean;
  /** Shown but not to be changed. */
  off?: boolean;
  onSwitch: (on: boolean) => void;
}) {
  const note = failure ?? line;
  useSaid(failure);
  return (
    <SwitchLine
      label={label}
      words={
        note ? (
          <Words style="subheadline" color="text-muted" testID={`${id}-line`}>
            {note}
          </Words>
        ) : null
      }
    >
      <Toggle
        testID={id}
        isOn={on}
        onIsOnChange={(next) => {
          if (next !== on) void Haptics.selectionAsync().catch(() => {});
          onSwitch(next);
        }}
        modifiers={[labelsHidden(), accessibilityLabel(label), ...(off ? [disabled(true)] : [])]}
      />
    </SwitchLine>
  );
}

/**
 * A system switch beside its words. VoiceOver reads the switch by its name, so its name beside it
 * is hidden; a tap on the switch flips it, as in iOS's own settings.
 */
function SwitchLine({
  label,
  words,
  children,
}: {
  label: string;
  words: ReactNode;
  children: ReactNode;
}) {
  return (
    <HStack spacing={12}>
      <VStack alignment="leading" spacing={2}>
        <HStack modifiers={[accessibilityHidden(true)]}>
          <Words>{label}</Words>
        </HStack>
        {words}
      </VStack>
      <Spacer />
      {children}
    </HStack>
  );
}

/** What iOS says about Clawtrate's notifications (docs/design/push.md, 4.2), once it has said. */
function NotificationsGroup({ push }: { push: Push }) {
  const permission = useSyncExternalStore(push.permission.subscribe, push.permission.get);
  if (permission === null) return null;
  if (permission === "denied")
    return (
      <Group>
        <Words testID="notifications-off">Notifications are off</Words>
        <UIButton
          label="Open Settings"
          testID="notifications-open-settings"
          onPress={() => void Linking.openURL(NOTIFICATION_SETTINGS_URL).catch(() => {})}
        />
      </Group>
    );
  return (
    <Group>
      {permission === "granted" ? (
        <LinkRow to="notifications" label={NOTIFICATIONS} value="On" testID="notifications" />
      ) : (
        <ButtonRow
          label={NOTIFICATIONS}
          value="Not asked yet"
          testID="notifications"
          onPress={push.ask}
        />
      )}
    </Group>
  );
}

function ShowWordsRow({ showWords }: { showWords: NonNullable<Push["showWords"]> }) {
  const on = useSyncExternalStore(showWords.on.subscribe, showWords.on.get);
  return (
    <Group>
      <SwitchRow
        id="notifications-words"
        label="Show what bots say"
        on={on}
        line="Shows replies, questions and approval requests. Only this phone can read them."
        onSwitch={showWords.set}
      />
    </Group>
  );
}

/**
 * The page the Notifications row opens once they are on: what reaches this phone. An engine whose
 * welcome lacks `pushKinds` can't take the kinds, so their switches keep the phone's saved values
 * but can't be changed, and they are sent once a newer engine connects.
 */
function NotificationsPage({
  push,
  pushKinds,
  look,
}: {
  push: Push;
  pushKinds: boolean;
  look: ModifierConfig[];
}) {
  const { offKinds } = useSyncExternalStore(push.choices.subscribe, push.choices.get);
  return (
    <Form testID="notifications-settings" modifiers={look}>
      {push.showWords && <ShowWordsRow showWords={push.showWords} />}
      <Group
        footer={
          pushKinds ? null : (
            <Words style="footnote" color="text-muted" testID="notifications-kinds-not-yet">
              {NOT_YET.pushKinds}
            </Words>
          )
        }
      >
        {NOTIFICATION_KINDS.map(({ kind, label, line }) => (
          <SwitchRow
            key={kind}
            id={`notifications-${kind}`}
            label={label}
            on={!offKinds.includes(kind)}
            line={line}
            off={!pushKinds}
            onSwitch={(on) => push.setKind(kind, on)}
          />
        ))}
      </Group>
    </Form>
  );
}

function DeviceSwitchRow({ setting, shown }: { setting: DeviceSwitch; shown: boolean }) {
  const { saves } = useRuntime();
  const { asked, saving, error } = useSyncExternalStore(saves.subscribe, () =>
    saves.get(setting.id),
  );
  // Keep a pending choice until core reports it, even when the person leaves and comes back.
  useEffect(() => {
    if (!saving) saves.settle(setting.id, shown);
  }, [saves, setting.id, shown, asked, saving]);
  useSaid(error);
  const value = asked ?? shown;
  const toggle = (on: boolean) => {
    if (on !== value && !saves.get(setting.id).saving)
      void Haptics.selectionAsync().catch(() => {});
    saves.toggle(setting, on);
  };
  return (
    <>
      <SwitchLine
        label={setting.label}
        words={
          <HStack modifiers={[accessibilityHidden(true)]}>
            <Words style="subheadline" color="text-muted" testID={`${setting.id}-note`}>
              {setting.note}
            </Words>
          </HStack>
        }
      >
        <Toggle
          testID={setting.id}
          isOn={value}
          onIsOnChange={toggle}
          modifiers={[
            labelsHidden(),
            accessibilityLabel(setting.label),
            accessibilityHint(setting.note),
            ...(saving ? [disabled(true)] : []),
          ]}
        />
      </SwitchLine>
      {error ? (
        <Words color="danger" testID={`${setting.id}-error`}>
          {error}
        </Words>
      ) : null}
    </>
  );
}

function GatewayDetails({
  connection,
  look,
}: {
  connection: ConnectionState;
  look: ModifierConfig[];
}) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { send, redact, engine, engineSession } = runtime;
  const { label: status, dot } = GATEWAY_APPEARANCE[gatewayState(connection)];
  // On the engine this is the machine's own page, under Machines.
  const machine = engine
    ? (sharedMachineLabel(runtime) ?? redact(phoneMachine(connection, engineSession)))
    : undefined;
  const problem = gatewayProblem(connection, machine);
  const actions = gatewayActions(connection);
  const server = serverWords(connection);
  const stamp = gatewayStamp(connection);
  const deviceId = connection.deviceId && redact(connection.deviceId);
  const copyDeviceId = async (id: string) => {
    const { copyAndSay } = await import("./SelectText.tsx");
    await copyAndSay(id, "Copied device ID");
  };
  useSaid(problem && `${problem.title}. ${redact(problem.message)}`);

  return (
    <Form testID="gateway-details" modifiers={look}>
      {actions.reconnect && (
        <Group>
          <UIButton
            label={W.reconnect}
            testID="reconnect"
            onPress={() => void send({ type: "retry", stamp }).catch(() => {})}
          />
        </Group>
      )}
      {problem && (
        <Section modifiers={[listRowBackground(c["danger-soft"])]}>
          <VStack alignment="leading" spacing={4} testID="gateway-problem">
            <Words weight="semibold">{problem.title}</Words>
            <Words style="subheadline">{redact(problem.message)}</Words>
          </VStack>
        </Section>
      )}
      <Group title="Connection">
        {engine && <Words testID="machine-reach">{reachWords(connection.gatewayUrl)}</Words>}
        <LabeledContent
          label={
            <Words color="text-muted" testID="gateway-address-label">
              {W.address}
            </Words>
          }
        >
          <Words testID="gateway-address" selectable>
            {redact(engineSession ? engineSession.host : addressWords(connection.gatewayUrl))}
          </Words>
        </LabeledContent>
        <LabeledContent label={<Words color="text-muted">{W.state}</Words>}>
          <HStack spacing={6}>
            <UIImage
              systemName="circle.fill"
              size={8}
              color={dotColor(c, dot === "disconnected" ? "off" : dot)}
            />
            <Words testID="gateway-state-text">{status}</Words>
          </HStack>
        </LabeledContent>
        {server ? (
          <LabeledContent
            label={
              <Words color="text-muted" testID="gateway-version-label">
                {engineSession ? W.version : "Software"}
              </Words>
            }
          >
            <Words testID="gateway-version" selectable>
              {redact(engineSession ? engineVersionWords(connection.serverVersion ?? "") : server)}
            </Words>
          </LabeledContent>
        ) : null}
      </Group>
      {isCleartext(connection.gatewayUrl) && (
        <Hosted>
          <Cleartext />
        </Hosted>
      )}
      <Group title={W.device}>
        <LabeledContent label={<Words color="text-muted">Name</Words>}>
          <Words testID="gateway-device">{engineSession ? engineSession.name : DEVICE_NAME}</Words>
        </LabeledContent>
        {deviceId ? (
          <LabeledContent label={<Words color="text-muted">Device ID</Words>}>
            <HStack spacing={8}>
              <Words testID="gateway-device-id">{deviceId.slice(0, 8)}</Words>
              <UIButton
                label="Copy device ID"
                systemImage="doc.on.doc"
                testID="gateway-device-copy"
                onPress={() => void copyDeviceId(deviceId)}
                modifiers={[labelStyle("iconOnly"), buttonStyle("borderless")]}
              />
            </HStack>
          </LabeledContent>
        ) : null}
        {engineSession ? (
          <LabeledContent label={<Words color="text-muted">{W.access}</Words>}>
            <Words testID="engine-access">{accessWords(connection)}</Words>
          </LabeledContent>
        ) : (
          <VStack alignment="leading" spacing={2}>
            <Words style="subheadline" color="text-muted">
              {W.scopes}
            </Words>
            <Words testID="granted-scopes" selectable>
              {redact(grantedWords(connection))}
            </Words>
            {connection.status === "connected"
              ? connection.scopes.map((scope) => (
                  <Words key={scope} style="subheadline" color="text-muted">
                    {redact(scopeWords(scope))}
                  </Words>
                ))
              : null}
          </VStack>
        )}
      </Group>
      <Hosted>
        <View style={{ gap: S["space-5"] }}>
          <Access
            connection={connection}
            testID="settings-access"
            cleartextShown
            stamp={stamp}
            briefReadOnly
          />
          {engineSession && <ForgetComputer computer={machine!} destructive />}
        </View>
      </Hosted>
    </Form>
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
  onAddMachine,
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
    | "engineAgents"
    | "engineUpdate"
    | "usage"
    | "routines"
    | DeviceSwitch["stateKey"]
  >;
  now: number;
  layout?: Panes;
  fullScreen?: boolean;
  /** A sheet screen on the app's stack, not a modal of its own. */
  onStack?: boolean;
  visible: boolean;
  onClose: () => void;
  onAddMachine?: (() => void) | undefined;
  /** A bot tapped on Providers: Settings closes on it. */
  onOpenBot: (botId: string) => void;
}) {
  const { connection } = state;
  const runtime = useRuntime();
  const { redact, send, sample, engine, engineSession, push } = runtime;
  const machines = useMachines(runtime);
  const { c, scheme } = useTheme();
  const [pathEnd, setPage] = useState<string | null>(null);
  const detail = machines.find((each) => pathEnd === `machine-${each.generation}`);
  const machinePage = pathEnd?.startsWith("machine-");
  const page = machinePage ? "gateway" : (pathEnd as Page | null);
  if (machinePage && !detail) setPage("gateways");
  const [bubbleSaveFailed, setBubbleSaveFailed] = useState(false);
  const [recentSaveFailed, setRecentSaveFailed] = useState(false);
  const [usage, setUsage] = useState<{
    botId: string | null;
    botName?: string;
    period: UsagePeriod;
  } | null>(null);
  const sheet = useSheetAnimation();
  const vertical = useVerticalBar();
  const inline = fullScreen || vertical;
  const splitLayout = layout?.kind === "split";
  const [laidOut, setLaidOut] = useState(0);
  if (!visible && (usage || page)) {
    setPage(null);
    setUsage(null);
  }
  if (!visible && laidOut) setLaidOut(0);
  const update = state.engineUpdate;
  const phase = update?.phase;
  const manage = engine === true && !sample && connection.canAdmin;
  const asked = updateAsked(update);
  const result = updateEnded(update);
  const machine = engine
    ? (sharedMachineLabel(runtime) ?? redact(phoneMachine(connection, engineSession)))
    : undefined;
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
  useSaid(recentSaveFailed ? "This iPhone couldn't save this choice." : null);
  useSaid(bubbleSaveFailed ? "This iPhone couldn't save the message color." : null);
  const split = splitLayout && usage !== null ? layout : null;
  // Settings fills the window beside the bar, folded or open, unless Usage takes the pane by it.
  const onRail = vertical && !split;
  const close = () => {
    setPage(null);
    setUsage(null);
    setBubbleSaveFailed(false);
    setRecentSaveFailed(false);
    seen();
    onClose();
  };
  // Each page's parent: on the engine, Machines under a machine's page.
  const under: Page | null = engine && page === "gateway" ? "gateways" : null;
  const goBack = () => setPage(under);
  const backFromUsage = () => {
    if (usage?.botId) setUsage({ ...usage, botId: null });
    else setUsage(null);
  };
  // The stack's pages follow Settings' own state; the system's Back and swipe come back through
  // `follow`. On the open Duo, Usage sits in the pane beside Settings instead.
  const usagePages = usage ? ["usage", ...(usage.botId ? ["usage-bot"] : [])] : [];
  const usagePath = splitLayout ? [] : usagePages;
  const path = [...(page ? [...(under ? [under] : []), pathEnd!] : []), ...usagePath];
  const follow = (next: string[]) => {
    const pages = next.filter((value) => value !== "usage" && value !== "usage-bot");
    setPage(pages.at(-1) ?? null);
    if (!next.includes("usage")) {
      if (usagePath.length) setUsage(null);
    } else if (!next.includes("usage-bot"))
      setUsage((held) => (held ? { ...held, botId: null } : USAGE_START));
  };
  // On the rail the frame already keeps Settings clear of the bar; the list's own inset would
  // narrow it again. Each Form reads the safe area itself, so the stack's modifier misses it.
  const clear = ignoreSafeArea({ regions: "container", edges: "horizontal" });
  const look = [
    scrollContentBackground("hidden"),
    background(c.bg),
    tint(c.accent),
    ...(onRail ? [clear] : []),
  ] satisfies ModifierConfig[];
  // The bar's Close and Back take the label colour of the app's other bar items, while each Form tints
  // its own controls with the accent.
  const stackLook = (framed: boolean) => [tint(c.text), ...(framed ? [clear] : [])];
  const closeButton = (shown: boolean) =>
    shown &&
    !vertical && (
      <Toolbar.Content>
        <ToolbarItem placement="topBarTrailing">
          <UIButton
            testID="settings-close"
            role="close"
            onPress={close}
            modifiers={[accessibilityLabel(W.close)]}
          />
        </ToolbarItem>
      </Toolbar.Content>
    );
  // Beside Usage on the open Duo, Close is Usage's alone.
  const titled = (title: string, body: ReactNode, top = false, canClose = !split) => (
    <Toolbar
      modifiers={[navigationTitle(title), navigationBarTitleDisplayMode(top ? "large" : "inline")]}
    >
      {body}
      {closeButton(canClose)}
    </Toolbar>
  );
  const hosted = (body: ReactNode) => (
    <RNHostView>
      <View style={{ flex: 1, backgroundColor: c.bg }}>{body}</View>
    </RNHostView>
  );
  const { label: status, dot } = GATEWAY_APPEARANCE[gatewayState(connection)];
  // On the engine, Usage is the plans: its title, and a row a plan on top of Settings.
  const usageTitle = engine ? PLAN_SECTION : USAGE_TITLE;
  const plans = engine && !sample ? plansOf(state.accounts.accounts, state.usage?.limits) : [];
  const index = (
    <Form testID="settings" modifiers={look}>
      {engine && !sample && (
        <Group>
          {plans.map(({ account, name, windows }, at) => {
            const card = planCard(redact(name), windows, now);
            return (
              <LinkRow
                key={account.id}
                to="usage"
                testID={at === 0 ? "usage-open" : `usage-open-${account.id}`}
                label={redact(name)}
                line={card?.summary ?? noPlanLimits(account.provider)}
                lineID={`plan-line-${account.id}`}
              />
            );
          })}
          {plans.length === 0 && <LinkRow to="usage" label={usageTitle} testID="usage-open" />}
          <LinkRow to="providers" label={PROVIDERS_TITLE} testID="providers-open" />
        </Group>
      )}
      <Group title={engine ? undefined : W.gateway}>
        {sample ? (
          <Words weight="semibold" testID="gateway-details-open">
            {redact(settingsGatewayName(connection))}
          </Words>
        ) : (
          <LinkRow
            to={engine ? "gateways" : "gateway"}
            testID="gateway-details-open"
            strong
            {...(machine !== undefined
              ? {
                  label: M.machines,
                  line: M.line(machine, connection.status === "connected"),
                  lineID: "settings-machine-line",
                }
              : {
                  label: redact(settingsGatewayName(connection)),
                  value: status,
                  valueID: "settings-gateway-state",
                  dot: dot === "disconnected" ? "off" : dot,
                })}
          />
        )}
        {updateWords && update && (
          <ButtonRow
            label={updateOn(machine!)}
            {...(update.phase === "available"
              ? { value: update.newest, valueID: "engine-update-version" }
              : { line: updateWords.title, lineID: "engine-update-row-line" })}
            testID="engine-update-open"
            onPress={() => setUpdateOpen(true)}
          />
        )}
        {sample && (
          <UIButton
            label="Connect to your computer"
            testID="settings-leave-sample-bots"
            onPress={sample.leave}
            modifiers={[buttonStyle("borderedProminent")]}
          />
        )}
      </Group>
      {(!engine || sample) && (
        <Group title="Tools">
          <LinkRow to="usage" label={USAGE_TITLE} testID="usage-open" />
        </Group>
      )}
      <Group title="Appearance">
        <LinkRow
          to="messages"
          label={MESSAGES}
          value={appearance.bubbles === "accent" ? "Accent" : "Neutral"}
          testID="bubbles-open"
        />
        <SwitchRow
          id="recent-on-home"
          label="Recent on Home"
          on={appearance.recent}
          line={null}
          failure={recentSaveFailed ? "This iPhone couldn't save this choice." : undefined}
          onSwitch={(on) => {
            try {
              appearance.chooseRecent(on);
              setRecentSaveFailed(false);
            } catch {
              setRecentSaveFailed(true);
            }
          }}
        />
      </Group>
      {push && <NotificationsGroup push={push} />}
      {!sample && !engine && (
        <Group title="Chats">
          <LinkRow to="conversation" label={W.conversation} testID="conversation-open" />
        </Group>
      )}
      <Group>
        <ButtonRow
          label={PRIVACY_POLICY.label}
          testID="privacy-open"
          onPress={() => void Linking.openURL(PRIVACY_POLICY.url).catch(() => {})}
        />
        <LinkRow to="licenses" label={LICENSES_TITLE} testID="licenses-open" />
      </Group>
      <Hosted>
        <View style={{ alignItems: "center", gap: S["space-1"] }}>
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
      </Hosted>
    </Form>
  );
  const usageBody = (selection: NonNullable<typeof usage>, botId: string | null) =>
    hosted(
      <Usage
        state={state}
        now={now}
        botId={botId}
        botName={selection.botName}
        period={selection.period}
        onPeriod={(period) => setUsage({ ...selection, period })}
        onBot={(next, botName) => setUsage({ ...selection, botId: next, botName })}
      />,
    );
  const pages: Record<string, () => ReactNode> = {
    gateways: () =>
      titled(
        M.machines,
        <Form testID="machines" modifiers={look}>
          <Group>
            {machines.length > 1 ? (
              machines.map((each) => {
                const link = each.client.state.connection;
                const { label, dot } = GATEWAY_APPEARANCE[gatewayState(link)];
                return (
                  <LinkRow
                    key={each.generation}
                    to={`machine-${each.generation}`}
                    label={machineLabel(each)}
                    line={reachWords(link.gatewayUrl)}
                    value={label}
                    dot={dot === "disconnected" ? "off" : dot}
                    testID={`machine-open-${each.generation}`}
                  />
                );
              })
            ) : (
              <LinkRow
                to="gateway"
                label={machine ?? ""}
                line={reachWords(connection.gatewayUrl)}
                testID="machine-open"
              />
            )}
            {onAddMachine && (
              <UIButton
                testID="add-machine"
                label="Add machine"
                onPress={() => {
                  close();
                  onAddMachine();
                }}
              />
            )}
          </Group>
        </Form>,
      ),
    gateway: () =>
      detail
        ? titled(
            machineLabel(detail),
            <RuntimeContext.Provider value={detail} key={detail.generation}>
              <GatewayDetails connection={detail.client.state.connection} look={look} />
            </RuntimeContext.Provider>,
          )
        : !machinePage &&
          titled(machine ?? W.gateway, <GatewayDetails connection={connection} look={look} />),
    messages: () =>
      titled(
        MESSAGES,
        <Form testID="messages-settings" modifiers={look}>
          <Group>
            {(["accent", "neutral"] as const).map((choice) => {
              const selected = choice === appearance.bubbles;
              const label = choice === "accent" ? "Accent" : "Neutral";
              return (
                <UIButton
                  key={choice}
                  testID={`bubbles-${choice}`}
                  onPress={() => {
                    try {
                      appearance.chooseBubbles(choice);
                      setBubbleSaveFailed(false);
                    } catch {
                      setBubbleSaveFailed(true);
                    }
                  }}
                  modifiers={[
                    accessibilityLabel(label),
                    ...(selected ? [accessibilityAddTraits(["isSelected"])] : []),
                  ]}
                >
                  <HStack>
                    <Words>{label}</Words>
                    <Spacer />
                    {selected ? <UIImage systemName="checkmark" color={c.accent} /> : null}
                  </HStack>
                </UIButton>
              );
            })}
          </Group>
          {bubbleSaveFailed && (
            <Group>
              <Words color="danger">This iPhone couldn't save the message color.</Words>
            </Group>
          )}
        </Form>,
      ),
    notifications: () =>
      push &&
      titled(
        NOTIFICATIONS,
        <NotificationsPage push={push} pushKinds={connection.pushKinds === true} look={look} />,
      ),
    conversation: () =>
      titled(
        W.conversation,
        <Form testID="conversation-settings" modifiers={look}>
          <Group>
            {DEVICE_SWITCHES.map((setting) => (
              <DeviceSwitchRow
                key={setting.id}
                setting={setting}
                shown={state[setting.stateKey] === true}
              />
            ))}
          </Group>
        </Form>,
      ),
    licenses: () =>
      titled(
        LICENSES_TITLE,
        <Form testID="licenses" modifiers={look}>
          {[...FONT_LICENSES, ...DESKTOP_LICENSES, ...THIRD_PARTY_LICENSES].map((license) => (
            <Group key={license.name}>
              <VStack alignment="leading" spacing={8}>
                <UIText
                  modifiers={[
                    font({ textStyle: "body", weight: "semibold" }),
                    foregroundStyle(c.text),
                    accessibilityAddTraits(["isHeader"]),
                  ]}
                >
                  {license.name}
                </UIText>
                <Words style="footnote" mono selectable>
                  {license.text}
                </Words>
              </VStack>
            </Group>
          ))}
        </Form>,
      ),
    providers: () =>
      titled(
        PROVIDERS_TITLE,
        hosted(
          <Providers
            state={state}
            now={now}
            contentStyle={sheetBody}
            onOpenBot={(botId) => {
              close();
              onOpenBot(botId);
            }}
          />,
        ),
      ),
    usage: () => usage && titled(usageTitle, usageBody(usage, null), false, true),
    "usage-bot": () => usage && titled(usageTitle, usageBody(usage, usage.botId), false, true),
  };
  const stack = (
    shown: string[],
    onPathChange: (next: string[]) => void,
    root: ReactNode,
    onRail: boolean,
  ) => (
    <Host style={{ flex: 1 }} colorScheme={scheme}>
      <NavigationStack
        path={shown}
        onPathChange={onPathChange}
        modifiers={[
          ...stackLook(onRail),
          onAppear(() => setLaidOut((count) => count + 1)),
          onGeometryChange(() => setLaidOut((count) => count + 1)),
        ]}
      >
        {root}
        {shown.map((value) => (
          <NavigationDestination key={value} value={value}>
            {pages[value.startsWith("machine-") ? "gateway" : value]!()}
          </NavigationDestination>
        ))}
      </NavigationStack>
    </Host>
  );
  const backLabel: Partial<Record<Page, string>> = {
    gateway: M.backToMachines,
    gateways: M.backToSettings,
  };
  const backId: Record<Page, string> = {
    gateway: "gateway-details-back",
    gateways: "gateways-back",
    messages: "messages-settings-back",
    notifications: "notifications-back",
    conversation: "conversation-settings-back",
    licenses: "licenses-back",
    providers: "providers-back",
  };
  const backAction = usage
    ? barBack(usage.botId === null ? W.title : usageTitle, backFromUsage, "usage-back")
    : page
      ? barBack(backLabel[page] ?? W.title, goBack, backId[page])
      : null;
  const content = (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }]}
      accessibilityViewIsModal={inline}
      onAccessibilityEscape={inline ? close : undefined}
    >
      {/* The bar keeps the last items it was given, so Settings fills it whenever it shows, and
          again each time a SwiftUI stack appears or resizes, which clears them. */}
      {vertical && (
        <VerticalBar
          key={laidOut}
          actions={[
            ...(backAction ? [backAction] : []),
            barAction("settings-close", "xmark", W.close, backAction ? "pinned" : "leading", close),
          ]}
        />
      )}
      <ScreenFrame
        rail={onRail}
        pane={split ? "list" : undefined}
        top={false}
        style={[StyleSheet.absoluteFill, split && { left: split.list.x, width: split.list.width }]}
      >
        {stack(path, follow, titled(W.title, index, true), vertical || splitLayout)}
      </ScreenFrame>
      {visible && usage && split && (
        <ScreenFrame
          rail={vertical}
          pane="detail"
          top={false}
          style={[
            StyleSheet.absoluteFill,
            { left: split.chat.x, width: split.chat.width },
            !split.atFold && {
              borderLeftWidth: StyleSheet.hairlineWidth,
              borderLeftColor: c.border,
            },
          ]}
        >
          {stack(
            usagePages,
            (next) => {
              if (!next.includes("usage")) setUsage(null);
              else if (!next.includes("usage-bot")) setUsage({ ...usage, botId: null });
            },
            // Under Usage, so the system's Back closes the pane and says where it goes.
            titled(W.title, <Form modifiers={look}>{null}</Form>, false, false),
            true,
          )}
        </ScreenFrame>
      )}
      {updateOpen && updateWords && update && (
        <EngineUpdateSheet
          view={updateWords}
          update={update}
          computer={machine!}
          version={connection.serverVersion}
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

const USAGE_START = { botId: null, period: "week" } as const;

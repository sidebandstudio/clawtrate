import { barAction } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import {
  OFF_FOR_A_WHILE,
  CONNECTION_CHANGED,
  gatewayStamp,
  listedBots,
  sameStamp,
  WHILE_OPEN,
  type GatewayStamp,
  type ClawtrateState,
  type ConnectionState,
  type UsagePeriod,
} from "@clawtrate/core";
import {
  Button as UIButton,
  DatePicker,
  Form,
  HStack,
  Host,
  Image as UIImage,
  LabeledContent,
  NavigationDestination,
  NavigationLink,
  NavigationStack,
  Picker,
  RNHostView,
  Section,
  Spacer,
  Text as UIText,
  TextField,
  Toggle,
  Toolbar,
  ToolbarItem,
  useNativeState,
  VStack,
  ZStack,
} from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityHidden,
  accessibilityHint,
  accessibilityLabel,
  autocorrectionDisabled,
  background,
  buttonStyle,
  disabled,
  font,
  frame,
  foregroundStyle,
  ignoreSafeArea,
  labelStyle,
  labelsHidden,
  listRowBackground,
  listRowInsets,
  multilineTextAlignment,
  navigationBarTitleDisplayMode,
  navigationTitle,
  onAppear,
  onGeometryChange,
  pickerStyle,
  scrollContentBackground,
  scrollDismissesKeyboard,
  submitLabel,
  tag,
  textInputAutocapitalization,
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
import {
  createContext,
  Fragment,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
  type RefObject,
} from "react";
import {
  AccessibilityInfo,
  Image,
  Linking,
  Modal,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { ScreenFrame } from "../components/ScreenFrame.tsx";
import MARK from "../../assets/logo-mark.png";
import { memoryEditor, MemoryList } from "../components/MemoryList.tsx";
import { memoryEdits } from "../../../../packages/ui/src/memory/memory-edits.ts";
import {
  ABOUT_YOU,
  ABOUT_YOU_ROW_LINE,
  factsWord,
} from "../../../../packages/ui/src/memory/memory-groups.ts";
import { useMemoryChanges } from "../../../../packages/ui/src/memory/memory-changes.ts";
import { useKeptRead, useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { sameShown, shownStamp } from "../../../../packages/ui/src/stamp.ts";
import { refusalWords } from "../presentation/composer.ts";
import { Access } from "../components/Access.tsx";
import { settingsColumn } from "../components/SettingsRows.tsx";
import { DESKTOP_LICENSES, FONT_LICENSES, THIRD_PARTY_LICENSES } from "../font-licenses.ts";
import { Cleartext, ForgetComputer } from "./Connect.tsx";
import {
  dotColor,
  mainButton,
  NATIVE_ACCENT,
  SHEET_TURNS,
  Txt,
  type DotTone,
} from "../components/ui.tsx";
import { APP_VERSION, DEVICE_NAME } from "../host/index.ts";
import type { Permission } from "../host/push.ts";
import {
  computerName,
  machineInside,
  machineLabel,
  sharedMachineInside,
  sharedMachineLabel,
  useMachines,
} from "../machine.ts";
import { conversationRoute, mainRoute, type Route } from "../navigation.ts";
import { profileWords } from "../profile-read.ts";
import { RuntimeContext, useRuntime, type Runtime } from "../runtime.ts";
import { NotificationsRow, useDeviceNotifications } from "../components/NotificationsRow.tsx";
import type { Push, PushKind } from "../push.ts";
import { NOT_YET } from "../not-available.ts";
import { Providers, PROVIDERS_TITLE, type Rename } from "./Providers.tsx";
import { EngineUpdate, EngineUpdateSheet } from "../components/EngineUpdateSheet.tsx";
import { usePairedDevices } from "../paired-devices.ts";
import {
  deviceActions,
  lastSeen,
  pairedDetails,
} from "../../../../packages/ui/src/setup/paired-devices.ts";
import { PAIRED_WORDS as P } from "../../../../packages/ui/src/setup/paired-device-words.ts";
import { OwnMarkSheet } from "../components/OwnMarkSheet.tsx";
import {
  ownMark,
  ownMarkView,
  type MarkButton,
  type MarkEngine,
  type OwnMarkModel,
} from "../own-mark.ts";
import {
  appUpdatesIt,
  mayUpdateEngine,
  updateOn,
  updatesWithApp,
  updateAsked,
  updateEnded,
  updateView,
  workingBots,
  type UpdatePress,
} from "../presentation/engine-update.ts";
import { TURN_LIMIT } from "../../../../packages/ui/src/settings/turn-limit.ts";
import { Uncovered } from "../components/FormWords.tsx";
import { FIRST_RUN_WORDS } from "../../../../packages/ui/src/setup/first-run-words.ts";
import { minutesText, TurnLimit } from "./Limits.tsx";
import { Bar, Usage, USAGE_TITLE, useUsageHistory, type UsageSnapshot } from "./Usage.tsx";
import { OWNER_UPDATES } from "../../../../packages/ui/src/access.ts";
import { BOT_SETTINGS_SECTIONS } from "../../../../packages/ui/src/bots/settings-sections.ts";
import { computersWords } from "../../../../packages/ui/src/settings/computers-words.ts";
import { NOTIFICATIONS_PAGE_WORDS as N } from "../../../../packages/ui/src/settings/notifications-words.ts";
import { noPlanLimits, planCard, PLAN_SECTION } from "../../../../packages/ui/src/usage/words.ts";
import type { Panes } from "../presentation/panes.ts";
import { namedStamp } from "../gateway-read.ts";
import { usageBotKey } from "../usage-read.ts";
import { listNames, toldPlans } from "../presentation/usage.ts";
import { useSheetAnimation } from "../components/motion.ts";
import { FONTS, S, stacked, type Appearance, useTheme } from "../theme/index.ts";
import type { ModifierConfig } from "@expo/ui/swift-ui/modifiers";

const LICENSES_TITLE = "Licenses";
const NOTIFICATIONS = "Notifications";
/** Clawtrate's own notification page in iOS Settings (`openNotificationSettingsURLString`). */
const NOTIFICATION_SETTINGS_URL = "app-settings:notifications";
const MESSAGES = "Message color";
const BOT_SETTINGS = "Bot settings";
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
  icon?: ComponentProps<typeof UIImage>["systemName"];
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
  const { c } = useTheme();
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
  const content =
    row.value === undefined ? (
      label
    ) : (
      <LabeledContent label={label}>
        <Value value={row.value} id={row.valueID} {...(row.dot ? { dot: row.dot } : {})} />
      </LabeledContent>
    );
  return row.icon ? (
    <HStack spacing={12}>
      <UIImage
        systemName={row.icon}
        size={18}
        color={c.accent}
        modifiers={[frame({ width: 22 }), accessibilityHidden(true)]}
      />
      {content}
    </HStack>
  ) : (
    content
  );
}

/**
 * Set where Settings' list opens its pages in the pane beside it: a link there would push on the
 * list's own stack, which keeps no page of its own, and SwiftUI would show that push blank.
 */
const OpenBeside = createContext<{ shown: string | null; open: (to: string) => void } | null>(null);

/**
 * Which push of a page on Settings' stack its body is drawn for: 0 while the page waits there with
 * only its title and Close, and a new one each push, so the page starts afresh.
 */
const Opening = createContext<number | null>(null);

/** On the stack, a page's body stays in one view from waiting to popped: the bar's Close hangs on it. */
function Body({ children }: { children: ReactNode }) {
  const opening = useContext(Opening);
  if (opening === null) return children;
  return <ZStack>{opening > 0 && <Fragment key={opening}>{children}</Fragment>}</ZStack>;
}

/** A row with the system's disclosure chevron: it pushes `to` on Settings' stack. */
function LinkRow({ to, testID, ...row }: Row & { to: string; testID: string }) {
  const beside = useContext(OpenBeside);
  if (beside)
    return (
      <ButtonRow
        {...row}
        testID={testID}
        onPress={() => beside.open(to)}
        chevron
        selected={beside.shown === to}
      />
    );
  return (
    <NavigationLink value={to} testID={testID} modifiers={[accessibilityLabel(spoken(row))]}>
      <RowContent {...row} />
    </NavigationLink>
  );
}

function ButtonRow({
  testID,
  onPress,
  chevron = false,
  selected = false,
  ...row
}: Row & { testID: string; onPress: () => void; chevron?: boolean; selected?: boolean }) {
  const { c } = useTheme();
  return (
    <UIButton
      testID={testID}
      onPress={onPress}
      modifiers={[
        accessibilityLabel(spoken(row)),
        ...(selected ? [accessibilityAddTraits(["isSelected"])] : []),
      ]}
    >
      {chevron ? (
        <HStack spacing={8}>
          <RowContent {...row} />
          <Spacer />
          <UIImage
            systemName="chevron.forward"
            size={13}
            color={c["text-faint"]}
            modifiers={[accessibilityHidden(true)]}
          />
        </HStack>
      ) : (
        <RowContent {...row} />
      )}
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
function NotificationsGroup({
  push,
  permission,
  supported,
}: {
  push: Push;
  permission: Permission;
  supported: boolean;
}) {
  const { device: on, now } = useDeviceNotifications(push, supported);
  if (permission === "denied")
    return (
      <Group>
        <Words testID="notifications-off">Notifications are off</Words>
        <UIButton
          label="Open iPhone Settings"
          testID="notifications-open-settings"
          onPress={() => void Linking.openURL(NOTIFICATION_SETTINGS_URL).catch(() => {})}
        />
      </Group>
    );
  return (
    <Group>
      {permission === "granted" ? (
        <LinkRow
          to="notifications"
          icon="bell"
          label={NOTIFICATIONS}
          value={typeof on === "number" ? OFF_FOR_A_WHILE.off(on, now) : on ? "On" : "Off"}
          testID="notifications"
        />
      ) : (
        <ButtonRow
          label="Turn on notifications"
          icon="bell"
          testID="notifications"
          onPress={push.ask}
        />
      )}
    </Group>
  );
}

function ShowWordsRow({ showWords }: { showWords: NonNullable<Push["showWords"]> }) {
  const on = useSyncExternalStore(showWords.on.subscribe, showWords.on.get);
  const [failed, setFailed] = useState(false);
  return (
    <Group>
      <SwitchRow
        id="notifications-words"
        label="Show what bots say"
        on={on}
        line={
          showWords.widgets
            ? "Turn on for notification previews, Lock Screen widgets, names in Live Activities and widget updates while the app is closed."
            : "Shows replies, questions and approval requests. Only this phone can read them."
        }
        failure={failed ? "This iPhone couldn't save this choice." : undefined}
        onSwitch={(next) => {
          try {
            showWords.set(next);
            setFailed(false);
          } catch {
            setFailed(true);
          }
        }}
      />
    </Group>
  );
}

/**
 * Engines without `pushKinds` keep the phone's saved choices visible but read-only.
 */
function NotificationSwitches({
  push,
  pushKinds,
  pause,
  results,
}: {
  push: Push;
  pushKinds: boolean;
  pause: Pick<
    ComponentProps<typeof NotificationsRow>,
    "supported" | "update" | "updates" | "waiting"
  >;
  results?: {
    device: boolean;
    kinds: typeof NOTIFICATION_KINDS;
    showWords: boolean;
    quiet: boolean;
  };
}) {
  const { offKinds } = useSyncExternalStore(push.choices.subscribe, push.choices.get);
  const kinds = results?.kinds ?? NOTIFICATION_KINDS;
  return (
    <>
      {(!results || results.device) && <NotificationsRow push={push} {...pause} />}
      {(!results || results.showWords) && push.showWords && (
        <ShowWordsRow showWords={push.showWords} />
      )}
      {kinds.length > 0 && (
        <Group
          title={results ? NOTIFICATIONS : undefined}
          footer={
            pushKinds ? null : (
              <Words style="footnote" color="text-muted" testID="notifications-kinds-not-yet">
                {NOT_YET.pushKinds}
              </Words>
            )
          }
        >
          {kinds.map(({ kind, label, line }) => (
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
      )}
      {(!results || results.quiet) && <QuietHoursGroup push={push} pushKinds={pushKinds} />}
    </>
  );
}

/** This phone's own quiet hours, sent to the engine with its time zone (`push.ts`). */
function QuietHoursGroup({ push, pushKinds }: { push: Push; pushKinds: boolean }) {
  const { quiet } = useSyncExternalStore(push.choices.subscribe, push.choices.get);
  const time = (which: "from" | "to", title: string) => (
    <DatePicker
      testID={`quiet-hours-${which}`}
      title={title}
      displayedComponents={["hourAndMinute"]}
      selection={new Date(2000, 0, 1, quiet[which].hour, quiet[which].minute)}
      onDateChange={(picked) =>
        push.setQuiet({
          ...quiet,
          [which]: { hour: picked.getHours(), minute: picked.getMinutes() },
        })
      }
      modifiers={pushKinds ? [] : [disabled(true)]}
    />
  );
  return (
    <Group>
      <SwitchRow
        id="quiet-hours"
        label={N.quiet}
        line={N.phoneQuietLine}
        on={quiet.on}
        off={!pushKinds}
        onSwitch={(on) => push.setQuiet({ ...quiet, on })}
      />
      {quiet.on && time("from", N.from)}
      {quiet.on && time("to", N.until)}
    </Group>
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

/** This iPhone's own mark on the computer whose page is open, while it is (`own-mark.ts`). */
function useOwnMark(engine: MarkEngine | undefined) {
  const [model, setModel] = useState<OwnMarkModel | null>(null);
  useEffect(() => {
    if (!engine) return;
    const made = ownMark(engine, (text) =>
      AccessibilityInfo.announceForAccessibilityWithOptions(text, { queue: true }),
    );
    setModel(made);
    return () => {
      made.stop();
      setModel(null);
    };
  }, [engine]);
  const state = useSyncExternalStore(model?.store.subscribe ?? idle, () => model?.store.get());
  return model && state && { model, state };
}

/** Mark this iPhone as yours, or Not mine: a name, one grey line and its button. */
function OwnMarkRow({
  row: { title, line, button, failed },
  onPress,
}: {
  row: { title: string; line: string; button: MarkButton | null; failed: string | null };
  onPress: (press: MarkButton["press"]) => void;
}) {
  useSaid(failed);
  // Beside the words at large text, the button is squeezed until its label breaks inside a word.
  const stack = stacked(useWindowDimensions().fontScale);
  const words = (
    <VStack alignment="leading" spacing={2}>
      <Words testID="own-mark-title">{title}</Words>
      <Words style="subheadline" color="text-muted" testID="own-mark-line">
        {line}
      </Words>
    </VStack>
  );
  const action = button && (
    <UIButton
      testID="own-mark-button"
      onPress={() => onPress(button.press)}
      modifiers={[
        buttonStyle("bordered"),
        accessibilityLabel(button.spoken),
        ...(button.busy ? [disabled(true)] : []),
      ]}
    >
      <UIText
        modifiers={[
          multilineTextAlignment("center"),
          ...(stack ? [frame({ maxWidth: Infinity })] : []),
        ]}
      >
        {button.label}
      </UIText>
    </UIButton>
  );
  return (
    <Group>
      {stack ? (
        <VStack alignment="leading" spacing={12}>
          {words}
          {action}
        </VStack>
      ) : (
        <HStack spacing={12}>
          {words}
          <Spacer />
          {action}
        </HStack>
      )}
      {failed && (
        <Words color="danger" testID="own-mark-failed">
          {failed}
        </Words>
      )}
    </Group>
  );
}

function PairedDevices({
  devices: { read, note, busy, ask, retry, failed },
  machine,
}: {
  devices: NonNullable<ReturnType<typeof usePairedDevices>>;
  machine: string;
}) {
  const stack = stacked(useWindowDimensions().fontScale);
  useSaid(note?.text ?? failed);
  const rows = read?.kind === "listed" ? read.devices : [];
  const details = pairedDetails(rows);
  const Actions = stack ? VStack : HStack;
  const button = (label: string, spoken: string, press: () => void, destructive = false) => (
    <UIButton
      {...(destructive && { role: "destructive" as const })}
      onPress={press}
      modifiers={[buttonStyle("bordered"), accessibilityLabel(spoken), disabled(busy)]}
    >
      <UIText
        modifiers={[
          multilineTextAlignment("center"),
          frame({ minHeight: 44, ...(stack && { maxWidth: Infinity }) }),
        ]}
      >
        {label}
      </UIText>
    </UIButton>
  );
  return (
    <Group title={P.group}>
      {!read && !note && <Words color="text-muted">{M.loading}</Words>}
      {note && <Words color={note.alert ? "danger" : "text-muted"}>{note.text}</Words>}
      {failed && <Words color="text-muted">{failed}</Words>}
      {read?.kind === "failed" && !read.notAllowed && button(P.tryAgain, P.tryAgain, retry)}
      {read?.kind === "listed" && rows.length === 0 && (
        <Words color="text-muted">{P.empty(machine)}</Words>
      )}
      {read?.kind === "listed" &&
        rows.map((device) => {
          const self = device.id === read.self;
          const { rename, remove } = deviceActions(device, read.self);
          const detail = details.get(device.id) ?? null;
          const which = P.which(device.name, detail);
          const line = [
            device.person,
            detail,
            !rename && (remove || self ? P.cantRename : P.cantChange),
          ]
            .filter(Boolean)
            .join(" · ");
          const label = (
            <VStack alignment="leading" spacing={2}>
              <Words>{device.name}</Words>
              {self && (
                <Words style="subheadline" color="text-muted">
                  {P.thisDevice}
                </Words>
              )}
            </VStack>
          );
          const status = device.connected ? (
            <Value value={P.connected} dot="connected" />
          ) : (
            <Words style="subheadline" color="text-muted">
              {lastSeen(device.lastSeenAt)}
            </Words>
          );
          return (
            <VStack key={device.id} alignment="leading" spacing={6}>
              {stack || !device.connected ? (
                <>
                  {label}
                  {status}
                </>
              ) : (
                <HStack spacing={8}>
                  {label}
                  <Spacer />
                  {status}
                </HStack>
              )}
              {line !== "" && (
                <Words style="subheadline" color="text-muted">
                  {line}
                </Words>
              )}
              {(rename || remove) && (
                <Actions spacing={8}>
                  {rename &&
                    button(P.rename, `${P.rename} ${which}`, () => ask("rename", device, which))}
                  {remove &&
                    button(
                      P.remove,
                      `${P.remove} ${which}`,
                      () => ask("remove", device, which),
                      true,
                    )}
                </Actions>
              )}
            </VStack>
          );
        })}
    </Group>
  );
}

/** An engine that the Clawtrate app there updates: nothing to press. */
function UpdatedByApp({ title }: { title: string }) {
  return (
    <RowContent
      icon="arrow.triangle.2.circlepath"
      label="Software update"
      line={title}
      lineID="engine-update-row-line"
    />
  );
}

function GatewayDetails({
  paired,
  connection,
  look,
  updateRow,
}: {
  connection: ConnectionState;
  look: ModifierConfig[];
  updateRow: ReactNode;
  paired: ReturnType<typeof usePairedDevices>;
}) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { send, redact, engine, engineSession } = runtime;
  const { label: status, dot } = GATEWAY_APPEARANCE[gatewayState(connection)];
  const machine = engine
    ? (sharedMachineInside(runtime) ?? redact(phoneMachine(connection, engineSession)))
    : undefined;
  const label = sharedMachineLabel(runtime);
  const mark = useOwnMark(runtime.ownMark);
  const marking =
    mark && machine !== undefined
      ? ownMarkView(mark.state, machine, connection.noDeviceMark)
      : null;
  const press = (which: MarkButton["press"]) => void mark?.model[which]();
  const problem = gatewayProblem(connection, machine);
  // It needs no connection and no permission, so this row is there without them too.
  const byApp =
    connection.cantRunComputer === true
      ? null
      : appUpdatesIt(runtime, () => computerName(runtime), undefined);
  const software = updateRow || (byApp && <UpdatedByApp title={byApp.title} />);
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
      {/* The bar cuts a long title at its end, where it says which of a Mac's two engines this is. */}
      {label?.endsWith(WHILE_OPEN) && (
        <Group>
          <Words testID="machine-full-name">{label}</Words>
        </Group>
      )}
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
      <Group
        title="Connection"
        footer={
          engine &&
          !software && (
            <Words style="footnote" color="text-muted" testID="engine-update-access">
              {connection.cantRunComputer === true
                ? OWNER_UPDATES
                : connection.status === "connected"
                  ? "This iPhone doesn't have permission to install updates."
                  : "Reconnect to check for updates."}
            </Words>
          )
        }
      >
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
        {software}
      </Group>
      {isCleartext(connection.gatewayUrl) && (
        <Hosted>
          <Cleartext />
        </Hosted>
      )}
      <Group title={W.device}>
        <LabeledContent label={<Words color="text-muted">Name</Words>}>
          <Words testID="gateway-device">
            {engineSession ? (paired?.ownName ?? engineSession.name) : DEVICE_NAME}
          </Words>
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
      {paired && machine !== undefined && <PairedDevices devices={paired} machine={machine} />}
      {marking?.row && <OwnMarkRow row={marking.row} onPress={press} />}
      <Hosted>
        <View style={{ gap: S["space-5"] }}>
          <Access connection={connection} testID="settings-access" briefReadOnly />
          {engineSession && <ForgetComputer computer={machine!} destructive />}
          {marking?.sheet && (
            <OwnMarkSheet sheet={marking.sheet} onPress={press} onClose={() => press("close")} />
          )}
        </View>
      </Hosted>
    </Form>
  );
}

/**
 * Settings' pages on a system stack (#3220). iOS starts a push as the row is tapped, with the page
 * as it is then, and shows a title or Close that comes later only once the slide ends. A pop slides
 * out what the page holds as it goes. So every page waits on the stack with its title and Close,
 * draws its body once pushed, and keeps its last drawing once popped.
 */
function PageStack({
  path,
  pages,
  draw,
  ...props
}: ComponentProps<typeof NavigationStack> & {
  path: string[];
  pages: string[];
  draw: (value: string) => ReactNode;
}) {
  const held = useRef({
    path: [] as string[],
    drawn: new Map<string, [number, ReactNode]>(),
    pushes: 0,
  }).current;
  // A page this change pops stays drawn for its slide out; one popped before goes back to waiting.
  if (path.join("\n") !== held.path.join("\n"))
    for (const value of held.drawn.keys()) if (!held.path.includes(value)) held.drawn.delete(value);
  for (const value of path) {
    const shown = held.path.includes(value) && held.drawn.get(value)?.[0];
    held.drawn.set(value, [shown || ++held.pushes, draw(value)]);
  }
  // A popped profile must release its editor and any outstanding source read immediately.
  if (!path.includes("aboutYou")) held.drawn.delete("aboutYou");
  held.path = path;
  return (
    <NavigationStack {...props} path={path}>
      {props.children}
      {pages.map((value) => {
        const [opening, page] = held.drawn.get(value) ?? [0, draw(value)];
        return (
          <NavigationDestination key={value} value={value}>
            <Uncovered.Provider value={path.at(-1) === value}>
              <Opening.Provider value={opening}>{page}</Opening.Provider>
            </Uncovered.Provider>
          </NavigationDestination>
        );
      })}
    </NavigationStack>
  );
}

type Page =
  | "aboutYou"
  | "bots"
  | "gateway"
  | "gateways"
  | "messages"
  | "notifications"
  | "conversation"
  | "licenses"
  | "providers";

const idle = () => () => {};

export function Settings({
  appearance,
  state: activeState,
  now,
  visible,
  onClose,
  onOpen,
  onAddMachine,
  layout,
  fullScreen = false,
  onStack = false,
  atOwnMark = false,
  stackComputer,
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
    | "turnLimitMinutes"
    | "usage"
    | "routines"
    | DeviceSwitch["stateKey"]
  >;
  now: number;
  layout?: Panes;
  fullScreen?: boolean;
  /** A sheet screen on the app's stack, not a modal of its own. */
  onStack?: boolean;
  /** Opened at this device's own row: the page of the computer its chats are on (`OthersChat`). */
  atOwnMark?: boolean;
  stackComputer?: RefObject<Runtime | null>;
  visible: boolean;
  onClose: () => void;
  onAddMachine?: (() => void) | undefined;
  onOpen: (computer: Runtime, route: Route) => void;
}) {
  const home = useRuntime();
  const machines = useMachines(home);
  const multiple = machines.length > 1;
  const [choice, setChoice] = useState<Runtime | null>(null);
  const { c, scheme } = useTheme();
  const [route, setRoute] = useState<string[]>([]);
  const atMark = visible && atOwnMark;
  const [shownAtMark, setShownAtMark] = useState(false);
  if (atMark !== shownAtMark) {
    setShownAtMark(atMark);
    // The path the Computers row and this computer's row would take, so Back goes through them.
    if (atMark) setRoute(["gateways", multiple ? `machine-${home.generation}` : "gateway"]);
  }
  const pathEnd = route.at(-1) ?? null;
  const detail = machines.find((each) => pathEnd === `machine-${each.generation}`);
  const machinePage = pathEnd?.startsWith("machine-");
  const page = machinePage ? "gateway" : (pathEnd as Page | null);
  const goBack = () => setRoute(route.slice(0, -1));
  if (machinePage && !detail) goBack();
  // Browsing another computer in Settings leaves the open chat and its drafts on their own machine.
  const selected = choice && machines.includes(choice) ? choice : home;
  const runtime = detail ?? selected;
  const other = runtime === home ? undefined : runtime.client.store;
  const state = useSyncExternalStore(other?.subscribe ?? idle, () => other?.get() ?? activeState);
  const { connection } = state;
  const { redact, send, sample, engine, engineSession, push } = runtime;
  useImperativeHandle(stackComputer, () => runtime, [runtime]);
  const [bubbleSaveFailed, setBubbleSaveFailed] = useState(false);
  const [recentSaveFailed, setRecentSaveFailed] = useState(false);
  const [usage, setUsage] = useState<{
    botId: string | null;
    botName?: string;
    botKey?: string | undefined;
    overview?: UsageSnapshot;
    stamp: GatewayStamp;
    period: UsagePeriod;
  } | null>(null);
  const onUsageComputer = sameStamp(usage?.stamp, gatewayStamp(connection));
  const selectedBot =
    onUsageComputer && usage?.botId && engine
      ? state.bots.find((bot) => bot.id === usage.botId)
      : undefined;
  if (usage) {
    const stamp = namedStamp(usage.stamp, connection);
    if (stamp !== usage.stamp) setUsage({ ...usage, stamp });
    if (
      usage.botId &&
      engine &&
      onUsageComputer &&
      usage.botKey !== (selectedBot && usageBotKey(selectedBot))
    )
      setUsage({ ...usage, botId: null });
  }
  const [rename, setRename] = useState<Rename | null>(null);
  const sheet = useSheetAnimation();
  const vertical = useVerticalBar();
  const inline = fullScreen || vertical;
  const splitLayout = layout?.kind === "split";
  const [laidOut, setLaidOut] = useState(0);
  if ((!visible && (usage || page || choice)) || (choice && !machines.includes(choice))) {
    setChoice(null);
    setRoute([]);
    setUsage(null);
    setRename(null);
  }
  // Beside a computer's page on the open Duo, the list is that computer's, so "Settings for" says so.
  if (splitLayout && detail && detail !== selected) setChoice(detail === home ? null : detail);
  if (!visible && laidOut) setLaidOut(0);
  const update = state.engineUpdate;
  const phase = update?.phase;
  // Updates are an Owner's: no Check for updates, and no check as Settings opens, for the rest.
  const manage = mayUpdateEngine(runtime, connection);
  const asked = updateAsked(update);
  const result = updateEnded(update);
  const machine = engine
    ? (sharedMachineInside(runtime) ?? redact(phoneMachine(connection, engineSession)))
    : undefined;
  // A popped page stays drawn for the slide out. Its alerts stop taking presses as soon as it goes.
  const paired = usePairedDevices(
    visible && page === "gateway" ? runtime.pairedDevices : undefined,
    connection,
    machine ?? "",
    redact,
  );
  const connected = connection.status === "connected";
  const profileKey = JSON.stringify([runtime.generation, gatewayStamp(connection)]);
  // Folding the Duo moves the page between stacks while its draft or a save may still be open.
  const [openedProfile, setOpenedProfile] = useState<{
    key: string;
    editor: ReturnType<typeof memoryEditor>;
  } | null>(null);
  const aboutYou = page === "aboutYou";
  const profileCurrent = () => {
    const now = runtime.client.store.get().connection;
    return now.status === "connected" && sameShown(shownStamp(now), shownStamp(connection));
  };
  if (aboutYou && openedProfile?.key !== profileKey) goBack();
  if (!aboutYou && openedProfile) setOpenedProfile(null);
  const changes = useMemoryChanges(runtime);
  const profileScope =
    visible && engine && !sample && connected && connection.engine && connection.gatewayId !== null
      ? JSON.stringify([profileKey, connection.connectedAt, connection.canManage, aboutYou])
      : null;
  const [profileAnswer, retryProfile] = useKeyedRead(
    profileScope && JSON.stringify([profileScope, changes, connection.profileRev]),
    () => send({ type: "listProfileItems" }),
    runtime,
  );
  const profileRead = useKeptRead(profileAnswer, profileScope);
  const facts = profileRead.status === "ready" ? profileRead.value : null;
  const problem = !connected
    ? `Connect to ${machine} to read memory.`
    : profileRead.status === "error"
      ? `Couldn't read this. ${refusalWords(profileRead.error, runtime.redactExcerpt)}`
      : facts && facts.unread.length > 0
        ? `Couldn't read this. ${[...new Set(facts.unread.map((file) => redact(file.reason)))].join(" ")}`
        : null;
  const canUpdate = manage && (connected || asked);
  const byApp = canUpdate ? appUpdatesIt(runtime, () => computerName(runtime), update) : null;
  const updateWords =
    canUpdate && machine !== undefined && update
      ? updateView(update, {
          computer: machine,
          working: workingBots(state).map(redact),
          connected,
        })
      : null;
  const [updateFor, setUpdateFor] = useState<Runtime | null>(null);
  if (updateFor && (!visible || !updateWords || updateFor !== runtime)) setUpdateFor(null);
  /** The computer an alerts row said is too old, whichever one Settings is about. */
  const [updatingForAlerts, setUpdatingForAlerts] = useState<Runtime | null>(null);
  if (updatingForAlerts && (!visible || !machines.includes(updatingForAlerts)))
    setUpdatingForAlerts(null);
  const checked = useRef(new Set<number>());
  const withApp = updatesWithApp(runtime);
  useEffect(() => {
    if (!visible) checked.current.clear();
    else if (manage && connected && !withApp && !checked.current.has(runtime.generation)) {
      checked.current.add(runtime.generation);
      if (!asked && phase !== "checking") void send({ type: "checkEngineUpdate" }).catch(() => {});
    }
  }, [visible, manage, connected, withApp, runtime, phase, asked, send]);
  const pressUpdate = (press: UpdatePress) => void send(press).catch(() => {});
  const updateRow =
    canUpdate &&
    machine &&
    (byApp ? (
      <UpdatedByApp title={byApp.title} />
    ) : update && updateWords ? (
      <ButtonRow
        icon="arrow.triangle.2.circlepath"
        label={update.phase === "available" || asked ? updateOn(machine) : "Software update"}
        {...(update.phase === "available"
          ? { value: update.newest, valueID: "engine-update-version" }
          : {
              line:
                update.phase === "current" && !asked
                  ? `Version ${update.current} · Up to date`
                  : updateWords.title,
              lineID: "engine-update-row-line",
            })}
        testID="engine-update-open"
        onPress={() => setUpdateFor(runtime)}
      />
    ) : (
      <ButtonRow
        icon="arrow.triangle.2.circlepath"
        label="Check for updates"
        testID="engine-check"
        onPress={() => pressUpdate({ type: "checkEngineUpdate" })}
      />
    ));
  // An end, once shown, goes: the next opening asks the engine again.
  const seen = () => {
    if (result) void send({ type: "dismissEngineUpdate" }).catch(() => {});
  };
  useSaid(recentSaveFailed ? "This iPhone couldn't save this choice." : null);
  useSaid(bubbleSaveFailed ? "This iPhone couldn't save the message color." : null);
  // The stack's pages follow Settings' own state; the system's Back and swipe come back through
  // `follow`. On the open Duo, the page chosen in the list fills the pane beside it instead.
  const usagePages = usage ? ["usage", ...(usage.botId ? ["usage-bot"] : [])] : [];
  const path = [...route, ...usagePages];
  const split = splitLayout && path.length > 0 ? layout : null;
  // Settings fills the window beside the bar, folded or open, until a page takes the pane by it.
  const onRail = vertical && !split;
  const close = () => {
    setChoice(null);
    setRoute([]);
    setUsage(null);
    setRename(null);
    setBubbleSaveFailed(false);
    setRecentSaveFailed(false);
    seen();
    onClose();
  };
  const follow = (next: string[]) => {
    if (next.includes("aboutYou") && !aboutYou)
      setOpenedProfile({ key: profileKey, editor: memoryEditor(runtime.client, profileKey) });
    setRoute(next.filter((value) => value !== "usage" && value !== "usage-bot"));
    if (!next.includes("usage")) setUsage(null);
    else if (!next.includes("usage-bot"))
      setUsage((held) =>
        held
          ? { ...held, botId: null }
          : { botId: null, period: "week", stamp: gatewayStamp(connection) },
      );
  };
  // On the rail the frame already keeps Settings clear of the bar; the list's own inset would
  // narrow it again. Each Form reads the safe area itself, so the stack's modifier misses it.
  // UIKit gives the bar's inset to the list beside a page too, though that pane never reaches it.
  const clear = ignoreSafeArea({ regions: "container", edges: "horizontal" });
  const look = [
    scrollContentBackground("hidden"),
    background(c.bg),
    tint(NATIVE_ACCENT),
    ...(vertical ? [clear] : []),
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
  // Beside a page on the open Duo, Close is the page's alone. The background reaches under the
  // bars: a page React Native draws stops short of them, where the stack is black in dark mode.
  const titled = (title: string, body: ReactNode, top = false, canClose = true) => (
    <Toolbar
      modifiers={[
        navigationTitle(title),
        navigationBarTitleDisplayMode(top ? "large" : "inline"),
        background(c.bg),
      ]}
    >
      <Body>{body}</Body>
      {closeButton(canClose)}
    </Toolbar>
  );
  const hosted = (body: ReactNode) => (
    <RNHostView>
      <View style={{ flex: 1, backgroundColor: c.bg }}>{body}</View>
    </RNHostView>
  );
  const { label: status, dot } = GATEWAY_APPEARANCE[gatewayState(connection)];
  const search = useNativeState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    if (!visible && query) {
      search.set("");
      setQuery("");
    }
  }, [visible, query, search]);
  const searching = query.trim() !== "";
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = (words: string) => terms.every((term) => words.toLowerCase().includes(term));
  const history = useUsageHistory(runtime, state, visible && onUsageComputer);
  const usageTitle = engine && !history?.reading ? PLAN_SECTION : USAGE_TITLE;
  const plans = engine && !sample ? toldPlans(state.accounts.accounts, state.usage?.limits) : [];
  const planRows = plans.filter(({ name }) => matches(`${redact(name)} plan usage limits reset`));
  const weekly = engine && !sample && state.bots.length > 0;
  const showUsage =
    (plans.length === 0 && matches(`${usageTitle} usage limits`)) ||
    (engine &&
      !sample &&
      planRows.length === 0 &&
      matches(`usage over time history by bot providers tokens ${weekly ? "weekly limits" : ""}`));
  const turnLimit =
    engine &&
    !sample &&
    matches(`General Conversation run time limit minutes ${TURN_LIMIT.title} ${machine}`);
  const subscriptions =
    engine && !sample && matches(`${PROVIDERS_TITLE} accounts sign in Claude Codex`);
  const updateTerms = "Software updates engine version Clawtrate";
  const computers = matches(
    engine
      ? `${M.machines} machines connect pair add access device paired devices rename remove address version forget ${multiple ? "" : machine} ${canUpdate ? "" : updateTerms}`
      : `${W.gateway} ${redact(settingsGatewayName(connection))} connect address access version`,
  );
  const named =
    multiple && searching && !matches(updateTerms)
      ? machines.filter((each) => matches(`${machineLabel(each)} ${updateTerms}`))
      : [];
  const updates = updateRow && matches(`${updateTerms} ${machine}`);
  const computerRow = (each: Runtime) => {
    const link = each === home ? activeState.connection : each.client.state.connection;
    const { label, dot } = GATEWAY_APPEARANCE[gatewayState(link)];
    const version = link.serverVersion && engineVersionWords(each.redact(link.serverVersion));
    return (
      <LinkRow
        key={each.generation}
        to={multiple ? `machine-${each.generation}` : "gateway"}
        label={multiple ? machineLabel(each) : (machine ?? "")}
        line={[version, reachWords(link.gatewayUrl)].filter(Boolean).join(" · ")}
        value={multiple ? label : undefined}
        dot={dot === "disconnected" ? "off" : dot}
        testID={multiple ? `machine-open-${each.generation}` : "machine-open"}
      />
    );
  };
  const appearanceTitle = multiple ? "Appearance on this iPhone" : "Appearance";
  const messages = matches(`${appearanceTitle} message colors colours bubbles accent neutral`);
  const recent = matches(`${appearanceTitle} recent tasks on home`);
  const permission = useSyncExternalStore(
    push?.permission.subscribe ?? idle,
    () => push?.permission.get() ?? null,
  );
  const older = machines.filter((each) => each.client.state.connection.pushOffUntil === false);
  const waiting = machines.filter((each) => each.push?.waiting.get() && !older.includes(each));
  const pause = {
    supported:
      connection.pushOffUntil === true ||
      machines.some((each) => each.client.state.connection.pushOffUntil),
    update: older.length ? `${updateOn(listNames(older.map(machineInside)))} to pause alerts.` : "",
    updates: older.flatMap((each) => {
      const link = each.client.state.connection;
      if (link.status !== "connected" || !mayUpdateEngine(each, link)) return [];
      const spoken = updateOn(machineInside(each));
      return {
        id: `alerts-update-${each.generation}`,
        label: older.length > 1 ? spoken : FIRST_RUN_WORDS.update,
        spoken,
        open: () => setUpdatingForAlerts(each),
      };
    }),
    waiting: waiting.length
      ? `${listNames(waiting.map(machineInside))} will pause alerts when ${waiting.length === 1 ? "it reconnects" : "they reconnect"}.`
      : "",
  };
  const alertTerms = `${NOTIFICATIONS} alerts`;
  const device = matches(
    `${alertTerms} on this iPhone${pause.supported && !pause.update ? " off for a while" : ""}`,
  );
  const kinds = NOTIFICATION_KINDS.filter(({ kind, label }) =>
    matches(`${alertTerms} ${label} ${kind === "approval" ? "approvals" : ""}`),
  );
  const showWords = !!push?.showWords && matches(`${alertTerms} show what bots say previews`);
  const quiet = matches(`${alertTerms} ${N.quiet} ${N.from} ${N.until}`);
  const chats =
    !sample && !engine
      ? DEVICE_SWITCHES.filter(({ label, note }) => matches(`${W.conversation} ${label} ${note}`))
      : [];
  const privacy = matches(PRIVACY_POLICY.label);
  const licenses = matches(LICENSES_TITLE);
  const botTerms = `${BOT_SETTINGS} profile ${BOT_SETTINGS_SECTIONS.join(" ")} skills effort fast mode`;
  const bots = sample
    ? []
    : listedBots(state).map(({ id, name, cut }) => ({
        id,
        name: profileWords({ text: name, cut: cut?.includes("name") === true }, runtime),
      }));
  const botRows = bots.filter(({ name }) => matches(`${botTerms} ${name}`));
  const profile = ({ id, name }: (typeof bots)[number]) => (
    <ButtonRow
      key={id}
      icon="person.crop.circle"
      testID={`settings-bot-${id}`}
      label={name}
      onPress={() => {
        close();
        onOpen(runtime, {
          name: "profile",
          page: "overview",
          botId: id,
          fromHome: true,
          ...gatewayStamp(connection),
        });
      }}
    />
  );
  const sections = [
    engine && !sample && (planRows.length > 0 || showUsage || subscriptions) && (
      <Group
        key="plans"
        footer={
          weekly && planRows.length > 0 ? (
            <Words style="footnote" color="text-muted">
              Open a plan to see usage and weekly limits by bot.
            </Words>
          ) : undefined
        }
      >
        {planRows.map(({ account, name, windows }, at) => {
          const card = planCard(redact(name), windows, now);
          return (
            <LinkRow
              key={account.id}
              to="usage"
              icon="chart.bar"
              testID={at === 0 ? "usage-open" : `usage-open-${account.id}`}
              label={redact(name)}
              line={card?.summary ?? noPlanLimits(account.provider)}
              lineID={`plan-line-${account.id}`}
            />
          );
        })}
        {showUsage && (
          <LinkRow
            to="usage"
            icon="chart.bar"
            label={usageTitle}
            line={weekly ? "Usage and weekly limits by bot" : undefined}
            testID="usage-open"
          />
        )}
        {subscriptions && (
          <LinkRow
            to="providers"
            icon="person.crop.circle"
            label={PROVIDERS_TITLE}
            testID="providers-open"
          />
        )}
      </Group>
    ),
    (computers || updates || named.length > 0) && (
      <Group key="computers" title={engine ? undefined : W.gateway}>
        {computers &&
          (sample ? (
            <Words weight="semibold" testID="gateway-details-open">
              {redact(settingsGatewayName(connection))}
            </Words>
          ) : (
            <LinkRow
              to={engine ? "gateways" : "gateway"}
              icon="desktopcomputer"
              testID="gateway-details-open"
              strong
              {...(machine !== undefined
                ? {
                    label: M.machines,
                    line: M.line(
                      sharedMachineLabel(runtime) ?? machine,
                      connection.status === "connected",
                    ),
                    lineID: "settings-machine-line",
                  }
                : {
                    label: redact(settingsGatewayName(connection)),
                    value: status,
                    valueID: "settings-gateway-state",
                    dot: dot === "disconnected" ? "off" : dot,
                  })}
            />
          ))}
        {named.map(computerRow)}
        {updates && updateRow}
        {computers && sample && (
          <UIButton
            label="Connect to your computer"
            testID="settings-leave-sample-bots"
            onPress={sample.leave}
            modifiers={mainButton(c)}
          />
        )}
      </Group>
    ),
    (!engine || sample) && showUsage && (
      <Group key="usage" title="Tools">
        <LinkRow to="usage" label={USAGE_TITLE} testID="usage-open" />
      </Group>
    ),
    facts &&
      matches(
        `${ABOUT_YOU} ${ABOUT_YOU_ROW_LINE} profile memory memories facts personalization`,
      ) && (
        <Group key="aboutYou">
          <LinkRow
            to="aboutYou"
            testID="about-you-open"
            icon="person.crop.circle"
            label={ABOUT_YOU}
            line={ABOUT_YOU_ROW_LINE}
            value={facts.unread.length ? undefined : factsWord(facts.items.length)}
          />
        </Group>
      ),
    botRows.length > 0 && (
      <Group key="bots" title={searching || bots.length === 1 ? BOT_SETTINGS : undefined}>
        {searching || bots.length === 1 ? (
          botRows.map(profile)
        ) : (
          <LinkRow
            to="bots"
            testID="settings-bots"
            icon="person.2"
            label={BOT_SETTINGS}
            line="Instructions, permissions, model and more"
          />
        )}
      </Group>
    ),
    turnLimit && (
      <Group key="turn-limit" title="Conversation">
        <LinkRow
          to="conversation"
          icon="timer"
          testID="turn-limit-open"
          label={TURN_LIMIT.title}
          line={machine}
          value={
            state.turnLimitMinutes === undefined ? undefined : minutesText(state.turnLimitMinutes)
          }
        />
      </Group>
    ),
    (messages || recent) && (
      <Group key="appearance" title={appearanceTitle}>
        {messages && (
          <LinkRow
            to="messages"
            icon="bubble.right"
            label={MESSAGES}
            value={appearance.bubbles === "accent" ? "Accent" : "Neutral"}
            testID="bubbles-open"
          />
        )}
        {recent && (
          <SwitchRow
            id="recent-on-home"
            label="Recent on Home"
            on={appearance.recent}
            line="Show recent tasks above your bots."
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
        )}
      </Group>
    ),
    push &&
      permission &&
      (device || kinds.length > 0 || showWords || quiet) &&
      (searching && permission === "granted" ? (
        <NotificationSwitches
          key="alerts"
          push={push}
          pushKinds={connection.pushKinds === true}
          pause={pause}
          results={{ device, kinds, showWords, quiet }}
        />
      ) : (
        <NotificationsGroup
          supported={pause.supported}
          key="alerts"
          push={push}
          permission={permission}
        />
      )),
    chats.length > 0 && (
      <Group key="chats" title="Chats">
        {searching ? (
          chats.map((setting) => (
            <DeviceSwitchRow
              key={setting.id}
              setting={setting}
              shown={state[setting.stateKey] === true}
            />
          ))
        ) : (
          <LinkRow to="conversation" label={W.conversation} testID="conversation-open" />
        )}
      </Group>
    ),
    (privacy || licenses) && (
      <Group key="legal">
        {privacy && (
          <ButtonRow
            label={PRIVACY_POLICY.label}
            icon="hand.raised"
            testID="privacy-open"
            onPress={() => void Linking.openURL(PRIVACY_POLICY.url).catch(() => {})}
          />
        )}
        {licenses && (
          <LinkRow to="licenses" icon="doc.text" label={LICENSES_TITLE} testID="licenses-open" />
        )}
      </Group>
    ),
    matches(`About Clawtrate iPhone app version ${APP_VERSION}`) && (
      <Hosted key="about">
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
    ),
  ].filter(Boolean);
  const index = (
    <Form testID="settings" modifiers={[...look, scrollDismissesKeyboard("immediately")]}>
      <Group>
        <HStack spacing={12}>
          <UIImage
            systemName="magnifyingglass"
            size={18}
            color={c["text-muted"]}
            modifiers={[frame({ width: 22 }), accessibilityHidden(true)]}
          />
          <TextField
            testID="settings-search"
            text={search}
            onTextChange={setQuery}
            modifiers={[
              accessibilityLabel("Search settings"),
              accessibilityAddTraits(["isSearchField"]),
              autocorrectionDisabled(),
              textInputAutocapitalization("never"),
              submitLabel("search"),
            ]}
          >
            <TextField.Placeholder>
              <UIText modifiers={[foregroundStyle(c["text-muted"])]}>Search settings</UIText>
            </TextField.Placeholder>
          </TextField>
          {query !== "" && (
            <UIButton
              testID="settings-search-clear"
              systemImage="xmark.circle.fill"
              label="Clear search"
              modifiers={[labelStyle("iconOnly"), buttonStyle("borderless")]}
              onPress={() => {
                search.set("");
                setQuery("");
              }}
            />
          )}
        </HStack>
        {multiple && (
          <Picker
            testID="settings-computer"
            label="Settings for"
            selection={selected.generation}
            modifiers={[pickerStyle("menu")]}
            onSelectionChange={(id) => {
              const next = machines.find((each) => each.generation === id);
              if (next && next !== selected) {
                setUsage(null);
                // A computer's page beside the list would bring the list back to that computer.
                setRoute((held) => held.filter((value) => !value.startsWith("machine-")));
                setChoice(next === home ? null : next);
              }
            }}
          >
            {machines.map((each) => (
              <UIText key={each.generation} modifiers={[tag(each.generation)]}>
                {machineLabel(each)}
              </UIText>
            ))}
          </Picker>
        )}
      </Group>
      {sections.length ? (
        sections
      ) : (
        <Group>
          <Words color="text-muted" testID="settings-empty">
            No matching settings
          </Words>
        </Group>
      )}
    </Form>
  );
  const usageBody = (selection: NonNullable<typeof usage>, botId: string | null) =>
    hosted(
      <Usage
        key={runtime.generation}
        history={history}
        {...(engine &&
          selection.botId &&
          botId === null &&
          selection.overview && { preview: selection.overview })}
        state={state}
        now={now}
        botId={botId}
        botName={selectedBot ? redact(selectedBot.name) : selection.botName}
        period={selection.period}
        onPeriod={(period) => setUsage({ ...selection, period })}
        onBot={(next, botName, overview) => {
          const bot = state.bots.find((each) => each.id === next);
          setUsage({
            ...selection,
            botId: next,
            botName,
            overview,
            botKey: bot && usageBotKey(bot),
          });
        }}
      />,
    );
  const titles = {
    aboutYou: ABOUT_YOU,
    bots: BOT_SETTINGS,
    gateways: M.machines,
    gateway: machine ?? W.gateway,
    messages: MESSAGES,
    notifications: NOTIFICATIONS,
    conversation: engine ? "Conversation" : W.conversation,
    licenses: LICENSES_TITLE,
    providers: PROVIDERS_TITLE,
    usage: usageTitle,
  };
  const pages: Record<string, (value: string) => ReactNode> = {
    aboutYou: () =>
      titled(
        ABOUT_YOU,
        <MemoryList
          key={profileKey}
          held={openedProfile?.editor}
          items={facts?.items ?? null}
          visible={visible && aboutYou}
          current={profileCurrent}
          onChat={({ botId, key, messageId, said }) => {
            const route = {
              ...conversationRoute(runtime.client.store.get(), { botId, key }),
              at: messageId === null ? null : { key, messageId, said },
            };
            close();
            onOpen(runtime, route);
          }}
          canEdit={connection.canManage && connected}
          inRail={vertical}
          state={state}
          runtime={runtime}
          problem={problem}
          retry={connected ? retryProfile : undefined}
          edits={memoryEdits(
            (command) => {
              if (!profileCurrent() || !runtime.client.store.get().connection.canManage)
                throw new Error(CONNECTION_CHANGED);
              return send(command);
            },
            null,
            connection,
          )}
        />,
      ),
    bots: () =>
      titled(
        titles.bots,
        <Form testID="settings-bot-list" modifiers={look}>
          <Group>{bots.map(profile)}</Group>
        </Form>,
      ),
    gateways: () =>
      titled(
        titles.gateways,
        <Form testID="machines" modifiers={look}>
          <Group>
            {multiple ? machines.map(computerRow) : computerRow(home)}
            {onAddMachine && (
              <UIButton
                testID="add-machine"
                label={computersWords.add}
                onPress={() => {
                  close();
                  onAddMachine();
                }}
              />
            )}
          </Group>
        </Form>,
      ),
    gateway: (value) => {
      // A computer's page waits on the stack with its own name, before it is Settings' computer.
      const computer = machines.find((each) => value === `machine-${each.generation}`);
      return (
        (!machinePage || detail) &&
        titled(
          (computer && machineLabel(computer)) ?? titles.gateway,
          <GatewayDetails
            paired={paired}
            key={runtime.generation}
            connection={connection}
            look={look}
            updateRow={updateRow}
          />,
        )
      );
    },
    messages: () =>
      titled(
        titles.messages,
        <Form testID="messages-settings" modifiers={look}>
          <Hosted>
            <View
              style={{ alignItems: "flex-end", padding: S["space-3"] }}
              accessible={false}
              accessibilityElementsHidden
            >
              <View
                style={{
                  backgroundColor: c["bubble-user"],
                  borderRadius: 18,
                  paddingHorizontal: S["space-4"],
                  paddingVertical: S["space-2"],
                }}
              >
                <Txt color="bubble-user-text">Here's how your messages look.</Txt>
              </View>
            </View>
          </Hosted>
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
        titles.notifications,
        <Form testID="notifications-settings" modifiers={look}>
          <NotificationSwitches
            pause={pause}
            push={push}
            pushKinds={connection.pushKinds === true}
          />
        </Form>,
      ),
    conversation: () =>
      titled(
        titles.conversation,
        engine ? (
          hosted(
            <TurnLimit
              key={JSON.stringify([runtime.generation, connection.target, connection.gatewayId])}
              connection={connection}
              minutes={state.turnLimitMinutes}
            />,
          )
        ) : (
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
          </Form>
        ),
      ),
    licenses: () =>
      titled(
        titles.licenses,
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
        titles.providers,
        hosted(
          <Providers
            state={state}
            now={now}
            contentStyle={sheetBody}
            rename={rename}
            onRename={setRename}
            onOpenBot={(botId) => {
              close();
              onOpen(runtime, mainRoute(state, botId));
            }}
          />,
        ),
      ),
    usage: () => titled(titles.usage, usage && usageBody(usage, null)),
    "usage-bot": () => titled(titles.usage, usage && usageBody(usage, usage.botId)),
  };
  // A popped page that PageStack keeps stays on the computer it was drawn for. An empty page stays
  // empty, so the pane beside Settings' list can tell it has nothing to show.
  const draw = (value: string) => {
    const page = pages[value.startsWith("machine-") ? "gateway" : value]!(value);
    return page && <RuntimeContext.Provider value={runtime}>{page}</RuntimeContext.Provider>;
  };
  const pageValues = [
    ...Object.keys(pages),
    ...machines.map((each) => `machine-${each.generation}`),
  ];
  const stack = (
    shown: string[],
    onPathChange: (next: string[]) => void,
    root: ReactNode,
    onRail: boolean,
    values = pageValues,
  ) => (
    <Host style={{ flex: 1 }} colorScheme={scheme}>
      <PageStack
        path={shown}
        pages={values}
        draw={draw}
        onPathChange={onPathChange}
        modifiers={[
          ...stackLook(onRail),
          onAppear(() => setLaidOut((count) => count + 1)),
          onGeometryChange(() => setLaidOut((count) => count + 1)),
        ]}
      >
        {root}
      </PageStack>
    </Host>
  );
  // A page with nothing for the computer chosen since closes its pane: Notifications without
  // notifications draws nothing, and Bot settings without bots only its title.
  const beside = split && (path[0] !== "bots" || bots.length > 0) && draw(path[0]!);
  if (split && !beside) follow([]);
  // VoiceOver stays on the chosen row, so it hears which page opened beside the list.
  const openBeside = (to: string) => {
    follow([to]);
    // A computer found by search opens its own page, under its own name.
    const computer = machines.find((each) => to === `machine-${each.generation}`);
    AccessibilityInfo.announceForAccessibilityWithOptions(
      computer ? machineLabel(computer) : titles[to as keyof typeof titles],
      { queue: true },
    );
  };
  const content = (
    <RuntimeContext.Provider value={runtime}>
      <View
        style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }]}
        accessibilityViewIsModal={inline}
        onAccessibilityEscape={inline ? close : undefined}
      >
        {/* iOS makes the app's first hosted page and first Gauge slowly, over several frames, and a
          plan page pushed meanwhile slides in blank. Once Settings is on screen, so its opening
          doesn't wait for them, it makes both out of sight (#3220). */}
        {laidOut > 0 && (
          <View
            accessibilityElementsHidden
            pointerEvents="none"
            style={{ position: "absolute", width: 1, height: 1, opacity: 0 }}
          >
            <Host style={{ flex: 1 }}>{hosted(<Bar width={0} limit />)}</Host>
          </View>
        )}
        {/* The bar keeps the last items it was given, so Settings fills it whenever it shows, and
          again each time a SwiftUI stack appears or resizes, which clears them. A page's Back is
          its stack's own. */}
        {vertical && (
          <VerticalBar
            key={laidOut}
            actions={[barAction("settings-close", "xmark", W.close, "leading", close)]}
          />
        )}
        <ScreenFrame
          rail={onRail}
          pane={split ? "list" : undefined}
          top={false}
          style={[
            StyleSheet.absoluteFill,
            split && { left: split.list.x, width: split.list.width },
          ]}
        >
          <OpenBeside.Provider
            value={splitLayout ? { shown: split ? path[0]! : null, open: openBeside } : null}
          >
            {/* Beside a pane, the list's rows open their pages in it, so its own stack holds none. */}
            {stack(
              splitLayout ? [] : path,
              follow,
              titled(W.title, index, true, !split),
              vertical || splitLayout,
              splitLayout ? [] : pageValues,
            )}
          </OpenBeside.Provider>
        </ScreenFrame>
        {visible && split && (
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
            {stack(path.slice(1), (next) => follow([path[0]!, ...next]), beside, true)}
          </ScreenFrame>
        )}
        {updateFor === runtime && updateWords && update && (
          <EngineUpdateSheet
            view={updateWords}
            update={update}
            computer={machine!}
            version={connection.serverVersion}
            onPress={pressUpdate}
            onClose={() => {
              seen();
              setUpdateFor(null);
            }}
          />
        )}
        {updatingForAlerts && (
          <EngineUpdate runtime={updatingForAlerts} onClose={() => setUpdatingForAlerts(null)} />
        )}
      </View>
    </RuntimeContext.Provider>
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

// Settings, a sheet over the shell, with the desktop's Gateway pane in its words
// (`presentation/gateway-state.ts`): the address, the state and its dot, this
// device, the scopes the connection can use, the gateway's version, the error when
// there is one, and while the connection only reads, its request for access (`Access`);
// Disconnect, which keeps the pairing, Reconnect, and Use another gateway, which
// forgets this one. Appearance, Conversation and Advanced hold device settings.

import { barAction, barBack } from "../presentation/vertical-bar.ts";
import { useVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import type { ClawtrateState, UsagePeriod } from "@clawtrate/core";
import { isCleartext, scopeWords } from "../presentation/connect-words.ts";
import {
  addressWords,
  DEVICE_SWITCHES,
  GATEWAY_APPEARANCE,
  gatewayActions,
  gatewayProblem,
  gatewayState,
  grantedWords,
  pairingNote,
  serverWords,
  SETTINGS_WORDS as W,
  type DeviceSwitch,
} from "../presentation/gateway-state.ts";
import { DetailContext, type Detail } from "../conversation-details.ts";
import { useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Switch, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { T3CodeConnect } from "../components/T3CodeConnect.tsx";
import { Access } from "../components/Access.tsx";
import { BackIcon, ChevronIcon, CloseIcon } from "../components/icons.tsx";
import { FONT_LICENSES } from "../font-licenses.ts";
import { GatewaysPage } from "./Gateways.tsx";
import { Cleartext, UseAnotherGateway } from "./Connect.tsx";
import { Button, Choice, Dot, RoundButton, Txt } from "../components/ui.tsx";
import { DEVICE_NAME } from "../host/index.ts";
import { useRuntime } from "../runtime.ts";
import { Usage, USAGE_TITLE, type UsageSnapshot } from "./Usage.tsx";
import type { Panes } from "../presentation/panes.ts";
import { BackLayer, SwipeBack, type BackReveal } from "../components/SwipeBack.tsx";
import { useReduceMotion } from "../components/motion.ts";
import { FONTS, S, TOUCH, type BubblePreference, useTheme } from "../theme/index.ts";

/** Where the embedded fonts' licenses are read. */
const LICENSES_TITLE = "Font licenses";

function Fact({
  label,
  children,
  testID,
}: {
  label: string;
  children: ReactNode;
  testID?: string;
}) {
  const { c } = useTheme();
  return (
    <View
      style={{
        minHeight: 42,
        paddingVertical: 10,
        paddingHorizontal: S["space-4"],
        borderBottomWidth: 1,
        borderBottomColor: c.border,
        gap: 2,
      }}
    >
      <Txt size={S["text-sm"]} color="text-faint">
        {label}
      </Txt>
      <View
        testID={testID}
        style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}
      >
        {children}
      </View>
    </View>
  );
}

function DetailSwitch({ detail, label, hint }: { detail: Detail; label: string; hint: string }) {
  const details = useContext(DetailContext);
  const [failed, setFailed] = useState(false);
  return (
    <View style={{ gap: S["space-2"] }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: TOUCH.taskRow,
          paddingHorizontal: S["space-4"],
        }}
      >
        <Txt style={{ flex: 1 }} accessibilityElementsHidden>
          {label}
        </Txt>
        <Switch
          testID={`show-${detail}`}
          accessibilityLabel={label}
          accessibilityHint={hint}
          value={details[detail]}
          onValueChange={(on) => {
            try {
              details.choose(detail, on);
              setFailed(false);
            } catch {
              setFailed(true);
            }
          }}
        />
      </View>
      <Txt size={S["text-sm"]} color="text-faint">
        {hint}
      </Txt>
      {failed && (
        <Txt accessibilityRole="alert" color="danger">
          This iPhone couldn't save the setting.
        </Txt>
      )}
    </View>
  );
}

function DeviceSwitchRow({ setting, shown }: { setting: DeviceSwitch; shown: boolean }) {
  const { saves } = useRuntime();
  const { c } = useTheme();
  // The system's switch flips as it is tapped: it keeps the choice asked for until core
  // reports it, and goes back when the choice could not be kept. The save is the app's, so a
  // row opened again while it is on its way, or after it failed, shows it (`switch-saves.ts`).
  const { asked, saving, error } = useSyncExternalStore(saves.subscribe, () =>
    saves.get(setting.id),
  );
  // Not while a save is on its way: `shown` may still be from before a tap inside core's batch.
  useEffect(() => {
    if (!saving) saves.settle(setting.id, shown);
  }, [saves, setting.id, shown, asked, saving]);
  const value = asked ?? shown;
  const toggle = (on: boolean) => saves.toggle(setting, on);
  return (
    <>
      <Txt
        testID={setting.headingId}
        size={S["text-sm"]}
        color="text-faint"
        accessibilityRole="header"
      >
        {setting.heading}
      </Txt>
      <Pressable
        accessible={false}
        disabled={saving}
        onPress={() => toggle(!value)}
        style={{
          minHeight: TOUCH.taskRow,
          flexDirection: "row",
          alignItems: "center",
          gap: S["space-3"],
          paddingVertical: 10,
          paddingHorizontal: S["space-4"],
          backgroundColor: c["bg-bubble"],
          borderRadius: S["radius-lg"],
        }}
      >
        {/* The whole row is tappable. VoiceOver uses the native switch. */}
        <Txt
          style={{ flex: 1 }}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {setting.label}
        </Txt>
        <Switch
          testID={setting.id}
          accessibilityLabel={setting.label}
          accessibilityHint={
            typeof setting.note === "string" ? setting.note : setting.note.join("")
          }
          value={value}
          disabled={saving}
          onValueChange={toggle}
          trackColor={{ false: c["border-strong"], true: c["bg-inverse"] }}
          ios_backgroundColor={c["border-strong"]}
          thumbColor={value ? c["text-inverse"] : undefined}
        />
      </Pressable>
      <Txt testID={`${setting.id}-note`} size={S["text-sm"]} color="text-faint">
        {typeof setting.note === "string" ? (
          setting.note
        ) : (
          <>
            {setting.note[0]}
            <Txt size={S["text-sm"]} color="text-faint" style={{ fontFamily: FONTS.mono }}>
              {setting.note[1]}
            </Txt>
            {setting.note[2]}
          </>
        )}
      </Txt>
      {error && (
        <View
          testID={`${setting.id}-error`}
          accessibilityRole="alert"
          style={{
            backgroundColor: c["danger-soft"],
            borderRadius: S["radius-md"],
            padding: S["space-4"],
          }}
        >
          <Txt size={S["text-md"]}>{error}</Txt>
        </View>
      )}
    </>
  );
}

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
  state: Pick<
    ClawtrateState,
    "connection" | "discovery" | "bots" | "t3Code" | DeviceSwitch["stateKey"]
  >;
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
  const { send, redact } = useRuntime();
  const { c } = useTheme();
  const [showGateways, setShowGateways] = useState(false);
  const [bubbleSaveFailed, setBubbleSaveFailed] = useState(false);
  const [licenses, setLicenses] = useState(false);
  const [usage, setUsage] = useState<{
    botId: string | null;
    botName?: string;
    period: UsagePeriod;
    overview?: UsageSnapshot;
  } | null>(null);
  const [settingsReveal, setSettingsReveal] = useState<BackReveal | null>(null);
  const reduceMotion = useReduceMotion(true);
  const vertical = useVerticalBar();
  if (!visible && (usage || licenses || showGateways)) {
    setShowGateways(false);
    setUsage(null);
    setLicenses(false);
  }
  const split = layout?.kind === "split" && usage !== null ? layout : null;
  const close = () => {
    setShowGateways(false);
    setUsage(null);
    setLicenses(false);
    onClose();
  };
  const backFromGateways = () => setShowGateways(false);
  const backFromLicenses = () => setLicenses(false);
  const backFromUsage = () => {
    if (usage?.botId) setUsage({ ...usage, botId: null });
    else setUsage(null);
  };
  const leftPageUsesBar = vertical && !split;
  const { label: status, dot } = GATEWAY_APPEARANCE[gatewayState(connection)];
  const problem = gatewayProblem(connection);
  const actions = gatewayActions(connection);
  const server = serverWords(connection);
  const pairing = pairingNote(connection);
  const header = (
    title: string,
    usesBar: boolean,
    back?: { label: string; id: string; press: () => void },
    canClose = true,
  ) => (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        padding: S["space-4"],
        gap: S["space-3"],
      }}
    >
      {!usesBar && back && (
        <RoundButton label={back.label} onPress={back.press} testID={back.id}>
          <BackIcon color={c.text} />
        </RoundButton>
      )}
      <Txt
        size={22}
        weight="strong"
        accessibilityRole="header"
        maxFontSizeMultiplier={3}
        style={{ flex: 1 }}
      >
        {title}
      </Txt>
      {!usesBar && canClose && (
        <RoundButton label={W.close} onPress={close} testID="settings-close">
          <CloseIcon color={c.text} />
        </RoundButton>
      )}
    </View>
  );
  const settingsShown = !licenses && !showGateways && (!usage || split !== null);
  const leftPane = split
    ? { ...StyleSheet.absoluteFill, left: split.list.x, width: split.list.width }
    : undefined;
  const outerEdges = fullScreen
    ? (["top", "bottom", "left", "right"] as const)
    : (["bottom", "left", "right"] as const);
  const settingsPage = (
    <SafeAreaView edges={split ? ["top", "bottom", "left"] : outerEdges} style={{ flex: 1 }}>
      {header(W.title, vertical, undefined, !split)}
      <ScrollView
        key="settings"
        testID="settings"
        keyboardShouldPersistTaps="handled"
        automaticallyAdjustKeyboardInsets
        contentContainerStyle={{ padding: S["space-4"], gap: S["space-4"] }}
      >
        <Pressable
          testID="usage-open"
          accessibilityRole="button"
          accessibilityLabel={USAGE_TITLE}
          onPress={() => setUsage({ botId: null, period: "week" })}
          style={({ pressed }) => ({
            minHeight: TOUCH.taskRow,
            flexDirection: "row",
            alignItems: "center",
            paddingVertical: S["space-2"],
            paddingHorizontal: S["space-4"],
            gap: S["space-2"],
            borderRadius: S["radius-lg"],
            backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
          })}
        >
          <Txt weight="medium" style={{ flex: 1 }}>
            {USAGE_TITLE}
          </Txt>
          <ChevronIcon color={c["text-faint"]} />
        </Pressable>
        <Txt size={S["text-sm"]} color="text-faint">
          {connection.gatewayName ? redact(connection.gatewayName) : W.gateway}
        </Txt>
        <View
          style={{
            backgroundColor: c["bg-bubble"],
            borderRadius: S["radius-lg"],
            overflow: "hidden",
          }}
        >
          <Fact label={W.address}>
            <Txt testID="gateway-address" selectable style={{ flexShrink: 1 }}>
              {redact(addressWords(connection.gatewayUrl))}
            </Txt>
          </Fact>
          {isCleartext(connection.gatewayUrl) && (
            <View style={{ padding: S["space-3"] }}>
              <Cleartext />
            </View>
          )}
          <Fact label={W.state} testID="gateway-state">
            <Dot tone={dot === "disconnected" ? "off" : dot} />
            <Txt testID="gateway-state-text">{status}</Txt>
          </Fact>
          <Fact label={W.device}>
            <Txt testID="gateway-device">
              {DEVICE_NAME}
              {connection.deviceId ? ` · ${connection.deviceId.slice(0, 8)}` : ""}
            </Txt>
          </Fact>
          <Fact label={W.scopes}>
            <Txt testID="granted-scopes">{redact(grantedWords(connection))}</Txt>
          </Fact>
          {connection.status === "connected" &&
            connection.scopes.map((scope) => (
              <Txt
                key={scope}
                size={S["text-sm"]}
                color="text-muted"
                style={{ paddingHorizontal: S["space-4"], paddingTop: 6 }}
              >
                {redact(scopeWords(scope))}
              </Txt>
            ))}
          {server && (
            <Fact label={W.server}>
              <Txt testID="gateway-version">{redact(server)}</Txt>
            </Fact>
          )}
        </View>
        <Button
          label="Gateways"
          large
          onPress={() => setShowGateways(true)}
          testID="gateways-open"
        />
        <Access connection={connection} testID="settings-access" cleartextShown />
        {visible && connection.status === "connected" && (
          <T3CodeConnect connection={connection} state={state.t3Code} now={now} />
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
        <View style={{ gap: S["space-2"] }}>
          {actions.reconnect && (
            <Button
              label={
                connection.gatewayName
                  ? `Reconnect to ${redact(connection.gatewayName)}`
                  : W.reconnect
              }
              variant="primary"
              large
              onPress={() => void send({ type: "retry" })}
              testID="reconnect"
            />
          )}
          {actions.disconnect && (
            <Button
              label={W.disconnect}
              large
              onPress={() => void send({ type: "suspend" })}
              testID="disconnect"
            />
          )}
          {actions.forget && connection.gatewayUrl !== null && (
            <UseAnotherGateway
              gatewayUrl={connection.gatewayUrl}
              label={W.useAnother}
              testID="forget"
              onForgotten={onForget}
            />
          )}
          {actions.forget && (
            <Txt testID="forget-keeps" size={S["text-sm"]} color="text-faint">
              {
                "This device keeps its identity and any saved device token. Pairings are managed on the gateway."
              }
            </Txt>
          )}
        </View>
        {pairing && (
          <Txt size={S["text-sm"]} color="text-faint">
            {redact(pairing)}
          </Txt>
        )}
        <Txt size={S["text-sm"]} color="text-faint" accessibilityRole="header">
          Appearance
        </Txt>
        <View style={{ gap: S["space-2"] }}>
          <Txt weight="medium">Your messages</Txt>
          <View
            accessibilityRole="radiogroup"
            accessibilityLabel="Your messages"
            style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}
          >
            {(["accent", "neutral"] as const).map((choice) => (
              <Choice
                key={choice}
                label={choice === "accent" ? "Accent" : "Neutral"}
                selected={choice === appearance.bubbles}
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
          {bubbleSaveFailed && (
            <Txt accessibilityRole="alert" color="danger">
              This iPhone couldn't save the message color.
            </Txt>
          )}
        </View>
        {DEVICE_SWITCHES.map((setting) => (
          <DeviceSwitchRow
            key={setting.id}
            setting={setting}
            shown={state[setting.stateKey] === true}
          />
        ))}
        <DetailSwitch
          detail="thinking"
          label="Show thinking"
          hint="Show folded Thought lines when the gateway shares reasoning for a reply."
        />
        <DetailSwitch
          detail="commands"
          label="Show commands"
          hint="Offer Raw in an opened Thought line so you can read what the gateway sent."
        />
        <Button
          label={LICENSES_TITLE}
          variant="quiet"
          onPress={() => {
            setUsage(null);
            setLicenses(true);
          }}
          testID="licenses-open"
        />
      </ScrollView>
    </SafeAreaView>
  );
  const usagePage = (selection: NonNullable<typeof usage>, preview?: UsageSnapshot) => (
    <SafeAreaView edges={split ? ["top", "bottom", "right"] : outerEdges} style={{ flex: 1 }}>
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
    </SafeAreaView>
  );
  const gatewaysUseBar = showGateways && leftPageUsesBar;
  const backAction = usage
    ? barBack(usage.botId === null ? W.title : USAGE_TITLE, backFromUsage, "usage-back")
    : gatewaysUseBar
      ? barBack("Back to Settings", backFromGateways, "gateways-back")
      : licenses
        ? barBack(W.title, backFromLicenses, "licenses-back")
        : null;
  const content = (
    <View
      style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }]}
      accessibilityViewIsModal={vertical}
      onAccessibilityEscape={vertical ? close : undefined}
    >
      {vertical && (
        <VerticalBar
          actions={[
            ...(backAction ? [backAction] : []),
            ...(!gatewaysUseBar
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

      {(!licenses || settingsReveal) && (
        <BackLayer style={leftPane} shown={settingsShown} reveal={settingsReveal}>
          {settingsPage}
        </BackLayer>
      )}
      {showGateways && (
        <View style={leftPane ?? { flex: 1 }}>
          <SwipeBack
            page="gateways"
            left={split?.list.x ?? 0}
            onBack={backFromGateways}
            onPreview={setSettingsReveal}
          >
            <GatewaysPage
              connection={connection}
              inSettings
              fullScreen={fullScreen}
              vertical={leftPageUsesBar}
              onBack={backFromGateways}
              onSwitch={close}
              onAdd={onAddGateway}
            />
          </SwipeBack>
        </View>
      )}
      {licenses && (
        <View style={leftPane ?? { flex: 1 }}>
          <SwipeBack
            page="licenses"
            left={split?.list.x ?? 0}
            onBack={backFromLicenses}
            onPreview={setSettingsReveal}
          >
            <SafeAreaView edges={outerEdges} style={{ flex: 1 }}>
              {header(
                LICENSES_TITLE,
                leftPageUsesBar,
                {
                  label: W.title,
                  id: "licenses-back",
                  press: backFromLicenses,
                },
                !split,
              )}
              <ScrollView
                key="licenses"
                testID="licenses"
                contentContainerStyle={{ padding: S["space-4"], gap: S["space-4"] }}
              >
                {FONT_LICENSES.map((license) => (
                  <View key={license.name} style={{ gap: S["space-2"] }}>
                    <Txt weight="medium" accessibilityRole="header">
                      {license.name}
                    </Txt>
                    <Txt size={S["text-sm"]} selectable style={{ fontFamily: FONTS.mono }}>
                      {license.text}
                    </Txt>
                  </View>
                ))}
              </ScrollView>
            </SafeAreaView>
          </SwipeBack>
        </View>
      )}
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
  if (vertical) return visible ? content : null;
  return (
    <Modal
      visible={visible}
      animationType={reduceMotion ? "none" : "slide"}
      presentationStyle={fullScreen ? "fullScreen" : "pageSheet"}
      allowSwipeDismissal={!fullScreen}
      onRequestClose={close}
    >
      {content}
    </Modal>
  );
}

import { gatewayAddress, GATEWAY_SWITCH_WAITING, type ConnectionState } from "@clawtrate/core";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AccessibilityInfo,
  ActivityIndicator,
  Alert,
  Pressable,
  ScrollView,
  View,
} from "react-native";
import { ScreenFrame, ScreenScrollHeader } from "../components/ScreenFrame.tsx";
import { SettingsHeader, settingsColumn } from "../components/SettingsRows.tsx";
import { NameValueRow } from "../components/NameValueRow.tsx";
import { GatewayNameDialog } from "../components/GatewayNameDialog.tsx";
import { BackIcon, MoreIcon } from "../components/icons.tsx";
import { SwipeRow } from "../components/SwipeRow.tsx";
import { HOLD_MS } from "../components/TaskActions.tsx";
import { Button, PageTitle, RoundButton, Txt } from "../components/ui.tsx";
import { useFoldedVerticalBar, VerticalBar } from "../components/VerticalBar.tsx";
import { GATEWAY_LIMIT, MAX_GATEWAYS } from "../host/gateways.ts";
import { addressWords, GATEWAY_APPEARANCE, gatewayState } from "../presentation/gateway-state.ts";
import { barBack } from "../presentation/vertical-bar.ts";
import { useRuntime } from "../runtime.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";

export function useGatewayStatus() {
  const { gateways } = useRuntime();
  return useSyncExternalStore(gateways.subscribe, gateways.status);
}

const PROBLEMS = {
  load: "Couldn't load the saved gateways.",
  save: "Couldn't save this gateway.",
  switch: "Couldn't switch gateways.",
  waiting: GATEWAY_SWITCH_WAITING,
  remove: "Couldn't remove the gateway from this iPhone.",
};

export function GatewayFeedback({ removal = false }: { removal?: boolean }) {
  const { gateways } = useRuntime();
  const { problem, busy, removed } = useGatewayStatus();
  if (problem)
    return (
      <View style={{ gap: S["space-2"] }}>
        <Txt accessibilityRole="alert" color="danger">
          {PROBLEMS[problem]}
        </Txt>
        <Button label="Try again" large disabled={busy} onPress={() => void gateways.retry()} />
      </View>
    );
  if (removal && removed)
    return <Txt accessibilityRole="alert">Gateway removed from this iPhone.</Txt>;
  return null;
}

export function GatewaysPage({
  connection,
  onBack,
  onSwitch,
  onAdd,
  inSettings,
  fullScreen,
  vertical = false,
  settingsBackLabel = "Back to Settings",
}: {
  connection: ConnectionState;
  onBack: () => void;
  onSwitch: () => void;
  onAdd: () => void;
  inSettings?: boolean;
  fullScreen?: boolean;
  vertical?: boolean;
  settingsBackLabel?: string;
}) {
  const ownRail = useFoldedVerticalBar(!inSettings);
  const usesBar = vertical || ownRail;
  const backLabel = inSettings ? settingsBackLabel : "Back";
  const { gateways, client, send, redact } = useRuntime();
  const { c, scheme } = useTheme();
  const entries = useSyncExternalStore(gateways.store.subscribe, gateways.store.entries);
  const { busy, problem } = useGatewayStatus();
  const [swiped, setSwiped] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const [editor, setEditor] = useState<{
    url: string;
    target: number;
    address: string;
    name: string;
  } | null>(null);
  const sheet = useRef({});
  const selectedNow = (url: string, target: number) =>
    !gateways.status().busy &&
    client.state.connection.target === target &&
    client.state.connection.gatewayUrl === url &&
    gateways.store.entries().some((entry) => entry.url === url);
  if (editor && !selectedNow(editor.url, editor.target)) setEditor(null);
  useEffect(() => {
    const owner = sheet.current;
    return () => dismissSheet(owner);
  }, [connection.target, busy]);
  const remove = (url: string, name: string) => {
    if (busy) return;
    showSheet(
      sheet.current,
      {
        title: name,
        message: "Remove this gateway, its pairing and its saved data from this iPhone?",
        options: ["Remove", "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
        userInterfaceStyle: scheme,
      },
      (index) => {
        if (index !== 0) return;
        setSwiped(null);
        setRemoving(true);
        void gateways.remove(url).then((removed) => {
          if (removed && connection.gatewayUrl === url)
            Alert.alert("Gateway removed from this iPhone");
          else if (removed)
            AccessibilityInfo.announceForAccessibility("Gateway removed from this iPhone.");
          setRemoving(false);
        });
      },
    );
  };
  return (
    <ScreenFrame
      rail={usesBar}
      top={!inSettings || fullScreen}
      style={{ flex: 1, backgroundColor: c.bg }}
      onAccessibilityEscape={onBack}
    >
      {ownRail && <VerticalBar actions={[barBack(backLabel, onBack, "gateways-back")]} />}
      <ScreenScrollHeader bodyID="gateways">
        <SettingsHeader>
          {!usesBar && (
            <RoundButton label={backLabel} onPress={onBack} testID="gateways-back">
              <BackIcon color={c.text} />
            </RoundButton>
          )}
          <PageTitle testID="gateways-title" style={{ flex: 1 }}>
            Gateways
          </PageTitle>
        </SettingsHeader>
      </ScreenScrollHeader>
      <ScrollView
        testID="gateways"
        contentContainerStyle={{
          ...settingsColumn,
          gap: S["space-3"],
          paddingBottom: S["space-4"],
        }}
        onScrollBeginDrag={() => dismissSheet(sheet.current)}
      >
        <GatewayFeedback removal />
        {busy && (
          <ActivityIndicator
            accessibilityLabel={removing ? "Removing gateway" : "Opening gateway"}
            color={c.text}
          />
        )}
        {entries.map(({ url, name }, index) => {
          const address = redact(addressWords(url));
          const selected = connection.gatewayUrl === url;
          const localName = selected ? connection.gatewayName : name;
          const title = localName ? redact(localName) : address;
          const state = selected ? GATEWAY_APPEARANCE[gatewayState(connection)] : null;
          const subtitle =
            localName && (!state || state === GATEWAY_APPEARANCE.connected) ? address : undefined;
          const nameAddress = selected ? gatewayAddress(url) : null;
          const edit = () => {
            if (nameAddress && selectedNow(url, connection.target))
              setEditor({
                url,
                target: connection.target,
                address: redact(nameAddress),
                name: redact(localName ?? ""),
              });
          };
          const menu = () => {
            if (!nameAddress) return remove(url, title);
            showSheet(
              sheet.current,
              {
                title,
                message: address === title ? state?.label : address,
                options: ["Rename gateway…", "Remove…", "Cancel"],
                destructiveButtonIndex: 1,
                cancelButtonIndex: 2,
                userInterfaceStyle: scheme,
              },
              (index) => {
                if (!selectedNow(url, connection.target)) return;
                if (index === 0) edit();
                if (index === 1) remove(url, title);
              },
            );
          };
          const row = (
            <SwipeRow
              key={url}
              open={!busy && swiped === url}
              onOpenChange={(open) => setSwiped(open ? url : null)}
              actions={[
                {
                  testID: `remove-gateway-${index}`,
                  label: "Remove",
                  tone: "neutral",
                  onPress: () => remove(url, title),
                },
              ]}
            >
              <Pressable
                testID={`saved-gateway-${index}`}
                accessibilityRole="button"
                accessibilityLabel={[
                  title,
                  subtitle,
                  state?.label,
                  selected && "Open gateway options",
                ]
                  .filter(Boolean)
                  .join(". ")}
                accessibilityState={{ selected, disabled: busy }}
                accessibilityActions={[
                  ...(nameAddress ? [{ name: "rename", label: "Rename gateway" }] : []),
                  { name: "remove", label: "Remove gateway" },
                ]}
                onAccessibilityAction={({ nativeEvent }) => {
                  if (nativeEvent.actionName === "rename") edit();
                  if (nativeEvent.actionName === "remove") remove(url, title);
                }}
                disabled={busy}
                delayLongPress={HOLD_MS}
                onLongPress={() => menu()}
                onPress={() => {
                  if (swiped) return setSwiped(null);
                  if (selected) return menu();
                  void gateways.choose(url).then((changed) => {
                    if (changed) onSwitch();
                  });
                }}
                style={({ pressed }) => ({
                  minHeight: TOUCH.taskRow,
                  backgroundColor: pressed ? c["bg-hover"] : c["bg-bubble"],
                  padding: S["space-3"],
                  flexDirection: "row",
                  alignItems: "center",
                  gap: S["space-3"],
                })}
              >
                <View style={{ flex: 1 }}>
                  <NameValueRow
                    label={title}
                    labelProps={{ weight: "medium" }}
                    state={
                      state
                        ? {
                            label: state.label,
                            tone: state.dot === "disconnected" ? "off" : state.dot,
                          }
                        : undefined
                    }
                  />
                  {subtitle && <Txt color="text-muted">{subtitle}</Txt>}
                </View>
                {selected && <MoreIcon color={c["text-muted"]} />}
              </Pressable>
            </SwipeRow>
          );
          return row;
        })}
        {entries.length >= MAX_GATEWAYS ? (
          <Txt color="text-muted">{GATEWAY_LIMIT}</Txt>
        ) : (
          <Button
            label="Add gateway"
            variant="primary"
            large
            disabled={busy || problem === "load"}
            onPress={onAdd}
            testID="add-gateway"
          />
        )}
      </ScrollView>
      {editor && (
        <GatewayNameDialog
          address={editor.address}
          name={editor.name}
          close={() => setEditor(null)}
          save={async (name) => {
            if (selectedNow(editor.url, editor.target))
              await send({ type: "nameGateway", gatewayUrl: editor.url, name });
          }}
        />
      )}
    </ScreenFrame>
  );
}

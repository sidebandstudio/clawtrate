import {
  CONNECTION_CHANGED,
  gatewayStamp,
  initialT3Code,
  t3Address,
  t3AddressAway,
  type ConnectionState,
  type GatewayStamp,
  type T3CodeState,
  type T3Outcome,
} from "@clawtrate/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  AppState,
  Keyboard,
  Modal,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { ClockRow, ScreenFrame } from "./ScreenFrame.tsx";
import {
  T3_ADDRESS_WORDS,
  T3_STATE_WORDS,
  t3Refusal,
  t3Shown,
} from "../../../../packages/ui/src/bots/t3-code-words.ts";
import { sameShown, shownStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { t3ApprovalOrigin, t3ApprovalOrigins } from "../host/t3-approval.ts";
import type { T3ReturnNavigation } from "../host/t3-return.ts";
import { T3ApprovalBrowser } from "../host/index.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import { sheetAnimation, useReduceMotion } from "./motion.ts";
import { CloseIcon } from "./icons.tsx";
import { SettingsRow } from "./SettingsRows.tsx";
import { Button, RoundButton, Txt } from "./ui.tsx";

const TITLE = "T3 Code";
const ADDRESS = "T3 Code's HTTPS address";
const HTTPS_ADDRESS = "Enter a reachable HTTPS address.";
const NOT_FOUND = "Couldn't find T3 Code";
const ADDRESS_HINT = "Enter the address of T3 Code on the gateway's computer.";

function offeredAddress(gatewayUrl: string | null, saved: string | null): string | null {
  let host = "";
  try {
    if (gatewayUrl) host = new URL(gatewayUrl).hostname;
  } catch {
    // An address that can't be read supplies no host.
  }
  return t3AddressAway(null, saved, host)?.url ?? null;
}

type Sheet = {
  link: string;
  origins: readonly string[];
  navigation: T3ReturnNavigation | null;
  stamp: ShownStamp;
};

export function T3CodeConnect({
  connection,
  state = initialT3Code,
  now,
  disabled = false,
}: {
  connection: ConnectionState;
  state: T3CodeState | undefined;
  now: number;
  disabled?: boolean;
}) {
  const { client, send, t3Return } = useRuntime();
  const { fontScale } = useWindowDimensions();
  const { c, scheme } = useTheme();
  const reduceMotion = useReduceMotion(true);
  const { gatewayId, target, connectedAt, canAdmin } = connection;
  const { view, waiting, ended, tried, away, readFailed } = state;
  const [readOn, setReadOn] = useState<ShownStamp | null>(null);
  const [editAddress, setEditAddress] = useState(false);
  const [typed, setTyped] = useState<string | null>(null);
  const retry = ended === "unreachable" || away ? tried : null;
  const address = typed ?? retry;
  const [problem, setProblem] = useState<string | null>(null);
  const [adminFor, setAdminFor] = useState<string | null>(null);
  const [busy, setBusy] = useState<"connect" | "change" | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [browserFailed, setBrowserFailed] = useState(false);
  const inFlight = useRef(false);
  const mounted = useRef(false);
  const connecting = useRef(false);
  const [showStatus, setShowStatus] = useState(false);
  const current = useCallback(
    (stamp: ShownStamp) => {
      const live = client.store.get().connection;
      return live.status === "connected" && sameShown(stamp, shownStamp(live));
    },
    [client],
  );
  const read = useCallback(async () => {
    const stamp = { gatewayId, target, connectedAt };
    await send({ type: "readT3Code" }).catch(() => {});
    if (mounted.current && current(stamp)) setReadOn(stamp);
  }, [connectedAt, current, gatewayId, send, target]);

  useEffect(() => {
    mounted.current = true;
    void read();
    return () => {
      mounted.current = false;
    };
  }, [read]);

  const onThisConnection = readOn !== null && sameShown(readOn, shownStamp(connection));
  const shown = onThisConnection && view ? t3Shown(view, now, waiting, ended) : null;
  const isConnecting = busy === "connect" || shown === "approving";
  useEffect(() => {
    if (isConnecting) connecting.current = true;
    if (!connecting.current || shown !== "connected") return;
    connecting.current = false;
    AccessibilityInfo.announceForAccessibility("T3 Code is connected.");
  }, [isConnecting, shown]);

  const openSheet =
    sheet && client.store.get().t3Code?.waiting && sameShown(sheet.stamp, shownStamp(connection))
      ? sheet
      : null;
  if (sheet && !openSheet) setSheet(null);
  useEffect(() => {
    // A gateway with a public callback can finish on its own while the app is in the background.
    if (!openSheet || openSheet.navigation) return;
    const listener = AppState.addEventListener("change", (value) => {
      if (value === "active" && current(openSheet.stamp))
        void send({ type: "checkT3SignIn", stamp: openSheet.stamp }).catch(() => {});
    });
    return () => listener.remove();
  }, [current, openSheet, send]);

  async function press(
    action: NonNullable<typeof busy>,
    run: (stamp: ShownStamp) => Promise<T3Outcome | null>,
    stamp = readOn,
  ) {
    if (disabled || inFlight.current) return;
    if (!stamp || !current(stamp)) {
      setProblem(CONNECTION_CHANGED);
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setBusy(action);
    try {
      const outcome = await run(stamp);
      if (!mounted.current || !current(stamp)) return;
      if (outcome?.status === "refused")
        setProblem(
          outcome.reason === "gateway" ? "The gateway refused the change." : t3Refusal(outcome),
        );
      if (outcome?.status === "changed") setProblem("The gateway settings changed. Try again.");
      if (outcome?.status === "unsure") setProblem("Couldn't confirm the change. Try again.");
    } catch {
      if (mounted.current && current(stamp)) setProblem("Couldn't change T3 Code. Try again.");
      if (mounted.current) void read();
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  function connect() {
    if (disabled || inFlight.current) return;
    if (!canAdmin) {
      setAdminFor("Connecting T3 Code");
      return;
    }
    const given = editAddress ? address : null;
    const chosen =
      given ?? offeredAddress(connection.gatewayUrl, view?.entry === "ours" ? view.url : null);
    if (chosen === null) {
      setTyped("");
      setEditAddress(true);
      return;
    }
    const checked = t3Address(chosen);
    if ("problem" in checked) {
      setProblem(
        checked.problem === "not-secure" ? HTTPS_ADDRESS : T3_ADDRESS_WORDS[checked.problem],
      );
      return;
    }
    if (!t3ApprovalOrigin(checked.url)) {
      setTyped("");
      setEditAddress(true);
      setProblem(HTTPS_ADDRESS);
      return;
    }
    Keyboard.dismiss();
    void press("connect", async (stamp) => {
      if (given !== null) setTyped(given);
      const out = await send({
        type: "connectT3Code",
        address: checked.url,
        stamp,
        ...(given === null ? { remembered: true as const } : {}),
      });
      if (out.status !== "link") {
        if (mounted.current && current(stamp)) {
          setTyped(null);
          setEditAddress(true);
        }
        return out.status === "stopped" ? out.outcome : null;
      }
      if (current(stamp)) {
        if (!mounted.current) return send({ type: "endT3SignIn", stamp });
        if (!client.store.get().t3Code?.waiting) return null;
        setTyped(null);
        setEditAddress(false);
        const origins = t3ApprovalOrigins(out.link, out.url);
        if (!origins) {
          setProblem("Couldn't open the approval page.");
          return send({ type: "endT3SignIn", stamp });
        }
        setBrowserFailed(false);
        setSheet({ link: out.link, origins, navigation: t3Return(), stamp });
      }
      return null;
    });
  }

  function change(label: string, type: "endT3SignIn" | "disconnectT3Code") {
    if (!canAdmin) {
      setAdminFor(label);
      return;
    }
    void press("change", (stamp: GatewayStamp) => send({ type, stamp }));
  }

  function cancel() {
    if (openSheet)
      void press("change", (stamp) => send({ type: "endT3SignIn", stamp }), openSheet.stamp);
  }

  const failed = onThisConnection && readFailed !== null;
  const canConnect =
    view !== null &&
    (view.entry === "ours" || view.receipts) &&
    (shown === "not-connected" ||
      shown === "expired" ||
      shown === "not-completed" ||
      shown === "unreachable");
  const asking = !canAdmin && adminFor !== null;
  const action = failed
    ? "read"
    : isConnecting || asking
      ? null
      : canConnect
        ? "connect"
        : shown === "connected"
          ? "disconnect"
          : shown === "on" && view?.entry === "ours"
            ? "off"
            : shown === "unapplied"
              ? "read"
              : null;
  const labels = {
    read: failed ? "Try again" : "Read again",
    connect: "Connect",
    disconnect: "Disconnect",
    off: "Turn off",
  };

  function act() {
    switch (action) {
      case "read":
        void read();
        break;
      case "connect":
        if (canAdmin && retry !== null) setEditAddress(true);
        else connect();
        break;
      case "disconnect":
        change("Disconnecting T3 Code", "disconnectT3Code");
        break;
      case "off":
        change("Switching T3 Code off", "endT3SignIn");
        break;
    }
  }

  const status =
    shown === "approving"
      ? T3_STATE_WORDS.approving
      : isConnecting
        ? "Connecting…"
        : failed
          ? "Couldn't read"
          : shown
            ? T3_STATE_WORDS[shown]
            : "Reading…";
  const shortStatus = failed
    ? status
    : shown === "needs-update"
      ? "Update needed"
      : shown === "unreachable"
        ? "Didn't start"
        : shown === "not-completed"
          ? "Sign-in incomplete"
          : shown === "unapplied"
            ? "Pending"
            : status;
  const closeSetup = () => {
    if (busy !== null) return;
    setEditAddress(false);
    setTyped(null);
    setAdminFor(null);
    setShowStatus(false);
    setProblem(null);
  };
  const editing =
    canAdmin && editAddress && address !== null && (action === "connect" || busy === "connect");
  const notFound = ended === "unreachable" || retry === "";
  const setup = editing || asking || showStatus || problem !== null;
  const stack = stacked(fontScale);
  return (
    <View testID="t3-code-row">
      {action === "disconnect" ? (
        <View
          style={{
            flexDirection: stack ? "column" : "row",
            alignItems: stack ? "stretch" : "center",
            paddingRight: S["space-4"],
            paddingBottom: stack ? S["space-3"] : 0,
          }}
        >
          <View style={stack ? undefined : { flex: 1 }}>
            <SettingsRow
              testID="t3-code-status"
              label={TITLE}
              value={shortStatus}
              valueID="t3-code-state"
              valueDot={
                isConnecting ? "connecting" : !failed && shown === "connected" ? "connected" : "off"
              }
            />
          </View>
          <Button
            label={labels.disconnect}
            spoken={`${labels.disconnect} ${TITLE}`}
            testID="t3-code-disconnect"
            disabled={disabled || busy !== null}
            busy={busy !== null}
            onPress={act}
            style={{ alignSelf: stack ? "flex-end" : "center" }}
          />
        </View>
      ) : (
        <SettingsRow
          testID={action ? `t3-code-${action}` : "t3-code-status"}
          valueID="t3-code-state"
          label={action === "read" ? labels.read : action ? `${labels[action]} T3 Code` : TITLE}
          value={shortStatus}
          valueDot={
            isConnecting ? "connecting" : !failed && shown === "connected" ? "connected" : "off"
          }
          onPress={() => (action ? act() : setShowStatus(true))}
          disabled={disabled || busy !== null || isConnecting}
          busy={busy !== null || isConnecting}
          navigates={shown !== "approving"}
          wrapValue={shown === "approving"}
        />
      )}
      <Modal
        visible={setup || openSheet !== null}
        presentationStyle="pageSheet"
        animationType={sheetAnimation(reduceMotion)}
        onRequestClose={openSheet ? cancel : closeSetup}
      >
        {openSheet ? (
          <ScreenFrame
            testID="t3-code-approval"
            top={false}
            style={{ flex: 1, backgroundColor: c.bg }}
          >
            <ClockRow
              style={{
                flexDirection: "row",
                flexWrap: "wrap",
                alignItems: "center",
                justifyContent: "space-between",
                padding: S["space-3"],
                columnGap: 8,
              }}
            >
              <Txt weight="strong" accessibilityRole="header" style={{ flexShrink: 1 }}>
                {TITLE}
              </Txt>
              <Button
                testID="t3-code-cancel"
                label="Cancel"
                variant="quiet"
                disabled={busy !== null}
                style={{ minHeight: 44 }}
                onPress={cancel}
              />
            </ClockRow>
            {browserFailed ? (
              <Txt accessibilityRole="alert" style={{ padding: S["space-3"] }}>
                Couldn't open the approval page.
              </Txt>
            ) : (
              <T3ApprovalBrowser
                style={{ flex: 1 }}
                light={scheme === "light"}
                page={{
                  link: openSheet.link,
                  allowedOrigins: openSheet.origins,
                  callbackOrigin: openSheet.navigation?.origin ?? null,
                }}
                onReturn={({ nativeEvent }) => {
                  if (!inFlight.current && current(openSheet.stamp))
                    openSheet.navigation?.receive(
                      nativeEvent.url,
                      "GET",
                      nativeEvent.sourceOrigin,
                      openSheet.origins,
                    );
                }}
                onLoadFailed={() => setBrowserFailed(true)}
              />
            )}
          </ScreenFrame>
        ) : (
          setup && (
            <ScreenFrame top={false} style={{ flex: 1, backgroundColor: c.bg }}>
              <ClockRow
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  padding: S["space-4"],
                  gap: S["space-3"],
                }}
              >
                <Txt weight="strong" size={22} accessibilityRole="header" style={{ flex: 1 }}>
                  {TITLE}
                </Txt>
                <RoundButton
                  label="Close T3 Code"
                  onPress={closeSetup}
                  testID="t3-code-setup-close"
                >
                  <CloseIcon color={c.text} />
                </RoundButton>
              </ClockRow>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                automaticallyAdjustKeyboardInsets
                contentContainerStyle={{ padding: S["space-4"], gap: S["space-3"] }}
              >
                {editing && (
                  <>
                    {notFound && (
                      <Txt testID="t3-code-not-found" weight="medium">
                        {NOT_FOUND}
                      </Txt>
                    )}
                    <Txt testID="t3-code-address-hint" size={S["text-sm"]} color="text-muted">
                      {ADDRESS_HINT}
                    </Txt>
                    <TextInput
                      testID="t3-code-address"
                      accessibilityLabel={ADDRESS}
                      accessibilityHint={ADDRESS_HINT}
                      value={address ?? ""}
                      onChangeText={setTyped}
                      onSubmitEditing={connect}
                      autoCapitalize="none"
                      autoCorrect={false}
                      selectTextOnFocus
                      editable={!disabled && busy === null}
                      keyboardType="url"
                      returnKeyType="go"
                      style={{
                        backgroundColor: c["bg-bubble"],
                        color: c.text,
                        borderRadius: S["radius-md"],
                        fontSize: TOUCH.bodyText,
                        padding: S["space-3"],
                      }}
                    />
                    <Button
                      testID="t3-code-submit"
                      label={busy === "connect" ? "Connecting…" : "Connect"}
                      variant="primary"
                      disabled={disabled || busy !== null || !address?.trim()}
                      onPress={connect}
                    />
                  </>
                )}
                {asking && (
                  <Access
                    connection={connection}
                    testID="t3-code-access"
                    need="admin"
                    adminFor={adminFor}
                    disabled={disabled}
                    stamp={gatewayStamp(connection)}
                  />
                )}
                {showStatus && <Txt testID="t3-code-status-detail">{status}</Txt>}
                {problem && (
                  <Txt testID="t3-code-problem" accessibilityRole="alert" size={S["text-sm"]}>
                    {problem}
                  </Txt>
                )}
              </ScrollView>
            </ScreenFrame>
          )
        )}
      </Modal>
    </View>
  );
}

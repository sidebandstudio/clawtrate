import {
  CONNECTION_CHANGED,
  gatewayStamp,
  initialT3Code,
  t3Address,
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
  View,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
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
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import { useReduceMotion } from "./motion.ts";
import { CloseIcon } from "./icons.tsx";
import { SettingsRow } from "./SettingsRows.tsx";
import { Button, RoundButton, Txt } from "./ui.tsx";

const TITLE = "T3 Code";
const ADDRESS = "T3 Code's HTTPS address";
const HTTPS_ADDRESS = "Enter a reachable HTTPS address.";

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
  const { c, scheme } = useTheme();
  const reduceMotion = useReduceMotion(true);
  const { gatewayId, target, connectedAt, canAdmin } = connection;
  const { view, waiting, ended, tried, readFailed } = state;
  const [readOn, setReadOn] = useState<ShownStamp | null>(null);
  const [typed, setTyped] = useState<string | null>(null);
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
    const chosen = typed ?? (view?.entry === "ours" ? view.url : null);
    if (chosen === null) {
      setTyped("");
      return;
    }
    const checked = t3Address(chosen);
    if ("problem" in checked) {
      setTyped(chosen);
      setProblem(
        checked.problem === "not-secure" ? HTTPS_ADDRESS : T3_ADDRESS_WORDS[checked.problem],
      );
      return;
    }
    const origin = t3ApprovalOrigin(checked.url);
    if (!origin) {
      setTyped("");
      setProblem(HTTPS_ADDRESS);
      return;
    }
    const origins = t3ApprovalOrigins(origin);
    Keyboard.dismiss();
    void press("connect", async (stamp) => {
      const out = await send({ type: "connectT3Code", address: checked.url, stamp });
      if (out.status === "stopped") {
        if (out.outcome.status === "refused" && out.outcome.reason === "address") setTyped(chosen);
        return out.outcome;
      }
      if (out.status === "ended" && mounted.current && current(stamp)) {
        const attempt = client.store.get().t3Code;
        if (attempt?.ended === "unreachable") setTyped(attempt.tried ?? checked.url);
      }
      if (out.status === "link" && current(stamp)) {
        if (!mounted.current) return send({ type: "endT3SignIn", stamp });
        const approvalOrigin = t3ApprovalOrigin(out.link);
        if (!approvalOrigin || !origins.includes(approvalOrigin)) {
          if (mounted.current) {
            setTyped("");
            setProblem(HTTPS_ADDRESS);
          }
          return send({ type: "endT3SignIn", stamp });
        }
        if (client.store.get().t3Code?.waiting) {
          setTyped(null);
          setBrowserFailed(false);
          setSheet({ link: out.link, origins, navigation: t3Return(), stamp });
        }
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
        if (canAdmin && shown === "unreachable" && tried) setTyped(tried);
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

  const status = isConnecting
    ? "Connecting…"
    : failed
      ? "Couldn't read"
      : shown
        ? T3_STATE_WORDS[shown]
        : "Reading…";
  const shortStatus =
    shown === "needs-update"
      ? "Update needed"
      : shown === "unreachable"
        ? "Unreachable"
        : shown === "not-completed"
          ? "Sign-in incomplete"
          : shown === "unapplied"
            ? "Pending"
            : status;
  const closeSetup = () => {
    if (busy !== null) return;
    setTyped(null);
    setAdminFor(null);
    setShowStatus(false);
    setProblem(null);
  };
  const editing = canAdmin && typed !== null;
  const setup = editing || asking || showStatus || problem !== null;
  return (
    <View testID="t3-code-row">
      <SettingsRow
        testID={action ? `t3-code-${action}` : "t3-code-status"}
        valueID="t3-code-state"
        label={action === "read" ? labels.read : action ? `${labels[action]} T3 Code` : TITLE}
        value={shortStatus}
        onPress={() => (action ? act() : setShowStatus(true))}
        disabled={disabled || busy !== null || isConnecting}
        busy={busy !== null || isConnecting}
      />
      <Modal
        visible={setup || openSheet !== null}
        presentationStyle="pageSheet"
        animationType={reduceMotion ? "none" : "slide"}
        onRequestClose={openSheet ? cancel : closeSetup}
      >
        {openSheet ? (
          <SafeAreaView
            testID="t3-code-approval"
            edges={["bottom", "left", "right"]}
            style={{ flex: 1, backgroundColor: c.bg }}
          >
            <View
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
            </View>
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
          </SafeAreaView>
        ) : (
          setup && (
            <SafeAreaView
              edges={["bottom", "left", "right"]}
              style={{ flex: 1, backgroundColor: c.bg }}
            >
              <View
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
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                automaticallyAdjustKeyboardInsets
                contentContainerStyle={{ padding: S["space-4"], gap: S["space-3"] }}
              >
                {editing && (
                  <>
                    <Txt size={S["text-sm"]} color="text-muted">
                      {ADDRESS}
                    </Txt>
                    <TextInput
                      testID="t3-code-address"
                      accessibilityLabel={ADDRESS}
                      value={typed}
                      onChangeText={setTyped}
                      onSubmitEditing={connect}
                      autoCapitalize="none"
                      autoCorrect={false}
                      autoFocus={typed === ""}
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
                    {shown === "unreachable" && (
                      <Txt size={S["text-sm"]} color="text-muted">
                        {T3_STATE_WORDS.unreachable}
                      </Txt>
                    )}
                    <Button
                      testID="t3-code-submit"
                      label={busy === "connect" ? "Connecting…" : "Connect"}
                      variant="primary"
                      disabled={disabled || busy !== null || typed.trim() === ""}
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
            </SafeAreaView>
          )
        )}
      </Modal>
    </View>
  );
}

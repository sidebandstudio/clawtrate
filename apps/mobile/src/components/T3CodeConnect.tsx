import {
  CONNECTION_CHANGED,
  initialT3Code,
  t3Address,
  type ConnectionState,
  type GatewayStamp,
  type T3CodeState,
  type T3Outcome,
} from "@clawtrate/core";
import { requireNativeView } from "expo";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  AppState,
  Easing,
  Keyboard,
  Modal,
  TextInput,
  View,
  type ViewProps,
} from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  T3_ADDRESS_WORDS,
  T3_STATE_WORDS,
  t3Refusal,
  t3Shown,
} from "../../../../packages/ui/src/bots/t3-code-words.ts";
import { sameShown, shownStamp, type ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import type { T3ReturnNavigation } from "../host/t3-return.ts";
import { useRuntime } from "../runtime.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import { useReduceMotion } from "./motion.ts";
import { Button, Txt } from "./ui.tsx";

const TITLE = "T3 Code";
const ADDRESS = "T3 Code's MCP URL";
const Browser = requireNativeView<
  ViewProps & {
    page: { link: string; callbackOrigin: string | null };
    light: boolean;
    onReturn: (event: { nativeEvent: { url: string } }) => void;
    onLoadFailed: () => void;
  }
>("ClawtrateT3Approval");

type Sheet = { link: string; navigation: T3ReturnNavigation | null; stamp: ShownStamp };

export function T3CodeConnect({
  connection,
  state = initialT3Code,
  now,
}: {
  connection: ConnectionState;
  state: T3CodeState | undefined;
  now: number;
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
  const [opacity] = useState(() => new Animated.Value(1));
  const address = typed ?? (ended === "unreachable" ? tried : null);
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
    if (reduceMotion) return;
    opacity.setValue(0.65);
    const animation = Animated.timing(opacity, {
      toValue: 1,
      duration: 180,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    animation.start();
    return () => {
      animation.stop();
      opacity.setValue(1);
    };
  }, [isConnecting, opacity, reduceMotion, shown]);

  const openSheet =
    sheet && client.store.get().t3Code?.waiting && sameShown(sheet.stamp, shownStamp(connection))
      ? sheet
      : null;
  useEffect(() => {
    if (!openSheet) {
      if (sheet) setSheet(null);
      return;
    }
    // A gateway with a public callback can finish on its own while the app is in the background.
    if (openSheet.navigation) return;
    const listener = AppState.addEventListener("change", (value) => {
      if (value === "active" && current(openSheet.stamp))
        void send({ type: "checkT3SignIn", stamp: openSheet.stamp }).catch(() => {});
    });
    return () => listener.remove();
  }, [current, openSheet, send, sheet]);

  async function press(
    action: NonNullable<typeof busy>,
    run: (stamp: ShownStamp) => Promise<T3Outcome | null>,
    stamp = readOn,
  ) {
    if (inFlight.current) return;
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
    if (!canAdmin) {
      setAdminFor("Connecting T3 Code");
      return;
    }
    const chosen = address ?? (view?.entry === "ours" ? view.url : null);
    if (chosen === null) {
      setTyped("");
      return;
    }
    const checked = t3Address(chosen);
    if ("problem" in checked) {
      setTyped(chosen);
      setProblem(T3_ADDRESS_WORDS[checked.problem]);
      return;
    }
    Keyboard.dismiss();
    void press("connect", async (stamp) => {
      const out = await send({ type: "connectT3Code", address: checked.url, stamp });
      if (out.status === "stopped") {
        if (out.outcome.status === "refused" && out.outcome.reason === "address") setTyped(chosen);
        return out.outcome;
      }
      if (out.status === "link" && current(stamp)) {
        if (!mounted.current) return send({ type: "endT3SignIn", stamp });
        if (client.store.get().t3Code?.waiting) {
          setTyped(null);
          setBrowserFailed(false);
          setSheet({ link: out.link, navigation: t3Return(), stamp });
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
    ? { id: "read", label: "Try again", run: () => void read() }
    : isConnecting || asking
      ? null
      : canConnect
        ? { id: "connect", label: "Connect", run: connect }
        : shown === "connected"
          ? {
              id: "disconnect",
              label: "Disconnect",
              run: () => change("Disconnecting T3 Code", "disconnectT3Code"),
            }
          : shown === "on" && view?.entry === "ours"
            ? {
                id: "off",
                label: "Turn off",
                run: () => change("Switching T3 Code off", "endT3SignIn"),
              }
            : shown === "unapplied"
              ? { id: "read", label: "Read again", run: () => void read() }
              : null;

  return (
    <View
      testID="t3-code-row"
      style={{
        backgroundColor: c["bg-bubble"],
        borderRadius: S["radius-lg"],
        padding: S["space-3"],
        gap: S["space-2"],
      }}
    >
      <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 8 }}>
        <View style={{ flexGrow: 1, flexShrink: 1, minWidth: "50%" }}>
          <Txt weight="medium">{TITLE}</Txt>
          <Animated.View style={{ opacity }}>
            <Txt testID="t3-code-state" size={S["text-sm"]} color="text-muted">
              {isConnecting
                ? "Connecting…"
                : failed
                  ? "Couldn't read"
                  : shown
                    ? T3_STATE_WORDS[shown]
                    : "Reading…"}
            </Txt>
          </Animated.View>
        </View>
        {action && (
          <Button
            testID={`t3-code-${action.id}`}
            spoken={`${action.label} T3 Code`}
            label={action.label}
            variant="quiet"
            disabled={busy !== null}
            onPress={action.run}
            style={{ minHeight: 44, alignSelf: "center", paddingHorizontal: S["space-2"] }}
          />
        )}
      </View>
      {canConnect && canAdmin && address !== null && (
        <>
          <Txt size={S["text-sm"]} color="text-muted">
            {ADDRESS}
          </Txt>
          <TextInput
            testID="t3-code-address"
            accessibilityLabel={ADDRESS}
            value={address}
            onChangeText={setTyped}
            onSubmitEditing={connect}
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={typed === ""}
            keyboardType="url"
            returnKeyType="go"
            style={{
              backgroundColor: c.bg,
              color: c.text,
              borderRadius: S["radius-md"],
              fontSize: TOUCH.bodyText,
              padding: S["space-3"],
            }}
          />
        </>
      )}
      {asking && (
        <Access
          connection={connection}
          testID="t3-code-access"
          need="admin"
          adminFor={adminFor}
          cleartextShown
        />
      )}
      {problem && (
        <Txt accessibilityRole="alert" size={S["text-sm"]}>
          {problem}
        </Txt>
      )}
      {openSheet && (
        <Modal
          visible
          presentationStyle="pageSheet"
          animationType={reduceMotion ? "none" : "slide"}
          onRequestClose={cancel}
        >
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
              <Browser
                style={{ flex: 1 }}
                light={scheme === "light"}
                page={{
                  link: openSheet.link,
                  callbackOrigin: openSheet.navigation?.origin ?? null,
                }}
                onReturn={({ nativeEvent }) => {
                  if (!inFlight.current && current(openSheet.stamp))
                    openSheet.navigation?.receive(nativeEvent.url, "GET");
                }}
                onLoadFailed={() => setBrowserFailed(true)}
              />
            )}
          </SafeAreaView>
        </Modal>
      )}
    </View>
  );
}

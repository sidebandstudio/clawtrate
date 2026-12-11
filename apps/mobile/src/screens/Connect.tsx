// The connection screens (visual-language.md, section 10, at phone size): the
// welcome and setup-code screens (and, for a gateway an earlier install saved,
// the choice to reconnect to it), the gateway's address with the
// notice for an unencrypted one, the step list while it connects and loads, the
// pending approval with the scopes this device signed and its command to copy,
// and the notice for a gateway on another protocol. The row of creatures stands
// at the foot. Gateway text is shown with credentials removed.

import {
  GATEWAY_SWITCH_WAITING,
  spokenCode,
  validateGatewayUrl,
  type ConnectionError,
  type ConnectionState,
  type DiscoveryState,
  type GatewayStamp,
} from "@clawtrate/core";
import { ENSEMBLE, showEnsemble } from "../presentation/ensemble.ts";
import {
  breakableAddress,
  CLEARTEXT_WORDS,
  codeProblemWords,
  CONNECT_WORDS as W,
  ENGINE_CODE_WORDS as E,
  ENGINE_CONNECT_WORDS as EC,
  countdownWords,
  failureTitle,
  footWords,
  isCleartext,
  pairingGateway,
  pairingLede,
  pairingScopes,
  PRODUCT_NAME,
  protocolLede,
  scopesDifferWords,
  scopeWords,
  setupSteps,
  SETUP_CODE_WORDS as C,
  SLOGAN,
} from "../presentation/connect-words.ts";
import { gatewayTitle } from "../../../../packages/ui/src/format.ts";
import { addressWords, MACHINE_WORDS as M, overTailscale } from "../presentation/gateway-state.ts";
import * as Clipboard from "expo-clipboard";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Image, ScrollView, TextInput, useWindowDimensions, View } from "react-native";

import MARK from "../../assets/logo-mark.png";
import { addressAttemptInProgress, addressSubmission } from "../address.ts";
import { Creature } from "../components/Creature.tsx";
import { BackIcon, EyeIcon } from "../components/icons.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { SwipeBack } from "../components/SwipeBack.tsx";
import { HEADER_FONT_SCALE_LIMIT } from "../components/Top.tsx";
import { Button, Dot, PageTitle, RoundButton, Txt } from "../components/ui.tsx";
import { savedConnectAddress } from "../host/gateways.ts";
import { checkPairing } from "../gateway-actions.ts";
import { APP_VERSION, SetupCodeScanner } from "../host/index.ts";
import { localNetworkHint } from "../local-network.ts";
import {
  inspectSetupCode,
  setupCodeConnectionProblem,
  setupCodeSelection,
  type SetupCodeProblem,
  type SetupCodeSource,
} from "../setup-code.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { useRuntime } from "../runtime.ts";
import { gatewayLoopback, isEngineLink, type EngineLink } from "../engine-link.ts";
import {
  ClockRow,
  ScreenContent,
  ScreenFrame,
  useScreenBottomInset,
} from "../components/ScreenFrame.tsx";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";

const HOST = `iPhone ${APP_VERSION}`;

function Column({
  children,
  testID,
  onAccessibilityEscape,
  header,
}: {
  children: ReactNode;
  testID: string;
  onAccessibilityEscape?: (() => void) | undefined;
  header?: ReactNode;
}) {
  const { c } = useTheme();
  const { height } = useWindowDimensions();
  const ensemble = showEnsemble(height);
  const bottom = useScreenBottomInset();
  return (
    <ScreenFrame
      edgeToEdge
      bottom={false}
      style={{ flex: 1, backgroundColor: c.bg }}
      onAccessibilityEscape={onAccessibilityEscape}
    >
      <KeyboardPadding style={{ flex: 1 }}>
        <ScrollView
          testID={testID}
          keyboardShouldPersistTaps="handled"
          // The form is centred in the space above the creatures, which stand on the bottom edge.
          contentContainerStyle={{ flexGrow: 1, paddingBottom: ensemble ? 0 : bottom }}
        >
          {header && (
            <ClockRow style={{ paddingHorizontal: S["space-4"], paddingTop: S["space-3"] }}>
              {header}
            </ClockRow>
          )}
          <ScreenContent
            style={{
              flexGrow: 1,
              justifyContent: "center",
              paddingHorizontal: S["space-4"],
              paddingVertical: S["space-8"],
            }}
          >
            <View
              style={{
                width: "100%",
                maxWidth: TOUCH.column,
                alignSelf: "center",
                gap: S["space-4"],
              }}
            >
              {children}
            </View>
          </ScreenContent>
          {ensemble && <Ensemble />}
        </ScrollView>
      </KeyboardPadding>
    </ScreenFrame>
  );
}

/**
 * The creatures along the foot (section 10), scaled to 60% on the phone, on
 * the screen's bottom edge. Decoration only; below 640 points of height they
 * are not shown, so the form fits by itself.
 */
/** The creatures side by side at 60%, each overlapping its neighbours by 6 points a side. */
const ENSEMBLE_WIDTH = ENSEMBLE.reduce((sum, { size }) => sum + Math.round(size * 0.6) - 12, 0);

function Ensemble() {
  const { width } = useWindowDimensions();
  return (
    <View
      testID="ensemble"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={{
        flexDirection: "row",
        // Edge to edge: spread across a screen wider than they are, centred and cut off on one
        // narrower.
        justifyContent: width > ENSEMBLE_WIDTH ? "space-between" : "center",
        alignItems: "flex-end",
        overflow: "hidden",
        height: 90,
      }}
    >
      {ENSEMBLE.map(({ size, sink, lean, choice, variation }, index) => {
        const side = Math.round(size * 0.6);
        return (
          <View
            key={index}
            style={{
              marginBottom: Math.round(side * sink),
              marginHorizontal: -6,
              transform: [{ rotate: `${lean}deg` }],
            }}
          >
            <Creature choice={choice} variation={variation} size={side} animate={false} />
          </View>
        );
      })}
    </View>
  );
}

/** The product's mark, at 56 points with a 16 point radius. Named when no name is beside it. */
function Mark({ named }: { named: boolean }) {
  return (
    <Image
      source={MARK}
      style={{ width: 56, height: 56, borderRadius: 16, alignSelf: "center" }}
      accessible={named}
      accessibilityRole={named ? "image" : "none"}
      accessibilityLabel={named ? PRODUCT_NAME : undefined}
      testID="mark"
    />
  );
}

function Brand() {
  return (
    <ClockRow
      style={{
        alignItems: "center",
        gap: S["space-2"],
      }}
    >
      <Mark named={false} />
      {/* The app's name never breaks: one line, smaller where it wouldn't fit. */}
      <PageTitle testID="brand-title" size={S["text-title"]} style={{ letterSpacing: -0.28 }}>
        {PRODUCT_NAME}
      </PageTitle>
      <Txt size={S["text-base"]} color="text-muted" style={{ textAlign: "center" }}>
        {SLOGAN}
      </Txt>
    </ClockRow>
  );
}

function Foot({ children }: { children: string }) {
  return (
    <Txt
      testID="connect-foot"
      size={S["text-xs"]}
      color="text-faint"
      style={{ textAlign: "center" }}
    >
      {children}
    </Txt>
  );
}

/** A failure with an optional Try again button. */
function Failure({
  testID = "connect-error",
  title,
  message,
  code,
  onTryAgain,
}: {
  testID?: string;
  title: string;
  message: string;
  code?: string | null;
  onTryAgain?: () => void;
}) {
  const { c } = useTheme();
  return (
    <View
      testID={testID}
      accessibilityRole="alert"
      style={{
        backgroundColor: c["danger-soft"],
        borderRadius: S["radius-md"],
        padding: S["space-4"],
        gap: S["space-2"],
      }}
    >
      <Txt testID={`${testID}-title`} weight="medium">
        {title}
      </Txt>
      <Txt testID={`${testID}-message`} size={S["text-md"]}>
        {message}
      </Txt>
      {code && (
        <Txt
          testID={`${testID}-code`}
          size={S["text-xs"]}
          color="text-faint"
          style={{ fontFamily: FONTS.mono }}
        >
          {code}
        </Txt>
      )}
      {onTryAgain && <Button label={W.tryAgain} onPress={onTryAgain} testID="try-again" />}
    </View>
  );
}

export function UseAnotherGateway({
  gatewayUrl,
  onForgotten,
  label = W.useAnother,
  testID = "use-another",
  destructive = false,
  confirm,
  disabled = false,
  pill = false,
}: {
  gatewayUrl: string | null;
  onForgotten: () => void;
  label?: string;
  testID?: string;
  destructive?: boolean;
  confirm?: GatewayStamp;
  disabled?: boolean;
  pill?: boolean;
}) {
  const { gateways, client } = useRuntime();
  const { scheme } = useTheme();
  const [status, setStatus] = useState<"idle" | "forgetting" | "failed" | "waiting">("idle");
  const pending = useRef(false);
  const sheet = useRef({});
  const target = confirm?.target;
  useEffect(() => {
    const owner = sheet.current;
    return () => dismissSheet(owner);
  }, [gatewayUrl, target, disabled]);

  const stillSelected = () =>
    !confirm ||
    (!gateways.status().busy &&
      client.state.connection.target === confirm.target &&
      client.state.connection.gatewayUrl === gatewayUrl);

  const forget = async () => {
    if (disabled || pending.current || !stillSelected()) return;
    pending.current = true;
    setStatus("forgetting");
    const forgotten = gatewayUrl === null || (await gateways.remove(gatewayUrl, false));
    if (forgotten) onForgotten();
    pending.current = false;
    setStatus(forgotten ? "idle" : gateways.status().problem === "waiting" ? "waiting" : "failed");
  };
  const forgetting = status === "forgetting";
  const action = {
    label: forgetting ? W.forgetting : label,
    disabled: disabled || forgetting,
    busy: forgetting,
    testID,
    onPress: () => {
      if (disabled || !stillSelected()) return;
      if (!confirm) {
        void forget();
        return;
      }
      showSheet(
        sheet.current,
        {
          title: `${label}?`,
          options: [label, "Cancel"],
          destructiveButtonIndex: 0,
          cancelButtonIndex: 1,
          userInterfaceStyle: scheme,
        },
        (choice) => {
          if (choice === 0) void forget();
        },
      );
    },
  };
  return (
    <View style={{ gap: S["space-2"], ...(pill && { flex: 1 }) }}>
      {status === "waiting" && (
        <Failure
          testID="forget-error"
          title="Couldn't switch gateways"
          message={GATEWAY_SWITCH_WAITING}
        />
      )}
      {status === "failed" && (
        <Failure testID="forget-error" title={W.forgetFailed} message={W.forgetAgain(label)} />
      )}
      <Button
        {...action}
        variant={pill || destructive ? "default" : "quiet"}
        {...(destructive && { labelColor: "danger" })}
        large={!pill && !destructive}
        small={pill}
        style={pill && { alignSelf: "stretch" }}
      />
    </View>
  );
}

/**
 * A connection error as the screen shows it: the gateway's words with any
 * credential this host holds scrubbed out, and, for a local gateway nobody
 * answered at, that iOS's Local Network permission may be the cause.
 */
function errorFor(error: ConnectionError, url: string | null, redact: (text: string) => string) {
  const local = localNetworkHint(error.code, url);
  return {
    title: failureTitle(error.code),
    message: redact([error.message, error.hint, local].filter(Boolean).join(" ")),
    code: redact(error.code),
  };
}

/** Forget the engine this phone joined, after one confirm: its session goes from this phone. */
export function ForgetComputer({
  computer,
  destructive = false,
  disabled = false,
}: {
  computer: string;
  /** As the red button at the foot of the machine's page, named for it, as a gateway's Forget is there. */
  destructive?: boolean;
  disabled?: boolean;
}) {
  const { engineSession } = useRuntime();
  const { scheme } = useTheme();
  const [status, setStatus] = useState<"idle" | "forgetting" | "failed">("idle");
  const sheet = useRef({});
  useEffect(() => {
    const owner = sheet.current;
    return () => dismissSheet(owner);
  }, []);
  if (!engineSession) return null;
  const forget = async () => {
    setStatus("forgetting");
    try {
      // Once forgotten, the app is on a gateway and this button is gone.
      await engineSession.forget();
    } catch {
      setStatus("failed");
    }
  };
  const forgetting = status === "forgetting";
  const confirm = () =>
    showSheet(
      sheet.current,
      {
        title: (destructive ? M.forgetTitle : E.forgetTitle)(computer),
        message: destructive ? M.forgetMessage(computer) : E.forgetMessage,
        options: [E.forgetChoice, "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
        userInterfaceStyle: scheme,
      },
      (choice) => {
        if (choice === 0) void forget();
      },
    );
  const action = {
    label: forgetting ? E.forgetting : destructive ? M.forget(computer) : E.forget,
    busy: forgetting,
    disabled: disabled || forgetting,
    testID: "forget-computer",
    onPress: confirm,
  };
  return (
    <>
      {status === "failed" && (
        <Failure
          testID="forget-error"
          title={E.forgetFailed}
          message={E.forgetAgain(computer, destructive ? M.forget(computer) : E.forget)}
        />
      )}
      <Button
        {...action}
        variant={destructive ? "default" : "quiet"}
        {...(destructive && { labelColor: "danger" as const })}
        large={!destructive}
      />
    </>
  );
}

function UseAnotherMachine({ onPress }: { onPress: () => void }) {
  return (
    <Button
      label={EC.useAnother}
      variant="quiet"
      large
      onPress={onPress}
      testID="use-another-machine"
    />
  );
}

/** On the engine, before its bots show: connecting, or the Mac's panel 7 in the phone's parts. */
export function EngineConnection({
  name,
  connection,
  cantReach,
  onAnother,
}: {
  name: string;
  connection: ConnectionState;
  cantReach: boolean;
  onAnother?: (() => void) | undefined;
}) {
  const { send } = useRuntime();
  const { c } = useTheme();
  const card = { backgroundColor: c["bg-bubble"], borderRadius: 16, padding: S["space-4"] };
  return (
    <Column testID={cantReach ? "engine-cant-reach" : "engine-connecting"}>
      <Brand />
      {cantReach ? (
        <View accessibilityRole="alert" style={{ ...card, gap: S["space-2"] }}>
          <Txt testID="cant-reach-title" weight="medium">
            {EC.cantReach(name)}
          </Txt>
          <Txt size={S["text-md"]}>{EC.cantReachLine}</Txt>
          <Txt testID="cant-reach-check" size={S["text-sm"]} color="text-muted">
            {EC.check(name, overTailscale(connection.gatewayUrl))}
          </Txt>
          <Button
            label={EC.tryNow}
            variant="primary"
            small
            busy={connection.status === "connecting"}
            disabled={connection.status === "connecting"}
            onPress={() => void send({ type: "retry" }).catch(() => {})}
            testID="try-now"
            style={{ alignSelf: "flex-start", marginTop: S["space-2"] }}
          />
        </View>
      ) : (
        <Txt accessibilityRole="header" weight="medium" style={{ textAlign: "center" }}>
          {EC.connecting(name)}
        </Txt>
      )}
      {onAnother && <UseAnotherMachine onPress={onAnother} />}
    </Column>
  );
}

/** The engine ended this phone's session: it is not dialled again until a new code is read. */
export function SessionEnded({ computer, onScan }: { computer: string; onScan: () => void }) {
  return (
    <Column testID="engine-session-ended">
      <Brand />
      <Txt
        accessibilityRole="header"
        weight="medium"
        style={{ textAlign: "center" }}
        testID="engine-ended"
      >
        {E.ended(computer)}
      </Txt>
      <Txt
        size={S["text-sm"]}
        color="text-muted"
        style={{ textAlign: "center" }}
        testID="engine-ended-why"
      >
        {E.endedWhy}
      </Txt>
      <Button label={C.scan} variant="primary" large onPress={onScan} testID="engine-ended-scan" />
      <ForgetComputer computer={computer} />
    </Column>
  );
}

export function Welcome({
  onConnect,
  onCode,
  onBack,
  onSample,
  connection,
  gatewayLink,
}: {
  onConnect: () => void;
  onCode: (source: SetupCodeSource) => void;
  onBack?: (() => void) | undefined;
  onSample?: (() => void) | undefined;
  gatewayLink?: ReactNode;
  connection: ConnectionState;
}) {
  const { c } = useTheme();
  const { send, redact, engine } = useRuntime();
  // A gateway kept from an earlier install, or after Disconnect, is a choice, never a default.
  const saved = !onBack && connection.status === "disconnected" ? connection.gatewayUrl : null;
  const advanced = (
    <Button
      label={C.advanced}
      variant="quiet"
      large
      onPress={onConnect}
      testID="connect-a-gateway"
    />
  );
  return (
    <Column
      testID={onBack ? "add-gateway-choices" : "welcome"}
      onAccessibilityEscape={onBack}
      header={
        onBack && (
          <RoundButton label="Back" onPress={onBack} testID="add-gateway-back">
            <BackIcon color={c.text} />
          </RoundButton>
        )
      }
    >
      <Brand />
      <Txt accessibilityRole="header" weight="medium" style={{ textAlign: "center" }}>
        {onBack ? (engine ? EC.anotherTitle : "Add a gateway") : C.title}
      </Txt>
      <Button
        label={C.scan}
        variant="primary"
        large
        onPress={() => onCode("scan")}
        testID="scan-setup-code"
      />
      <Button label={C.paste} large onPress={() => onCode("paste")} testID="paste-setup-code" />
      <Txt size={S["text-sm"]} color="text-muted" style={{ textAlign: "center" }}>
        {onBack && !engine ? C.gatewayHint : C.hint}
      </Txt>
      {onBack && !engine && advanced}
      {saved && (
        <Button
          label={redact(W.reconnectTo(gatewayTitle(connection)))}
          large
          onPress={() => void send({ type: "retry" })}
          testID="reconnect-saved"
        />
      )}
      {gatewayLink}
      {onSample && (
        <View style={{ gap: S["space-1"] }}>
          <Button label="Try sample bots" large onPress={onSample} testID="try-sample-bots" />
          <Txt size={S["text-sm"]} color="text-muted" style={{ textAlign: "center" }}>
            {C.sampleNote}
          </Txt>
        </View>
      )}
      {!onBack && !engine && advanced}
      <Foot>{`${PRODUCT_NAME} ${APP_VERSION}`}</Foot>
    </Column>
  );
}

function Field({
  value,
  onChange,
  placeholder,
  label,
  secret = false,
  testID,
  onSubmit,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
  secret?: boolean;
  testID: string;
  onSubmit: () => void;
}) {
  const { c, scheme } = useTheme();
  return (
    <TextInput
      testID={testID}
      accessibilityLabel={label}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={c["text-faint"]}
      keyboardAppearance={scheme}
      secureTextEntry={secret}
      autoCapitalize="none"
      autoCorrect={false}
      spellCheck={false}
      keyboardType={secret ? "default" : "url"}
      // Neither is a password or a user name to save.
      textContentType="none"
      autoComplete="off"
      returnKeyType="go"
      onSubmitEditing={onSubmit}
      style={{
        minHeight: TOUCH.large,
        borderRadius: 999,
        paddingHorizontal: S["space-5"],
        backgroundColor: c["bg-inset"],
        color: c.text,
        fontFamily: FONTS.regular,
        fontSize: TOUCH.bodyText,
      }}
    />
  );
}

function EndCodeAttempt({
  label,
  testID,
  onEnded,
}: {
  label: string;
  testID: string;
  onEnded: () => void;
}) {
  const { setupCodes } = useRuntime();
  const ending = useRef(false);
  const [status, setStatus] = useState<"idle" | "ending" | "failed">("idle");
  const end = async () => {
    if (!setupCodes || ending.current) return;
    ending.current = true;
    setStatus("ending");
    try {
      // A join whose code went stays, to say the code is used up (`engine-join.ts`).
      if (!(await setupCodes.cancel())) onEnded();
    } catch {
      setStatus("failed");
    } finally {
      ending.current = false;
    }
  };
  return (
    <>
      <Button
        label={label}
        large
        busy={status === "ending"}
        disabled={status === "ending"}
        onPress={() => void end()}
        testID={testID}
      />
      {status === "failed" && <Txt accessibilityRole="alert">Could not end setup. Try again.</Txt>}
    </>
  );
}

function CameraScan({
  onCode,
  onFallback,
}: {
  onCode: (frame: { count: number; value?: string }) => void;
  onFallback: (message: string) => void;
}) {
  const { prepareScan, setupCodes } = useRuntime();
  const { c } = useTheme();
  const [ready, setReady] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let current = true;
    const fallback = (message: string) => {
      if (current) onFallback(message);
    };
    void prepareScan(!!setupCodes, () => current).then(
      (status) => {
        if (!current) return;
        if (status === "ready") setReady(true);
        else if (status === "no-camera") fallback(C.noCamera);
        else if (status === "camera-off") fallback(C.cameraOff);
        else fallback(C.problems.unavailable);
      },
      () => fallback(C.cameraFailed),
    );
    return () => {
      current = false;
    };
  }, [onFallback, prepareScan, setupCodes]);
  return (
    <>
      <Txt size={S["text-sm"]} color="text-muted">
        {C.aim}
      </Txt>
      {ready && (
        <SetupCodeScanner
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onCode={({ nativeEvent }) => {
            if (mounted.current) onCode(nativeEvent);
          }}
          onScanFailed={() => {
            if (mounted.current) onFallback(C.cameraFailed);
          }}
          style={{
            width: "100%",
            height: 184,
            backgroundColor: c["bg-inset"],
            borderRadius: S["radius-md"],
          }}
        />
      )}
    </>
  );
}

type CodePage =
  | { name: "scan" }
  | {
      name: "paste";
      note?: string;
      problem?: SetupCodeProblem;
      engineHost?: string;
      /** The refused code was an engine's link: only another code can follow, never Advanced. */
      engineLink?: true;
    }
  | { name: "review"; url: string; expiresAtMs: number; engine?: EngineLink }
  | { name: "connecting" };

export function SetupCodeEntry({
  source,
  onBack,
  onAdvanced,
  onConnect,
  onPaired,
  onFailure,
  onSwipeCancel,
}: {
  source: SetupCodeSource;
  onBack: () => void;
  onAdvanced: () => void;
  onConnect: () => void;
  onPaired?: () => void;
  onFailure: (problem: SetupCodeProblem) => void;
  onSwipeCancel?: () => void;
}) {
  const { setupCodes, engine } = useRuntime();
  const { c } = useTheme();
  const [page, setPage] = useState<CodePage>(
    source === "scan" ? { name: "scan" } : { name: "paste" },
  );
  const [value, setValue] = useState("");
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const scanning = useRef(source === "scan");
  const [selection] = useState(setupCodeSelection);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      selection.clear();
    };
  }, [selection]);

  const showPage = useCallback((next: CodePage) => {
    scanning.current = next.name === "scan";
    setPage(next);
  }, []);
  const fallback = useCallback(
    (note: string) => {
      if (scanning.current && !selection.pending) showPage({ name: "paste", note });
    },
    [selection, showPage],
  );
  const inspect = (from: SetupCodeSource, candidate: string) => {
    if (!mounted.current || selection.pending) return;
    const found = inspectSetupCode(setupCodes, candidate);
    if (from === "paste") setValue("");
    if ("problem" in found) {
      if (from === "scan") {
        setScanNotice(found.problem === "invalid" ? C.unreadable : C.problems[found.problem]);
      } else
        showPage({
          name: "paste",
          problem: found.problem,
          // Told by the link's form, not the runtime's mode: before joining, it isn't on one.
          ...(isEngineLink(candidate) && { engineLink: true }),
        });
    } else if (selection.choose(found.review)) {
      const { url, expiresAtMs } = found.review;
      const { engine } = found.review;
      showPage({ name: "review", url, expiresAtMs, ...(engine && { engine }) });
    }
  };
  const scan = ({ count, value }: { count: number; value?: string }) => {
    if (!mounted.current || !scanning.current || AppState.currentState !== "active") return;
    if (count !== 1) {
      setScanNotice(C.severalCodes);
      return;
    }
    if (!value) setScanNotice(C.unreadable);
    else inspect("scan", value);
  };
  const restart = () => {
    selection.clear();
    setValue("");
    setScanNotice(null);
    showPage(source === "scan" ? { name: "scan" } : { name: "paste" });
  };
  const leave = (next: () => void) => {
    scanning.current = false;
    selection.clear();
    setValue("");
    next();
  };
  const connect = async () => {
    // An engine's code fails on this page, in its own words: there is no gateway setup to show.
    const engineHost = page.name === "review" ? page.engine?.host : undefined;
    const found = selection.take(Date.now());
    if (!found) return;
    if ("problem" in found) {
      showPage({ name: "paste", problem: found.problem, ...(engineHost && { engineHost }) });
      return;
    }
    showPage({ name: "connecting" });
    if (!engineHost) onConnect();
    let problem: Awaited<ReturnType<typeof found.review.redeem>>;
    try {
      problem = await found.review.redeem();
    } catch {
      problem = "failed";
    }
    // Joined, the app is on the engine's session and this page is gone.
    if (engineHost) {
      if (problem && problem !== "paired" && mounted.current)
        showPage({ name: "paste", problem, engineHost });
    } else if (problem === "paired") onPaired?.();
    else if (problem) onFailure(problem);
  };

  if (page.name === "connecting") {
    const connecting = (
      <Column testID="setup-code-connecting">
        <Txt accessibilityRole="header">{W.connecting}</Txt>
        <EndCodeAttempt label="Back" testID="setup-code-connecting-back" onEnded={onBack} />
      </Column>
    );
    return (
      <SwipeBack page="setup-code-connecting" onBack={onSwipeCancel}>
        {connecting}
      </SwipeBack>
    );
  }

  // An engine's host is drawn as its link was read; a gateway's as its address is parsed.
  const address = page.name === "review" ? (page.engine?.host ?? new URL(page.url).host) : null;
  const here =
    page.name === "review" && address !== null
      ? page.engine
        ? page.engine.loopback
        : gatewayLoopback(address)
      : false;
  const back = page.name === "review" ? restart : () => leave(onBack);
  const paste = page.name === "paste";
  const engineCode =
    page.name === "paste" && (page.engineHost !== undefined || page.engineLink === true);
  const content = (
    <Column
      testID={`setup-code-${page.name}`}
      onAccessibilityEscape={back}
      header={
        paste && (
          <RoundButton label="Back" onPress={back} testID="setup-code-back">
            <BackIcon color={c.text} />
          </RoundButton>
        )
      }
    >
      {!paste && (
        <Button label="Back" variant="quiet" large onPress={back} testID="setup-code-back" />
      )}
      <Txt
        accessibilityRole="header"
        weight="strong"
        size={S["text-title"]}
        // As large as a header grows: larger, no part of an address fits on a line.
        maxFontSizeMultiplier={HEADER_FONT_SCALE_LIMIT}
        style={paste && { textAlign: "center" }}
        {...(address && { accessibilityLabel: C.connectTo(address) })}
      >
        {address ? C.connectTo(breakableAddress(address)) : page.name === "scan" ? C.scan : C.paste}
      </Txt>
      {page.name === "scan" && (
        <>
          <CameraScan onCode={scan} onFallback={fallback} />
          {scanNotice && (
            <Txt testID="scan-status" accessibilityLiveRegion="polite">
              {scanNotice}
            </Txt>
          )}
          <Button
            label={C.paste}
            large
            onPress={() => showPage({ name: "paste" })}
            testID="scan-setup-code-paste"
          />
        </>
      )}
      {page.name === "paste" && (
        <>
          {page.note && (
            <Txt accessibilityRole="alert" testID="setup-code-camera-note">
              {page.note}
            </Txt>
          )}
          <Field
            testID="setup-code-field"
            label={C.field}
            placeholder={C.field}
            value={value}
            onChange={setValue}
            onSubmit={() => inspect("paste", value)}
            secret
          />
          {page.problem && (
            <Txt accessibilityRole="alert" testID="setup-code-problem">
              {codeProblemWords(page.problem, page.engineHost)}
            </Txt>
          )}
          <Button
            label={C.review}
            variant="primary"
            large
            disabled={!value.trim()}
            onPress={() => inspect("paste", value)}
            testID="review-setup-code"
          />
          {/* A refused engine code is spent: only another code can follow. */}
          {page.problem && source === "scan" && (
            <Button
              label={page.engineHost === undefined ? W.tryAgain : C.scan}
              large
              onPress={restart}
            />
          )}
          {!engine && !engineCode && (
            <Button
              label={C.advanced}
              variant="quiet"
              large
              onPress={() => leave(onAdvanced)}
              testID="setup-code-advanced"
            />
          )}
        </>
      )}
      {page.name === "review" && address && (
        <>
          <Txt
            testID="setup-code-address"
            accessibilityLabel={(here ? C.addressHere : C.address)(address)}
          >
            {(here ? C.addressHere : C.address)(breakableAddress(address))}
          </Txt>
          {/* An engine's link says only where it leads: when its code was made, the phone can't tell. */}
          {!page.engine && (
            <Txt testID="setup-code-expiry" color="text-muted">
              {C.expires(
                new Date(page.expiresAtMs).toLocaleTimeString([], {
                  hour: "numeric",
                  minute: "2-digit",
                }),
              )}
            </Txt>
          )}
          <Button
            label={C.connect}
            variant="primary"
            large
            onPress={() => void connect()}
            testID="connect-setup-code"
          />
          <Button
            label="Cancel"
            variant="quiet"
            large
            onPress={() => leave(onBack)}
            testID="cancel-setup-code"
          />
        </>
      )}
    </Column>
  );
  return (
    <SwipeBack page={`setup-code-${page.name}`} onBack={back}>
      {content}
    </SwipeBack>
  );
}

export function Address({
  connection,
  onBack,
  gatewayLink,
  adding = false,
  onSubmitted,
}: {
  connection: ConnectionState;
  onBack: () => void;
  gatewayLink?: ReactNode;
  adding?: boolean;
  onSubmitted?: () => void;
}) {
  const { client, send, redact, gateways } = useRuntime();
  const [editedUrl, setEditedUrl] = useState<string | null>(null);
  const savedUrl = adding ? null : connection.gatewayUrl;
  const url = editedUrl ?? (savedUrl ? addressWords(savedUrl) : "");
  const [token, setToken] = useState("");
  const [submitError, setSubmitError] = useState<{ title: string; message: string } | null>(null);
  const submitting = useRef(false);
  const busy = !adding && addressAttemptInProgress(connection);
  const submit = async () => {
    if (submitting.current || (!adding && addressAttemptInProgress(client.state.connection)))
      return;
    const command = addressSubmission(savedUrl, editedUrl, token);
    if (!command) {
      setSubmitError(W.missingAddress);
      return;
    }
    submitting.current = true;
    setSubmitError(null);
    // The field is emptied before the screen changes: iOS offers to save what a
    // secure field holds when it goes, and this token is not one to keep there.
    setToken("");
    try {
      if (
        adding &&
        command.type === "connect" &&
        gateways.store.settings(validateGatewayUrl(command.url))
      )
        throw new Error("This gateway is already saved. Choose it in Gateways.");
      await send(
        command.type === "connect" && command.url === savedUrl
          ? { ...command, url: savedConnectAddress(savedUrl) }
          : command,
      );
      onSubmitted?.();
    } catch (error) {
      setSubmitError({
        title: failureTitle(null),
        message: redact(error instanceof Error ? error.message : String(error)),
      });
    } finally {
      submitting.current = false;
    }
  };
  const error = submitError
    ? { ...submitError, code: null }
    : !adding && connection.error
      ? errorFor(connection.error, connection.gatewayUrl, redact)
      : null;
  return (
    <Column testID="address" onAccessibilityEscape={onBack}>
      <Brand />
      <Txt accessibilityRole="header" weight="medium" style={{ textAlign: "center" }}>
        {W.connectTitle}
      </Txt>
      <Field
        testID="address-field"
        value={url}
        onChange={setEditedUrl}
        placeholder={W.address}
        label={W.address}
        onSubmit={submit}
      />
      {isCleartext(url) && <Cleartext />}
      <Field
        testID="token-field"
        value={token}
        onChange={setToken}
        placeholder={W.token}
        label={W.tokenLabel}
        secret
        onSubmit={submit}
      />
      {error && (
        <Failure
          title={error.title}
          message={error.message}
          code={error.code}
          onTryAgain={submit}
        />
      )}
      <Button
        label={busy ? W.connecting : W.connect}
        variant="primary"
        large
        disabled={busy}
        onPress={submit}
        testID="connect-button"
      />
      {(adding || !connection.gatewayUrl) && (
        <Button label="Back" variant="quiet" large onPress={onBack} testID="address-back" />
      )}
      {gatewayLink}
      <Txt size={S["text-sm"]} color="text-faint" style={{ textAlign: "center" }}>
        {W.hint}
      </Txt>
    </Column>
  );
}

/** That a ws: address off this device is not encrypted: said before connecting, never refused. */
export function Cleartext() {
  const { c } = useTheme();
  return (
    <View
      testID="cleartext"
      accessible
      accessibilityLabel={`${CLEARTEXT_WORDS.title}. ${CLEARTEXT_WORDS.body}`}
      style={{
        backgroundColor: c["warn-soft"],
        borderRadius: S["radius-md"],
        padding: S["space-3"],
        gap: S["space-1"],
      }}
    >
      <Txt weight="medium" size={S["text-md"]}>
        {CLEARTEXT_WORDS.title}
      </Txt>
      <Txt size={S["text-sm"]}>{CLEARTEXT_WORDS.body}</Txt>
    </View>
  );
}

/** Ticks twice a second for a countdown. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function StepGlyph({ state }: { state: "done" | "current" | "pending" }) {
  const { c } = useTheme();
  return (
    <View
      style={{
        width: 12,
        height: 12,
        borderRadius: 6,
        borderWidth: state === "pending" ? 1.6 : 0,
        borderColor: c["text-faint"],
        backgroundColor:
          state === "done" ? c["accent-line"] : state === "current" ? c.text : "transparent",
      }}
    />
  );
}

function Steps({
  connection,
  loadingBots,
  failed,
  pairingText,
}: {
  connection: ConnectionState;
  loadingBots: boolean;
  /** The attempt has stopped: no step is under way. */
  failed?: boolean;
  pairingText?: string;
}) {
  const { redact } = useRuntime();
  const now = useNow();
  return (
    <View accessibilityLabel={W.setupLabel} testID="setup-steps" style={{ gap: S["space-3"] }}>
      {setupSteps(connection, loadingBots, now, failed).map((step, index) => (
        <View
          key={index}
          testID={`setup-step-${index}`}
          accessible
          accessibilityLabel={redact(step.label ?? pairingText ?? W.waitingStep)}
          accessibilityState={{ selected: step.state === "current" }}
          style={{ flexDirection: "row", alignItems: "center", gap: S["space-3"] }}
        >
          {step.waiting ? <Dot tone="connecting" size={10} /> : <StepGlyph state={step.state} />}
          <Txt size={S["text-md"]} color={step.state === "pending" ? "text-faint" : "text"}>
            {redact(step.label ?? pairingText ?? W.waitingStep)}
          </Txt>
        </View>
      ))}
    </View>
  );
}

export function Setup({
  connection,
  discovery,
  onAnother,
  onNewCode,
  onCodeBack,
  codeProblem,
  onSavedGateway,
  gatewayLink,
}: {
  connection: ConnectionState;
  discovery: DiscoveryState;
  onAnother: () => void;
  onNewCode?: (() => void) | undefined;
  onCodeBack?: (() => void) | undefined;
  codeProblem?: SetupCodeProblem;
  onSavedGateway?: (() => void) | undefined;
  gatewayLink?: ReactNode;
}) {
  const { send, redact } = useRuntime();
  const loadingBots = connection.status === "connected" && discovery.status === "loading";
  const error = connection.error;
  const blocked = codeProblem === "switch-waiting" || codeProblem === "gateway-limit";
  const problem = codeProblem ?? setupCodeConnectionProblem(error?.code ?? "");
  const savedPairing = problem === "pairing-appeared";
  const showFailure = codeProblem !== undefined || (!loadingBots && error !== null);
  // A code works once, so its problem ends the attempt. An address nobody answered is dialled
  // again by itself until the connection stops.
  const stopped = codeProblem !== undefined || connection.status === "error";
  return (
    <Column testID="setup">
      <Brand />
      {!blocked && <Steps connection={connection} loadingBots={loadingBots} failed={stopped} />}
      {showFailure && (
        <Failure
          {...(codeProblem || onNewCode
            ? {
                title: failureTitle(error?.code),
                message: C.problems[problem],
              }
            : errorFor(error!, connection.gatewayUrl, redact))}
          {...(!onNewCode && { onTryAgain: () => void send({ type: "retry" }) })}
        />
      )}
      {savedPairing && onSavedGateway && (
        <EndCodeAttempt
          onEnded={onSavedGateway}
          label={C.savedGateway}
          testID="setup-saved-gateways"
        />
      )}
      {showFailure && onNewCode && !savedPairing && (
        <EndCodeAttempt onEnded={onNewCode} label={W.tryAgain} testID="try-again" />
      )}
      {onCodeBack ? (
        <EndCodeAttempt onEnded={onCodeBack} label="Back" testID="setup-back" />
      ) : (
        <UseAnotherGateway gatewayUrl={connection.gatewayUrl} onForgotten={onAnother} />
      )}
      {gatewayLink}
      <Foot>{footWords("connect", connection, HOST)}</Foot>
    </Column>
  );
}

export function Pairing({
  connection,
  onAnother,
  onCodeBack,
  gatewayLink,
}: {
  connection: ConnectionState;
  onAnother: () => void;
  onCodeBack?: (() => void) | undefined;
  gatewayLink?: ReactNode;
}) {
  const { send, redact } = useRuntime();
  const { c } = useTheme();
  const pairing = connection.pairing!;
  // A command that carries a known token is neither shown nor offered to copy.
  const command =
    pairing.approveCommand && redact(pairing.approveCommand) === pairing.approveCommand
      ? pairing.approveCommand
      : null;
  const scopes = pairingScopes(connection);
  const now = useNow();
  const [copiedCommand, setCopiedCommand] = useState<string | null>(null);
  const copied = command !== null && copiedCommand === command;
  const copy = async (command: string) => {
    await Clipboard.setStringAsync(command);
    setCopiedCommand(command);
  };
  const [checkStatus, setCheckStatus] = useState<"idle" | "checking" | "checked" | "failed">(
    "idle",
  );
  const pending = useRef(false);
  const check = async () => {
    if (pending.current) return;
    pending.current = true;
    setCheckStatus("checking");
    const result = await checkPairing(send);
    pending.current = false;
    setCheckStatus(result);
  };
  const checking = checkStatus === "checking";
  const checkFailed = checkStatus === "failed";
  const pairingText =
    checking || checkFailed
      ? W.waitingStep
      : `${checkStatus === "checked" ? W.notYet : W.waiting}${countdownWords(connection.retryAt, now)}`;
  return (
    <Column testID="pairing">
      {onCodeBack && <EndCodeAttempt onEnded={onCodeBack} label="Back" testID="pairing-back" />}
      <ClockRow style={{ gap: S["space-4"] }}>
        <Mark named />
        <Txt size={22} weight="strong" accessibilityRole="header" style={{ textAlign: "center" }}>
          {onCodeBack ? W.waitingStep : W.approveTitle}
        </Txt>
      </ClockRow>
      <Txt size={S["text-base"]} color="text-muted" style={{ textAlign: "center" }}>
        {redact(
          onCodeBack
            ? pairingGateway(connection)
            : pairingLede(connection.gatewayUrl, !checking && !checkFailed, connection.gatewayName),
        )}
      </Txt>
      {onCodeBack && pairing.code && (
        <>
          <Txt>{C.approval}</Txt>
          <Txt
            weight="strong"
            accessibilityLabel={spokenCode(redact(pairing.code))}
            testID="pairing-device-code"
          >
            {redact(pairing.code)}
          </Txt>
        </>
      )}
      {pairing.approveNote && (
        <Txt size={S["text-sm"]} color="text-muted" testID="approve-note">
          {redact(pairing.approveNote)}
        </Txt>
      )}
      {command && (
        <View style={{ gap: S["space-2"] }}>
          <View
            style={{
              backgroundColor: c["bg-inset"],
              borderRadius: S["radius-sm"],
              padding: S["space-3"],
            }}
          >
            <Txt
              testID="approve-command"
              selectable
              size={S["text-sm"]}
              style={{ fontFamily: FONTS.mono }}
            >
              {command}
            </Txt>
          </View>
          <Button label={W.copyApprove} onPress={() => void copy(command)} testID="copy-command" />
          <Txt
            testID="copy-status"
            accessibilityLiveRegion="polite"
            size={S["text-sm"]}
            color="text-muted"
          >
            {copied ? W.copied : ""}
          </Txt>
        </View>
      )}
      <Steps connection={connection} loadingBots={false} pairingText={pairingText} />
      <View
        accessibilityLabel={W.scopesLabel}
        testID="scopes"
        style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] }}
      >
        {scopes.asked.map((scope) => (
          <View
            key={scope}
            testID={`scope-${scope}`}
            accessible
            accessibilityLabel={scopeWords(scope)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              gap: S["space-2"],
              backgroundColor: c["bg-bubble"],
              borderRadius: 999,
              paddingHorizontal: S["space-3"],
              paddingVertical: 6,
            }}
          >
            <EyeIcon color={c["text-muted"]} />
            <Txt size={S["text-md"]}>{scopeWords(scope)}</Txt>
          </View>
        ))}
      </View>
      {scopes.echoed && (
        <Txt testID="scopes-differ" size={S["text-sm"]} color="warn">
          {redact(scopesDifferWords(scopes.echoed))}
        </Txt>
      )}
      {checkFailed && (
        <Failure testID="pairing-check-error" title={W.checkFailed} message={W.checkAgain} />
      )}
      <Button
        label={checking ? W.checking : W.checkNow}
        large
        disabled={checking}
        busy={checking}
        onPress={() => void check()}
        testID="check-now"
      />
      {!onCodeBack && (
        <UseAnotherGateway gatewayUrl={connection.gatewayUrl} onForgotten={onAnother} />
      )}
      {gatewayLink}
      <Foot>{redact(footWords("pairing", connection, HOST))}</Foot>
    </Column>
  );
}

export function Protocol({
  connection,
  error,
  onAnother,
  onNewCode,
  onCodeBack,
  gatewayLink,
  machine,
}: {
  connection: ConnectionState;
  error: ConnectionError;
  onAnother?: (() => void) | undefined;
  onNewCode?: (() => void) | undefined;
  onCodeBack?: (() => void) | undefined;
  gatewayLink?: ReactNode;
  /** On the engine, the machine's name: this iPhone and it are on different versions. */
  machine?: string;
}) {
  const { send, redact } = useRuntime();
  const retrying = connection.status === "connecting" || connection.status === "reconnecting";
  return (
    <Column testID="protocol-notice">
      <ClockRow style={{ gap: S["space-4"] }}>
        <Mark named />
        <Txt size={22} weight="strong" accessibilityRole="header" style={{ textAlign: "center" }}>
          {machine === undefined ? W.protocolTitle : EC.versions(machine)}
        </Txt>
      </ClockRow>
      <Txt
        testID="protocol-lede"
        size={S["text-base"]}
        color="text-muted"
        style={{ textAlign: "center" }}
      >
        {machine === undefined ? redact(protocolLede(connection, error.protocol)) : EC.versionsLine}
      </Txt>
      {onNewCode ? (
        <EndCodeAttempt onEnded={onNewCode} label={W.tryAgain} testID="protocol-retry" />
      ) : (
        <Button
          label={machine !== undefined ? W.tryAgain : retrying ? W.retrying : W.retry}
          {...(machine !== undefined && { variant: "primary" as const })}
          large
          busy={retrying}
          onPress={() => {
            if (!retrying) void send({ type: "retry" });
          }}
          testID="protocol-retry"
        />
      )}
      {onCodeBack ? (
        <EndCodeAttempt onEnded={onCodeBack} label="Back" testID="protocol-back" />
      ) : machine !== undefined ? (
        onAnother && <UseAnotherMachine onPress={onAnother} />
      ) : (
        onAnother && (
          <UseAnotherGateway
            gatewayUrl={connection.gatewayUrl}
            label={W.chooseAnother}
            onForgotten={onAnother}
            testID="choose-another"
          />
        )
      )}
      {gatewayLink}
      <Foot>{redact(footWords("protocol", connection, HOST, machine))}</Foot>
    </Column>
  );
}

// The connection screens (visual-language.md, section 10, at phone size): the
// welcome and setup-code screens, the engine's connecting and can't-reach screens,
// the notice for an engine on another version, and the ended session. The row of
// creatures stands at the foot.

import type { ConnectionState, JoinWait } from "@clawtrate/core";
import { ENSEMBLE, showEnsemble } from "../presentation/ensemble.ts";
import {
  breakableAddress,
  CLEARTEXT_WORDS,
  codeProblemWords,
  CONNECT_WORDS as W,
  ENGINE_CODE_WORDS as E,
  ENGINE_CONNECT_WORDS as EC,
  footWords,
  JOIN_WORDS as J,
  PRIVACY_POLICY,
  PRODUCT_NAME,
  SETUP_CODE_WORDS as C,
  shownCommand,
  SLOGAN,
} from "../presentation/connect-words.ts";
import { MACHINE_WORDS as M, overTailscale } from "../presentation/gateway-state.ts";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import {
  AppState,
  Image,
  Linking,
  ScrollView,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";

import MARK from "../../assets/logo-mark.png";
import { Creature } from "../components/Creature.tsx";
import { BackIcon } from "../components/icons.tsx";
import { KeyboardPadding } from "../components/KeyboardPadding.tsx";
import { SwipeBack } from "../components/SwipeBack.tsx";
import { HEADER_FONT_SCALE_LIMIT } from "../components/Top.tsx";
import {
  Button,
  PageTitle,
  PhoneSettings,
  RoundButton,
  Txt,
  useSpoken,
} from "../components/ui.tsx";
import { APP_VERSION, SetupCodeScanner } from "../host/index.ts";
import {
  inspectSetupCode,
  setupCodeSelection,
  type SetupCodeProblem,
  type SetupCodeSource,
} from "../engine-join.ts";
import { dismissSheet, showSheet } from "../system-sheet.ts";
import { useRuntime } from "../runtime.ts";
import type { EngineLink } from "../engine-link.ts";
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
            <ScreenContent>
              <ClockRow style={{ paddingHorizontal: S["space-4"], paddingTop: S["space-3"] }}>
                {header}
              </ClockRow>
            </ScreenContent>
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
      centred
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

function PrivacyLink() {
  return (
    <Txt
      testID="privacy-policy"
      size={S["text-sm"]}
      color="accent"
      accessibilityRole="link"
      style={{ textAlign: "center", textDecorationLine: "underline" }}
      onPress={() => void Linking.openURL(PRIVACY_POLICY.url).catch(() => {})}
    >
      {PRIVACY_POLICY.label}
    </Txt>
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

/** A failure. */
function Failure({
  testID = "connect-error",
  title,
  message,
}: {
  testID?: string;
  title: string;
  message: string;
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
    </View>
  );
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
  const { drafts, engineSession, openApps } = useRuntime();
  const { scheme } = useTheme();
  const [status, setStatus] = useState<"idle" | "forgetting" | "failed">("idle");
  const sheet = useRef({});
  useEffect(() => {
    return () => {
      dismissSheet(sheet.current);
      sheet.current = {};
    };
  }, [engineSession]);
  if (!engineSession) return null;
  const forget = async () => {
    setStatus("forgetting");
    try {
      // Once forgotten, the app is back on its welcome screen and this button is gone.
      await engineSession.forget();
    } catch {
      setStatus("failed");
    }
  };
  const forgetting = status === "forgetting";
  const confirm = async () => {
    const owner = (sheet.current = {});
    const [unsent, entries] = await Promise.all([drafts.unsent(), openApps.waitingEntries()]);
    if (owner !== sheet.current) return;
    showSheet(
      owner,
      {
        title: (destructive ? M.forgetTitle : E.forgetTitle)(computer),
        message:
          (destructive ? M.forgetMessage(computer) : E.forgetMessage) +
          E.forgetTyped(unsent, entries),
        options: [E.forgetChoice, "Cancel"],
        destructiveButtonIndex: 0,
        cancelButtonIndex: 1,
        userInterfaceStyle: scheme,
      },
      (choice) => {
        if (choice === 0) void forget();
      },
    );
  };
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
  useSpoken(cantReach && `${EC.cantReach(name)} ${EC.cantReachLine}`);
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
export function SessionEnded({
  computer,
  onScan,
  onAnother,
}: {
  computer: string;
  onScan: () => void;
  /** With another computer saved: its bots, also while this one's session can't be deleted. */
  onAnother?: (() => void) | undefined;
}) {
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
      {onAnother && <UseAnotherMachine onPress={onAnother} />}
      <ForgetComputer computer={computer} />
    </Column>
  );
}

export function Welcome({
  onCode,
  onBack,
  onSample,
}: {
  onCode: (source: SetupCodeSource) => void;
  /** Connecting another machine than the one in use: Back returns to it. */
  onBack?: (() => void) | undefined;
  onSample?: (() => void) | undefined;
}) {
  const { c } = useTheme();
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
        {onBack ? EC.anotherTitle : C.title}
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
        {C.hint}
      </Txt>
      {!onBack && (
        <Txt
          testID="get-mac"
          size={S["text-sm"]}
          color="text-muted"
          style={{ textAlign: "center" }}
        >
          {C.getMac}
          <Txt
            size={S["text-sm"]}
            color="accent"
            accessibilityRole="link"
            style={{ textDecorationLine: "underline" }}
            onPress={() => void Linking.openURL(C.macDownload).catch(() => {})}
            testID="get-mac-link"
          >
            {C.macSite}
          </Txt>
          .
        </Txt>
      )}
      {onSample && (
        <View style={{ gap: S["space-1"] }}>
          <Button label="Try sample bots" large onPress={onSample} testID="try-sample-bots" />
          <Txt size={S["text-sm"]} color="text-muted" style={{ textAlign: "center" }}>
            {C.sampleNote}
          </Txt>
        </View>
      )}
      <View style={{ gap: S["space-1"] }}>
        <PrivacyLink />
        <Foot>{`${PRODUCT_NAME} ${APP_VERSION}`}</Foot>
      </View>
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
  const { c } = useTheme();
  return (
    <TextInput
      testID={testID}
      accessibilityLabel={label}
      value={value}
      onChangeText={onChange}
      placeholder={placeholder}
      placeholderTextColor={c["text-faint"]}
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

async function copyCommand(command: string): Promise<void> {
  const { copyAndSay } = await import("./SelectText.tsx");
  await copyAndSay(command, J.copied);
}

const NOT_ENDED = "Could not end setup. Try again.";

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
  useSpoken(status === "failed" && NOT_ENDED);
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
      {status === "failed" && <Txt accessibilityRole="alert">{NOT_ENDED}</Txt>}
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
    }
  | { name: "review"; from: SetupCodeSource; url: string; expiresAtMs: number; engine: EngineLink }
  /** With `join` once the engine holds the code until a yes from a device already connected. */
  | { name: "connecting"; join?: JoinWait };

export function SetupCodeEntry({
  source,
  onBack,
  onSwipeCancel,
}: {
  source: SetupCodeSource;
  onBack: () => void;
  onSwipeCancel?: () => void;
}) {
  const { setupCodes } = useRuntime();
  const { c } = useTheme();
  const [page, setPage] = useState<CodePage>(
    source === "scan" ? { name: "scan" } : { name: "paste" },
  );
  const [value, setValue] = useState("");
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  useSpoken(
    page.name === "scan" && scanNotice,
    page.name === "paste" && page.note,
    page.name === "paste" && page.problem && codeProblemWords(page.problem, page.engineHost),
    page.name === "connecting" && (page.join ? J.waiting : W.connecting),
  );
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
      } else showPage({ name: "paste", problem: found.problem });
    } else if (selection.choose(found.review)) {
      const { url, expiresAtMs, engine } = found.review;
      showPage({ name: "review", from, url, expiresAtMs, engine });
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
    showPage({ name: page.name === "review" ? page.from : source });
  };
  const leave = (next: () => void) => {
    scanning.current = false;
    selection.clear();
    setValue("");
    next();
  };
  const connect = async () => {
    // A code fails on this page, in the engine's words.
    if (page.name !== "review") return;
    const engineHost = page.engine.host;
    const found = selection.take(Date.now());
    if (!found) return;
    if ("problem" in found) {
      showPage({ name: "paste", problem: found.problem, engineHost });
      return;
    }
    showPage({ name: "connecting" });
    let problem: Awaited<ReturnType<typeof found.review.redeem>>;
    try {
      problem = await found.review.redeem((join) => {
        if (mounted.current) showPage({ name: "connecting", join });
      });
    } catch {
      problem = "failed";
    }
    // Joined, the app is on the engine's session and this page is gone.
    if (problem && problem !== "paired" && mounted.current)
      showPage({ name: "paste", problem, engineHost });
  };

  if (page.name === "connecting") {
    const command = page.join?.command;
    const connecting = page.join ? (
      <Column testID="setup-code-waiting">
        <Txt accessibilityRole="header">{J.waiting}</Txt>
        {command !== undefined && (
          <>
            <Txt color="text-muted">{J.noOther}</Txt>
            <Txt
              testID="setup-code-command"
              accessibilityLabel={command}
              style={{ fontFamily: FONTS.mono }}
            >
              {shownCommand(command)}
            </Txt>
            <Button label={J.copy} large onPress={() => void copyCommand(command)} />
          </>
        )}
        <EndCodeAttempt label={J.cancel} testID="setup-code-waiting-cancel" onEnded={onBack} />
      </Column>
    ) : (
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

  // The engine's host is drawn as its link was read.
  const address = page.name === "review" ? page.engine.host : null;
  const here = page.name === "review" && page.engine.loopback;
  const back = page.name === "review" ? restart : () => leave(onBack);
  const scanPage = page.name === "scan";
  const content = (
    <Column
      testID={`setup-code-${page.name}`}
      onAccessibilityEscape={back}
      header={
        !scanPage && (
          <RoundButton label="Back" onPress={back} testID="setup-code-back">
            <BackIcon color={c.text} />
          </RoundButton>
        )
      }
    >
      {scanPage && (
        <Button label="Back" variant="quiet" large onPress={back} testID="setup-code-back" />
      )}
      <Txt
        accessibilityRole="header"
        weight="strong"
        size={S["text-title"]}
        maxFontSizeMultiplier={HEADER_FONT_SCALE_LIMIT}
        style={!scanPage && { textAlign: "center" }}
      >
        {address ? C.connectTo : page.name === "scan" ? C.scan : C.paste}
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
            <Txt
              accessibilityRole="alert"
              testID="setup-code-camera-note"
              style={{ textAlign: "center" }}
            >
              {page.note}
            </Txt>
          )}
          {page.note === C.cameraOff && (
            // A code already typed stays: only an empty page goes back to look at the camera.
            <View style={{ flexDirection: "row", justifyContent: "center" }}>
              <PhoneSettings onReturn={() => value === "" && showPage({ name: "scan" })} />
            </View>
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
            <Txt
              accessibilityRole="alert"
              testID="setup-code-problem"
              style={{ textAlign: "center" }}
            >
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
        </>
      )}
      {page.name === "review" && address && (
        <>
          <Txt
            testID="setup-code-address"
            accessibilityLabel={(here ? C.addressHere : C.address)(address)}
            color="text-muted"
            style={{ textAlign: "center" }}
          >
            {(here ? C.addressHere : C.address)(breakableAddress(address))}
          </Txt>
          <View style={{ gap: S["space-2"] }}>
            <Txt style={{ textAlign: "center" }}>{C.destination}</Txt>
            <Txt testID="setup-code-sharing" style={{ textAlign: "center" }}>
              {C.sharing}
            </Txt>
            <PrivacyLink />
          </View>
          <Button
            label={C.connect}
            variant="primary"
            large
            onPress={() => void connect()}
            testID="connect-setup-code"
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

/** This iPhone and the engine's machine are on different versions. */
export function Protocol({
  connection,
  onAnother,
  machine,
}: {
  connection: ConnectionState;
  onAnother?: (() => void) | undefined;
  /** The machine's name. */
  machine: string;
}) {
  const { send, redact } = useRuntime();
  const retrying = connection.status === "connecting" || connection.status === "reconnecting";
  return (
    <Column testID="protocol-notice">
      <ClockRow centred style={{ gap: S["space-4"] }}>
        <Mark named />
        <Txt size={22} weight="strong" accessibilityRole="header" style={{ textAlign: "center" }}>
          {EC.versions(machine)}
        </Txt>
      </ClockRow>
      <Txt
        testID="protocol-lede"
        size={S["text-base"]}
        color="text-muted"
        style={{ textAlign: "center" }}
      >
        {EC.versionsLine}
      </Txt>
      <Button
        label={W.tryAgain}
        variant="primary"
        large
        busy={retrying}
        onPress={() => {
          if (!retrying) void send({ type: "retry" });
        }}
        testID="protocol-retry"
      />
      {onAnother && <UseAnotherMachine onPress={onAnother} />}
      <Foot>{redact(footWords(connection, HOST, machine))}</Foot>
    </Column>
  );
}

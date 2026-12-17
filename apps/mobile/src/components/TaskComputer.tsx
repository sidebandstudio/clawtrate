import {
  computerWorking,
  MAX_SIGN_IN_BYTES,
  noDesktop,
  utf8Bytes,
  type ClawtrateState,
  type DesktopPane,
  type GatewayStamp,
} from "@clawtrate/core";
import * as Haptics from "expo-haptics";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentRef,
  type ReactNode,
} from "react";
import {
  Animated,
  AppState,
  Easing,
  Keyboard,
  Pressable,
  StyleSheet,
  TextInput,
  useWindowDimensions,
  View,
  type LayoutRectangle,
} from "react-native";
import { ClockRow, ScreenFrame, type ScreenPane } from "./ScreenFrame.tsx";
import { useView } from "../../../../packages/ui/src/actions/view-state.ts";
import { gatewayTitle } from "../../../../packages/ui/src/format.ts";
import {
  DESKTOP_WORDS,
  desktopAccountLabel,
} from "../../../../packages/ui/src/work/desktop-words.ts";
import { ACCESS_WORDS } from "../presentation/access.ts";
import { useRuntime, type Runtime } from "../runtime.ts";
import { fileConnection } from "../task-files.ts";
import { FONTS, S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { Access } from "./Access.tsx";
import type { DesktopKeys } from "./DesktopPicture.tsx";
import { KeyboardIcon } from "./icons.tsx";
import { useInFront, useReduceMotion } from "./motion.ts";
import { StateValue } from "./NameValueRow.tsx";
import { Button, Txt, type DotTone } from "./ui.tsx";

const DesktopPicture = lazy(() => import("./DesktopPicture.tsx"));
const ease = () => Easing.out(Easing.cubic);
const FIRST_FRAME_MS = 15_000;

const words: Record<DesktopPane["status"], string> = {
  unknown: "",
  checking: "Checking",
  off: DESKTOP_WORDS.off,
  "setting-up": DESKTOP_WORDS.settingUp,
  "sign-in": DESKTOP_WORDS.needsLogin,
  connecting: "Connecting",
  live: "Awake",
  unreachable: "Can't reach it",
  "needs-admin": ACCESS_WORDS.adminNeeded,
  "read-only": "Read-only",
  "same-computer": "",
};

function StateWord({ word, reduce, tone }: { word: string; reduce: boolean; tone?: DotTone }) {
  const [opacity] = useState(() => new Animated.Value(reduce ? 1 : 0));
  useEffect(() => {
    if (reduce) {
      opacity.setValue(1);
      return;
    }
    const fade = Animated.timing(opacity, {
      toValue: 1,
      duration: 150,
      easing: ease(),
      useNativeDriver: true,
    });
    fade.start();
    return () => fade.stop();
  }, [opacity, reduce]);
  return (
    <Animated.View style={{ opacity }}>
      {tone ? (
        <StateValue
          state={{ label: word, tone }}
          valueProps={{ testID: "phone-computer-state" }}
          gap={S["space-1"]}
        />
      ) : (
        <Txt size={S["text-sm"]} color="text-muted" testID="phone-computer-state">
          {word}
        </Txt>
      )}
    </Animated.View>
  );
}

function SignIn({
  name,
  asks,
  refused,
  stack,
  submit,
  defer,
}: {
  name: string;
  asks: DesktopPane["asks"];
  refused: boolean;
  stack: boolean;
  submit: (username: string, password: string) => void;
  defer: () => void;
}) {
  const { c, scheme } = useTheme();
  const username = useRef("");
  const password = useRef("");
  const [tooLong, setTooLong] = useState(false);
  const pass = useRef<ComponentRef<typeof TextInput>>(null);
  const nameInput = useRef<ComponentRef<typeof TextInput>>(null);
  const signIn = () => {
    const account = username.current.trim();
    const secret = password.current;
    if (!secret || (asks === "account" && !account)) return;
    const long = [account, secret].some((text) => utf8Bytes(text).length > MAX_SIGN_IN_BYTES);
    setTooLong(long);
    if (long) return;
    nameInput.current?.clear();
    pass.current?.clear();
    username.current = "";
    password.current = "";
    Keyboard.dismiss();
    submit(account, secret);
  };
  const field = [
    styles.field,
    { borderColor: c.border, color: c.text, backgroundColor: c["bg-inset"] },
  ];
  const accountLabel = desktopAccountLabel(name);
  return (
    <View style={styles.form}>
      <Txt color="text-muted" testID="phone-computer-sign-in-why">
        {asks === "account"
          ? `${name} asks for a login before it shares its screen.`
          : `${name} asks for its screen-sharing password before it shares its screen.`}
      </Txt>
      {asks === "account" && (
        <View style={styles.fieldGroup}>
          <Txt size={S["text-sm"]} testID="phone-computer-name-label">
            {accountLabel}
          </Txt>
          <TextInput
            ref={nameInput}
            testID="phone-computer-name"
            accessibilityLabel={accountLabel}
            placeholder={DESKTOP_WORDS.accountHint}
            placeholderTextColor={c["text-faint"]}
            autoCapitalize="none"
            autoCorrect={false}
            spellCheck={false}
            keyboardAppearance={scheme}
            returnKeyType="next"
            onChangeText={(text) => {
              username.current = text;
              setTooLong(false);
            }}
            onSubmitEditing={() => pass.current?.focus()}
            style={field}
          />
        </View>
      )}
      <View style={styles.fieldGroup}>
        <Txt size={S["text-sm"]} testID="phone-computer-password-label">
          {DESKTOP_WORDS.password}
        </Txt>
        <TextInput
          ref={pass}
          testID="phone-computer-password"
          accessibilityLabel={DESKTOP_WORDS.password}
          autoCapitalize="none"
          autoCorrect={false}
          spellCheck={false}
          keyboardAppearance={scheme}
          secureTextEntry
          returnKeyType="go"
          onChangeText={(text) => {
            password.current = text;
            setTooLong(false);
          }}
          onSubmitEditing={signIn}
          style={field}
        />
      </View>
      {refused && (
        <Txt color="danger" accessibilityRole="alert" testID="phone-computer-refused">
          {asks === "account" ? DESKTOP_WORDS.accountRefused : "That password wasn't accepted."}
        </Txt>
      )}
      {tooLong && <Txt color="danger">Name or password is too long</Txt>}
      <View style={[styles.formFoot, stack && styles.stackedFoot]}>
        <Button
          label={DESKTOP_WORDS.notNow}
          testID="phone-computer-not-now"
          onPress={() => {
            Keyboard.dismiss();
            defer();
          }}
          variant="quiet"
          style={styles.formButton}
        />
        <Button
          label={DESKTOP_WORDS.signIn}
          testID="phone-computer-sign-in"
          onPress={signIn}
          variant="primary"
          style={[styles.formButton, stack && styles.trailingButton]}
        />
      </View>
    </View>
  );
}

function ModePill({
  control,
  live,
  reduce,
  watch,
  take,
}: {
  control: boolean;
  live: boolean;
  reduce: boolean;
  watch: () => void;
  take: () => void;
}) {
  const { c } = useTheme();
  const [width, setWidth] = useState(0);
  // Ticks for the person's own switch, not for the engine moving control on its own.
  const tick = () => void Haptics.selectionAsync().catch(() => {});
  const [position] = useState(() => new Animated.Value(control ? 1 : 0));
  useEffect(() => {
    const next = control ? 1 : 0;
    if (reduce) {
      position.setValue(next);
      return;
    }
    const slide = Animated.timing(position, {
      toValue: next,
      duration: 180,
      easing: ease(),
      useNativeDriver: true,
    });
    slide.start();
    return () => slide.stop();
  }, [control, position, reduce]);
  const bounds = Math.max(0, width / 2 - 4);
  // Keep both labels whole at accessibility text sizes on the smallest phone.
  const label = {
    numberOfLines: 1,
    maxFontSizeMultiplier: 2,
    adjustsFontSizeToFit: true,
    style: styles.segmentText,
  };
  return (
    <View
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      style={[styles.pill, { backgroundColor: c["bg-raised"], borderColor: c["border-strong"] }]}
    >
      <Animated.View
        pointerEvents="none"
        style={[
          styles.mark,
          {
            width: bounds,
            backgroundColor: c["bg-selected"],
            transform: [
              {
                translateX: position.interpolate({ inputRange: [0, 1], outputRange: [0, bounds] }),
              },
            ],
          },
        ]}
      />
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: !control }}
        onPress={() => {
          if (control) tick();
          watch();
        }}
        testID="phone-computer-watching"
        style={styles.segment}
      >
        <Txt size={S["text-sm"]} weight="medium" {...label}>
          Watching
        </Txt>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: control, disabled: !live }}
        accessibilityHint={control ? "Opens the keyboard" : undefined}
        disabled={!live}
        onPress={() => {
          if (!control) tick();
          take();
        }}
        testID="phone-computer-control"
        style={styles.segment}
      >
        <Txt size={S["text-sm"]} weight="medium" color={live ? "text" : "text-faint"} {...label}>
          Take control
        </Txt>
        {control && <KeyboardIcon color={c["text-muted"]} />}
      </Pressable>
    </View>
  );
}

function drawBetween(from: LayoutRectangle, to: LayoutRectangle) {
  return {
    dx: from.x - to.x,
    dy: from.y - to.y,
    sx: from.width / to.width,
    sy: from.height / to.height,
  };
}

type TaskComputerProps = {
  state: ClawtrateState;
  opened: GatewayStamp;
  taskKey: string;
  onExpanded: (full: boolean) => void;
  pane?: ScreenPane | undefined;
  children: (row: ReactNode, signIn: ReactNode, scrollRow: boolean) => ReactNode;
};

/** On an engine the task has no computer: its page draws without the row. */
export function TaskComputer(props: TaskComputerProps) {
  const { engine } = useRuntime();
  return engine ? props.children(null, null, false) : <Computer {...props} />;
}

function Computer({
  state,
  opened,
  taskKey,
  onExpanded,
  pane: screenPane,
  children,
}: TaskComputerProps) {
  const { c, scheme } = useTheme();
  const { send, session, client, redact } = useRuntime();
  const stack = stacked(useWindowDimensions().fontScale);
  const reduce = useReduceMotion(true);
  const inFront = useInFront(true);
  const online = fileConnection(state, opened) !== null;
  const current = () => fileConnection(client.store.get(), opened) !== null;
  const advertised = state.computer?.desktop === true;
  const viewer = session?.computerViewer?.();
  const pane = viewer ? state.computer?.panes[viewer] : undefined;
  const [expanded, setExpanded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [painted, setPainted] = useState(0);
  const desktop = pane?.key === taskKey ? pane.desktop : noDesktop;
  const { n, control } = desktop;
  const stoppedInput = useRef(0);
  const [released, setReleased] = useState(0);
  const controlling = control && released !== n;
  const allowWrite = useCallback(
    (observer: number) => AppState.currentState === "active" && stoppedInput.current !== observer,
    [],
  );
  const status = failed ? "unreachable" : desktop.status;
  // Keep the choice when a file opens or Task Details closes, for this task and gateway.
  const [notNow, setNotNow] = useView<boolean>(
    taskKey,
    JSON.stringify(["desktop-sign-in", opened.gatewayId, opened.target]),
    false,
  );
  const open = inFront && online && (status === "connecting" || status === "live") && n !== 0;
  const live = open && status === "live" && painted === n;
  const stage = useRef<ComponentRef<typeof View>>(null);
  const anchor = useRef<ComponentRef<typeof View>>(null);
  const keys = useRef<DesktopKeys>(null);
  const keyboard = useRef<ComponentRef<typeof TextInput>>(null);
  const typed = useRef("");
  const [frame, setFrame] = useState<LayoutRectangle | null>(null);
  const [thumb, setThumb] = useState<LayoutRectangle | null>(null);
  const [transition, setTransition] = useState<ReturnType<typeof drawBetween> | null>(null);
  const [progress] = useState(() => new Animated.Value(1));
  const full = expanded && open;
  if (expanded && !open) {
    setExpanded(false);
    setTransition(null);
  }

  const command = (value: Parameters<Runtime["send"]>[0]) => {
    if (current()) void send(value).catch(() => {});
  };

  useLayoutEffect(() => {
    if (!online || !advertised) return;
    let active = true;
    let shown = false;
    const leave = () => {
      if (!shown) return;
      shown = false;
      void send({ type: "computerLeave" }).catch(() => {});
    };
    const show = (appState: string | null) => {
      if (!active) return;
      if (appState !== "active") {
        leave();
      } else if (!shown && fileConnection(client.store.get(), opened) !== null) {
        shown = true;
        void send({ type: "computerShow", key: taskKey }).catch(() => {});
      }
    };
    const subscription = AppState.addEventListener("change", show);
    // The chat's hold can arrive after its details, in the same render.
    void Promise.resolve().then(() => show(AppState.currentState ?? null));
    return () => {
      active = false;
      subscription.remove();
      leave();
    };
  }, [advertised, client, online, opened, send, session, taskKey]);

  const measureThumb = useCallback(() => {
    if (stage.current)
      anchor.current?.measureLayout(stage.current, (x, y, width, height) => {
        setThumb({ x, y, width, height });
      });
  }, []);

  const changeSize = (next: boolean) => {
    if (frame && thumb && !reduce) {
      progress.setValue(0);
      setTransition(drawBetween(next ? thumb : frame, next ? frame : thumb));
    }
    setExpanded(next);
  };
  useLayoutEffect(() => {
    if (!transition) return;
    if (reduce) {
      progress.setValue(1);
      return;
    }
    const grow = Animated.timing(progress, {
      toValue: 1,
      duration: 220,
      easing: ease(),
      useNativeDriver: true,
    });
    grow.start();
    return () => grow.stop();
  }, [progress, reduce, transition]);

  useLayoutEffect(() => {
    onExpanded(full);
    if (full) return () => Keyboard.dismiss();
  }, [full, onExpanded]);

  const watch = () => {
    if (!controlling) return;
    // A WebView message can arrive before React redraws or the host closes this observer.
    stoppedInput.current = n;
    setReleased(n);
    keyboard.current?.blur();
    command({ type: "desktopControl", control: false });
  };
  const back = () => {
    watch();
    changeSize(false);
  };
  const failedPicture = useCallback(() => {
    // An older read ends when its observer is replaced. Only a failure of the current decoder
    // closes the current observer.
    const active = client.store.get().computer?.panes[viewer ?? ""]?.desktop;
    if (active?.n !== n || (active.status !== "connecting" && active.status !== "live")) return;
    setFailed(true);
    void send({ type: "computerLeave" }).catch(() => {});
  }, [client, n, send, viewer]);
  const waitingForFrame = open && painted !== n;
  useEffect(() => {
    if (!waitingForFrame) return;
    const timeout = setTimeout(failedPicture, FIRST_FRAME_MS);
    return () => clearTimeout(timeout);
  }, [failedPicture, waitingForFrame]);

  const word =
    status === "sign-in" && notNow
      ? DESKTOP_WORDS.notSignedIn
      : computerWorking(state.transcripts) && (live || status === "same-computer")
        ? "Working"
        : status === "live" && !live
          ? words.connecting
          : words[status];
  const expandable = status === "off" || (status === "sign-in" && notNow) || (live && !control);
  const name = redact(gatewayTitle(state.connection));
  const signingIn = online && advertised && status === "sign-in" && !notNow;
  const setupLine = status === "off" ? "Press to show this computer's screen here." : "";
  // Keep enough of Task Details scrollable when the access card grows with Dynamic Type.
  const scrollSetup = stack && (status === "off" || status === "needs-admin");
  const box = full ? frame : thumb;
  const transform = transition
    ? [
        {
          translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [transition.dx, 0] }),
        },
        {
          translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [transition.dy, 0] }),
        },
        { scaleX: progress.interpolate({ inputRange: [0, 1], outputRange: [transition.sx, 1] }) },
        { scaleY: progress.interpolate({ inputRange: [0, 1], outputRange: [transition.sy, 1] }) },
      ]
    : [];

  const row = online && advertised && (
    <View
      testID="phone-computer-row"
      onLayout={measureThumb}
      style={[styles.row, !scrollSetup && styles.fixedRow]}
    >
      <Pressable
        testID="phone-computer-open"
        accessible={expandable}
        accessibilityRole={expandable ? "button" : undefined}
        accessibilityLabel={[name, word, setupLine].filter(Boolean).join(", ")}
        disabled={!expandable}
        onPress={() => {
          if (status === "off") command({ type: "desktopSetUp" });
          else if (status === "sign-in") setNotNow(false);
          else changeSize(true);
        }}
        style={({ pressed }) => [
          styles.summary,
          {
            backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
            borderColor: c.border,
          },
        ]}
      >
        <View style={{ flex: 1 }}>
          <Txt weight="medium">{name}</Txt>
          {!!word && (
            <StateWord
              key={word}
              word={word}
              reduce={reduce}
              {...(word === words.live && { tone: "connected" })}
            />
          )}
          {setupLine && (
            <Txt size={S["text-sm"]} color="text-muted" testID="phone-computer-line">
              {setupLine}
            </Txt>
          )}
        </View>
        {open && (
          <View
            ref={anchor}
            collapsable={false}
            onLayout={measureThumb}
            style={[styles.thumb, { backgroundColor: c["bg-inset"] }]}
          />
        )}
      </Pressable>
      {status === "unreachable" && (
        <Button
          label="Retry"
          testID="phone-computer-retry"
          onPress={() => {
            if (failed) {
              setFailed(false);
              command({ type: "computerShow", key: taskKey });
            } else command({ type: "desktopRetry" });
          }}
        />
      )}
      {status === "needs-admin" && (
        <Access connection={state.connection} testID="phone-computer-access" need="admin" compact />
      )}
    </View>
  );

  return (
    <View
      ref={stage}
      collapsable={false}
      style={{ flex: 1 }}
      onLayout={({ nativeEvent }) => {
        const { width, height } = nativeEvent.layout;
        setFrame({ x: 0, y: 0, width, height });
        measureThumb();
      }}
    >
      <View
        style={{ flex: 1 }}
        accessibilityElementsHidden={full}
        pointerEvents={full ? "none" : "auto"}
      >
        {children(
          signingIn ? null : row,
          signingIn ? (
            <View
              testID="phone-computer-row"
              style={[
                styles.signInCard,
                { backgroundColor: c["bg-bubble"], borderColor: c.border },
              ]}
            >
              <View style={!stack && styles.signInHeader}>
                <Txt
                  weight="medium"
                  style={!stack && styles.signInName}
                  testID="phone-computer-card-name"
                >
                  {name}
                </Txt>
                <View style={!stack && styles.signInState}>
                  <StateWord key={word} word={word} reduce={reduce} tone="connecting" />
                </View>
              </View>
              <SignIn
                name={name}
                asks={desktop.asks}
                refused={desktop.refused}
                stack={stack}
                submit={(username, password) =>
                  command({ type: "desktopSignIn", username, password })
                }
                defer={() => setNotNow(true)}
              />
            </View>
          ) : null,
          scrollSetup,
        )}
      </View>
      {full && <View style={[StyleSheet.absoluteFill, { backgroundColor: c.bg }]} />}
      {open && box && (
        <Animated.View
          testID={full ? "phone-computer-picture" : "phone-computer-thumbnail"}
          pointerEvents={full ? "auto" : "none"}
          accessibilityElementsHidden={!full}
          style={[
            styles.picture,
            {
              left: box.x,
              top: box.y,
              width: box.width,
              height: box.height,
              backgroundColor: c["bg-inset"],
              borderRadius: full ? 0 : S["radius-sm"],
              transform,
            },
          ]}
        >
          <Suspense fallback={null}>
            <DesktopPicture
              n={n}
              watching={full && !controlling}
              control={full && controlling && live}
              allowWrite={allowWrite}
              keys={keys}
              onFrame={setPainted}
              onEnd={failedPicture}
            />
          </Suspense>
        </Animated.View>
      )}
      {full && (
        <ScreenFrame
          testID="phone-computer-full"
          pane={screenPane}
          accessibilityViewIsModal
          onAccessibilityEscape={back}
          pointerEvents="box-none"
          style={StyleSheet.absoluteFill}
        >
          <View pointerEvents="box-none" style={{ flex: 1 }}>
            <ClockRow pointerEvents="box-none" style={{ paddingHorizontal: 16, paddingTop: 8 }}>
              <Button
                label="Back"
                testID="phone-computer-back"
                onPress={back}
                style={{ alignSelf: "flex-end" }}
              />
            </ClockRow>
            <View pointerEvents="box-none" style={[styles.controls, { bottom: 12 }]}>
              <ModePill
                control={controlling}
                live={live && released !== n}
                reduce={reduce}
                watch={watch}
                take={() => {
                  if (controlling) keyboard.current?.focus();
                  else command({ type: "desktopControl", control: true });
                }}
              />
            </View>
            {controlling && live && (
              <TextInput
                ref={keyboard}
                testID="phone-computer-typing"
                accessibilityElementsHidden
                style={styles.keyboard}
                keyboardAppearance={scheme}
                autoCapitalize="none"
                autoCorrect={false}
                spellCheck={false}
                submitBehavior="submit"
                onFocus={() => {
                  typed.current = "";
                  keyboard.current?.clear();
                }}
                onSubmitEditing={() => keys.current?.key(0xff0d)}
                onKeyPress={({ nativeEvent }) => {
                  if (nativeEvent.key === "Backspace" && typed.current === "")
                    keys.current?.key(0xff08);
                }}
                onChangeText={(text) => {
                  // The iPhone keyboard can replace marked text when a person chooses a candidate.
                  const previous = Array.from(typed.current);
                  const next = Array.from(text);
                  let shared = 0;
                  while (shared < previous.length && previous[shared] === next[shared]) shared += 1;
                  for (let at = shared; at < previous.length; at += 1) keys.current?.key(0xff08);
                  typed.current = text;
                  for (const char of next.slice(shared)) {
                    const code = char.codePointAt(0)!;
                    keys.current?.key(code <= 0xff ? code : 0x01000000 + code);
                  }
                }}
              />
            )}
          </View>
        </ScreenFrame>
      )}
    </View>
  );
}

const styles = {
  row: { gap: S["space-2"] },
  fixedRow: { marginHorizontal: S["space-4"], marginBottom: S["space-3"] },
  summary: {
    minHeight: 60,
    flexDirection: "row",
    alignItems: "center",
    gap: S["space-3"],
    padding: S["space-3"],
    borderWidth: 1,
    borderRadius: S["radius-md"],
  },
  thumb: { width: 80, height: 50, borderRadius: S["radius-sm"] },
  picture: { position: "absolute", overflow: "hidden", transformOrigin: "top left" },
  signInCard: { padding: S["space-3"], borderWidth: 1, borderRadius: S["radius-md"] },
  signInHeader: { flexDirection: "row", alignItems: "flex-start", gap: S["space-2"] },
  signInName: { flex: 1 },
  signInState: { maxWidth: "45%", alignItems: "flex-end" },
  form: { marginTop: S["space-3"], gap: S["space-2"] },
  fieldGroup: { gap: S["space-1"] },
  formFoot: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    gap: S["space-2"],
  },
  formButton: { minHeight: 44 },
  stackedFoot: { flexDirection: "column", flexWrap: "nowrap" },
  trailingButton: { alignSelf: "flex-end" },
  field: {
    fontFamily: FONTS.regular,
    fontSize: S["text-base"],
    minHeight: TOUCH.taskRow,
    borderWidth: 1,
    borderRadius: S["radius-md"],
    paddingHorizontal: S["space-3"],
    paddingVertical: S["space-2"],
  },
  controls: { position: "absolute", left: 16, right: 16, alignItems: "center" },
  pill: {
    padding: 3,
    borderRadius: 24,
    borderWidth: 1,
    flexDirection: "row",
    width: "100%",
    maxWidth: 360,
  },
  mark: { position: "absolute", left: 3, top: 3, bottom: 3, borderRadius: 21 },
  segment: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: TOUCH.taskRow,
    flexDirection: "row",
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 4,
  },
  segmentText: { flexShrink: 1 },
  keyboard: { position: "absolute", top: 0, left: 0, width: 1, height: 1, opacity: 0 },
} as const;

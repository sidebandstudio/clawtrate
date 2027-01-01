// The app's few building blocks, in the design's tokens (visual-language.md,
// sections 3 and 4): text in one family and two weights, pill buttons, round
// icon buttons and the status dot.

import {
  Background,
  Text as UIText,
  TextField,
  type TextFieldProps,
  useNativeState,
} from "@expo/ui/swift-ui";
import {
  accessibilityHidden,
  buttonStyle,
  fixedSize,
  foregroundStyle,
  lineLimit,
  onAppear,
  onGeometryChange,
  tint,
} from "@expo/ui/swift-ui/modifiers";
import {
  useEffect,
  useRef,
  useState,
  type ComponentProps,
  type ComponentRef,
  type ReactNode,
  type Ref,
} from "react";
import {
  AccessibilityInfo,
  AppState,
  type ColorValue,
  Keyboard,
  Linking,
  Pressable,
  Text,
  type ModalProps,
  useWindowDimensions,
  View,
  type StyleProp,
  type TextProps,
  type TextStyle,
  type ViewStyle,
} from "react-native";
import { keyboardNow } from "../keyboard-now.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { DARK, LIGHT, type ColorToken, type Palette } from "../theme/tokens.ts";

/**
 * The ways a sheet may turn: whatever its window allows. A `Modal` that names none is upright only on
 * an iPhone, so a sheet opened on the open Duo held sideways turned the whole screen upright. Every
 * other window stays upright all the same (`ClawtrateOrientation`).
 */
export const SHEET_TURNS: ModalProps["supportedOrientations"] = ["portrait", "landscape"];

/**
 * The accent for a form's native controls, as one colour iOS draws in light or dark itself. A menu
 * picker keeps the tint it was made with, so given `c.accent` it stayed in the look the form opened
 * in when the appearance switched (#6033). The shape `DynamicColorIOS` makes, built by hand because
 * the tests' stand-ins for react-native have no `DynamicColorIOS`.
 */
export const NATIVE_ACCENT = {
  dynamic: { light: LIGHT.accent, dark: DARK.accent },
} as unknown as ColorValue;

/** Tell VoiceOver `words`, after what it is saying. */
export const say = (words: string) =>
  AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });

/**
 * VoiceOver hears each of `words` that wasn't there before: on iOS React Native speaks neither the
 * alert role nor a live region. Nothing for what stood there as the view appeared.
 */
export function useSpoken(...words: (string | null | undefined | false)[]) {
  const heard = useRef<readonly unknown[]>(words);
  useEffect(() => {
    for (const each of new Set(words)) if (each && !heard.current.includes(each)) say(each);
    heard.current = words;
  });
}

/** A fold's state for VoiceOver: React Native on iOS says "expanded", and nothing for a closed one. */
export const foldState = (open: boolean) => ({
  accessibilityState: { expanded: open },
  accessibilityValue: open ? undefined : { text: "collapsed" },
});

function useKeyboardTop(focused: boolean) {
  const [top, setTop] = useState<number>();
  useEffect(() => {
    if (!focused) return;
    // iOS includes the keyboard toolbar in the reported frame.
    const update = () => setTop(keyboardNow()?.screenY);
    update();
    const shown = Keyboard.addListener("keyboardWillShow", update);
    const changed = Keyboard.addListener("keyboardWillChangeFrame", update);
    const hidden = Keyboard.addListener("keyboardWillHide", update);
    return () => {
      shown.remove();
      changed.remove();
      hidden.remove();
    };
  }, [focused]);
  return focused ? top : undefined;
}

export function MultilineField({
  min,
  max,
  modifiers = [],
  ...props
}: Omit<TextFieldProps, "axis" | "onFocusChange" | "selection"> & {
  min: number;
  max: number;
}) {
  const [focused, onFocusChange] = useState(false);
  const keyboard = useKeyboardTop(focused);
  const [top, setTop] = useState(0);
  const [line, setLine] = useState(0);
  const lines =
    keyboard && line ? Math.max(1, Math.min(max, Math.floor((keyboard - top) / line))) : null;
  const limit = lineLimit(lines ? { min: lines, max: lines } : { min, max });
  const caret = useNativeState({ start: 0, end: 0 });
  const placed = useRef(false);
  // From iOS 18 the field has a selection, and SwiftUI starts an unset one after the first letter
  // when no tap placed it. It takes one only once on screen, and cuts one past the end to the end.
  const toEnd = onAppear(() => {
    if (placed.current) return;
    placed.current = true;
    caret.set({ start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER });
  });
  return (
    <Background alignment="top">
      <TextField
        {...props}
        axis="vertical"
        selection={caret}
        onFocusChange={onFocusChange}
        modifiers={[...modifiers, limit, toEnd]}
      />
      {/* Blank lines measure the native line spacing at this text size, independently of the field's own limit. */}
      <Background.Content>
        <UIText
          modifiers={[
            accessibilityHidden(),
            fixedSize(),
            onGeometryChange(({ y, height }) => {
              setTop(y);
              setLine(Math.round(height / max));
            }),
          ]}
        >
          {"\n".repeat(max - 1)}
        </UIText>
      </Background.Content>
    </Background>
  );
}

type Weight = "regular" | "medium" | "strong";

/** The design's line heights: 1.5 for reading text, 20 px for list lines. */
export const lineHeight = (size: number) =>
  Math.round(size * (size >= TOUCH.bodyText ? 1.4 : 1.45));

/** For text read from right to left: by themselves its lines follow the app's language, English. */
export const RIGHT_TO_LEFT = { direction: "rtl", writingDirection: "rtl" } as const;

export function Txt({
  size = S["text-base"],
  weight = "regular",
  color = "text",
  style,
  ...props
}: TextProps & {
  ref?: Ref<ComponentRef<typeof Text>>;
  size?: number;
  weight?: Weight;
  color?: ColorToken;
  style?: StyleProp<TextStyle>;
}) {
  const { c } = useTheme();
  return (
    <Text
      {...props}
      style={[
        {
          fontFamily: FONTS[weight],
          fontSize: size,
          color: c[color],
          lineHeight: lineHeight(size),
        },
        style,
      ]}
    />
  );
}

export function PageTitle(props: Parameters<typeof Txt>[0]) {
  return (
    <Txt
      accessibilityRole="header"
      size={22}
      weight="strong"
      maxFontSizeMultiplier={3}
      minimumFontScale={0.5}
      adjustsFontSizeToFit
      numberOfLines={1}
      {...props}
    />
  );
}

export function Choice({
  label,
  detail,
  selected,
  disabled = false,
  unavailable = false,
  selectedAccessory,
  onPress,
  testID,
}: {
  label: string;
  /** One grey line under the label, saying what the choice is. */
  detail?: string | undefined;
  selected: boolean;
  disabled?: boolean;
  unavailable?: boolean;
  selectedAccessory?: ReactNode;
  onPress: () => void;
  testID: string;
}) {
  const { c } = useTheme();
  const checkAtEnd = selectedAccessory !== undefined;
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      accessibilityLabel={
        unavailable ? `${label}, Not available` : detail ? `${label}, ${detail}` : label
      }
      disabled={disabled}
      onPress={() => onPress()}
      testID={testID}
      style={({ pressed }) => ({
        backgroundColor: pressed || selected ? c["bg-selected"] : c["bg-bubble"],
        paddingHorizontal: S["space-3"],
        paddingVertical: S["space-2"],
        minHeight: TOUCH.taskRow,
        borderRadius: S["radius-md"],
        justifyContent: "center",
      })}
    >
      <View style={checkAtEnd && { flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
        <Txt color={unavailable ? "text-muted" : "text"} style={checkAtEnd && { flex: 1 }}>
          {selected && !checkAtEnd ? "✓ " : ""}
          {label}
        </Txt>
        {selected && selectedAccessory}
      </View>
      {(unavailable || !!detail) && (
        <Txt size={S["text-sm"]} color="text-muted">
          {unavailable ? "Not available" : detail}
        </Txt>
      )}
    </Pressable>
  );
}

/**
 * A secondary button's line, drawn as an outline inside its edge: it takes no layout space, so a
 * button keeps its size in both themes. Transparent in dark, where the grey fill shows alone.
 */
export function secondaryLine(c: Palette): ViewStyle {
  return { outlineWidth: 1, outlineOffset: -1, outlineColor: c["button-line"] };
}

export const fieldStyle = (c: Palette) => ({
  borderRadius: S["radius-md"],
  backgroundColor: c["bg-inset"],
  color: c.text,
  fontFamily: FONTS.regular,
  fontSize: S["text-base"],
  padding: S["space-3"],
});

export type ButtonVariant = "primary" | "default" | "quiet";

/** A pill button. Disabled, it takes the raised fill and faint text, never a faded fill. */
export function Button({
  label,
  onPress,
  checked,
  variant = checked ? "primary" : "default",
  disabled = false,
  busy = false,
  large = false,
  small = false,
  spoken = label,
  labelProps,
  labelColor,
  hint,
  testID,
  ref,
  style,
  fill = "button-fill",
}: {
  label: string;
  onPress: () => void;
  /** A pill in a radio group. */
  checked?: boolean;
  variant?: ButtonVariant;
  /** An ordinary pill's fill at rest, for one on a surface that needs another. */
  fill?: "button-fill" | "bg";
  disabled?: boolean;
  /** Working on it: the label says so, and assistive technology hears it is busy. */
  busy?: boolean;
  large?: boolean;
  /** The small text size, for a pill inside a strip or a card. */
  small?: boolean;
  /** The accessible name, when the label alone doesn't say what it acts on. */
  spoken?: string;
  labelProps?: Pick<TextProps, "numberOfLines" | "maxFontSizeMultiplier">;
  labelColor?: ColorToken;
  hint?: string;
  testID?: string;
  ref?: Ref<ComponentRef<typeof Pressable>> | undefined;
  style?: StyleProp<ViewStyle>;
}) {
  const { c } = useTheme();
  const rest = disabled
    ? c["bg-bubble"]
    : variant === "primary"
      ? c["bg-inverse"]
      : variant === "default"
        ? c[fill]
        : "transparent";
  const text: ColorToken = disabled
    ? "text-faint"
    : variant === "primary"
      ? "text-inverse"
      : (labelColor ?? (variant === "quiet" ? "text-muted" : "text"));
  return (
    <Pressable
      ref={ref}
      accessibilityRole={checked === undefined ? "button" : "radio"}
      accessibilityLabel={spoken}
      accessibilityHint={hint}
      accessibilityState={{ disabled, busy, checked }}
      disabled={disabled}
      testID={testID}
      onPress={() => onPress()}
      style={({ pressed }) => [
        {
          minHeight: large ? TOUCH.large : TOUCH.roundButton,
          paddingHorizontal: small ? S["space-4"] : S["space-5"],
          borderRadius: 999,
          // Solid: a translucent press composites to nearly the dark grey on a notice (#1905). An
          // inverse pill dims its own fill instead, as Home's New task does, so its label stays readable.
          backgroundColor: pressed && !disabled && variant !== "primary" ? c["bg-inset"] : rest,
          ...(pressed && !disabled && variant === "primary" && { opacity: 0.7 }),
          ...(variant === "default" && !disabled && secondaryLine(c)),
          alignItems: "center",
          justifyContent: "center",
          alignSelf: large ? "stretch" : "flex-start",
        },
        style,
      ]}
    >
      <Txt
        weight="medium"
        size={small ? S["text-sm"] : S["text-base"]}
        color={text}
        style={{ textAlign: "center" }}
        {...labelProps}
      >
        {label}
      </Txt>
    </Pressable>
  );
}

/**
 * Under a line that says iOS refused Clawtrate the camera or Photos: its own page of Settings.
 * `onReturn`: the person is back from there, and it may be on now.
 */
export function PhoneSettings({ onReturn }: { onReturn: () => void }) {
  const away = useRef(false);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (status) => {
      if (status !== "active" || !away.current) return;
      away.current = false;
      onReturn();
    });
    return () => subscription.remove();
  }, [onReturn]);
  return (
    <Button
      testID="open-iphone-settings"
      label="Open iPhone Settings"
      style={{ minHeight: TOUCH.taskRow }}
      onPress={() => {
        away.current = true;
        void Linking.openURL("app-settings:").catch(() => {});
      }}
    />
  );
}

/**
 * A system button's look as a screen's one main button: the accent fill, its label in the colour the
 * person's own messages take on the accent, so it reads in dark as in light.
 */
export const mainButton = (c: Palette) => [
  buttonStyle("borderedProminent"),
  tint(c.accent),
  foregroundStyle(c["accent-on"]),
];

/** A round icon button: the raised fill with its hairline shadow, 40 points on touch. */
export function RoundButton({
  label,
  value,
  onPress,
  children,
  testID,
  ref,
  expanded,
  disabled = false,
  small = false,
  fill = "bg-raised",
}: {
  label: string;
  /** What VoiceOver reads after the label, such as a state the button carries. */
  value?: string | undefined;
  onPress: () => void;
  children: ReactNode;
  testID?: string;
  ref?: Ref<ComponentRef<typeof Pressable>> | undefined;
  expanded?: boolean;
  disabled?: boolean;
  small?: boolean;
  fill?: "bg-raised" | "button-fill";
}) {
  const theme = useTheme();
  const size = small ? 28 : TOUCH.roundButton;
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      {...(value !== undefined && { accessibilityValue: { text: value } })}
      accessibilityState={{ disabled, ...(expanded !== undefined && { expanded }) }}
      disabled={disabled}
      testID={testID}
      onPress={() => onPress()}
      hitSlop={(TOUCH.taskRow - size) / 2}
      style={({ pressed }) => ({
        ...roundFill(theme, fill, size),
        alignItems: "center",
        justifyContent: "center",
        ...(pressed && { backgroundColor: theme.c["bg-selected"] }),
      })}
    >
      {children}
    </Pressable>
  );
}

/** A round control's circle at rest, for a control that draws its own press, such as a menu. */
export function roundFill(
  { c, scheme }: Pick<ReturnType<typeof useTheme>, "c" | "scheme">,
  fill: "bg-raised" | "button-fill" = "bg-raised",
  size: number = TOUCH.roundButton,
): ViewStyle {
  return {
    width: size,
    height: size,
    borderRadius: size / 2,
    backgroundColor: c[fill],
    // --shadow-button: a hairline ring and, in light, a soft drop.
    borderWidth: 1,
    borderColor:
      scheme === "dark"
        ? "rgba(255, 255, 255, 0.06)"
        : fill === "button-fill"
          ? c["button-line"]
          : "rgba(17, 18, 19, 0.06)",
    shadowColor: "#111213",
    shadowOpacity: scheme === "dark" ? 0 : 0.06,
    shadowRadius: 2,
    shadowOffset: { width: 0, height: 1 },
  };
}

export function EmptyPane({
  title,
  body,
  testID,
  children,
}: {
  title?: string;
  body: string;
  testID: string;
  children?: ReactNode;
}) {
  return (
    <View
      testID={testID}
      style={{
        flex: 1,
        justifyContent: "center",
        alignItems: "center",
        gap: S["space-1"],
        padding: S["space-3"],
      }}
    >
      {title && (
        <Txt weight="medium" accessibilityRole="header" style={{ textAlign: "center" }}>
          {title}
        </Txt>
      )}
      <Txt size={S["text-sm"]} color="text-muted" style={{ textAlign: "center" }}>
        {body}
      </Txt>
      {children}
    </View>
  );
}

export type DotTone = "connected" | "connecting" | "error" | "off";

export function Dot({ tone, size = 8, testID }: { tone: DotTone; size?: number; testID?: string }) {
  const { c } = useTheme();
  return (
    <View
      testID={testID}
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: dotColor(c, tone),
      }}
    />
  );
}

export const dotColor = (c: Palette, tone: DotTone) =>
  tone === "connected"
    ? c["accent-line"]
    : tone === "connecting"
      ? c.warn
      : tone === "error"
        ? c.danger
        : c["text-faint"];

/** The unread dot, in the accent. */
export function UnreadDot() {
  const { c } = useTheme();
  return <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.accent }} />;
}

/** A space in Figtree, in ems, at each of the app's weights (about 0.24). */
const SPACE_EM = 0.245;

/**
 * Letters read right to left (Hebrew, Arabic and their neighbours), or written without spaces
 * between words (Thai, Lao, Myanmar, Khmer, Japanese, Chinese). A name holding any stays one
 * text: iOS orders and breaks those lines itself, and its words can't be laid out one by one.
 */
const WHOLE_TEXT =
  /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF\u0E00-\u0EFF\u1000-\u109F\u1780-\u17FF\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]/;

/**
 * A name a person or a bot gave: a bot's, a task's, a routine's or a gateway's. Given
 * `numberOfLines`, it is plain text that ends in "…". Otherwise it wraps only at a space, and a
 * word longer than its line ends in "…": iOS would break that word by character, whatever the
 * line break mode, so each word is its own line of text in a wrapping row. It never shrinks.
 * Wrapping, the row is read as one text with the whole name, and `style` lays out the row.
 */
export function Name({
  renderPart,
  ...props
}: ComponentProps<typeof Txt> & {
  children: string;
  /** Style a word, or the whole name when it stays together, at its offset in the name. */
  renderPart?: (part: string, offset: number) => ReactNode;
}) {
  const {
    children,
    numberOfLines,
    testID,
    style,
    onLayout,
    maxFontSizeMultiplier,
    accessibilityRole = "text",
    ...text
  } = props;
  const { fontScale } = useWindowDimensions();
  if (numberOfLines !== undefined || !children.trim() || WHOLE_TEXT.test(children)) {
    return <Txt {...props}>{renderPart ? renderPart(children, 0) : children}</Txt>;
  }
  const scale = Math.min(fontScale, maxFontSizeMultiplier || fontScale);
  const space = (text.size ?? S["text-base"]) * scale * SPACE_EM;
  const centered = !Array.isArray(style) && (style as TextStyle | null)?.textAlign === "center";
  return (
    <View
      testID={testID}
      accessible={text.accessible ?? true}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={children}
      onLayout={onLayout}
      style={[
        { flexDirection: "row", flexWrap: "wrap", columnGap: space },
        centered && { justifyContent: "center" },
        style,
      ]}
    >
      {Array.from(children.matchAll(/\S+/g), ({ 0: word, index: offset }, index) => (
        <Txt
          key={index}
          {...text}
          maxFontSizeMultiplier={maxFontSizeMultiplier}
          numberOfLines={1}
          ellipsizeMode="tail"
          style={{ maxWidth: "100%" }}
        >
          {renderPart ? renderPart(word, offset) : word}
        </Txt>
      ))}
    </View>
  );
}

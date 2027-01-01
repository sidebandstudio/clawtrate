// Native selectable text host for bot replies (#5845): renders a read-only UITextView on iOS so
// long-pressing any word starts system word selection with handles and offers Quote beside Copy.
// In component tests (where no UIKit host is mounted), renders its fallback children inside a
// testable host view carrying `canQuote` and `onQuote`.

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ComponentType,
  type ReactNode,
} from "react";
import {
  useWindowDimensions,
  View,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { SelectableRun } from "../selectable-markdown.ts";
import { QUOTE_WORDS } from "../reply-quotes.ts";
import { FONTS, TOUCH, useTheme } from "../theme/index.ts";
import { lineHeight } from "./ui.tsx";

export type NativeTextRun = {
  text: string;
  font: string;
  size: number;
  lineHeight: number;
  color: string;
  backgroundColor?: string;
  strikethrough: boolean;
  underline: boolean;
  linkIndex: number;
  paragraphSpacing: number;
  headIndent: number;
  firstLineHeadIndent: number;
  blockquote: boolean;
  rightToLeft?: true;
};

export type NativeSelectableTextProps = {
  runs: NativeTextRun[];
  canQuote: boolean;
  quoteLabel: string;
  accentColor: string;
  blockquoteColor: string;
  noWrap?: boolean | undefined;
  spokenLabel?: string | null | undefined;
  a11yActions?: Array<{ name: string; label: string }> | undefined;
  textId?: string | undefined;
  onQuote?: ((event: { nativeEvent: { start: number; end: number } }) => void) | undefined;
  onLinkPress?: ((event: { nativeEvent: { index: number } }) => void) | undefined;
  onLinkLongPress?: ((event: { nativeEvent: { index: number } }) => void) | undefined;
  onContentSize?: ((event: { nativeEvent: { width: number; height: number } }) => void) | undefined;
  onA11yAction?: ((event: { nativeEvent: { name: string } }) => void) | undefined;
  style?: StyleProp<ViewStyle> | undefined;
};

export const SelectableTextHost = createContext<{
  SelectableText: ComponentType<NativeSelectableTextProps>;
} | null>(null);

const QUOTED_ALPHA = "57";

function fontFor(style: SelectableRun["style"]): string {
  switch (style) {
    case "heading":
    case "strong":
      return FONTS.strong;
    case "italic":
    case "boldItalic":
      return FONTS.italic;
    case "mono":
      return FONTS.mono;
    default:
      return FONTS.regular;
  }
}

export function SelectableText({
  runs,
  baseSize = TOUCH.bodyText,
  noWrap = false,
  canQuote = false,
  spokenLabel = null,
  accessibilityActions,
  onAccessibilityAction,
  textId,
  onQuote,
  onLinkPress,
  onLinkLongPress,
  fallback,
  style,
}: {
  runs: readonly SelectableRun[];
  baseSize?: number;
  noWrap?: boolean;
  canQuote?: boolean;
  spokenLabel?: string | null;
  accessibilityActions?: readonly AccessibilityActionInfo[] | undefined;
  onAccessibilityAction?: ((event: AccessibilityActionEvent) => void) | undefined;
  textId?: string;
  onQuote?: ((range: { start: number; end: number }) => void) | undefined;
  onLinkPress?: ((index: number) => void) | undefined;
  onLinkLongPress?: ((index: number) => void) | undefined;
  /** Rendered in component tests where no UIKit view is mounted. */
  fallback: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  const host = useContext(SelectableTextHost);
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  const nativeRuns = useMemo<NativeTextRun[]>(() => {
    const scale = fontScale || 1;
    const bodyPx = baseSize * scale;
    const bodyLine = lineHeight(baseSize) * scale;
    const monoPx = (noWrap ? baseSize : baseSize * 0.88) * scale;
    const markFill = `${c["accent-line"]}${QUOTED_ALPHA}`;
    return runs.map((run) => {
      const isMono = run.style === "mono";
      const bg = run.fill === "mark" ? markFill : run.fill === "code" ? c["bg-code"] : undefined;
      return {
        text: run.text,
        font: fontFor(run.style),
        size: isMono ? monoPx : bodyPx,
        lineHeight: bodyLine,
        color: c[run.color],
        ...(bg !== undefined && { backgroundColor: bg }),
        strikethrough: run.strikethrough,
        underline: run.underline,
        linkIndex: run.linkIndex,
        paragraphSpacing: run.paragraphSpacing,
        headIndent: run.headIndent,
        firstLineHeadIndent: run.firstLineHeadIndent,
        blockquote: run.blockquote,
        ...(run.rightToLeft && { rightToLeft: true }),
      };
    });
  }, [runs, baseSize, noWrap, fontScale, c]);

  const a11yActions = useMemo(
    () =>
      accessibilityActions?.map((action) => ({
        name: action.name,
        label: action.label ?? action.name,
      })),
    [accessibilityActions],
  );

  if (!host) {
    return (
      <View
        testID={textId ?? "selectable-reply"}
        // Exposed on the test host element so unit tests can simulate native selection quotes.
        {...({
          canQuote,
          onQuote: onQuote
            ? ({ nativeEvent }: { nativeEvent: { start: number; end: number } }) =>
                onQuote(nativeEvent)
            : undefined,
        } as Record<string, unknown>)}
        style={style}
      >
        {fallback}
      </View>
    );
  }

  const Native = host.SelectableText;
  const fallbackHeight = Math.ceil(lineHeight(baseSize) * (fontScale || 1));
  return (
    <Native
      runs={nativeRuns}
      canQuote={canQuote}
      quoteLabel={QUOTE_WORDS.quote}
      accentColor={c.accent}
      blockquoteColor={c["border-strong"]}
      noWrap={noWrap}
      spokenLabel={spokenLabel}
      {...(a11yActions && { a11yActions })}
      {...(textId !== undefined && { textId })}
      onQuote={onQuote ? ({ nativeEvent }) => onQuote(nativeEvent) : undefined}
      onLinkPress={onLinkPress ? ({ nativeEvent }) => onLinkPress(nativeEvent.index) : undefined}
      onLinkLongPress={
        onLinkLongPress ? ({ nativeEvent }) => onLinkLongPress(nativeEvent.index) : undefined
      }
      onContentSize={({ nativeEvent }) => {
        setSize((prev) =>
          prev &&
          Math.abs(prev.height - nativeEvent.height) < 0.5 &&
          (!noWrap || Math.abs(prev.width - nativeEvent.width) < 0.5)
            ? prev
            : { width: nativeEvent.width, height: nativeEvent.height },
        );
      }}
      onA11yAction={
        onAccessibilityAction
          ? ({ nativeEvent }) =>
              onAccessibilityAction({
                nativeEvent: { actionName: nativeEvent.name },
              } as AccessibilityActionEvent)
          : undefined
      }
      style={[
        style,
        {
          height: size?.height ?? fallbackHeight,
          ...(noWrap && size ? { width: size.width } : { width: "100%" }),
        },
      ]}
    />
  );
}

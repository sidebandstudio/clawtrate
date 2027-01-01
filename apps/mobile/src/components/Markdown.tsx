// The bot's markdown inside its bubble (visual-language.md, section 8):
// paragraphs, headings at the message size in the strong weight, lists, inline
// code on the code fill, code blocks on the stage, tables with row rules, and
// links in the accent that open in the system browser. In a bubble that can be
// held, each part VoiceOver reads carries the message's actions, a code block
// is selected through Select Text rather than on its own, and a table's or code
// block's content takes the hold, so it still scrolls sideways (`HeldContent`).

import * as Clipboard from "expo-clipboard";
import {
  type ComponentRef,
  createContext,
  Fragment,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  ActionSheetIOS,
  Linking,
  Pressable,
  type ViewStyle,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import {
  besideShown,
  blockReadsRightToLeft,
  carriesCredential,
  columnWidths,
  createStreamingMarkdown,
  inlineText,
  itemMarker,
  LINK_WORDS,
  parseMarkdown,
  questionInlines,
  shownBeside,
  spokenText,
  type Block,
  type Inline,
} from "../markdown.ts";
import { FileLinksContext } from "../file-links.ts";
import { ThreadLinksContext } from "../thread-links.ts";
import type { Passage } from "../reply-quotes.ts";
import {
  buildSelectableDoc,
  passageFromSelection,
  type SelectableLink,
  type SelectableRun,
} from "../selectable-markdown.ts";
import { useHeldPress, useHeldText } from "../screens/ReplyThread.tsx";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { useInFront, useReduceMotion } from "./motion.ts";
import { SelectableText } from "./SelectableText.tsx";
import { ThreadLine } from "./ThreadLink.tsx";
import { RIGHT_TO_LEFT, Txt } from "./ui.tsx";

/**
 * The content of a sideways scroller in a bot's bubble that can be held (a table, a code block):
 * it takes the hold itself. React Native's iOS scroll view doesn't scroll while a view above it
 * holds the touch (`_shouldDisableScrollInteraction`), so the touch is held below the scroller: a
 * sideways drag scrolls it and cancels the hold, and a hold there opens the menu. Elsewhere it is
 * a plain view.
 */
export function HeldContent({ style, children }: { style?: ViewStyle; children: ReactNode }) {
  const press = useHeldPress();
  return press ? (
    <Pressable accessible={false} {...press} style={style}>
      {children}
    </Pressable>
  ) : (
    <View style={style}>{children}</View>
  );
}

/**
 * A table or code block's sideways scroller. iOS hides the scroll indicator at rest, so the first
 * time the content is wider than its box the indicator flashes, as the system does when a scroll
 * view appears; without it a wide table looks cut off at the bubble's edge (#3091).
 */
function SidewaysScroll({
  style,
  testID,
  children,
}: {
  style?: ViewStyle;
  testID?: string;
  children: ReactNode;
}) {
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const size = useRef({ box: 0, content: 0, flashed: false });
  const flashIfWider = () => {
    const { box, content, flashed } = size.current;
    if (flashed || box === 0 || content <= box) return;
    size.current.flashed = true;
    scroller.current?.flashScrollIndicators();
  };
  return (
    <ScrollView
      ref={scroller}
      horizontal
      testID={testID}
      style={style}
      onLayout={(event) => {
        size.current.box = event.nativeEvent.layout.width;
        flashIfWider();
      }}
      onContentSizeChange={(width) => {
        size.current.content = width;
        flashIfWider();
      }}
    >
      {children}
    </ScrollView>
  );
}

/**
 * Leave the app for a link, at once: a link to this iPhone, the person's network or a look-alike
 * says so beside its text, and opening a page changes nothing of the person's. Never to an address that carries a credential learned since
 * the link was drawn.
 */
function openLink(url: string, redact: (text: string) => string) {
  if (!carriesCredential(url, redact)) void Linking.openURL(url).catch(() => {});
}

/**
 * A long press shows the full address with Copy, and never opens the link. As when it is opened,
 * a credential learned since the link was drawn is checked for again (`carriesCredential`).
 */
function showAddress(url: string, redact: (text: string) => string) {
  if (carriesCredential(url, redact)) return;
  ActionSheetIOS.showActionSheetWithOptions(
    {
      title: LINK_WORDS.outside,
      message: url,
      options: [LINK_WORDS.copy, LINK_WORDS.close],
      cancelButtonIndex: 1,
    },
    (chosen) => {
      if (chosen === 0 && !carriesCredential(url, redact)) void Clipboard.setStringAsync(url);
    },
  );
}

const FilePreview = createContext(false);

/** The size of the text the inlines stand in: a message's, or a card's heading's. */
const InlineSize = createContext<number>(TOUCH.bodyText);

/** A link to a file the bot handed opens it as its card does; any other is its words. */
function FileLink({ url, nodes }: { url: string; nodes: Inline[] }) {
  const links = useContext(FileLinksContext);
  const size = useContext(InlineSize);
  const open = useSyncExternalStore(
    links?.subscribe ?? noSubscribe,
    () => links?.opener(url) ?? null,
  );
  if (!open) return <Inlines nodes={nodes} />;
  return (
    <Txt
      size={size}
      color="accent"
      accessibilityRole="link"
      style={{ textDecorationLine: "underline" }}
      onPress={open}
    >
      <Inlines nodes={nodes} />
    </Txt>
  );
}

const noSubscribe = () => () => {};

/** The passage a sent quote jumped to: the accent line at 34 %, as on the desktop. */
const quoted = (c: { "accent-line": string }) => `${c["accent-line"]}57`;

function Inlines({ nodes }: { nodes: Inline[] }) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const preview = useContext(FilePreview);
  const size = useContext(InlineSize);
  if (preview) {
    // Markdown can join or decode characters before drawing them.
    const safe = redact(inlineText(nodes, redact));
    if (safe !== inlineText(nodes)) return <>{safe}</>;
  }
  return (
    <>
      {nodes.map((node, index) => {
        switch (node.t) {
          case "text":
            return node.mark ? (
              // A bare Text keeps the weight and slant of the inline it sits in.
              <Text key={index} style={{ backgroundColor: quoted(c) }}>
                {node.text}
              </Text>
            ) : (
              <Fragment key={index}>{node.text}</Fragment>
            );
          case "break":
            return <Fragment key={index}>{"\n"}</Fragment>;
          case "thread":
            return <Fragment key={index}>{redact(node.title)}</Fragment>;
          case "beside":
            return <Fragment key={index}>{shownBeside(node.text, redact)}</Fragment>;
          case "file":
            return preview ? (
              <Inlines key={index} nodes={node.children} />
            ) : (
              <FileLink key={index} url={node.url} nodes={node.children} />
            );
          case "strong":
            return (
              <Txt key={index} weight="strong" size={size}>
                <Inlines nodes={node.children} />
              </Txt>
            );
          case "em":
            return (
              <Txt key={index} size={size} style={{ fontFamily: FONTS.italic }}>
                <Inlines nodes={node.children} />
              </Txt>
            );
          case "del":
            return (
              <Txt key={index} size={size} style={{ textDecorationLine: "line-through" }}>
                <Inlines nodes={node.children} />
              </Txt>
            );
          case "code":
            return (
              <Txt
                key={index}
                size={size * 0.88}
                style={{
                  fontFamily: FONTS.mono,
                  backgroundColor: node.mark ? quoted(c) : c["bg-code"],
                }}
              >
                {node.text}
              </Txt>
            );
          case "link": {
            // An address that carries a known credential, or one already scrubbed, is
            // never handed to the system: the link is its text.
            if (preview || carriesCredential(node.url, redact))
              return <Inlines key={index} nodes={node.children} />;
            // What is beside the text is part of the link, so VoiceOver reads it in the link's
            // name: iOS names a link inside text by its own words, not by a label.
            const beside = besideShown(node);
            return (
              <Txt
                key={index}
                size={size}
                color="accent"
                accessibilityRole="link"
                style={{ textDecorationLine: "underline" }}
                onPress={() => openLink(node.url, redact)}
                onLongPress={() => showAddress(node.url, redact)}
              >
                <Inlines nodes={node.children} />
                {beside !== null && (
                  <Txt size={size} color="text-muted" style={{ textDecorationLine: "none" }}>
                    {beside}
                  </Txt>
                )}
              </Txt>
            );
          }
        }
      })}
    </>
  );
}

/** The last block carries the busy state so VoiceOver can still read the reply and its links. */
const streamingText = {
  testID: "streaming-reply",
  accessibilityState: { busy: true },
  accessibilityHint: "Reply is streaming",
};

function StreamingCaret({ onScreen }: { onScreen: boolean }) {
  const { c } = useTheme();
  const { fontScale } = useWindowDimensions();
  const front = useInFront(onScreen);
  const reduce = useReduceMotion(front);
  const opacity = useSharedValue(1);
  useEffect(() => {
    if (reduce || !front) return;
    const fade = { duration: 600, easing: Easing.inOut(Easing.ease) };
    opacity.set(withRepeat(withSequence(withTiming(0.35, fade), withTiming(1, fade)), -1));
    return () => {
      cancelAnimation(opacity);
      opacity.set(1);
    };
  }, [front, reduce, opacity]);
  const faded = useAnimatedStyle(() => ({ opacity: opacity.get() }));
  return (
    <Animated.View
      testID="streaming-caret"
      accessible={false}
      style={[
        {
          width: 2,
          height: TOUCH.bodyText * fontScale,
          marginLeft: 2,
          borderRadius: 1,
          backgroundColor: c["accent-line"],
        },
        faded,
      ]}
    />
  );
}

function Blocks({
  blocks,
  caret,
  rightToLeft = false,
}: {
  blocks: Block[];
  caret?: ReactNode;
  /** The block these stand in is, so they are. */
  rightToLeft?: boolean;
}) {
  const { c } = useTheme();
  const { fontScale, width } = useWindowDimensions();
  const held = useHeldText();
  const preview = useContext(FilePreview);
  const { redact } = useRuntime();
  // The text's label names each link's host, which the screen doesn't show (`spokenText`).
  const spoken = (nodes: Inline[]) => {
    const label = preview ? null : spokenText(nodes, redact);
    return label === null ? {} : { accessibilityLabel: label };
  };
  return (
    <View style={{ gap: S["space-2"] }}>
      {blocks.map((block, index) => {
        const tail = index === blocks.length - 1 && caret;
        const busy = tail ? streamingText : undefined;
        const turned = rightToLeft || blockReadsRightToLeft(block);
        const direction = turned && RIGHT_TO_LEFT;
        switch (block.t) {
          case "p":
          case "h":
            return (
              <ThreadLine
                key={index}
                nodes={block.children}
                plain={preview}
                rightToLeft={turned}
                spoken={held}
                tail={tail}
                renderText={(nodes, tail) => (
                  <Txt
                    size={TOUCH.bodyText}
                    style={direction}
                    {...(block.t === "h" ? { weight: "strong", accessibilityRole: "header" } : {})}
                    {...spoken(nodes)}
                    {...held}
                    {...(tail ? busy : {})}
                  >
                    <Inlines nodes={nodes} />
                    {tail}
                  </Txt>
                )}
              />
            );
          case "list":
            return (
              <View key={index} style={[{ gap: S["space-1"] }, turned && { direction: "rtl" }]}>
                {block.items.map((item, i) => (
                  <View key={i} style={{ flexDirection: "row", gap: S["space-2"] }}>
                    <Txt size={TOUCH.bodyText} color="text-muted" style={{ minWidth: 14 }}>
                      {itemMarker(block, i).trimEnd()}
                    </Txt>
                    <View style={{ flex: 1 }}>
                      <Blocks
                        blocks={item}
                        caret={i === block.items.length - 1 && tail}
                        rightToLeft={turned}
                      />
                    </View>
                  </View>
                ))}
              </View>
            );
          case "code":
            return (
              <SidewaysScroll
                key={index}
                style={{
                  flexGrow: 0,
                  backgroundColor: c.bg,
                  borderRadius: S["radius-sm"],
                  direction: "ltr",
                }}
              >
                {/* The caret is beside the text, not in it, so Copy takes the code alone. */}
                <HeldContent
                  style={{ padding: S["space-3"], flexDirection: "row", alignItems: "flex-end" }}
                >
                  <Txt
                    size={S["text-sm"]}
                    style={{ fontFamily: FONTS.mono }}
                    selectable={held === null}
                    {...held}
                    {...busy}
                  >
                    {preview ? redact(block.text) : block.text}
                  </Txt>
                  {tail}
                </HeldContent>
              </SidewaysScroll>
            );
          case "quote":
            return (
              <View
                key={index}
                style={[
                  {
                    borderStartWidth: 2,
                    borderStartColor: c["border-strong"],
                    paddingStart: S["space-3"],
                  },
                  turned && { direction: "rtl" },
                ]}
              >
                <Blocks blocks={block.children} caret={tail} rightToLeft={turned} />
              </View>
            );
          case "rule":
            return <View key={index} style={{ height: 1, backgroundColor: c.border }} />;
          case "table": {
            // Less the transcript's and the reply's own padding on each side, in Chat.tsx.
            const visible = width - 2 * (S["space-4"] + 14);
            const widths = columnWidths(block, S["text-base"], fontScale, visible);
            return (
              // A horizontal scroller keeps the base style's flexGrow, which lets it grow
              // down the bubble; it is as tall as its rows.
              <SidewaysScroll
                key={index}
                testID="md-table"
                style={{ flexGrow: 0, ...(turned && { direction: "rtl" }) }}
              >
                <HeldContent>
                  {[block.header, ...block.rows].map((row, r) => (
                    <View
                      key={r}
                      style={{
                        flexDirection: "row",
                        borderBottomWidth: r < block.rows.length ? 1 : 0,
                        borderBottomColor: c.border,
                      }}
                    >
                      {row.map((cell, k) => (
                        <View
                          key={k}
                          style={{
                            width: widths[k],
                            paddingVertical: 6,
                            paddingEnd: S["space-4"],
                          }}
                        >
                          {/* In the last cell, so the table is as tall streaming as complete. */}
                          <ThreadLine
                            nodes={cell}
                            plain={preview}
                            rightToLeft={turned}
                            spoken={held}
                            tail={r === block.rows.length && k === row.length - 1 && tail}
                            renderText={(nodes, tail) => (
                              <Txt
                                size={S["text-base"]}
                                style={direction}
                                weight={r === 0 ? "medium" : "regular"}
                                {...spoken(nodes)}
                                {...held}
                                {...(tail ? busy : {})}
                              >
                                <Inlines nodes={nodes} />
                                {tail}
                              </Txt>
                            )}
                          />
                        </View>
                      ))}
                    </View>
                  ))}
                </HeldContent>
              </SidewaysScroll>
            );
          }
        }
      })}
      {caret && (!blocks.length || blocks.at(-1)?.t === "rule") && (
        // Its label says the reply streams, so no hint says it again.
        <View
          accessible
          testID={streamingText.testID}
          accessibilityState={streamingText.accessibilityState}
          accessibilityLabel={streamingText.accessibilityHint}
        >
          {caret}
        </View>
      )}
    </View>
  );
}

/**
 * A bot's question inside its card's heading, at that heading's size: its links, code and bold as
 * a message draws them (`questionInlines`). `plain` is an approval's text, shown as it is written.
 */
export function QuestionText({
  text,
  size,
  plain = false,
}: {
  text: string;
  size: number;
  plain?: boolean;
}) {
  const nodes = useMemo(() => (plain ? null : questionInlines(text)), [text, plain]);
  if (nodes === null) return text;
  return (
    <InlineSize.Provider value={size}>
      <Inlines nodes={nodes} />
    </InlineSize.Provider>
  );
}

function SelectableMarkdown({
  text,
  mark,
  onSelectQuote,
}: {
  text: string;
  mark: { start: number; end: number } | null;
  onSelectQuote: ((passage: Passage) => void) | null;
}) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const held = useHeldText();
  const fileLinks = useContext(FileLinksContext);
  const threadLinks = useContext(ThreadLinksContext);
  const fileOpenerVersion = useSyncExternalStore(
    fileLinks?.subscribe ?? noSubscribe,
    () => fileLinks?.version() ?? 0,
  );
  const hasThreadLinks = Boolean(threadLinks);
  const doc = useMemo(
    () =>
      buildSelectableDoc(text, mark, {
        redact,
        hasThreadLinks,
        hasFileLink: (url) => Boolean(fileLinks?.opener(url)),
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by mark's place and link availability
    [text, mark?.start, mark?.end, redact, hasThreadLinks, fileLinks, fileOpenerVersion],
  );

  const openSelectableLink = (links: readonly SelectableLink[], index: number) => {
    const link = links[index];
    if (!link) return;
    if (link.kind === "file") {
      fileLinks?.opener(link.url)?.();
    } else {
      openLink(link.url, redact);
    }
  };
  const holdSelectableLink = (links: readonly SelectableLink[], index: number) => {
    const link = links[index];
    if (!link || link.kind !== "url") return;
    showAddress(link.url, redact);
  };

  const codeRun = (codeText: string): SelectableRun[] => [
    {
      text: codeText,
      style: "mono",
      color: "text",
      fill: "none",
      strikethrough: false,
      underline: false,
      linkIndex: -1,
      paragraphSpacing: 0,
      headIndent: 0,
      firstLineHeadIndent: 0,
      blockquote: false,
    },
  ];

  return (
    <View style={{ gap: S["space-2"] }}>
      {doc.segments.map((segment, segIndex) => {
        if (segment.kind === "selectable") {
          return (
            <SelectableText
              key={segIndex}
              runs={segment.runs}
              canQuote={Boolean(onSelectQuote)}
              spokenLabel={segment.spoken}
              accessibilityActions={held?.accessibilityActions}
              onAccessibilityAction={held?.onAccessibilityAction}
              onQuote={
                onSelectQuote
                  ? (range) => {
                      const passage = passageFromSelection(doc.words, segment.wordOffsets, range);
                      if (passage) onSelectQuote(passage);
                    }
                  : undefined
              }
              onLinkPress={(index) => openSelectableLink(segment.links, index)}
              onLinkLongPress={(index) => holdSelectableLink(segment.links, index)}
              fallback={<Blocks blocks={segment.blocks} />}
            />
          );
        }
        if (segment.kind === "code") {
          return (
            <SidewaysScroll
              key={segIndex}
              style={{ flexGrow: 0, backgroundColor: c.bg, borderRadius: S["radius-sm"] }}
            >
              <View style={{ padding: S["space-3"] }}>
                <SelectableText
                  runs={codeRun(segment.text)}
                  baseSize={S["text-sm"]}
                  noWrap
                  canQuote={Boolean(onSelectQuote)}
                  accessibilityActions={held?.accessibilityActions}
                  onAccessibilityAction={held?.onAccessibilityAction}
                  onQuote={
                    onSelectQuote
                      ? (range) => {
                          const passage = passageFromSelection(
                            doc.words,
                            segment.wordOffsets,
                            range,
                          );
                          if (passage) onSelectQuote(passage);
                        }
                      : undefined
                  }
                  fallback={
                    <Txt
                      size={S["text-sm"]}
                      style={{ fontFamily: FONTS.mono }}
                      selectable={held === null}
                      {...held}
                    >
                      {segment.text}
                    </Txt>
                  }
                />
              </View>
            </SidewaysScroll>
          );
        }
        return <Blocks key={segIndex} blocks={[segment.block]} />;
      })}
    </View>
  );
}

export function Markdown({
  text,
  filePreview = false,
  streaming = false,
  onScreen = false,
  mark = null,
  selectable = false,
  onSelectQuote = null,
}: {
  text: string;
  filePreview?: boolean;
  streaming?: boolean;
  onScreen?: boolean;
  /** Where in `text` a sent quote's passage is, highlighted (`passageRange`). */
  mark?: { start: number; end: number } | null;
  /** Render finished bot text inside a native selectable view so long-press selects a word. */
  selectable?: boolean;
  /** Called when the person picks Quote on a native text selection inside this reply. */
  onSelectQuote?: ((passage: Passage) => void) | null;
}) {
  const stream = useMemo(() => (streaming ? createStreamingMarkdown() : null), [streaming]);
  const blocks = useMemo(
    () => {
      if (stream && !mark) return stream(text);
      return selectable && !streaming && !filePreview ? [] : parseMarkdown(text, mark);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by its place, not its object
    [text, mark?.start, mark?.end, selectable, streaming, filePreview, stream],
  );
  if (selectable && !streaming && !filePreview) {
    return (
      <FilePreview.Provider value={false}>
        <SelectableMarkdown text={text} mark={mark} onSelectQuote={onSelectQuote} />
      </FilePreview.Provider>
    );
  }
  return (
    <FilePreview.Provider value={filePreview}>
      <Blocks blocks={blocks} caret={streaming && <StreamingCaret onScreen={onScreen} />} />
    </FilePreview.Provider>
  );
}

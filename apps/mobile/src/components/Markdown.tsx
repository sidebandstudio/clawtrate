// The bot's markdown inside its bubble (visual-language.md, section 8):
// paragraphs, headings at the message size in the strong weight, lists, inline
// code on the code fill, code blocks on the stage, tables with row rules, and
// links in the accent that open in the system browser. In a bubble that can be
// held, each part VoiceOver reads carries the message's actions, a code block
// is selected through Select Text rather than on its own, and a table's or code
// block's content takes the hold, so it still scrolls sideways (`HeldContent`).

import * as Clipboard from "expo-clipboard";
import { createContext, Fragment, useContext, useMemo } from "react";
import { ActionSheetIOS, Linking, ScrollView, View } from "react-native";
import {
  besideShown,
  carriesCredential,
  columnWidths,
  inlineText,
  LINK_WORDS,
  parseMarkdown,
  type Block,
  type Inline,
} from "../markdown.ts";
import { useRuntime } from "../runtime.ts";
import { FONTS, S, TOUCH, useTheme } from "../theme/index.ts";
import { HeldContent, useHeldText } from "./MessageActions.tsx";
import { Txt } from "./ui.tsx";

/**
 * Leave the app for a link, at once: where it goes is beside its text, and opening a page
 * changes nothing of the person's. Never to an address that carries a credential learned since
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

function Inlines({ nodes }: { nodes: Inline[] }) {
  const { c } = useTheme();
  const { redact } = useRuntime();
  const preview = useContext(FilePreview);
  if (preview) {
    // Markdown can join or decode characters before drawing them.
    const text = inlineText(nodes);
    const safe = redact(text);
    if (safe !== text) return <>{safe}</>;
  }
  return (
    <>
      {nodes.map((node, index) => {
        switch (node.t) {
          case "text":
            return <Fragment key={index}>{node.text}</Fragment>;
          case "break":
            return <Fragment key={index}>{"\n"}</Fragment>;
          case "strong":
            return (
              <Txt key={index} weight="strong" size={TOUCH.bodyText}>
                <Inlines nodes={node.children} />
              </Txt>
            );
          case "em":
            return (
              <Txt key={index} size={TOUCH.bodyText} style={{ fontFamily: FONTS.italic }}>
                <Inlines nodes={node.children} />
              </Txt>
            );
          case "del":
            return (
              <Txt key={index} size={TOUCH.bodyText} style={{ textDecorationLine: "line-through" }}>
                <Inlines nodes={node.children} />
              </Txt>
            );
          case "code":
            return (
              <Txt
                key={index}
                size={TOUCH.bodyText * 0.88}
                style={{ fontFamily: FONTS.mono, backgroundColor: c["bg-code"] }}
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
                size={TOUCH.bodyText}
                color="accent"
                accessibilityRole="link"
                style={{ textDecorationLine: "underline" }}
                onPress={() => openLink(node.url, redact)}
                onLongPress={() => showAddress(node.url, redact)}
              >
                <Inlines nodes={node.children} />
                {beside !== null && (
                  <Txt
                    size={TOUCH.bodyText}
                    color="text-muted"
                    style={{ textDecorationLine: "none" }}
                  >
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

function Blocks({ blocks }: { blocks: Block[] }) {
  const { c } = useTheme();
  const held = useHeldText();
  const preview = useContext(FilePreview);
  const { redact } = useRuntime();
  return (
    <View style={{ gap: S["space-2"] }}>
      {blocks.map((block, index) => {
        switch (block.t) {
          case "p":
            return (
              <Txt key={index} size={TOUCH.bodyText} {...held}>
                <Inlines nodes={block.children} />
              </Txt>
            );
          case "h":
            return (
              <Txt
                key={index}
                size={TOUCH.bodyText}
                weight="strong"
                accessibilityRole="header"
                {...held}
              >
                <Inlines nodes={block.children} />
              </Txt>
            );
          case "list":
            return (
              <View key={index} style={{ gap: S["space-1"] }}>
                {block.items.map((item, i) => (
                  <View key={i} style={{ flexDirection: "row", gap: S["space-2"] }}>
                    <Txt size={TOUCH.bodyText} color="text-muted" style={{ minWidth: 14 }}>
                      {block.ordered ? `${block.start + i}.` : "•"}
                    </Txt>
                    <View style={{ flex: 1 }}>
                      <Blocks blocks={item} />
                    </View>
                  </View>
                ))}
              </View>
            );
          case "code":
            return (
              <ScrollView
                key={index}
                horizontal
                style={{ flexGrow: 0, backgroundColor: c.bg, borderRadius: S["radius-sm"] }}
              >
                <HeldContent style={{ padding: S["space-3"] }}>
                  <Txt
                    size={S["text-sm"]}
                    style={{ fontFamily: FONTS.mono }}
                    selectable={held === null}
                    {...held}
                  >
                    {preview ? redact(block.text) : block.text}
                  </Txt>
                </HeldContent>
              </ScrollView>
            );
          case "quote":
            return (
              <View
                key={index}
                style={{
                  borderLeftWidth: 2,
                  borderLeftColor: c["border-strong"],
                  paddingLeft: S["space-3"],
                }}
              >
                <Blocks blocks={block.children} />
              </View>
            );
          case "rule":
            return <View key={index} style={{ height: 1, backgroundColor: c.border }} />;
          case "table": {
            const widths = columnWidths(block, S["text-base"]);
            return (
              // A horizontal scroller keeps the base style's flexGrow, which lets it grow
              // down the bubble; it is as tall as its rows.
              <ScrollView key={index} horizontal testID="md-table" style={{ flexGrow: 0 }}>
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
                            paddingRight: S["space-4"],
                          }}
                        >
                          <Txt
                            size={S["text-base"]}
                            weight={r === 0 ? "medium" : "regular"}
                            {...held}
                          >
                            <Inlines nodes={cell} />
                          </Txt>
                        </View>
                      ))}
                    </View>
                  ))}
                </HeldContent>
              </ScrollView>
            );
          }
        }
      })}
    </View>
  );
}

export function Markdown({ text, filePreview = false }: { text: string; filePreview?: boolean }) {
  const blocks = useMemo(() => parseMarkdown(text), [text]);
  return (
    <FilePreview.Provider value={filePreview}>
      <Blocks blocks={blocks} />
    </FilePreview.Provider>
  );
}

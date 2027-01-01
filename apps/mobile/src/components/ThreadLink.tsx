import { THREAD_LINK_WORDS, UNTITLED_THREAD, threadChip, type ThreadLink } from "@clawtrate/core";
import { Fragment, useContext, type ReactNode } from "react";
import { Pressable, useWindowDimensions, View, type ViewProps, type ViewStyle } from "react-native";
import type { Inline } from "../markdown.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import { ThreadLinksContext } from "../thread-links.ts";
import { Avatar } from "./Avatar.tsx";
import { CloseIcon } from "./icons.tsx";
import { lineHeight, Txt } from "./ui.tsx";

type Spoken = Pick<ViewProps, "accessibilityActions" | "onAccessibilityAction">;

function ThreadLinkChip({
  link,
  title,
  mine,
  spoken,
  onRemove,
}: {
  link: ThreadLink;
  title: string;
  mine: boolean;
  spoken?: Spoken | null;
  onRemove?: () => void;
}) {
  const links = useContext(ThreadLinksContext);
  const { c } = useTheme();
  const { redact } = useRuntime();
  const { fontScale } = useWindowDimensions();
  const chip = threadChip(link, title, links?.gatewayId ?? null, links?.tasks ?? []);
  const bot =
    chip.state === "open" ? links?.bots.find((each) => each.id === chip.botId) : undefined;
  // Until the engine's list is read, a link can't be placed, so it says nothing of where it is.
  // Then, as the phone draws chats only on an engine, one it can't place is another computer's.
  const why =
    chip.state === "open" || !links?.read
      ? null
      : THREAD_LINK_WORDS[onRemove || chip.state === "gone" ? "gone" : "computer"];
  const stack = !onRemove && why !== null && stacked(fontScale);
  const color = mine ? "bubble-user-text" : "text";
  const label = onRemove && why ? why : redact(chip.title);
  const style: ViewStyle = {
    maxWidth: "100%",
    flexDirection: stack ? "column" : "row",
    alignItems: stack ? "flex-start" : "center",
    gap: stack ? 0 : 5,
    // Round one line's ends even when the status needs several lines at accessibility sizes.
    borderRadius: stack ? (lineHeight(S["text-sm"]) * fontScale) / 2 : 999,
    paddingLeft: bot ? 5 : 9,
    paddingRight: onRemove ? 0 : 9,
    paddingVertical: onRemove ? 0 : 2,
    backgroundColor: mine ? `${c["bubble-user-text"]}29` : c["bg-selected"],
  };
  const content = (
    <>
      {bot && <Avatar bot={bot} size={14} animate={false} creatureOnly />}
      <Txt
        color={onRemove && why ? "text-muted" : color}
        size={S["text-sm"]}
        weight="medium"
        numberOfLines={onRemove && why ? undefined : 1}
        style={{ flexShrink: 1 }}
      >
        {label}
      </Txt>
      {why && !onRemove && (
        <Txt
          color={mine ? color : "text-muted"}
          size={S["text-sm"]}
          style={mine && { opacity: 0.8 }}
        >
          {why}
        </Txt>
      )}
    </>
  );
  if (onRemove)
    return (
      <View testID="composer-task-chip" style={style}>
        <View
          accessibilityElementsHidden
          style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1 }}
        >
          {content}
        </View>
        <Pressable
          testID="composer-task-remove"
          accessibilityRole="button"
          accessibilityLabel={`Remove task, ${label}`}
          onPress={() => onRemove()}
          style={({ pressed }) => ({
            width: TOUCH.taskRow,
            minHeight: TOUCH.taskRow,
            alignItems: "center",
            justifyContent: "center",
            opacity: pressed ? 0.7 : 1,
          })}
        >
          <CloseIcon color={c["text-muted"]} size={14} />
        </Pressable>
      </View>
    );
  if (chip.state !== "open")
    return (
      <View
        {...spoken}
        accessible
        accessibilityLabel={why ? `${label}, ${why}` : label}
        testID={why ? `thread-link-${chip.state}` : "thread-link-loading"}
        style={style}
      >
        {content}
      </View>
    );
  return (
    <Pressable
      {...spoken}
      accessible
      accessibilityRole="link"
      accessibilityLabel={label}
      testID="thread-link-open"
      hitSlop={8}
      onPress={() => links?.open(link)}
      style={({ pressed }) => [style, pressed && { opacity: 0.8 }]}
    >
      {content}
    </Pressable>
  );
}

/** The message pill in the draft, with its remove button as the only action. */
export function DraftTaskChip({
  taskKey,
  gateway,
  onRemove,
}: {
  taskKey: string;
  gateway: string | null;
  onRemove: () => void;
}) {
  return (
    <ThreadLinkChip
      link={{ gateway: gateway ?? "", key: taskKey }}
      title={UNTITLED_THREAD}
      mine={false}
      onRemove={onRemove}
    />
  );
}

type ThreadInline = Extract<Inline, { t: "thread" }>;
type Part = Inline[] | ThreadInline;

function hasChip(nodes: Inline[]): boolean {
  return nodes.some(
    (node) => node.t === "thread" || ("children" in node && hasChip(node.children)),
  );
}

/** Keep a chip and its surrounding text in reading order, with their explicit line breaks. */
function threadLines(nodes: Inline[]): Part[][] {
  const lines: Part[][] = [[]];
  const add = (node: Inline) => {
    if (node.t === "break") {
      lines.push([]);
      return;
    }
    const line = lines.at(-1)!;
    const last = line.at(-1);
    if (node.t === "thread") line.push(node);
    else if (Array.isArray(last)) last.push(node);
    else line.push([node]);
  };
  const walk = (list: Inline[], wrap: (node: Inline) => Inline) => {
    for (const node of list) {
      if (node.t === "thread" || node.t === "break") add(node);
      else if (node.t === "text") {
        node.text.split("\n").forEach((text, index) => {
          if (index > 0) add({ t: "break" });
          if (text) add(wrap({ t: "text", text }));
        });
      } else if (node.t === "strong" || node.t === "em" || node.t === "del") {
        walk(node.children, (child) => wrap({ ...node, children: [child] }));
      } else add(wrap(node));
    }
  };
  walk(nodes, (node) => node);
  return lines;
}

/** Native text runs wrap around independently accessible pills in paragraphs that contain them. */
export function ThreadLine({
  nodes,
  mine = false,
  plain = false,
  rightToLeft = false,
  tail,
  spoken,
  renderText,
}: {
  nodes: Inline[];
  mine?: boolean;
  plain?: boolean;
  rightToLeft?: boolean;
  tail?: ReactNode;
  spoken?: Spoken | null;
  renderText: (nodes: Inline[], tail?: ReactNode) => ReactNode;
}) {
  const links = useContext(ThreadLinksContext);
  if (plain || !links || !hasChip(nodes)) return renderText(nodes, tail);
  const lines = threadLines(nodes);
  return lines.map((line, index) => (
    <View
      key={index}
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        rowGap: 2,
        ...(rightToLeft && { direction: "rtl" }),
      }}
    >
      {line.length === 0 && renderText([{ t: "text", text: " " }])}
      {line.map((part, i) =>
        Array.isArray(part) ? (
          <Fragment key={i}>{renderText(part)}</Fragment>
        ) : (
          <ThreadLinkChip
            key={i}
            link={part.link}
            title={part.title}
            mine={mine}
            spoken={spoken ?? null}
          />
        ),
      )}
      {index === lines.length - 1 && tail && renderText([], tail)}
    </View>
  ));
}

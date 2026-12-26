import { cloneElement, useState, type ComponentProps, type ReactElement } from "react";
import { View, useWindowDimensions, type LayoutChangeEvent, type ViewStyle } from "react-native";
import { graphemeSegments } from "unicode-segmenter/grapheme";
import { rowWidths } from "../presentation/row-widths.ts";
import { S, stacked } from "../theme/index.ts";
import type { Txt } from "./ui.tsx";

type RowText = ReactElement<ComponentProps<typeof Txt>>;
type Widths = Partial<Record<"name" | "time" | "tag" | "shortTag", number>>;

/** The list button supplies the full accessible label even when this line drops text. */
export function PriorityRow({
  name,
  nameKey,
  pin,
  time,
  tag,
  gap,
  alignTimeRight,
}: {
  name: RowText;
  nameKey: string;
  pin?: ReactElement | null;
  time: RowText | null;
  /** `whole`: the tag shows in full or not at all, never shortened. */
  tag?: {
    text: string;
    prefix?: string;
    node: RowText;
    padding: number;
    style?: ViewStyle;
    whole?: boolean;
  };
  gap: number;
  alignTimeRight?: boolean;
}) {
  const { fontScale, scale } = useWindowDimensions();
  const [width, setWidth] = useState(0);
  const [measured, setMeasured] = useState<{ key: string; widths: Widths }>();
  const key = JSON.stringify([nameKey, time?.props.children, tag?.text, width, fontScale]);
  const widths: Widths = measured?.key === key ? measured.widths : {};
  const padding = (tag?.padding ?? 0) * 2;
  const fit =
    widths.name !== undefined &&
    (!time || widths.time !== undefined) &&
    (!tag || (widths.tag !== undefined && (tag.whole || widths.shortTag !== undefined)))
      ? rowWidths(
          width - (pin ? 16 + gap : 0),
          widths.name,
          widths.time ?? 0,
          (widths.tag ?? 0) + padding,
          ((tag?.whole ? widths.tag : widths.shortTag) ?? 0) + padding,
          gap,
        )
      : null;
  const record = (part: keyof Widths) => (event: LayoutChangeEvent) => {
    const actual = Math.round(event.nativeEvent.layout.width * scale) / scale;
    setMeasured((current) => {
      const before = current?.key === key ? current.widths : {};
      return before[part] === actual ? current : { key, widths: { ...before, [part]: actual } };
    });
  };
  const measure = (node: RowText, part: keyof Widths, children = node.props.children) =>
    cloneElement(node, {
      children,
      testID: undefined,
      style: [node.props.style, { flexShrink: 0, marginLeft: 0 }],
      onLayout: record(part),
    });
  const shortTag =
    tag && `${tag.prefix ?? ""}${graphemeSegments(tag.text).next().value?.segment ?? ""}…`;

  return (
    <View
      onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
      style={{ flexDirection: "row", alignItems: "center", gap }}
    >
      {cloneElement(name, { style: [name.props.style, { flexShrink: 1 }] })}
      {pin}
      {tag && fit && fit.tag > 0 && (
        <View style={[tag.style, { width: fit.tag, paddingHorizontal: tag.padding }]}>
          {tag.node}
        </View>
      )}
      {fit?.time &&
        time &&
        cloneElement(time, {
          style: [time.props.style, alignTimeRight ? { marginLeft: "auto" } : null],
        })}
      {width > 0 && (tag || time) && (
        // The native text layout gives us each natural width up to just beyond the row.
        <View
          key={key}
          aria-hidden
          pointerEvents="none"
          style={{ position: "absolute", opacity: 0, width: width + 1, alignItems: "flex-start" }}
        >
          {measure(name, "name")}
          {time && measure(time, "time")}
          {tag && measure(tag.node, "tag")}
          {tag && !tag.whole && measure(tag.node, "shortTag", shortTag)}
        </View>
      )}
    </View>
  );
}

/**
 * Leave room for the time, then let the task title truncate in the space it has. From the
 * accessibility sizes the title wraps whole on lines of its own and the time goes under it.
 */
export function TaskTitleRow({
  name,
  pin,
  time,
  gap,
  belowName,
}: {
  name: RowText;
  pin?: ReactElement | null;
  time: RowText | null;
  gap: number;
  belowName?: ReactElement | null;
}) {
  const stack = stacked(useWindowDimensions().fontScale);
  const title = stack ? name : cloneElement(name, { numberOfLines: 1, ellipsizeMode: "tail" });
  return (
    <View style={{ flexDirection: "row", alignItems: "center", gap }}>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        {pin ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-1"] }}>
            {pin}
            {cloneElement(title, {
              style: [title.props.style, stack ? { flex: 1 } : { flexShrink: 1 }],
            })}
          </View>
        ) : (
          title
        )}
        {belowName}
        {stack && time}
      </View>
      {!stack && time && cloneElement(time, { style: [time.props.style, { flexShrink: 0 }] })}
    </View>
  );
}

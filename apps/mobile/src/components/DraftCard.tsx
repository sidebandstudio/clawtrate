import {
  DRAFT_WORDS as W,
  draftFoldedName,
  draftHead,
  draftReplying,
  type Draft,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { Animated, Pressable, View, type ViewStyle } from "react-native";
import { draftCount } from "../presentation/draft-card.ts";
import { copyAndSay } from "../screens/SelectText.tsx";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { ChevronIcon } from "./icons.tsx";
import type { DraftControls } from "./MessageActions.tsx";
import { useReduceMotion } from "./motion.ts";
import { Button, Dot, Txt } from "./ui.tsx";

const wrap: ViewStyle = {
  flexDirection: "row",
  flexWrap: "wrap",
  alignItems: "baseline",
  columnGap: S["space-2"],
};
const shrink = { flexShrink: 1 };

export function DraftCard({
  draft,
  controls,
}: {
  draft: Draft;
  controls?: DraftControls | undefined;
}) {
  const { c } = useTheme();
  const discarded = controls?.discarded ?? false;
  const [seen, setSeen] = useState(discarded);
  const [reading, setReading] = useState(false);
  if (seen !== discarded) {
    setSeen(discarded);
    setReading(false);
  }
  const folded = discarded && !reading;
  const reduce = useReduceMotion(discarded || controls?.change !== undefined);
  const before = useRef(folded);
  const [opacity] = useState(() => new Animated.Value(1));
  useEffect(() => {
    const changed = before.current !== folded;
    before.current = folded;
    if (reduce || !changed) return;
    opacity.setValue(0.68);
    const fade = Animated.timing(opacity, { toValue: 1, duration: 140, useNativeDriver: true });
    fade.start();
    return () => {
      fade.stop();
      opacity.setValue(1);
    };
  }, [folded, opacity, reduce]);

  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), 1400);
    return () => clearTimeout(timer);
  }, [copied]);
  const copy = async () => {
    if (await copyAndSay(draft.body, W.copied)) setCopied((presses) => presses + 1);
  };

  const name = draftFoldedName(draft);
  const head = draftHead(draft);
  const status = discarded ? W.discarded : W.notSent;
  const replying = draftReplying(draft);
  const count = draftCount(draft);
  const change = controls?.change;
  const restore = change && (
    <Button
      label={W.bringBack}
      testID="draft-bring-back"
      variant="quiet"
      disabled={controls?.busy ?? false}
      onPress={() => change(true)}
      style={{ minHeight: TOUCH.taskRow, paddingHorizontal: S["space-2"] }}
    />
  );
  const frame: ViewStyle = {
    borderRadius: S["radius-lg"],
    backgroundColor: c["bg-raised"],
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: S["space-4"],
    paddingVertical: S["space-3"],
  };
  if (folded)
    return (
      <Animated.View
        style={[frame, wrap, { alignItems: "center", justifyContent: "space-between", opacity }]}
      >
        <Pressable
          testID="draft-folded"
          accessibilityRole="button"
          accessibilityLabel={`${W.folded}, ${name}`}
          accessibilityState={{ expanded: false }}
          onPress={() => setReading(true)}
          style={{ flexGrow: 1, flexShrink: 1, minHeight: TOUCH.taskRow, justifyContent: "center" }}
        >
          <View style={[wrap, { alignItems: "center" }]}>
            <Txt weight="strong" size={S["text-sm"]} style={shrink}>
              {W.folded}
            </Txt>
            <Txt color="text-muted" size={S["text-sm"]} style={shrink}>
              {name}
            </Txt>
            <ChevronIcon size={12} color={c["text-muted"]} />
          </View>
        </Pressable>
        {restore}
      </Animated.View>
    );

  const heading = (
    <View style={[wrap, { justifyContent: "space-between", alignItems: "center", rowGap: 2 }]}>
      <Txt size={S["text-sm"]} color="text-muted" style={shrink}>
        <Txt size={S["text-sm"]} weight="strong">
          {W.draft}
        </Txt>
        {"  "}
        {head}
      </Txt>
      <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
        <Dot tone="off" size={6} />
        <Txt size={S["text-sm"]} color="text-muted">
          {status}
        </Txt>
      </View>
    </View>
  );
  const author = draft.replyTo;
  return (
    <Animated.View testID="draft-card" style={[frame, { gap: S["space-2"], opacity }]}>
      {discarded && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${W.draft}, ${head}, ${status}`}
          accessibilityState={{ expanded: true }}
          style={{ minHeight: TOUCH.taskRow, justifyContent: "center" }}
          onPress={() => setReading(false)}
        >
          {heading}
        </Pressable>
      )}
      <View
        testID="draft-content"
        accessible
        accessibilityLabel={[
          ...(discarded ? [] : [W.draft, head, status]),
          author?.name,
          author?.handle,
          draft.quote,
          draft.to && `${W.to} ${draft.to}`,
          draft.subject && `${W.subject} ${draft.subject}`,
          W.you,
          replying,
          draft.body,
          count,
        ]
          .filter(Boolean)
          .join(", ")}
        style={{ gap: S["space-2"] }}
      >
        {!discarded && heading}
        {author && (
          <View style={wrap}>
            {author.name && (
              <Txt weight="strong" style={shrink}>
                {author.name}
              </Txt>
            )}
            {author.handle && (
              <Txt color="text-muted" style={shrink}>
                {author.handle}
              </Txt>
            )}
          </View>
        )}
        {draft.quote && (
          <Txt
            color="text-muted"
            numberOfLines={2}
            style={{ borderLeftWidth: 2, borderLeftColor: c.border, paddingLeft: S["space-2"] }}
          >
            {draft.quote}
          </Txt>
        )}
        {draft.to && <DraftField label={W.to} text={draft.to} />}
        {draft.subject && <DraftField label={W.subject} text={draft.subject} />}
        <View style={wrap}>
          <Txt weight="strong">{W.you}</Txt>
          {replying && (
            <Txt color="text-muted" size={S["text-sm"]} style={shrink}>
              {replying}
            </Txt>
          )}
        </View>
        <Txt
          style={{
            backgroundColor: c["bg-inset"],
            borderRadius: S["radius-md"],
            overflow: "hidden",
            padding: S["space-3"],
          }}
        >
          {draft.body}
        </Txt>
      </View>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "flex-end",
          alignItems: "center",
          gap: S["space-2"],
        }}
      >
        {count && (
          <Txt accessible={false} size={S["text-sm"]} color="text-muted" style={{ flexGrow: 1 }}>
            {count}
          </Txt>
        )}
        {discarded
          ? restore
          : change && (
              <Button
                label={W.discard}
                testID="draft-discard"
                variant="quiet"
                disabled={controls?.busy ?? false}
                onPress={() => change(false)}
                style={{ minHeight: TOUCH.taskRow, paddingHorizontal: S["space-2"] }}
              />
            )}
        <Button
          label={copied ? W.copied : W.copy}
          testID="draft-copy"
          variant="primary"
          onPress={() => void copy()}
          style={{ minHeight: TOUCH.taskRow }}
        />
      </View>
    </Animated.View>
  );
}

function DraftField({ label, text }: { label: string; text: string }) {
  return (
    <View style={wrap}>
      <Txt color="text-muted" size={S["text-sm"]}>
        {label}
      </Txt>
      <Txt style={shrink}>{text}</Txt>
    </View>
  );
}

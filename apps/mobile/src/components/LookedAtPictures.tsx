import type { ChatPicture } from "@clawtrate/core";
import { useEffect, useState } from "react";
import { Pressable } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { lookedAtWords } from "../../../../packages/ui/src/picture-words.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { BotPicture } from "./BotPicture.tsx";
import { ChevronIcon } from "./icons.tsx";
import { useReduceMotion } from "./motion.ts";
import { Txt } from "./ui.tsx";

export function LookedAtPictures({
  pictures,
  onToggle,
  ...props
}: {
  pictures: readonly ChatPicture[];
  taskKey: string;
  drawnOn: ShownStamp;
  canLoad: boolean;
  onScreen: boolean;
  /** Told as it opens or closes, so the chat holds the reader's place. */
  onToggle: ((open: boolean) => void) | undefined;
}) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const progress = useSharedValue(0);
  const reduce = useReduceMotion(props.onScreen);
  useEffect(() => {
    if (!reduce) return;
    cancelAnimation(progress);
    progress.set(open ? 1 : 0);
  }, [open, progress, reduce]);
  // Under Reduce Motion the drawn state is `open` itself, not the value the effect sets after.
  const turned = useAnimatedStyle(() => ({
    transform: [{ rotate: `${(reduce ? Number(open) : progress.get()) * 90}deg` }],
  }));
  const shown = useAnimatedStyle(() => ({
    opacity: reduce ? 1 : progress.get(),
    transform: [{ translateY: reduce ? 0 : (progress.get() - 1) * 4 }],
  }));

  const words = lookedAtWords(pictures.length);
  return (
    <>
      <Pressable
        testID="looked-at"
        accessibilityRole="button"
        accessibilityLabel={words}
        accessibilityState={{ expanded: open }}
        accessibilityValue={open ? undefined : { text: "collapsed" }}
        onPress={() => {
          onToggle?.(!open);
          setOpen(!open);
          if (reduce) return;
          progress.set(
            withTiming(open ? 0 : 1, {
              duration: 140,
              easing: Easing.out(Easing.quad),
            }),
          );
        }}
        style={{
          alignSelf: "flex-start",
          flexDirection: "row",
          alignItems: "center",
          minHeight: TOUCH.taskRow,
          paddingHorizontal: 6,
          gap: 6,
        }}
      >
        <Txt size={S["text-sm"]} color="text-muted" style={{ flexShrink: 1 }}>
          {words}
        </Txt>
        <Animated.View style={turned}>
          <ChevronIcon color={c["text-muted"]} size={12} />
        </Animated.View>
      </Pressable>
      {open && (
        <Animated.View
          style={[
            { alignSelf: "stretch", flexDirection: "row", flexWrap: "wrap", gap: S["space-2"] },
            shown,
          ]}
        >
          {pictures.map((picture, index) => (
            <BotPicture
              key={`${picture.artifactId}:${index}`}
              {...props}
              picture={picture}
              thumbnailLabel={`Looked at picture ${index + 1}`}
            />
          ))}
        </Animated.View>
      )}
    </>
  );
}

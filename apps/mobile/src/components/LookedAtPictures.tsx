import type { ChatPicture } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { Animated, Easing, Pressable } from "react-native";
import { lookedAtWords } from "../../../../packages/ui/src/picture-words.ts";
import type { ShownStamp } from "../../../../packages/ui/src/stamp.ts";
import { S, TOUCH, useTheme } from "../theme/index.ts";
import { BotPicture } from "./BotPicture.tsx";
import { ChevronIcon } from "./icons.tsx";
import { useReduceMotion } from "./motion.ts";
import { Txt } from "./ui.tsx";

export function LookedAtPictures({
  pictures,
  ...props
}: {
  pictures: readonly ChatPicture[];
  taskKey: string;
  drawnOn: ShownStamp;
  canLoad: boolean;
  onScreen: boolean;
}) {
  const { c } = useTheme();
  const [open, setOpen] = useState(false);
  const [progress] = useState(() => new Animated.Value(0));
  const reduce = useReduceMotion(props.onScreen);
  const animation = useRef<Animated.CompositeAnimation | null>(null);
  useEffect(() => {
    if (reduce) {
      animation.current?.stop();
      progress.setValue(open ? 1 : 0);
    }
  }, [open, progress, reduce]);
  useEffect(() => () => animation.current?.stop(), []);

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
          setOpen(!open);
          if (reduce) return;
          animation.current?.stop();
          animation.current = Animated.timing(progress, {
            toValue: open ? 0 : 1,
            duration: 140,
            easing: Easing.out(Easing.quad),
            useNativeDriver: true,
          });
          animation.current.start();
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
        <Animated.View
          style={{
            transform: [
              {
                rotate: reduce
                  ? open
                    ? "90deg"
                    : "0deg"
                  : progress.interpolate({ inputRange: [0, 1], outputRange: ["0deg", "90deg"] }),
              },
            ],
          }}
        >
          <ChevronIcon color={c["text-muted"]} size={12} />
        </Animated.View>
      </Pressable>
      {open && (
        <Animated.View
          style={{
            alignSelf: "stretch",
            flexDirection: "row",
            flexWrap: "wrap",
            gap: S["space-2"],
            opacity: reduce ? 1 : progress,
            transform: [
              {
                translateY: reduce
                  ? 0
                  : progress.interpolate({ inputRange: [0, 1], outputRange: [-4, 0] }),
              },
            ],
          }}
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

// The status line at the foot of a running task's chat (conversation.md, section 5): the bot's
// avatar at 28 points in the line's state, with its badge, and one short phrase in the status
// line's words (`runningWords`). A light crosses the phrase while the bot thinks or works, and the
// creature moves, only while the line is on screen, the app is in front, the connection is live
// and Reduce Motion is off; otherwise both hold still. VoiceOver reads the line as one element by
// the desktop's name (`statusLineName`). While the running action's card can be brought into
// view, the line is a button that does that without opening the card. At the largest text sizes
// the phrase wraps. The run's lifecycle is announced as the desktop announces it.

import { activeRun, type Bot, type Transcript } from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Pressable,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { lifecycleWords, statusLineName } from "../../../../packages/ui/src/live.ts";
import type { RunningLine } from "../transcript.ts";
import { S, useTheme } from "../theme/index.ts";
import type { ColorToken } from "../theme/tokens.ts";
import { Avatar } from "./Avatar.tsx";
import { useInFront, useReduceMotion } from "./motion.ts";
import { StateMark } from "./StateMark.tsx";
import { Txt } from "./ui.tsx";

/** The avatar in the status line (section 4). */
const AVATAR = 28;
/** One pass of the light across the phrase (`--loop-shimmer`). */
const SHIMMER_MS = 2000;

/** Whether the line moves: on screen, the app in front, the connection live and Reduce Motion off. */
export function useLineMoves(line: Pick<RunningLine, "tone">, onScreen: boolean): boolean {
  const live = line.tone === "live" && onScreen;
  const front = useInFront(live);
  const reduce = useReduceMotion(live && front);
  return live && front && !reduce;
}

/**
 * The desktop's light across the phrase (a band of `text` over `text-muted`, left to right every
 * two seconds): a window over the phrase, which moves on the native driver, shows the phrase in
 * `text` inside it, and a wider one half way between the two colours softens its edges.
 */
function Light({ text, width, height }: { text: string; width: number; height: number }) {
  const [x] = useState(() => new Animated.Value(-width / 2));
  useEffect(() => {
    x.setValue(-width / 2);
    const loop = Animated.loop(
      Animated.timing(x, {
        toValue: width * 1.5,
        duration: SHIMMER_MS,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [x, width]);
  const band = (share: number, color: ColorToken | "middle") => {
    const left = Animated.add(x, (-width * share) / 2);
    return (
      <Animated.View
        key={color}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: width * share,
          height,
          overflow: "hidden",
          transform: [{ translateX: left }],
        }}
      >
        <Animated.View style={{ width, transform: [{ translateX: Animated.multiply(left, -1) }] }}>
          <Phrase text={text} color={color} />
        </Animated.View>
      </Animated.View>
    );
  };
  return (
    <View
      testID="running-light"
      pointerEvents="none"
      style={{ position: "absolute", top: 0, left: 0, width, height }}
    >
      {band(0.6, "middle")}
      {band(0.2, "text")}
    </View>
  );
}

function Phrase({ text, color }: { text: string; color: ColorToken | "middle" }) {
  const { c } = useTheme();
  return (
    <Txt
      size={S["text-base"]}
      color={color === "middle" ? "text" : color}
      style={color === "middle" ? { color: middle(c["text-muted"], c.text) } : null}
    >
      {text}
    </Txt>
  );
}

/** The colour half way between two `#rrggbb` colours. */
function middle(a: string, b: string): string {
  const at = (hex: string, i: number) => Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2]
    .map((i) =>
      Math.round((at(a, i) + at(b, i)) / 2)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

export function StatusLine({
  line,
  bot,
  onScreen,
  onShow,
}: {
  line: RunningLine;
  bot: Bot;
  /** The line is inside the chat's view. */
  onScreen: boolean;
  /** Bring the running action's card into view; null when there is none to bring. */
  onShow: (() => void) | null;
}) {
  const { c } = useTheme();
  const moves = useLineMoves(line, onScreen);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const measured = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setBox((was) => (was.width === width && was.height === height ? was : { width, height }));
  };
  const view = { state: line.state, phrase: line.text };
  const parts = (
    <>
      <View testID={`running-avatar-${line.tone}`} style={{ width: AVATAR, height: AVATAR }}>
        <Avatar bot={bot} size={AVATAR} state={line.state} animate={moves} />
        {line.badge && (
          <View
            style={{
              position: "absolute",
              top: -4,
              right: -4,
              padding: 2,
              borderRadius: 8,
              backgroundColor: c.bg,
            }}
          >
            <StateMark state={line.badge} />
          </View>
        )}
      </View>
      <View style={{ flexShrink: 1 }} onLayout={measured}>
        <Txt testID="running-text" size={S["text-base"]} color={line.warn ? "warn" : "text-muted"}>
          {line.text}
        </Txt>
        {moves && line.shimmer && box.width > 0 && (
          <Light text={line.text} width={box.width} height={box.height} />
        )}
      </View>
    </>
  );
  const style = {
    alignSelf: "flex-start" as const,
    maxWidth: "100%" as const,
    minHeight: S["tap-min"],
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: S["space-3"],
    marginTop: 6,
    marginLeft: -6,
    paddingLeft: 6,
    paddingRight: 14,
    borderRadius: 999,
  };
  if (!onShow)
    return (
      // Nothing to bring into view: one element, not a button (7.11).
      <View
        testID="running"
        accessible
        accessibilityLabel={statusLineName(bot, view, false)}
        style={style}
      >
        {parts}
      </View>
    );
  return (
    <Pressable
      testID="running"
      accessibilityRole="button"
      accessibilityLabel={statusLineName(bot, view, true)}
      onPress={onShow}
      style={({ pressed }) => [style, pressed ? { backgroundColor: c["bg-hover"] } : null]}
    >
      {parts}
    </Pressable>
  );
}

/**
 * The desktop's announcements of a run's lifecycle (section 2): when the chat's run starts to
 * work, waits for you, is stopping, or ends as the gateway established; never each phrase or
 * action, and nothing for what the chat already showed when it opened.
 */
export function useRunAnnouncement(bot: Pick<Bot, "name">, transcript: Transcript | undefined) {
  const run = transcript ? activeRun(transcript) : undefined;
  const last = transcript?.runs.filter((each) => each.state !== "queued").at(-1);
  const loaded = transcript !== undefined;
  const words = transcript ? lifecycleWords(bot, run, last) : null;
  // What was last said, or shown as the chat opened; undefined until its transcript is there.
  const heard = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    if (!loaded) return;
    const opened = heard.current === undefined;
    if (words === heard.current) return;
    heard.current = words;
    if (words && !opened)
      AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  }, [words, loaded]);
}

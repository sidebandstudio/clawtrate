// The status line at the foot of a running task's chat (conversation.md, section 5): the bot's
// avatar at 28 points in the line's state, with its badge, and one short phrase in the status
// line's words (`runningWords`). A light crosses the phrase while the bot thinks or works, and the
// creature moves, only while the line is on screen, the app is in front, the connection is live
// and Reduce Motion is off; otherwise both hold still. VoiceOver reads the line as one element by
// the desktop's name (`statusLineName`). The run's disclosure can use the same line. At large text sizes
// the phrase wraps. A run that has sent nothing for a while says how long after its phrase, in the
// desktop's words, seen and heard (F-642). The run's lifecycle is announced as the desktop announces
// it, in the line's words; a run that ends in the failed turn's card is heard once, in the card's
// words.

import {
  actionWords,
  activeRun,
  runWaits,
  type Bot,
  type Transcript,
  type WorkMachine,
} from "@clawtrate/core";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, View, type LayoutChangeEvent } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";
import { lifecycleWords, statusLineName } from "../../../../packages/ui/src/live.ts";
import { failedSaid } from "../presentation/endings.ts";
import { answersHere, type RunningLine } from "../transcript.ts";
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

/** The line's words, with how long the run has sent nothing after its phrase (F-642). */
export const lineSaid = (line: Pick<RunningLine, "text" | "nothingNew">) =>
  line.nothingNew ? `${line.text} · ${line.nothingNew}` : line.text;

/** Whether the line moves: on screen, the app in front, the connection live and Reduce Motion off. */
export function useLineMoves(line: Pick<RunningLine, "tone">, onScreen: boolean): boolean {
  const live = line.tone === "live" && onScreen;
  const front = useInFront(live);
  const reduce = useReduceMotion(live && front);
  return live && front && !reduce;
}

/**
 * The desktop's light across the phrase (a band of `text` over `text-muted`, left to right every
 * two seconds): a window over the phrase, which moves on the UI thread, shows the phrase in
 * `text` inside it, and a wider one half way between the two colours softens its edges.
 */
function Light({ text, width, height }: { text: string; width: number; height: number }) {
  const x = useSharedValue(-width / 2);
  useEffect(() => {
    x.set(-width / 2);
    x.set(withRepeat(withTiming(width * 1.5, { duration: SHIMMER_MS, easing: Easing.linear }), -1));
    return () => cancelAnimation(x);
  }, [x, width]);
  const band = { x, text, width, height };
  return (
    <View
      testID="running-light"
      pointerEvents="none"
      style={{ position: "absolute", top: 0, left: 0, width, height }}
    >
      <Band {...band} share={0.6} color="middle" />
      <Band {...band} share={0.2} color="text" />
    </View>
  );
}

function Band({
  x,
  share,
  color,
  text,
  width,
  height,
}: {
  x: SharedValue<number>;
  share: number;
  color: ColorToken | "middle";
  text: string;
  width: number;
  height: number;
}) {
  const shift = (-width * share) / 2;
  const window = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() + shift }] }));
  const phrase = useAnimatedStyle(() => ({ transform: [{ translateX: -(x.get() + shift) }] }));
  return (
    <Animated.View
      style={[
        { position: "absolute", top: 0, left: 0, width: width * share, height, overflow: "hidden" },
        window,
      ]}
    >
      <Animated.View style={[{ width }, phrase]}>
        <Phrase text={text} color={color} />
      </Animated.View>
    </Animated.View>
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
  insideButton = false,
}: {
  line: RunningLine;
  bot: Bot;
  /** The line is inside the chat's view. */
  onScreen: boolean;
  insideButton?: boolean;
}) {
  const { c } = useTheme();
  const moves = useLineMoves(line, onScreen);
  const [box, setBox] = useState({ width: 0, height: 0 });
  const measured = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    setBox((was) => (was.width === width && was.height === height ? was : { width, height }));
  };
  const view = { ...line, phrase: lineSaid(line) };
  // The name as the line says it, scrubbed with its words (`redactRow`).
  const named = { name: line.name };
  const parts = (
    <>
      <View testID={`running-avatar-${line.tone}`} style={{ width: AVATAR, height: AVATAR }}>
        <Avatar bot={bot} size={AVATAR} state={line.state} animate={moves} native />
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
          {line.nothingNew && (
            // As the desktop draws it: its own words after the phrase, a size down, plain.
            <Txt size={S["text-md"]} color="text-muted">
              {` · ${line.nothingNew}`}
            </Txt>
          )}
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
  if (insideButton)
    return (
      <View
        style={{ flexDirection: "row", alignItems: "center", flexShrink: 1, gap: S["space-3"] }}
      >
        {parts}
      </View>
    );
  return (
    <View
      testID="running"
      accessible
      accessibilityLabel={line.label ?? statusLineName(named, view, false)}
      style={style}
    >
      {parts}
    </View>
  );
}

/**
 * What the chat says of its run's lifecycle, and the run it follows: the one going on, or, once
 * none is, the one it followed last, whose end is said only as the gateway established it. Where
 * this phone can't answer, the line reads "Waiting for an answer" (`statusLineFor`), and so is
 * the wait said; one for someone else names them, as the desktop does. A failed run's card speaks
 * for its end, as the desktop's alert does: its title and reason (`failedSaid`), in place of
 * "couldn't finish".
 */
function lifecycleSaid(
  name: string,
  transcript: Transcript,
  followed: string | null,
  on: string | undefined,
  canApprove: boolean,
  machines: readonly WorkMachine[] | undefined,
): { words: string | null; follows: string | null; ended: boolean; failed?: boolean; card?: true } {
  const run = activeRun(transcript);
  if (run) {
    const waits =
      runWaits(run, transcript) ??
      (run.state === "waiting" && !answersHere(transcript, run, canApprove)
        ? actionWords.PHRASES.waitingForAnswer
        : undefined);
    return {
      words: lifecycleWords({ name }, run, undefined, undefined, waits),
      follows: run.id,
      ended: false,
    };
  }
  const ended = transcript.runs.find((each) => each.id === followed);
  const said = ended && lifecycleWords({ name }, undefined, ended);
  const card =
    said && ended.state === "failed" ? failedSaid(ended, transcript, name, on, machines) : null;
  return {
    words: card ?? said ?? null,
    follows: followed,
    ended: !!said,
    failed: ended?.state === "failed",
    ...(card ? { card: true as const } : {}),
  };
}

/**
 * The desktop's announcements of a run's lifecycle (section 2): when the chat's run starts to
 * work, waits, is stopping, or ends as the gateway established; never each phrase or action, and
 * nothing for what the chat showed once its history first loaded. Every word scrubbed.
 */
export function useRunAnnouncement(
  name: string,
  transcript: Transcript | undefined,
  redact: (text: string) => string,
  /** For the failed turn's card's words, whose reason core may have cut (`redactExcerpt`). */
  excerpt: (text: string) => string = redact,
  covered = false,
  /** On the engine, its machine's name. */
  on?: string,
  /** This phone may approve (`Link.canApprove`). */
  canApprove = false,
  /** On the engine, the machines bots work on: a failure on one names it, as its card does. */
  machines?: readonly WorkMachine[],
) {
  // What was last said, or shown once the history first loaded; undefined until then.
  const heard = useRef<string | null | undefined>(undefined);
  const followed = useRef<string | null>(null);
  // History can establish a failure after the first end. Its reason may then change.
  const endHeard = useRef<{ id: string | null; failed: boolean } | null>(null);
  // A failed read is no history: the opening stays quiet until one loads.
  const loaded = transcript !== undefined && transcript.status === "ready";
  useEffect(() => {
    if (!transcript || !loaded) return;
    const said = lifecycleSaid(name, transcript, followed.current, on, canApprove, machines);
    followed.current = said.follows;
    if (
      said.ended &&
      endHeard.current?.id === said.follows &&
      (endHeard.current.failed || !said.failed)
    )
      return;
    const words = said.words === null ? null : (said.card ? excerpt : redact)(said.words);
    const opened = heard.current === undefined;
    if (words === heard.current) return;
    heard.current = words;
    if (said.ended && words) endHeard.current = { id: said.follows, failed: said.failed === true };
    if (words && !opened && !covered)
      AccessibilityInfo.announceForAccessibilityWithOptions(words, { queue: true });
  }, [name, transcript, loaded, redact, excerpt, covered, on, canApprove, machines]);
}

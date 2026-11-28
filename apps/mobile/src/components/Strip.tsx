// The status strip (visual-language.md, section 11): one compact pill that says
// what happened to the connection while the shell keeps what it has. Its state
// and words are defined in `presentation/strip.ts`. On the phone it sits
// under the top controls of every shell screen, so a dropped connection is said
// on Home and in a bot's task list as well as in the chat. The gateway's own message
// for a failure is behind its "Gateway's message" disclosure, a chevron in the strip
// that opens the message under it as plain text, outside the strip's own words.

import type { ClawtrateState } from "@clawtrate/core";
import {
  reloadCommand,
  STRIP_ACTION_WORDS,
  STRIP_DETAIL_LABEL,
  stripDetail,
  stripFor,
  stripText,
  SYNCED_FOR_MS,
  taskInSync,
  type SyncPhase,
} from "../presentation/strip.ts";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, useWindowDimensions, View } from "react-native";
import { useRuntime } from "../runtime.ts";
import { S, useTheme } from "../theme/index.ts";
import { ChevronIcon } from "./icons.tsx";
import { Dot, Txt, type DotTone } from "./ui.tsx";

/** Dropped from the moment the connection is lost until everything has loaded again, then synced for four seconds. */
export function useSyncPhase(state: ClawtrateState, taskKey: string | null): SyncPhase {
  const connected = state.connection.status === "connected";
  const [phase, setPhase] = useState<SyncPhase>(connected ? "none" : "dropped");
  if (!connected && phase !== "dropped") setPhase("dropped");
  else if (
    connected &&
    phase === "dropped" &&
    state.discovery.status === "ready" &&
    taskInSync(state, taskKey)
  )
    setPhase("synced");
  useEffect(() => {
    if (phase !== "synced") return;
    const timer = setTimeout(() => setPhase("none"), SYNCED_FOR_MS);
    return () => clearTimeout(timer);
  }, [phase]);
  return phase;
}

const TONE: Record<"warn" | "danger" | "ok" | "off", DotTone> = {
  warn: "connecting",
  danger: "error",
  ok: "connected",
  off: "off",
};

/** The strip's buttons are 26 points tall; each one's touch reaches 44 (`S["tap-min"]`). */
const BUTTON_HEIGHT = 26;
const ACTION_SLOP = (S["tap-min"] - BUTTON_HEIGHT) / 2;
/** The disclosure is its chevron alone, as on the desktop's phone layout. */
export const DETAIL_TOGGLE = { width: 28, height: BUTTON_HEIGHT };
export const DETAIL_TOGGLE_SLOP = {
  top: ACTION_SLOP,
  bottom: ACTION_SLOP,
  left: (S["tap-min"] - DETAIL_TOGGLE.width) / 2,
  right: (S["tap-min"] - DETAIL_TOGGLE.width) / 2,
};
/** Room after the chevron so its touch and the action's don't overlap. */
export const DETAIL_TOGGLE_CLEAR = DETAIL_TOGGLE_SLOP.right + ACTION_SLOP - S["space-2"];
/** The open message's most, as a share of the window's height; longer, it scrolls within. */
export const DETAIL_MAX_SHARE = 0.4;

export function StatusStrip({ state, taskKey }: { state: ClawtrateState; taskKey: string | null }) {
  const { send, redact } = useRuntime();
  const { c } = useTheme();
  const { height } = useWindowDimensions();
  const phase = useSyncPhase(state, taskKey);
  const strip = stripFor(state, phase, taskKey);
  const [now, setNow] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const countdown = strip?.countdown ?? false;
  useEffect(() => {
    if (!countdown) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [countdown]);
  const message = strip ? stripDetail(strip, redact) : null;
  // A message that has gone closes its disclosure: the next one starts closed.
  if (!message && open) setOpen(false);
  if (!strip) return null;
  const retryAt = state.connection.retryAt;
  const seconds =
    strip.countdown && retryAt !== null ? Math.max(0, Math.ceil((retryAt - now) / 1000)) : null;
  const text = redact(strip.short ?? stripText(strip, seconds));
  // The whole state is read, as the desktop's strip keeps it in its text, though the phone
  // shows its shorter words.
  const spoken = redact(stripText(strip, seconds));
  const more = strip.more === null ? null : redact(strip.more);
  const onAction = () => {
    if (strip.action === "reload" && taskKey)
      void send(reloadCommand(taskKey, state.transcripts[taskKey])).catch(() => {});
    else void send({ type: "retry" });
  };
  // One frame whether or not the message is open, so opening it keeps the chevron where it was,
  // focus included.
  return (
    <View pointerEvents="box-none" style={{ gap: 6 }}>
      <View
        testID="status-strip"
        accessibilityRole="summary"
        accessibilityLabel={more ? `${spoken} · ${more}` : spoken}
        style={{
          flexDirection: "row",
          alignItems: "center",
          alignSelf: "center",
          gap: S["space-2"],
          minHeight: 34,
          maxWidth: "100%",
          paddingLeft: S["space-3"],
          paddingRight: strip.action ? 4 : S["space-3"],
          borderRadius: 999,
          backgroundColor: c["bg-raised"],
          borderWidth: 1,
          borderColor: c.border,
        }}
      >
        <Dot tone={TONE[strip.tone]} />
        <Txt
          testID="status-strip-text"
          size={S["text-sm"]}
          weight="medium"
          numberOfLines={1}
          style={{ flexShrink: 1 }}
        >
          {text}
          {more ? <Txt size={S["text-sm"]} color="text-muted">{` · ${more}`}</Txt> : null}
        </Txt>
        {message && (
          <Pressable
            testID="status-strip-detail-toggle"
            accessibilityRole="button"
            accessibilityLabel={STRIP_DETAIL_LABEL}
            accessibilityState={{ expanded: open }}
            accessibilityValue={open ? undefined : { text: "collapsed" }}
            onPress={() => setOpen((was) => !was)}
            hitSlop={DETAIL_TOGGLE_SLOP}
            style={({ pressed }) => ({
              ...DETAIL_TOGGLE,
              marginRight: strip.action ? DETAIL_TOGGLE_CLEAR : 0,
              borderRadius: 999,
              alignItems: "center",
              justifyContent: "center",
              backgroundColor: pressed ? c["bg-selected"] : c["bg-bubble"],
            })}
          >
            {/* Down while closed, up while the message shows under the strip. */}
            <View style={{ transform: [{ rotate: open ? "-90deg" : "90deg" }] }}>
              <ChevronIcon color={c.text} size={14} />
            </View>
          </Pressable>
        )}
        {strip.action && (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={STRIP_ACTION_WORDS[strip.action]}
            testID="status-strip-action"
            onPress={onAction}
            hitSlop={ACTION_SLOP}
            style={{
              height: BUTTON_HEIGHT,
              paddingHorizontal: S["space-3"],
              borderRadius: 999,
              justifyContent: "center",
              backgroundColor: c["bg-bubble"],
            }}
          >
            <Txt size={S["text-sm"]} weight="medium">
              {STRIP_ACTION_WORDS[strip.action]}
            </Txt>
          </Pressable>
        )}
      </View>
      {/* Under the strip and outside its words: opened on request, as plain text. */}
      {message && open && (
        <ScrollView
          testID="status-strip-detail"
          accessibilityLabel={STRIP_DETAIL_LABEL}
          style={{
            maxHeight: height * DETAIL_MAX_SHARE,
            borderRadius: S["radius-md"],
            backgroundColor: c["bg-raised"],
            borderWidth: 1,
            borderColor: c.border,
          }}
          contentContainerStyle={{ padding: S["space-3"] }}
        >
          <Txt testID="status-strip-detail-text" size={S["text-sm"]} selectable>
            {message}
          </Txt>
        </ScrollView>
      )}
    </View>
  );
}

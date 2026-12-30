// A message between bots in a task's chat on iPhone (conversation.md, section 10; F-119 F-121
// F-122 F-123 F-124 F-125 F-437 F-438 F-439 F-440). Closed, the card is two lines: "Messaged",
// the recipient's avatar and name and the state on the first, the message's first line on the
// second; on the receiving side "Message from" and the sender, or "Routine" alone for a routine's.
// Tapped, it opens in place and holds the reader's place as an action card does, and tapped again
// it closes: what was sent, with its time, then what came back (the reply with its time, the
// recipient's live status while it works, or the desktop's sentence), "Open in <bot>", and Raw a
// step further, scrubbed as an action's is.
// Touch and hold offers "Copy message" and "Copy raw", which VoiceOver also has as actions. What is
// open is kept under the call's id (`view-state.ts`), as an action card's is. The words are the
// view's (presentation/messaged.ts). Nothing but the avatars moves, and they hold still with Reduce
// Motion, as everywhere (`Creature`).

import { gatewayStamp, sameStamp, type Bot, type GatewayStamp } from "@clawtrate/core";
import { exchangeSignal, hasMore } from "../../../../packages/ui/src/cards/exchange-pages.ts";
import { useKeyedRead } from "../../../../packages/ui/src/routines/read.ts";
import { CUT_WORDS } from "../../../../packages/ui/src/message-words.ts";
import {
  createContext,
  useContext,
  useSyncExternalStore,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import {
  AccessibilityInfo,
  Pressable,
  View,
  useWindowDimensions,
  type AccessibilityActionEvent,
} from "react-native";
import { useView } from "../../../../packages/ui/src/actions/view-state.ts";
import { callRaw } from "../../../../packages/ui/src/cards/model.ts";
import type { RawContent } from "../../../../packages/ui/src/cards/raw.ts";
import { copiedWords, rawPlace, RAW_WORDS } from "../../../../packages/ui/src/cards/raw-format.ts";
import { rawShown } from "../presentation/action-details.ts";
import {
  MESSAGED_WORDS as W,
  rawToCopy,
  updateExchange,
  type MessagedView,
  type RawSource,
} from "../presentation/messaged.ts";
import { useMachine } from "../machine.ts";
import { notConnected } from "../presentation/gateway-state.ts";
import { prepareChat } from "../prepare-chat.ts";
import { useRuntime } from "../runtime.ts";
import { S, stacked, TOUCH, useTheme } from "../theme/index.ts";
import {
  CodeBlock,
  copy,
  RawPanel,
  type ActionCards,
  type Column,
  type RawPanel as Panel,
} from "./ActionCard.tsx";
import { Avatar } from "./Avatar.tsx";
import { ChevronIcon } from "./icons.tsx";
import { HOLD_MS, type MessageEnv } from "./MessageActions.tsx";
import { MessageFiles, type FileOpening } from "./MessageFiles.tsx";
import { Button, Txt } from "./ui.tsx";

/** Where "Open in <bot>" goes: the task, and the run the message started there, if named. */
export type OpenTarget = { botId: string; key: string; runId: string | null };

/** The state's mark, held still: a ring while under way or not known, else a disc, in its tone. */
function Mark({ mark, tone }: { mark: string; tone: "accent" | "warn" | "danger" | null }) {
  const { c } = useTheme();
  const color =
    tone === "accent"
      ? c["accent-line"]
      : tone === "warn"
        ? c.warn
        : tone === "danger"
          ? c.danger
          : c["text-faint"];
  const ring = mark === "working" || mark === "sending" || mark === "queued";
  return (
    <View
      testID={`messaged-mark-${mark}`}
      style={{
        width: 10,
        height: 10,
        borderRadius: 5,
        borderWidth: ring ? 2 : 0,
        borderColor: color,
        backgroundColor: ring ? "transparent" : color,
      }}
    />
  );
}

/** The chevron at the line's end, turned down while open; it turns at once, never animated. */
function Chevron({ open }: { open: boolean }) {
  const { c } = useTheme();
  return (
    <View style={{ transform: [{ rotate: open ? "90deg" : "0deg" }] }}>
      <ChevronIcon color={c["text-faint"]} size={12} />
    </View>
  );
}

/** A message's text on its inset, selectable. */
function Inset({ testID, text }: { testID: string; text: string }) {
  const { c } = useTheme();
  return (
    <View style={{ padding: 10, borderRadius: S["radius-sm"], backgroundColor: c["bg-inset"] }}>
      <Txt testID={testID} size={S["text-base"]} selectable>
        {text}
      </Txt>
    </View>
  );
}

/** A row of the exchange: who, what they did and when, over what it says. */
function Item({
  who,
  verb,
  at,
  children,
}: {
  who: MessagedView["who"] | null;
  verb: string;
  at: string;
  children?: ReactNode;
}) {
  return (
    <View style={{ gap: S["space-1"] }}>
      {who && (
        <View
          accessible
          style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}
        >
          <Avatar bot={who} size={20} />
          <Txt size={S["text-base"]} weight="medium">
            {who.name}
          </Txt>
          {verb !== "" && (
            <Txt size={S["text-base"]} color="text-muted">
              {verb}
            </Txt>
          )}
          {at !== "" && (
            <Txt size={S["text-sm"]} color="text-faint">
              {at}
            </Txt>
          )}
        </View>
      )}
      {children}
    </View>
  );
}

/**
 * Raw as the card shows it, from the call's payload as the action cards read it, or as kept. On the
 * engine, its words name the machine (`on`).
 */
function rawContent(
  source: RawSource,
  cards: ActionCards | null,
  panel: Panel,
  on: string | undefined,
): RawContent {
  if (source.kind === "incoming") return source.content;
  if (!cards) return { state: "unavailable", reason: rawPlace(on).failed };
  return callRaw(
    cards.rawState(source.stepId, panel, source.runId),
    { toolName: source.toolName, startedAt: source.startedAt, endedAt: source.endedAt },
    source.ids,
    source.error,
    source.running,
    source.truncated,
  );
}

export const OpenExchange = createContext<((other: Bot) => void) | null>(null);

function ExchangeAction({
  taskKey,
  other,
  startedKey,
  drawnOn,
}: {
  taskKey: string;
  other: Bot;
  startedKey: string;
  drawnOn: GatewayStamp;
}) {
  const open = useContext(OpenExchange);
  const { client, send } = useRuntime();
  const machine = useMachine();
  const signal = useSyncExternalStore(client.store.subscribe, () => {
    const state = client.store.get();
    return sameStamp(drawnOn, state.connection) ? exchangeSignal(state, taskKey, other.id) : null;
  });
  const [read, retry] = useKeyedRead(
    signal === null ? null : JSON.stringify([taskKey, other.id, startedKey, signal]),
    () =>
      send({
        type: "readExchange",
        key: taskKey,
        botId: other.id,
        startedKey,
        stamp: gatewayStamp(drawnOn),
      }),
    client,
  );
  if (signal === null) return <Txt color="text-muted">{notConnected(machine)}</Txt>;
  if (read.status === "error")
    return (
      <View>
        <Txt accessibilityRole="alert">Couldn't load this exchange.</Txt>
        <Button small label="Try again" onPress={retry} />
      </View>
    );
  if (read.status !== "ready") return null;
  if (read.value.status === "unsupported")
    return <Txt color="text-muted">{updateExchange(machine)}</Txt>;
  return open && hasMore(read.value) ? (
    <Button testID="open-exchange" small label="Open full exchange" onPress={() => open(other)} />
  ) : null;
}

export type FoundCard = { query: string; dismiss: () => void };

export function MessagedCard({
  view,
  found,
  viewKey,
  taskKey,
  cards,
  held,
  column,
  files,
  onDisclosureChange,
  onOpen,
}: {
  view: MessagedView;
  found?: FoundCard | undefined;
  /** What its open state is kept under: its call's, as its action card's (`messagedKey`). */
  viewKey: string;
  taskKey: string;
  /** What reads a call's Raw (`useActionCards`). */
  cards: ActionCards | null;
  /** What the chat's messages are held in: the sheet and the conversation's scrolls. */
  held: MessageEnv | null | undefined;
  column: Column;
  /** What opens the message's files. */
  files?: FileOpening | undefined;
  /** The card or its Raw opened or closed. */
  onDisclosureChange: (open: boolean) => void;
  /** Open another task, from "Open in <bot>". */
  onOpen: ((target: OpenTarget) => void) | null;
}) {
  const { c } = useTheme();
  const runtime = useRuntime();
  const { redact, engine } = runtime;
  const on = useMachine();
  const { fontScale } = useWindowDimensions();
  const [keptOpen, setOpen] = useView<boolean>(taskKey, viewKey, false);
  const [clipped, setClipped] = useState<FoundCard | null>(null);
  const matches = (text: string) =>
    found?.query && text.toLowerCase().includes(found.query.toLowerCase());
  const open = keptOpen || !!(found && (clipped === found || !matches(view.first)));
  const [rawOpen, setRawOpen] = useView<boolean>(taskKey, `raw:${viewKey}`, false);
  // This card's Raw, while it stays open: what it asked for by itself is asked once.
  const [panel] = useState<Panel>(() => ({ asked: null }));
  const raw = () => rawShown(rawContent(view.raw, cards, panel, on), redact, on);
  const shown = rawOpen ? raw() : null;
  // While Raw shows and nothing is kept for it, it is asked for, as an action's Raw is.
  const loading = shown?.state === "loading";
  useEffect(() => {
    if (loading && view.raw.kind === "call") cards?.ask(view.raw.stepId, panel, view.raw.runId);
  }, [loading, view.raw, cards, panel]);
  useEffect(() => {
    if (rawOpen && cards) return () => cards.release(panel);
  }, [rawOpen, cards, panel]);

  const { message, cutIncomingItem } = view;
  const choices = [
    ...(message !== null
      ? [
          {
            label: W.copyMessage,
            act: () => void copy(message, copiedWords("message")),
          },
        ]
      : []),
    {
      label: W.copyRaw,
      act: () => {
        const text = rawToCopy(raw());
        if (text !== null) void copy(text, copiedWords("raw"));
        else
          AccessibilityInfo.announceForAccessibilityWithOptions(RAW_WORDS.notCopied, {
            queue: true,
          });
      },
    },
  ];
  const go = view.open && "key" in view.open ? view.open : null;
  // How many times the conversation had scrolled when the finger went down.
  const heldAt = useRef<number | null>(null);
  const hold = () => {
    // The conversation moved under the finger: no sheet, and it stays where it went.
    if (!held || heldAt.current !== held.scrolls()) return;
    held.sheet(
      view.spoken,
      choices.map((choice) => ({ ...choice, writes: false })),
    );
  };
  const toggle = () => {
    onDisclosureChange(!open);
    found?.dismiss();
    setOpen(!open);
  };

  // At the largest sizes the state takes a line of its own, so the name keeps its room.
  const stack = stacked(fontScale);
  const state = view.state && (
    <View
      style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}
      testID="messaged-state"
    >
      <Mark mark={view.state.mark} tone={view.state.tone} />
      <Txt
        size={S["text-sm"]}
        color={
          view.state.tone === "danger"
            ? "danger"
            : view.state.tone === "warn"
              ? "warn"
              : "text-muted"
        }
      >
        {view.state.word}
      </Txt>
    </View>
  );
  const corner = (touches: boolean) => (touches ? 6 : S["radius-lg"]);
  const back = view.back;
  return (
    <View
      testID={view.state ? "messaged-card" : "messaged-line"}
      style={{
        alignSelf: "stretch",
        maxWidth: 640,
        // In a column of cards, 2 points from the next, as the action cards (7.2, F-439).
        marginTop: column.above ? -2 : 0,
        backgroundColor: c["bg-bubble"],
        borderTopLeftRadius: corner(column.above),
        borderTopRightRadius: corner(column.above),
        borderBottomLeftRadius: corner(column.below),
        borderBottomRightRadius: corner(column.below),
        overflow: "hidden",
      }}
    >
      <Pressable
        testID="messaged-toggle"
        accessibilityRole="button"
        accessibilityLabel={view.spoken}
        accessibilityState={{ expanded: open }}
        accessibilityValue={open ? undefined : { text: "collapsed" }}
        accessibilityActions={choices.map((choice, i) => ({
          name: `copy-${i}`,
          label: choice.label,
        }))}
        onAccessibilityAction={({ nativeEvent }: AccessibilityActionEvent) => {
          const at = Number(nativeEvent.actionName.replace("copy-", ""));
          choices[at]?.act();
        }}
        delayLongPress={HOLD_MS}
        onPressIn={() => {
          heldAt.current = held?.scrolls() ?? null;
        }}
        onLongPress={() => hold()}
        onPress={() => toggle()}
        style={({ pressed }) => ({
          minHeight: TOUCH.taskRow,
          justifyContent: "center",
          gap: 2,
          paddingVertical: 10,
          paddingLeft: 14,
          paddingRight: 12,
          backgroundColor: pressed ? c["bg-selected"] : "transparent",
        })}
      >
        <View style={{ flexDirection: "row", alignItems: "flex-start", gap: S["space-2"] }}>
          <Txt testID="messaged-who" size={TOUCH.bodyText} color="text-muted" style={{ flex: 1 }}>
            {view.who ? `${view.verb} ` : view.verb}
            {view.who && (
              <>
                <Avatar bot={view.who} size={20} />
                {/* A no-break space keeps the avatar on the line with the start of the name. */}
                <Txt size={TOUCH.bodyText} weight="medium">
                  {`\u00a0${view.who.name}`}
                </Txt>
              </>
            )}
          </Txt>
          {!stack && state}
          <Chevron open={open} />
        </View>
        {stack && state}
        {view.first !== "" && (
          <Txt
            testID="messaged-first"
            size={S["text-md"]}
            color="text-muted"
            // iOS includes the truncated tail in the last line's text. Measure one line beyond the preview.
            numberOfLines={found && !open ? 3 : 2}
            onTextLayout={
              found && !open
                ? ({ nativeEvent: { lines } }) => {
                    const preview = lines
                      .slice(0, 2)
                      .map((line) => line.text)
                      .join("");
                    if (!matches(preview)) setClipped(found);
                  }
                : undefined
            }
          >
            {view.first}
          </Txt>
        )}
      </Pressable>
      {open && (
        <View
          testID="messaged-body"
          style={{ paddingHorizontal: 14, paddingBottom: S["space-3"], gap: S["space-3"] }}
        >
          {/* A task this phone doesn't list can't be opened: its own line says so, alone. */}
          {view.only !== undefined && !(view.open && "line" in view.open) && (
            <Txt testID="messaged-note" size={S["text-base"]} color="text-muted">
              {view.only}
            </Txt>
          )}
          {view.only === undefined && (
            <Item who={view.sent.who} verb={view.sent.verb} at={view.sent.at}>
              {view.sent.text !== null ? (
                <>
                  <Inset testID="messaged-sent" text={view.sent.text} />
                  {cutIncomingItem && (
                    <View style={{ flexDirection: "row", alignItems: "center", gap: S["space-2"] }}>
                      <Txt testID="messaged-ellipsis" accessibilityLabel={CUT_WORDS.notice}>
                        …
                      </Txt>
                      {held?.canReadWhole && (
                        <Pressable
                          testID="messaged-show-all"
                          accessibilityRole="button"
                          onPress={() => held.selectIncoming(cutIncomingItem, view.sent.text ?? "")}
                          style={{ minHeight: TOUCH.taskRow, justifyContent: "center" }}
                        >
                          <Txt color="accent">{CUT_WORDS.showAll}</Txt>
                        </Pressable>
                      )}
                    </View>
                  )}
                </>
              ) : (
                <Txt size={S["text-base"]} color="text-muted">
                  {engine ? W.noTextHere : W.noText}
                </Txt>
              )}
              <MessageFiles files={view.sent.files} taskKey={taskKey} opening={files} />
            </Item>
          )}
          {view.only === undefined && back?.kind === "live" && (
            <View
              testID="messaged-live"
              accessible
              style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}
            >
              <Avatar bot={back.who} size={22} />
              <Mark mark="working" tone="accent" />
              <Txt size={S["text-base"]} weight="medium">
                {back.who.name}
              </Txt>
              <Txt size={S["text-base"]} color="text-muted">
                {`· ${back.phrase}`}
              </Txt>
            </View>
          )}
          {view.only === undefined && back?.kind === "reply" && (
            <Item who={back.who} verb="replied" at={back.at}>
              <Inset testID="messaged-reply" text={back.text} />
            </Item>
          )}
          {view.only === undefined && back?.kind === "note" && (
            <Item who={back.who} verb="" at="">
              <Txt testID="messaged-note" size={S["text-base"]} color="text-muted">
                {back.text}
              </Txt>
              {back.error !== null && (
                <CodeBlock
                  taskKey={taskKey}
                  viewKey={viewKey}
                  testID="messaged-error"
                  label={RAW_WORDS.error}
                  text={back.error}
                  danger
                  truncated={null}
                />
              )}
            </Item>
          )}
          {view.open && "line" in view.open && (
            <Txt testID="messaged-not-listed" size={S["text-base"]} color="text-muted">
              {view.open.line}
            </Txt>
          )}
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: S["space-4"] }}>
            {go && onOpen && (
              <Pressable
                testID="messaged-open"
                accessibilityRole="button"
                accessibilityLabel={go.spoken}
                onPressIn={() => prepareChat(runtime, go)}
                onPress={() => onOpen({ botId: go.botId, key: go.key, runId: go.runId })}
                style={{ minHeight: TOUCH.taskRow, justifyContent: "center" }}
              >
                <Txt size={S["text-base"]} weight="medium" color="accent">
                  {go.label}
                </Txt>
              </Pressable>
            )}
            {view.startedKey && view.who && files && (
              <ExchangeAction
                taskKey={taskKey}
                other={view.who}
                startedKey={view.startedKey}
                drawnOn={files.drawnOn}
              />
            )}
            <Pressable
              testID="messaged-raw-toggle"
              accessibilityRole="button"
              accessibilityLabel={RAW_WORDS.raw}
              accessibilityState={{ expanded: rawOpen }}
              onPress={() => {
                onDisclosureChange(!rawOpen);
                setRawOpen(!rawOpen);
              }}
              style={{ minHeight: TOUCH.taskRow, justifyContent: "center" }}
            >
              <Txt size={S["text-base"]} weight="medium" color="accent">
                {RAW_WORDS.raw}
              </Txt>
            </Pressable>
          </View>
          {shown && <RawPanel taskKey={taskKey} viewKey={viewKey} raw={shown} />}
        </View>
      )}
    </View>
  );
}

// A bot's own line in its task on the engine: one it made ("Otto made Pip.", its job in grey, Open
// and Undo), its own rename ("Disk Bot renamed itself to Otto.", "Undo: back to Disk Bot"), as
// the desktop's `MadeLine` and `OwnRenameLine` draw them, a skill it learned ("Learned a skill:
// tide-table", Undo), drawn as a finished run's row is, as the desktop's `SkillLine`, or its move
// of a bot to another model ("Otto moved Pip to Opus on Claude Code.", "Undo: back to Codex"), as
// the desktop's `RunsOnLine`, its change to its own job, instructions or Ask before changes
// ("Otto changed its job.", the new job in grey, Undo) or to its effort or fast mode ("Otto turned
// off fast mode.", Undo) or to View only of its Mac, as the desktop's `SettingLine`, or its change to a routine ("Otto paused
// the routine “Rounds”.", Undo), as the desktop's `RoutineLine`. The words and when each part shows
// are the shared ones (`engine-lines.ts`, `line-words.ts`); the look is `EngineLine`'s quiet
// centred line, its buttons wrapped under it. A line is part of the task's record: no Close.

import {
  botMainConversationKey,
  createStore,
  gatewayStamp,
  refusedUndoBlocked,
  refusedUndoUnfinished,
  sameStamp,
  type ClawtrateState,
  type ConnectionState,
  type GatewayStamp,
  type Store,
  type TranscriptItem,
} from "@clawtrate/core";
import {
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useWindowDimensions, View } from "react-native";
import {
  engineLineWords,
  macViewOnlyLineWords,
  routineLineWords,
  runSettingLineWords,
  runsOnLineWords,
  runsOnUndoWords,
  settingJobWords,
  settingLineWords,
  skillLineWords,
} from "../../../../packages/ui/src/engine-lines.ts";
import {
  canChangeBots,
  lastRoutineLine,
  routineChangedSince,
  madeJobWords,
  madeLineShows,
  OPEN,
  renameLineShows,
  routineLineShows,
  settingChangeShows,
  settingUndoRefusal,
  skillLineShows,
  UNDO,
  undoBackWords,
  undoRefusedWords,
  type LineUndo,
} from "../../../../packages/ui/src/bots/line-words.ts";
import {
  MADE_SETUP_ASK,
  requestSetupAsk,
  type SetupAsk,
} from "../../../../packages/ui/src/bots/setup-ask.ts";
import { programNames } from "../../../../packages/ui/src/bots/runs-on-words.ts";
import { availableMac } from "../../../../packages/ui/src/format.ts";
import { useYesToChange } from "../decides-itself.ts";
import type { BotOwnLine } from "../presentation/engine-lines.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { ThreadLinksContext } from "../thread-links.ts";
import { S, stacked, TOUCH } from "../theme/index.ts";
import { Button, say, Txt, useSpoken } from "./ui.tsx";

/**
 * VoiceOver hears "Undone" once a line whose Undo was pressed here says so itself: the command can
 * end without it. A press calls what this returns with true, and with false once it came to nothing.
 */
function useUndoneSaid(undone: boolean) {
  const asked = useRef(false);
  useEffect(() => {
    if (!undone || !asked.current) return;
    asked.current = false;
    say("Undone");
  }, [undone]);
  return (now: boolean) => {
    asked.current = now;
  };
}

/** This view's Undo of one line: which line, and what it came to. */
type Pressed = LineUndo & { id: string };

/** A bot's own line; `maker` is the task's bot's name, and `makerId` its id. */
export function BotLine({
  line,
  maker,
  makerId,
}: {
  line: BotOwnLine;
  maker: string;
  makerId: string;
}) {
  const { client, send, redact } = useRuntime();
  const state = useClawtrateState();
  const links = useContext(ThreadLinksContext);
  const stack = stacked(useWindowDimensions().fontScale);
  const [pressed, setPressed] = useState<Pressed | null>(null);
  const routine = line.kind === "routine-changed";
  const now = useMinuteClock(routine && line.until !== undefined);
  const id =
    line.kind === "bot-made"
      ? line.makeId
      : line.kind === "bot-renamed"
        ? line.renameId
        : line.kind === "routine-changed"
          ? line.messageId
          : line.changeId;
  const mine = pressed?.id === id ? pressed : null;
  useSpoken(mine && mine.refused !== null && redact(undoRefusedWords(mine.refused, mine.whole)));
  const askedUndo = useUndoneSaid(line.undone);
  // The phone has no read-only host of its own: the connection says it all.
  const canChange = canChangeBots(state.connection);
  const yesTo = useYesToChange();
  // `withoutAsking`: the person's yes to Undo of a move back to an agent that decides that itself.
  const undo = (withoutAsking?: string) => {
    askedUndo(true);
    setPressed({ id, refused: null });
    const stamp = gatewayStamp(state.connection);
    void send(
      line.kind === "bot-made"
        ? { type: "undoNewBot", run: line.makeId, stamp }
        : line.kind === "bot-renamed"
          ? { type: "undoBotName", botId: line.botId, run: line.renameId, from: line.from, stamp }
          : line.kind === "skill-learned"
            ? { type: "undoLearnedSkill", botId: line.botId, changeId: line.changeId, stamp }
            : line.kind === "runs-on-changed"
              ? {
                  type: "undoRunsOn",
                  botId: line.botId,
                  changeId: line.changeId,
                  ...(withoutAsking === undefined ? {} : { withoutAsking }),
                  stamp,
                }
              : line.kind === "bot-setting-changed"
                ? { type: "undoBotSetting", botId: line.botId, changeId: line.changeId, stamp }
                : line.kind === "run-setting-changed"
                  ? { type: "undoRunSetting", botId: line.botId, changeId: line.changeId, stamp }
                  : line.kind === "mac-view-only"
                    ? { type: "undoMacLevel", botId: line.botId, changeId: line.changeId, stamp }
                    : { type: "undoRoutineChange", messageId: line.messageId, stamp },
    ).then(
      // A routine's Undo stays under way until its line says it is undone, as the desktop's does.
      () => !routine && setPressed(null),
      (error: unknown) => {
        askedUndo(false);
        setPressed({
          id,
          refused: error instanceof Error ? error.message : String(error),
          // Pressing it again may work: once what is in a routine's way is deleted, or as it is.
          again: routine ? refusedUndoBlocked(error) : refusedUndoUnfinished(error),
          at: Date.now(),
        });
      },
    );
  };
  if (line.kind === "bot-made") {
    const shows = madeLineShows(line, mine, state.bots, canChange);
    // Open: the new bot's main conversation, offering the set-up ask, with its whole job read from
    // the bot ("What it's for") shown before the press, as the desktop's `openMadeBot`.
    const open = async () => {
      const job = await send({ type: "readBotJob", botId: line.botId }).then(
        (read) => read.job,
        () => null,
      );
      const now = client.store.get();
      const ask: SetupAsk | null =
        job === null || job.trim() === ""
          ? null
          : {
              botId: line.botId,
              text: MADE_SETUP_ASK,
              stamp: gatewayStamp(now.connection),
              state: "unasked",
              job,
            };
      if (ask && requestSetupAsk(ask)) return;
      const key = botMainConversationKey(line.botId, now.tasksByBot[line.botId]);
      links?.open({ gateway: now.connection.gatewayId ?? "", key });
    };
    return (
      <Frame
        words={engineLineWords(line, maker, shows.removing)!.before}
        refused={shows.refused}
        redact={redact}
      >
        {shows.job && (
          <Txt testID="made-line-job" size={S["text-sm"]} color="text-faint" style={centred}>
            {redact(madeJobWords(line))}
          </Txt>
        )}
        {(shows.open || shows.undo) && (
          <Buttons>
            {shows.open && (
              <Button testID="made-line-open" label={OPEN} small onPress={() => void open()} />
            )}
            {shows.undo && <Button testID="made-line-undo" label={UNDO} small onPress={undo} />}
          </Buttons>
        )}
      </Frame>
    );
  }
  if (line.kind === "skill-learned") {
    const shows = skillLineShows(line, mine, canChange);
    const words = skillLineWords(line, shows.undoing);
    return (
      <View
        testID="skill-line"
        style={{
          minHeight: TOUCH.taskRow,
          flexDirection: stack ? "column" : "row",
          alignItems: stack ? "flex-start" : "center",
          gap: S["space-2"],
          paddingHorizontal: 14,
        }}
      >
        <Txt
          testID="bot-line-words"
          accessibilityRole="text"
          accessibilityLiveRegion="polite"
          size={S["text-sm"]}
          color="text-muted"
          style={{ flexShrink: 1 }}
        >
          {redact(shows.refused === null ? words : `${words} ${undoRefusedWords(shows.refused)}`)}
        </Txt>
        {shows.undo && (
          <Button
            testID="skill-line-undo"
            label={UNDO}
            spoken={redact(`${UNDO}: ${words}`)}
            small
            onPress={undo}
          />
        )}
      </View>
    );
  }
  if (line.kind === "runs-on-changed") {
    const shows = skillLineShows(line, mine, canChange);
    const { agent, subscription } = line.from;
    const back = () =>
      yesTo(
        state,
        state.bots.find((each) => each.id === line.botId),
        agent,
        programNames(state.accounts.accounts)(agent, subscription, "inside"),
        undo,
      );
    return (
      <Frame
        words={runsOnLineWords(line, { id: makerId, name: maker }, shows.undoing)}
        refused={shows.refused}
        redact={redact}
      >
        {shows.undo && (
          <Buttons>
            <Button
              testID="runs-on-line-undo"
              label={redact(runsOnUndoWords(line))}
              small
              onPress={back}
            />
          </Buttons>
        )}
      </Frame>
    );
  }
  if (line.kind === "routine-changed") {
    const shows = routineLineShows(
      line,
      mine,
      now,
      canChange,
      !routineChangedSince(state, line) && lastRoutineLine(state.transcripts, line),
    );
    return (
      <Frame
        words={routineLineWords(line, maker, shows.undoing)}
        refused={shows.refused}
        redact={redact}
      >
        {shows.undo && (
          <Buttons>
            <Button
              testID="routine-line-undo"
              label={UNDO}
              spoken={redact(`${UNDO}: ${routineLineWords(line, maker)}`)}
              small
              onPress={undo}
            />
          </Buttons>
        )}
      </Frame>
    );
  }
  if (
    line.kind === "bot-setting-changed" ||
    line.kind === "run-setting-changed" ||
    line.kind === "mac-view-only"
  ) {
    // Its access to the Mac: only who may change that may put it back.
    const mayUndo =
      canChange && (line.kind !== "mac-view-only" || availableMac(state.connection) !== undefined);
    const shows = skillLineShows(line, mine, mayUndo);
    const words =
      line.kind === "run-setting-changed"
        ? runSettingLineWords(line, maker, shows.undoing)
        : line.kind === "mac-view-only"
          ? macViewOnlyLineWords(line, maker, shows.undoing)
          : settingLineWords(line, maker, shows.undoing);
    const job =
      line.kind !== "bot-setting-changed" || line.undone || shows.undoing
        ? null
        : settingJobWords(line);
    return (
      <Frame words={words} refused={shows.refused} redact={redact}>
        {job !== null && (
          <Txt testID="made-line-job" size={S["text-sm"]} color="text-faint" style={centred}>
            {redact(job)}
          </Txt>
        )}
        {shows.undo && (
          <Buttons>
            <Button
              testID="setting-line-undo"
              label={UNDO}
              spoken={redact(`${UNDO}: ${words}`)}
              small
              onPress={undo}
            />
          </Buttons>
        )}
      </Frame>
    );
  }
  const shows = renameLineShows(line, mine, state.bots, canChange);
  return (
    <Frame
      words={engineLineWords(line, maker, shows.undoing)!.before}
      refused={shows.refused}
      redact={redact}
    >
      {shows.undo && (
        <Buttons>
          <Button
            testID="rename-line-undo"
            label={redact(undoBackWords(line.from))}
            small
            onPress={undo}
          />
        </Buttons>
      )}
    </Frame>
  );
}

// A virtualized row can go away and come back while Undo is out. Keep the answer for this
// opening of the chat, and share the pending press even if the chat itself reopens.
type SettingPresses = Map<string, Store<LineUndo | null>>;
const presses = new WeakMap<object, SettingPresses>();

function settingPresses(owner: object): SettingPresses {
  const held = presses.get(owner);
  if (held) return held;
  const made: SettingPresses = new Map();
  presses.set(owner, made);
  return made;
}

export function SettingChangeLine({
  change,
  text,
  taskKey,
  connection,
  opened,
}: {
  change: NonNullable<TranscriptItem["settingChange"]>;
  text: string;
  taskKey: string;
  connection: ConnectionState;
  opened: GatewayStamp;
}) {
  const { client, send, redact } = useRuntime();
  const { changeId } = change;
  const key = JSON.stringify([opened.gatewayId, opened.target, changeId]);
  const out = settingPresses(client);
  const here = settingPresses(opened);
  const press = out.get(key) ?? here.get(changeId) ?? createStore<LineUndo | null>(null);
  // Undoing a newer change can make this one current again, without its old refusal.
  if (change.replaced) here.delete(changeId);
  else here.set(changeId, press);
  const pressed = useSyncExternalStore(press.subscribe, press.get);
  const shows = settingChangeShows(change, change.replaced ? null : pressed, connection);
  useSpoken(shows.refused !== null && redact(undoRefusedWords(shows.refused, pressed?.whole)));
  const askedUndo = useUndoneSaid(change.undone);
  const undo = () => {
    const changeIn = (state: ClawtrateState) =>
      state.transcripts[taskKey]?.items.find((item) => item.settingChange?.changeId === changeId)
        ?.settingChange;
    const now = client.store.get();
    const current = changeIn(now);
    if (
      out.has(key) ||
      !sameStamp(opened, now.connection) ||
      !current ||
      !settingChangeShows(current, press.get(), now.connection).undo
    )
      return;
    out.set(key, press);
    askedUndo(true);
    press.set({ refused: null });
    // The change can be replaced and become current again while its row is off screen.
    let finished = false;
    const stop = client.store.subscribe((state) => {
      if (sameStamp(opened, state.connection) && changeIn(state)?.replaced) lose(null);
    });
    void send({ type: "undoSetting", changeId, stamp: opened }).then(
      () => finish(null),
      (error: unknown) => lose(settingUndoRefusal(error)),
    );
    function lose(result: LineUndo | null) {
      askedUndo(false);
      finish(result);
    }
    function finish(result: LineUndo | null) {
      if (finished) return;
      finished = true;
      stop();
      out.delete(key);
      press.set(result);
    }
  };
  return (
    <Frame words={text} refused={shows.refused} whole={pressed?.whole} redact={redact}>
      {shows.undo && sameStamp(opened, connection) && (
        <Buttons>
          <Button
            testID="setting-change-undo"
            label={UNDO}
            spoken={`${UNDO}: ${text.split("\n")[0]}`}
            small
            onPress={undo}
          />
        </Buttons>
      )}
    </Frame>
  );
}

const centred = { textAlign: "center" } as const;

/** The time, a minute at a time while `on`: a removed routine's Undo goes at its line's `until`. */
export function useMinuteClock(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

/** The line's sentence, read whole, then what a refused Undo said, then its parts. */
function Frame({
  words,
  refused,
  whole,
  redact,
  children,
}: {
  words: string;
  refused: string | null;
  whole?: boolean | undefined;
  redact: (text: string) => string;
  children: ReactNode;
}) {
  const said = redact(refused === null ? words : `${words} ${undoRefusedWords(refused, whole)}`);
  return (
    <View
      testID="bot-line"
      style={{ paddingHorizontal: 14, paddingVertical: 5, gap: S["space-2"], alignItems: "center" }}
    >
      <Txt
        testID="bot-line-words"
        accessibilityRole="text"
        accessibilityLiveRegion="polite"
        size={S["text-sm"]}
        color="text-faint"
        style={centred}
      >
        {said}
      </Txt>
      {children}
    </View>
  );
}

/** The line's buttons, side by side, wrapping under the sentence when they don't fit. */
function Buttons({ children }: { children: React.ReactNode }) {
  return (
    <View
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        justifyContent: "center",
        gap: S["space-2"],
      }}
    >
      {children}
    </View>
  );
}

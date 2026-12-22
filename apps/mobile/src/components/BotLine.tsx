// A bot's own line in its task on the engine: one it made ("Otto made Pip.", its job in grey, Open
// and Undo), its own rename ("Disk Bot renamed itself to Otto.", "Undo: back to Disk Bot"), as
// the desktop's `MadeLine` and `OwnRenameLine` draw them, a skill it learned ("Learned a skill:
// tide-table", Undo), drawn as a finished run's row is, as the desktop's `SkillLine`, or its move
// of a bot to another model ("Otto moved Pip to Opus on Claude Code.", "Undo: back to Codex"), as
// the desktop's `RunsOnLine`, or its change to its own job, instructions or Ask before changes
// ("Otto changed its job.", the new job in grey, Undo), as the desktop's `SettingLine`. The words
// and when each part shows are the shared ones (`engine-lines.ts`, `line-words.ts`); the look is
// `EngineLine`'s quiet centred line, its buttons wrapped under it. A line is part of the task's
// record: no Close.

import { botMainConversationKey, gatewayStamp } from "@clawtrate/core";
import { useContext, useState, type ReactNode } from "react";
import { View } from "react-native";
import {
  engineLineWords,
  runsOnLineWords,
  runsOnUndoWords,
  settingJobWords,
  settingLineWords,
  skillLineWords,
} from "../../../../packages/ui/src/engine-lines.ts";
import {
  canChangeBots,
  madeJobWords,
  madeLineShows,
  OPEN,
  renameLineShows,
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
import type { BotOwnLine } from "../presentation/engine-lines.ts";
import { useClawtrateState, useRuntime } from "../runtime.ts";
import { ThreadLinksContext } from "../thread-links.ts";
import { S, TOUCH } from "../theme/index.ts";
import { Button, Txt } from "./ui.tsx";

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
  const [pressed, setPressed] = useState<Pressed | null>(null);
  const id =
    line.kind === "bot-made"
      ? line.makeId
      : line.kind === "bot-renamed"
        ? line.renameId
        : line.changeId;
  const mine = pressed?.id === id ? pressed : null;
  // The phone has no read-only host of its own: the connection says it all.
  const canChange = canChangeBots(state.connection);
  const undo = () => {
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
              ? { type: "undoRunsOn", botId: line.botId, changeId: line.changeId, stamp }
              : { type: "undoBotSetting", botId: line.botId, changeId: line.changeId, stamp },
    ).then(
      () => setPressed(null),
      (error: unknown) =>
        setPressed({ id, refused: error instanceof Error ? error.message : String(error) }),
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
          flexDirection: "row",
          alignItems: "center",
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
              onPress={undo}
            />
          </Buttons>
        )}
      </Frame>
    );
  }
  if (line.kind === "bot-setting-changed") {
    const shows = skillLineShows(line, mine, canChange);
    const words = settingLineWords(line, maker, shows.undoing);
    const job = line.undone || shows.undoing ? null : settingJobWords(line);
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

const centred = { textAlign: "center" } as const;

/** The line's sentence, read whole, then what a refused Undo said, then its parts. */
function Frame({
  words,
  refused,
  redact,
  children,
}: {
  words: string;
  refused: string | null;
  redact: (text: string) => string;
  children: ReactNode;
}) {
  const said = redact(refused === null ? words : `${words} ${undoRefusedWords(refused)}`);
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

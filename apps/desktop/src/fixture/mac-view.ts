// Otto using the Mac in the open chat (`mac=` in the address), as the engine client folds it, with a
// made-up screen drawn from one clock. No capture runs and no real screen is read.
//   &mac=run       the whole run by itself: looks, types, asks a question, goes on, ends
//   &mac=turn      the same, and its picture is opened, turned round on the way, and opened again
//   &mac=looking, working, writing, waiting, person, locked, paused, other   one moment, standing still
//   &macon=paired  seen from another Mac of its owner's
// With &motion=reduce nothing moves.
import type {
  BridgeCommand,
  BridgeResultFor,
  ClawtrateBridge,
  ClawtrateState,
  MacView,
} from "@clawtrate/core";
import { OPEN_BOT, OPEN_TASK } from "./data.ts";
import { withEngineTier } from "./engine-connection.ts";
import * as engine from "./engine-task.ts";
import { drawScreen } from "./mac-screen.ts";

/** Each moment, and where the made-up screen's clock stands in it, in seconds. */
const MOMENTS = {
  looking: 1.6,
  working: 6.4,
  writing: 6.4,
  waiting: 10,
  person: 8,
  locked: 8,
  paused: 8,
  other: 8,
};
type Moment = keyof typeof MOMENTS;
const PLAYED = ["run", "turn"];
const TURN = "turn-mac";

export const isMacScene = (name: string | null): name is string =>
  name !== null && (name in MOMENTS || PLAYED.includes(name));

type Bridge = ClawtrateBridge & {
  setState(change: (state: ClawtrateState) => ClawtrateState): void;
};

export function macScene(bridge: Bridge, name: string, paired: boolean): void {
  const plays = PLAYED.includes(name);
  const started = Date.now() - 4000;
  let clock = plays ? 0 : MOMENTS[name as Moment];
  let moment: Moment | "ended" = plays ? "looking" : (name as Moment);
  let held = name === "paused";
  let answered = false;
  let frames = 0;

  const rows = (): engine.TaskRows => {
    const call = (n: number, title: string, runs: boolean) =>
      engine.item({
        id: `call-${n}`,
        turnId: TURN,
        kind: "tool_call",
        title,
        ...(title === "computer" && { engineTool: title }),
        ordinal: n + 2,
        startedAt: started + n * 1000,
        ...(runs ? { status: "running" } : { endedAt: started + n * 1000 + 500 }),
      });
    const over = moment === "ended";
    return {
      messages: [
        engine.message({
          id: "mac-ask",
          role: "person",
          text: "Put this month’s meter readings into the table.",
          createdAt: started,
          ordinal: 1,
        }),
        engine.message({
          id: "mac-start",
          role: "bot",
          text: "I’ll read them off the PDF and type them in.",
          turnId: TURN,
          createdAt: started + 500,
          ordinal: 2,
        }),
        ...(moment === "writing"
          ? [
              engine.message({
                id: "mac-note",
                role: "bot",
                text: "The first three readings are in. Next come flats 4 to 6.",
                turnId: TURN,
                createdAt: started + 2000,
                ordinal: 5,
                callsBefore: 1,
              }),
            ]
          : []),
        ...(over
          ? [
              engine.message({
                id: "mac-done",
                role: "bot",
                text: "All six readings are in the table. Flat 3 is 4,182, as you said.",
                turnId: TURN,
                createdAt: Date.now(),
                ordinal: 9,
                callsBefore: 3,
              }),
            ]
          : []),
      ],
      turns: [
        engine.turn({
          id: TURN,
          messageId: "mac-ask",
          createdAt: started,
          ...(over && { status: "finished", endedAt: Date.now() }),
        }),
      ],
      items: [
        call(1, "computer", moment === "looking"),
        ...(moment === "working" ? [call(2, "computer", true)] : []),
        ...(moment === "other" ? [call(2, "Write", true)] : []),
      ],
      requests:
        moment === "waiting"
          ? [
              engine.request({
                id: "mac-question",
                turnId: TURN,
                kind: "question",
                prompt: "The reading for flat 3 is smudged. Which one is it?",
                options: [
                  { id: "4,182", label: "4,182" },
                  { id: "4,782", label: "4,782" },
                ],
                createdAt: started + 3000,
              }),
            ]
          : [],
    };
  };
  /** What the engine's row of the task says of the session. */
  const session = () =>
    moment === "ended"
      ? {}
      : {
          usesMac: true as const,
          sawMac: true as const,
          ...(held && { macPaused: true as const, macWaits: true as const }),
          ...(moment === "person" && { personAtMac: true as const }),
        };
  const tell = (fold: boolean, over = false) =>
    bridge.setState((state) => ({
      ...state,
      tasksByBot: {
        ...state.tasksByBot,
        [OPEN_BOT]: state.tasksByBot[OPEN_BOT]!.map((task) => {
          if (task.key !== OPEN_TASK) return task;
          const { usesMac: _, sawMac: _saw, macPaused: _p, macWaits: _w, ...rest } = task;
          const { personAtMac: _at, ...plain } = rest;
          return { ...plain, ...(over ? {} : session()) };
        }),
      },
      ...(fold && {
        transcripts: {
          ...state.transcripts,
          [OPEN_TASK]: engine.folded(OPEN_TASK, OPEN_BOT, rows(), Date.now(), {
            bots: state.bots,
          }),
        },
      }),
    }));

  bridge.setState((state) => ({
    ...state,
    connection: {
      ...withEngineTier(state.connection, paired ? "manage" : "owner"),
      ...(paired
        ? { computer: "Studio Mac", gatewayName: "Studio Mac", macComputer: true as const }
        : { computer: "this Mac" }),
    },
    bots: state.bots.map((bot) => (bot.id === OPEN_BOT ? { ...bot, canUseMac: true } : bot)),
  }));
  tell(true);

  const picture = (full: boolean, view: boolean): MacView => {
    const said = {
      working: moment !== "ended",
      ...(moment === "looking" && !held && { looks: true as const }),
      control: held,
    };
    if (moment === "locked") return { status: "locked", ...said };
    return {
      status: "frame",
      jpeg: drawScreen(clock, full),
      ...(moment !== "ended" && { turnId: TURN }),
      ...said,
      ...(held && full && view && { frameId: String(++frames), validForMs: 1200 }),
    };
  };
  const own = bridge.invoke.bind(bridge);
  bridge.invoke = (<C extends BridgeCommand>(command: C): Promise<BridgeResultFor<C>> => {
    const answer = (value: unknown) => Promise.resolve(value as BridgeResultFor<C>);
    if (command.type === "viewMac") {
      // As the engine does: a view opened from the chat has nothing to show once its run is over.
      const run = bridge.getState().transcripts[OPEN_TASK]?.runs.at(-1);
      if (command.runId && (run?.state === "stopping" || run?.state === "stopped"))
        return answer({ status: "failed", working: false, control: false });
      return answer(picture(command.full, !!command.view));
    }
    if (command.type === "inputMac") return answer(true);
    if (command.type !== "controlMac") return own(command);
    held = command.take;
    tell(false);
    return answer(held);
  }) as ClawtrateBridge["invoke"];

  const now = (): Moment | "ended" => {
    if (clock < 3) return "looking";
    if (clock < 8) return "working";
    if (clock < 10) return "looking";
    if (!answered) return "waiting";
    return clock < 14.4 ? "working" : clock < 15.6 ? "looking" : "ended";
  };
  const press = (what: string) => document.querySelector<HTMLElement>(what)?.click();
  /** The picture's way there and back, turned round before it arrives. */
  const turns = () => {
    press("button.live-mac-open");
    setTimeout(() => press(".mac-view[open] .icon-button"), 150);
    setTimeout(() => press(".mac-view[open] .mac-picture"), 230);
    setTimeout(() => press(".mac-view[open] .icon-button"), 1300);
  };
  let before = performance.now();
  let turned = 0;
  const timer = setInterval(() => {
    const at = performance.now();
    const passed = (at - before) / 1000;
    before = at;
    const chat = bridge.getState().transcripts[OPEN_TASK];
    const run = chat?.runs.at(-1);
    if (run?.state === "stopping" || run?.state === "stopped") {
      // As the engine does: Stop ends the bot's use of the Mac before the run is over.
      tell(false, true);
      clearInterval(timer);
      return;
    }
    if (!plays || held) return;
    if (moment === "waiting") {
      if (chat?.questions.some(({ status }) => status === "pending")) return;
      answered = true;
    }
    clock += passed;
    if (now() === "waiting") clock = 10;
    if (name === "turn" && clock > 1.5 + turned * 3 && turned < 2) {
      turned += 1;
      turns();
    }
    if (now() === moment) return;
    moment = now();
    tell(true);
    if (moment === "ended") clearInterval(timer);
  }, 100);
}

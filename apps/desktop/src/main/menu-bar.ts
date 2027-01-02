// Bots on this Mac keep working with the window closed: while the app works with this Mac's own
// engine, Clawtrate is in the macOS menu bar, with the bots waiting and working, also once its last
// window has closed. An active session using this Mac can also keep it there until the person stops
// it. On a Mac the app stays in the Dock after its last window closes, with bots here or without.
// Windows and Linux quit when their last window closes.

import {
  endsWithEngine,
  noticeName,
  RECORDING_DRAFT,
  openServiceWaits,
  serviceWaitId,
  waitsForPerson,
  type ClawtrateState,
  type NoticeTarget,
} from "@clawtrate/core";
import type { ComputerActivity } from "@clawtrate/engine";
import type { EngineClient } from "@clawtrate/engine-client";
import type { MachinesRuntime } from "../host/machines.ts";
import type { ThisMac } from "../host/this-mac.ts";
import type { PageEdits } from "../page-edits.ts";
import { whereLost, type LostWords } from "./lost-words.ts";

/** What a line of the menu does when chosen. */
export type MenuBarAction = "open" | "quit" | NoticeTarget;

export type MenuBarLine =
  | { kind: "state"; label: string }
  | { kind: "separator" }
  | { kind: "action"; label: string; action: MenuBarAction };

/**
 * The menu bar item: the count beside its image ("" for none) and its menu. `control` is there while
 * a bot of the app's own engine has this Mac, with whether someone took control of it.
 */
export type MenuBar = { count: string; lines: MenuBarLine[]; control?: { paused: boolean } };

/** The state the decisions read: the engine's, or null when the app runs on no engine. */
type Engine = Pick<ClawtrateState, "connection" | "bots" | "tasksByBot"> | null;

/**
 * Whether Clawtrate has something to keep going on this Mac with no window open: its own engine, or
 * a session using the Mac, whose temporary item can be there when the usual menu is absent.
 */
export function worksWithoutWindow(platform: string, engine: Engine, usingMac = false): boolean {
  return (
    platform === "darwin" &&
    (usingMac || (engine !== null && engine.connection.otherComputer?.current !== true))
  );
}

/** Count a bot once even when several tasks are running. */
export function workingBotIds(engine: NonNullable<Engine>): string[] {
  return Object.keys(engine.tasksByBot).filter((id) =>
    engine.tasksByBot[id]!.some((task) => task.status === "running"),
  );
}

export function quitQuestion(engine: NonNullable<Engine>): string | null {
  const working = workingBotIds(engine);
  if (!working.length) return null;
  if (working.length > 1) return `${working.length} bots are still working. Quit and stop them?`;
  const bot = engine.bots.find((bot) => bot.id === working[0]);
  return `${noticeName(bot?.name ?? "") ?? "A bot"} is still working. Quit and stop it?`;
}

/** The bots with a run the engine's stop ends: at work, or waiting for approval or a hidden answer. */
export const stoppedBotIds = ({ tasksByBot }: NonNullable<Engine>): string[] =>
  Object.keys(tasksByBot).filter((id) => tasksByBot[id]!.some(endsWithEngine));

/** What a yes covers: on Windows each run that the engine's stop ends, elsewhere its bot. */
const stoppedRuns = (engine: NonNullable<Engine>): string[] =>
  process.platform === "win32"
    ? Object.values(engine.tasksByBot)
        .flat()
        .filter(endsWithEngine)
        .map((task) => `${task.botId} ${task.running?.turnId ?? task.key}`)
    : stoppedBotIds(engine);

/** `quitQuestion`, and its words where quitting also ends a request. */
function stopQuestion(engine: NonNullable<Engine>, stops: string[]): string | null {
  const working = workingBotIds(engine).length;
  const hidden = stops.some((id) => engine.tasksByBot[id]!.some((task) => task.liveHiddenQuestion));
  if (!hidden && stops.length === working) return quitQuestion(engine);
  if (stops.length > 1)
    return `${stops.length} bots are ${working ? "still working or " : ""}waiting for ${hidden ? "you" : "approval"}. Quit and stop them?`;
  const bot = engine.bots.find((bot) => bot.id === stops[0]);
  return `${noticeName(bot?.name ?? "") ?? "A bot"} is waiting for ${hidden ? "a hidden answer" : "approval"}. Quit and stop it?`;
}

/**
 * This Mac's bots that run in the background, as the app follows them (`this-mac.ts`); null without
 * them, as while `JOINS_THIS_MAC` is off. `joined`: the app holds a session there.
 */
export type Background<Client = { readonly state: NonNullable<Engine> }> = {
  client: Client;
  joined: boolean;
} | null;

/** Where the app has them: in place of its own engine when it opened on them, else in its list. */
export function backgroundBots(
  here: Pick<ThisMac, "engine" | "status">,
  runtime: Pick<MachinesRuntime, "local" | "homeClients"> & {
    client: Pick<MachinesRuntime["client"], "state">;
  },
): Background<EngineClient> {
  if (here.engine) return { client: runtime.local, joined: here.status().joined };
  const home = runtime.client.state.botHomes?.find((each) => each.thisMac);
  const client = home && runtime.homeClients().get(home.id);
  return client ? { client, joined: true } : null;
}

const answers = (background: NonNullable<Background>) =>
  background.client.state.connection.status === "connected";

/** Whether there are background bots to tell of. An engine that doesn't answer may have some. */
const hasBots = (background: Background): boolean =>
  !!background?.joined && (!answers(background) || background.client.state.bots.length > 0);

type Computers = Partial<
  Pick<ClawtrateState, "botHomes" | "botHomeId" | "connection" | "engineUpdate">
>;

/**
 * This app retries when the other computer reports busy bots. Until it answers, it can
 * still ask us to wait. A wait the other computer took over survives this app closing.
 */
export function waitingUpdates(state?: Computers | null) {
  if (!state) return [];
  const homes = state.botHomes?.filter((home) => !home.ended && !home.replaced) ?? [
    {
      id: state.botHomeId ?? state.connection?.gatewayId ?? "",
      name: state.connection?.computer ?? "",
      engineUpdate: state.engineUpdate,
    },
  ];
  return homes.flatMap((home) => {
    const update = home.engineUpdate;
    if (
      update?.phase !== "waiting" &&
      !(update?.phase === "updating" && !update.waitsForBots && !update.stopsBots)
    )
      return [];
    const name = noticeName(home.name) ?? "another computer";
    const warning =
      update.phase === "waiting"
        ? `Quitting cancels the update waiting for ${name}.`
        : `The update on ${name} isn't confirmed yet. If you quit, Clawtrate won't retry it.`;
    return [{ id: home.id, warning }];
  });
}

/**
 * A quit's question as its dialog shows it. Cancel comes last: macOS 15 gives the button added last
 * the keyboard, and the space bar presses that one.
 */
export type QuitDialog = { message: string; detail?: string; buttons: string[] };
/** The place of the button that quits, among a question's own. */
export const quitButton = (buttons: readonly string[]) =>
  buttons.findIndex((each) => each !== "Cancel" && each !== "Keep working");

/**
 * `stops`: what it says the quit stops (`stoppedRuns`). `keeps`: its sentence of who keeps working,
 * or "". `loses`: the words it says the quit loses, by their keys.
 */
type QuitAsk = {
  dialog: QuitDialog;
  stops: string[];
  keeps: string;
  loses: string[];
  entries?: number;
  edits?: PageEdits;
};

/** What was chosen; undefined where nothing had to be asked. */
type QuitAnswer = "keep" | "stop" | "cancel" | undefined;

export type { PageEdits };
const none: PageEdits = { pages: 0, files: 0 };
const moreEdits = (now = none, before = none) =>
  now.pages > before.pages ||
  now.files > before.files ||
  now.marks?.some((mark) => !before.marks?.includes(mark)) === true;

export function quitAsk(
  own: Engine,
  background: Background,
  update = false,
  lost: LostWords = new Map(),
  entries = 0,
  edits: PageEdits = none,
): QuitAsk | null {
  const ask = botsAndWords(own, background, update, lost);
  const { pages, files } = edits;
  if (!entries && !pages && !files) return ask;
  const parts = [
    entries && (entries === 1 ? "1 unsaved app entry" : `${entries} unsaved app entries`),
    files && (files === 1 ? "1 unsent attachment" : `${files} unsent attachments`),
    pages && (pages === 1 ? "changes on 1 page" : `changes on ${pages} pages`),
  ].filter(Boolean);
  const count =
    parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  if (!ask)
    return {
      dialog: {
        message: `Quit and lose ${count}?`,
        buttons: entries ? ["Keep working", "Quit anyway", "Cancel"] : ["Quit anyway", "Cancel"],
      },
      stops: [],
      keeps: "",
      loses: [],
      entries,
      edits,
    };
  const loss = `Quitting now will lose ${count}.`;
  ask.dialog.detail = [ask.dialog.detail, loss].filter(Boolean).join(" ");
  return { ...ask, entries, edits };
}

/**
 * What a quit asks: about the app's own bots it stops, the words it loses (#6988) and a waiting
 * recording (#7096). With background bots it adds to the first what becomes
 * of them. A restart for an update (`update`) comes back by itself, so it doesn't.
 */
function botsAndWords(
  own: Engine,
  background: Background,
  update: boolean,
  lost: LostWords,
): QuitAsk | null {
  const stops = own ? stoppedRuns(own) : [];
  // Restart has already asked about the recording in its own confirmation.
  const words = new Map(lost);
  const key = [...words.keys()].find((each) => each.startsWith(RECORDING_DRAFT));
  if (key) words.delete(key);
  const recording = !update && key ? lost.get(key) : undefined;
  const loses = [...(update ? words : lost).keys()];
  const message = own && stopQuestion(own, stoppedBotIds(own));
  const alsoRecording = recording ? `${recording} Quitting discards it.` : "";
  if (!message) {
    if (loses.length === 0) return null;
    const detail = words.size ? [whereLost(words), alsoRecording].filter(Boolean).join(" ") : "";
    const dialog = {
      message: words.size
        ? "Some of your words can't be kept. Quit and lose them?"
        : `${recording} Quit and lose it?`,
      ...(detail && { detail }),
      buttons: ["Quit anyway", "Cancel"],
    };
    return { dialog, stops, keeps: "", loses };
  }
  const also = [
    words.size ? `You'd also lose words that can't be kept. ${whereLost(words)}` : "",
    alsoRecording,
  ]
    .filter(Boolean)
    .join(" ");
  const buttons = ["Keep working", "Quit and stop", "Cancel"];
  if (update || !background || !hasBots(background))
    return { dialog: { message, ...(also && { detail: also }), buttons }, stops, keeps: "", loses };
  const keeps = answers(background)
    ? "On this Mac, only bots that run in the background keep working. "
    : "";
  const detail = `${also && `${also} `}${keeps}Notifications on this Mac stop until you open Clawtrate again.`;
  return { dialog: { message, detail, buttons }, stops, keeps, loses };
}

/**
 * What a client's engine has said by now, also while a question held this process: an answer to a
 * read comes after it. An engine that is gone says so instead, and one that says nothing is waited
 * for `ms`.
 */
export async function caughtUp(
  clients: Pick<EngineClient, "readNow" | "store">[],
  ms = 1_000,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  const over = new AbortController();
  // No read goes on a connection that is closing. It still says connected a moment longer.
  const left = ({ store }: Pick<EngineClient, "store">) =>
    new Promise<void>((resolve) => {
      const check = () => {
        if (store.get().connection.status !== "connected") resolve();
      };
      over.signal.addEventListener("abort", store.subscribe(check));
      check();
    });
  const read = clients.map(
    (client) =>
      client.readNow("devices.list", {})?.then(
        () => true,
        () => false,
      ) ?? left(client).then(() => false),
  );
  const current = await Promise.race([
    Promise.all(read).then((results) => results.every(Boolean)),
    late,
  ]);
  clearTimeout(timer);
  over.abort();
  return current;
}

/** How often a lost connection is looked at again (`pausedAndRead`). */
const AGAIN_MS = 250;

/**
 * Pauses the bots and reads what the engine said before that. An update's question holds this
 * process, and the engine cuts a connection that is silent for so long (`PING_INTERVAL_MS`): then
 * both are tried again for `ms`, until the app is connected again. `pause` answers `true` only
 * while the engine runs, so one that is gone isn't waited for. Once `over`, nothing is paused or
 * waited for any more.
 */
export async function pausedAndRead(
  pause: () => Promise<boolean | void>,
  read: () => Promise<boolean>,
  ms: number,
  over: () => boolean = () => false,
): Promise<boolean> {
  const until = performance.now() + ms;
  for (;;) {
    if (over()) return false;
    const paused = await pause();
    if (paused === false) return false;
    if (await read()) return true;
    if (!paused || performance.now() >= until) return false;
    await new Promise((done) => setTimeout(done, AGAIN_MS));
  }
}

/**
 * The chat goes on behind a question on the window (#6308). With no window the question holds
 * this process, but the engine can still start work. After either kind, an ordinary Quit waits
 * for the engine's news (`caughtUp`) before acting on a yes. It asks again when
 * the quit would stop a bot it didn't name, or when the ones it said keep working may not, or when
 * it would lose words it didn't say. A quit asked for meanwhile is the same one.
 */
export function quitAsker(app: {
  now(): {
    own: Engine;
    background: Background;
    lost?: LostWords;
    entries?: number;
    edits?: PageEdits;
    computers?: Computers | null;
  };
  show(dialog: QuitDialog, update: boolean): number | Promise<number>;
  caughtUp(): Promise<unknown>;
  /** The held quit goes ahead: it asks here once more, and is told `stop`. */
  quit(): void;
  /** Asked again, the person stayed. */
  stayed(answer: "keep" | "cancel"): void;
}) {
  let asking = false;
  let agreed = false;
  /** The quits asked about so far, and how many of them came before the restart under way. */
  let quits = 0;
  let before = 0;
  const named = ({ dialog }: QuitAsk, answer: number): "keep" | "stop" | "cancel" =>
    answer === quitButton(dialog.buttons)
      ? "stop"
      : dialog.buttons[answer] === "Keep working"
        ? "keep"
        : "cancel";
  const hold = async (said: QuitAsk, shown: number | Promise<number>) => {
    let answer = named(said, await shown);
    while (answer === "stop") {
      await app.caughtUp();
      const next = current(false);
      if (
        next === null ||
        (!moreEdits(next.edits, said.edits) &&
          (next.entries ?? 0) <= (said.entries ?? 0) &&
          next.stops.every((id) => said.stops.includes(id)) &&
          next.loses.every((key) => said.loses.includes(key)) &&
          (said.keeps === "" || next.stops.length === 0 || next.keeps === said.keeps))
      )
        break;
      said = next;
      answer = named(said, await app.show(said.dialog, false));
    }
    asking = false;
    if (answer !== "stop") return app.stayed(answer);
    agreed = true;
    app.quit();
  };
  const current = (update: boolean | "move", added?: PageEdits): QuitAsk | null => {
    const { own, background, lost, entries, edits, computers } = app.now();
    // Restart and Move already asked in the window. Only new work needs another answer.
    // Move asks about a waiting recording here. Restart already named it in the window.
    const ask = quitAsk(
      own,
      update === "move" ? null : background,
      update === true,
      lost,
      entries,
      update ? added : edits,
    );
    const updates = waitingUpdates(computers);
    if (!updates.length) return ask;
    const loses = updates.map(({ id }) => `update ${id}`);
    const warning = updates.map(({ warning }) => warning).join(" ");
    if (!ask)
      return {
        dialog: { message: `${warning} Quit anyway?`, buttons: ["Quit anyway", "Cancel"] },
        stops: [],
        keeps: "",
        loses,
      };
    ask.loses.push(...loses);
    ask.dialog.detail = [ask.dialog.detail, warning].filter(Boolean).join(" ");
    return ask;
  };
  const choose = (
    update: boolean | "move" = false,
    added?: PageEdits,
  ): QuitAnswer | Promise<QuitAnswer> => {
    if (agreed) return "stop";
    if (asking) return "cancel";
    const ask = current(update, added);
    if (ask === null) return undefined;
    asking = true;
    if (!update) quits += 1;
    const shown = app.show(ask.dialog, Boolean(update));
    // On Windows a restart's question doesn't hold this process either. The restart waits for it.
    if (update && typeof shown !== "number")
      return shown
        .then(
          (answer) => named(ask, answer),
          () => "cancel" as const,
        )
        .finally(() => (asking = false));
    if (
      typeof shown !== "number" ||
      // A restart for an update goes on by itself: held, it would be a plain quit.
      (!update && named(ask, shown) === "stop")
    ) {
      // A question that fails is Cancel, and the next quit asks again.
      hold(ask, shown).catch(() => {
        asking = false;
        app.stayed("cancel");
      });
      return "cancel";
    }
    asking = false;
    return named(ask, shown);
  };
  // An app's unsaved entries have only a count: one more than the question said is a new loss.
  const losses = (update: true | "move" = true) => {
    const ask = current(update);
    const entries = Array.from({ length: ask?.entries ?? 0 }, (_, at) => `app entry ${at + 1}`);
    return [...(ask?.loses ?? []), ...entries];
  };
  return Object.assign(choose, {
    losses,
    /** A restart for an update looks for the first time whether it has to ask. */
    restarts: () => void (before = quits),
    /** A quit was asked about since, or still is: its answer is the newer one. */
    overtaken: () => asking || quits !== before,
  });
}

type Quits = Pick<ReturnType<typeof quitAsker>, "restarts" | "overtaken">;

/**
 * The engine's pause can lapse while the question is open. Ask again at handoff only
 * for new work or draft keys the last question did not cover. A quit asked about since the first
 * look (`quits`) takes back what was said before it, and the next restart asks anew.
 */
export function restartQuestion(
  own: () => Engine,
  ask: (edits?: PageEdits) => QuitAnswer | Promise<QuitAnswer>,
  losses: () => readonly string[] = () => [],
  edits: () => PageEdits = () => none,
  quits?: Quits,
) {
  const first = edits();
  let confirmed = first;
  let named: string[] | undefined;
  let covered: readonly string[] = [];
  let looked = false;
  return (beforeAsk?: () => void) => {
    if (!looked) quits?.restarts();
    looked = true;
    if (quits?.overtaken()) {
      looked = false;
      confirmed = first;
      named = undefined;
      return "cancel";
    }
    const engine = own();
    const stops = engine ? stoppedRuns(engine) : [];
    const loses = losses();
    const now = edits();
    const added = moreEdits(now, confirmed);
    if (
      named &&
      !added &&
      stops.every((id) => named?.includes(id)) &&
      loses.every((key) => covered.includes(key))
    )
      return;
    const answered = (choice: QuitAnswer) => {
      if (choice === "keep" || choice === "cancel") return choice;
      // The first answer gets a second look at handoff. Every later yes needs a fresh pause too.
      const renew = named !== undefined && choice === "stop";
      named = stops;
      covered = loses;
      confirmed = now;
      return renew ? ("again" as const) : undefined;
    };
    // A move to Applications takes its progress window down before a question appears.
    if (stops.length || loses.length || added) beforeAsk?.();
    const choice = ask(added ? now : undefined);
    return choice instanceof Promise ? choice.then(answered) : answered(choice);
  };
}

/**
 * The question of a restart for an update. Whoever asks for one has named the recording that waits
 * then, in the window or the menu. One since then is asked about here, as a move to Applications
 * does. `recording`: what the waiting one goes by, another for each, and null while none waits.
 */
export function updateRestartQuestion(
  recording: () => string | null,
  own: () => Engine,
  ask: (update: true | "move", edits?: PageEdits) => QuitAnswer | Promise<QuitAnswer>,
  losses: (update: true | "move") => readonly string[],
  edits?: () => PageEdits,
  quits?: Quits,
) {
  const named = recording();
  const since = () => [recording()].filter((each) => each !== null && each !== named);
  const as = () => (since().length ? "move" : true);
  return restartQuestion(
    own,
    (added) => ask(as(), added),
    () => [...losses(as()), ...since().map(String)],
    edits,
    quits,
  );
}

/** The menu's last line: what a quit does. */
const quitLine = (own: Engine, background: Background): string =>
  !background || (own && stoppedBotIds(own).length > 0)
    ? "Quit and stop bots on this Mac"
    : hasBots(background)
      ? "Quit and stop notifications on this Mac"
      : "Quit Clawtrate";

/**
 * Whether the menu offers Take control, and what it says: read from the engine's row of the task, as
 * the chat's line is, and only for who may press it in the computer view.
 */
function controlOf(own: Engine): MenuBar["control"] {
  const task = Object.values(own?.tasksByBot ?? {})
    .flat()
    .find((each) => each.usesMac);
  if (!own || !task || own.connection.status !== "connected") return undefined;
  const { scopes, macAccessOnly, virtualScreen } = own.connection;
  if (!scopes.includes("owner") || macAccessOnly || virtualScreen) return undefined;
  return { paused: task.macPaused === true };
}

/**
 * The menu bar item while bots live on this Mac, the app's own engine's and the background ones;
 * null otherwise.
 */
export function menuBarOf(
  platform: string,
  own: Engine,
  background: Background = null,
): MenuBar | null {
  if (!worksWithoutWindow(platform, own ?? background?.client.state ?? null)) return null;
  const engines = [
    ...(own ? [own] : []),
    ...(background && answers(background) ? [background.client.state] : []),
  ];
  const working = engines.flatMap(workingBotIds).length;
  const waiting = engines.flatMap(({ bots, tasksByBot, connection }) =>
    bots.flatMap((bot) => {
      const task = tasksByBot[bot.id]?.find(waitsForPerson);
      return task ? [{ bot, task, gatewayId: connection.gatewayId }] : [];
    }),
  );
  const first = waiting[0];
  const lines: MenuBarLine[] = [];
  if (first?.gatewayId && first.task.sessionId) {
    const { bot, task, gatewayId } = first;
    // A reply to Slack or Discord can wait alongside a question. Name the card this row opens.
    const reply = task.waitingFor ? undefined : openServiceWaits(task)[0];
    const requestId = reply ? serviceWaitId(reply.seq) : task.asking?.requestId;
    lines.push({
      kind: "action",
      label:
        waiting.length === 1
          ? `${noticeName(bot.name) ?? "A bot"} needs you`
          : `${waiting.length} bots need you`,
      action: {
        gatewayId,
        botId: bot.id,
        taskKey: task.key,
        sessionId: first.task.sessionId,
        card: reply ? "approval" : (task.waitingFor ?? null),
        ...(requestId !== undefined && { requestId }),
      },
    });
  }
  lines.push(
    {
      kind: "state",
      label:
        working === 0
          ? "No bots working right now"
          : `${working} ${working === 1 ? "bot" : "bots"} working on this Mac`,
    },
    { kind: "separator" },
    { kind: "action", label: "Open Clawtrate", action: "open" },
    { kind: "action", label: quitLine(own, background), action: "quit" },
  );
  const control = controlOf(own);
  return { count: working > 0 ? String(working) : "", lines, ...(control && { control }) };
}

export function menuBarTemplate(
  bar: MenuBar,
  actions: { open(): void; quit(): void; choose(target: NoticeTarget): void },
) {
  return bar.lines.map((line) => {
    if (line.kind === "separator") return { type: "separator" as const };
    if (line.kind === "state") return { label: line.label, enabled: false };
    const { label, action } = line;
    return {
      label,
      click: typeof action === "string" ? actions[action] : () => actions.choose(action),
    };
  });
}

/**
 * A windowless session adds a local Stop above any menu the person already has. While it is a bot's,
 * `control` puts the computer view's own two buttons before it, whichever of them does something.
 */
export function computerMenuTemplate(
  current: ComputerActivity | null,
  usual: ReturnType<typeof menuBarTemplate>,
  control?: { paused: boolean; press(take: boolean): void },
) {
  if (!current) return usual;
  const name = noticeName(current.name ?? "");
  const offered = current.kind === "bot" ? control : undefined;
  const label =
    current.kind !== "bot"
      ? `${name ?? "A paired device"} is ${current.kind} this Mac`
      : offered?.paused
        ? `${name ?? "A bot"} is paused on this Mac`
        : current.waiting
          ? "Waiting while you use the Mac"
          : `${name ?? "A bot"} is using this Mac`;
  return [
    { label, enabled: false },
    ...(offered
      ? [
          {
            label: offered.paused ? "Watching" : "Take control",
            click: () => offered.press(!offered.paused),
          },
        ]
      : []),
    { label: "Stop computer use", click: current.stop },
    ...(usual.length ? [{ type: "separator" as const }, ...usual] : []),
  ];
}

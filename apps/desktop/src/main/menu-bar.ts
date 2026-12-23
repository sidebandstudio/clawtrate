// Bots on this Mac keep working with the window closed: while the app works with this Mac's own
// engine, Clawtrate is in the macOS menu bar, with the bots waiting and working, also once its last
// window has closed. An active session using this Mac can also keep it there until the person stops
// it. On a Mac the app stays in the Dock after its last window closes, with bots here or without.
// Windows and Linux quit when their last window closes.

import {
  noticeName,
  openServiceWaits,
  waitsForPerson,
  type ClawtrateState,
  type NoticeTarget,
} from "@clawtrate/core";
import type { ComputerActivity } from "@clawtrate/engine";
import type { EngineClient } from "@clawtrate/engine-client";
import type { MachinesRuntime } from "../host/machines.ts";
import type { ThisMac } from "../host/this-mac.ts";
import type { AddedOnce } from "./login-item.ts";

/** What a line of the menu does when chosen. */
export type MenuBarAction = "open" | "quit" | NoticeTarget;

export type MenuBarLine =
  | { kind: "state"; label: string }
  | { kind: "separator" }
  | { kind: "action"; label: string; action: MenuBarAction };

/** The menu bar item: the count beside its image ("" for none) and its menu. */
export type MenuBar = { count: string; lines: MenuBarLine[] };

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

/** A quit's question as its dialog shows it: the default button first, the quit next, Cancel last. */
export type QuitDialog = { message: string; detail?: string; buttons: string[] };

/** `stops`: the own bots it says the quit stops. `keeps`: its sentence of who keeps working, or "". */
type QuitAsk = { dialog: QuitDialog; stops: string[]; keeps: string };

/**
 * What a quit asks. A working bot of the app's own is asked about every time. The background bots
 * are asked about once (`asked`), and add what becomes of them to the other question. A restart for
 * an update (`update`) comes back by itself, so it asks nothing about them.
 */
export function quitAsk(
  own: Engine,
  background: Background,
  asked: boolean,
  update = false,
): QuitAsk | null {
  const working = own && quitQuestion(own);
  const stops = own ? workingBotIds(own) : [];
  const buttons = ["Keep working", "Quit and stop", "Cancel"];
  if (update || !background || !hasBots(background))
    return working ? { dialog: { message: working, buttons }, stops, keeps: "" } : null;
  if (!working && asked) return null;
  const keeps = !answers(background)
    ? ""
    : own?.bots.length
      ? "On this Mac, only bots that run in the background keep working. "
      : "Your bots keep working. ";
  const detail = `${keeps}Notifications on this Mac stop until you open Clawtrate again.`;
  const dialog = working
    ? { message: working, detail, buttons }
    : { message: "Quit Clawtrate?", detail, buttons: ["Keep in menu bar", "Quit", "Cancel"] };
  return { dialog, stops, keeps };
}

/**
 * What a client's engine said while a question held this process: an answer to a read comes after
 * it. An engine that is gone says so instead, and one that says nothing is waited for `ms`.
 */
export async function caughtUp(
  clients: Pick<EngineClient, "readNow" | "store">[],
  ms = 1_000,
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, ms)));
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
  const read = clients.map((client) => client.readNow("devices.list", {}) ?? left(client));
  await Promise.race([Promise.allSettled(read), late]);
  clearTimeout(timer);
  over.abort();
}

/**
 * Asks before a quit. With background bots, Quit is held until what was asked is known to be so
 * still (`caughtUp`: the dialog holds the process, so nothing changes here while it is up). It asks
 * again when the quit would stop a bot it didn't name, or when the ones it said keep working may
 * not. A quit asked for meanwhile is the same one. It counts as asked once the answer is Quit, and
 * is kept before the app quits: Keep and Cancel are no quit, so the next one asks.
 */
export function quitAsker(app: {
  now(): { own: Engine; background: Background };
  show(dialog: QuitDialog): number;
  caughtUp(): Promise<void>;
  asked: Pick<AddedOnce, "added" | "mark">;
  /** The held quit goes ahead: it asks here once more, and is told `stop`. */
  quit(): void;
  /** Asked again, the person stayed. */
  stayed(answer: "keep" | "cancel"): void;
}) {
  let asking = false;
  let agreed = false;
  const answerTo = (ask: QuitAsk) => {
    const answer = app.show(ask.dialog);
    return answer === 0 ? "keep" : answer === 1 ? "stop" : "cancel";
  };
  const hold = async (said: QuitAsk) => {
    let answer: ReturnType<typeof answerTo> = "stop";
    while (answer === "stop") {
      await app.caughtUp();
      const { own, background } = app.now();
      // Whatever was asked before, so that what was said now can be held against it.
      const next = quitAsk(own, background, false);
      if (
        next === null ||
        (next.stops.every((id) => said.stops.includes(id)) &&
          (said.keeps === "" || next.keeps === said.keeps))
      )
        break;
      said = next;
      answer = answerTo(said);
    }
    asking = false;
    if (answer !== "stop") return app.stayed(answer);
    if (said.dialog.detail !== undefined) app.asked.mark();
    agreed = true;
    app.quit();
  };
  return (update = false): "keep" | "stop" | "cancel" | undefined => {
    if (agreed) return "stop";
    if (asking) return "cancel";
    const { own, background } = app.now();
    const ask = quitAsk(own, background, background !== null && app.asked.added(), update);
    if (ask === null) return undefined;
    asking = background !== null;
    const answer = answerTo(ask);
    if (answer === "stop" && ask.dialog.detail !== undefined) {
      void hold(ask);
      return "cancel";
    }
    asking = false;
    return answer;
  };
}

/** The menu's last line. Once the background bots' question was asked, this line says it instead. */
const quitLine = (own: Engine, background: Background, asked: boolean): string =>
  !background || (own && quitQuestion(own))
    ? "Quit and stop bots on this Mac"
    : asked && hasBots(background)
      ? "Quit and stop notifications on this Mac"
      : "Quit Clawtrate";

/**
 * The menu bar item while bots live on this Mac, the app's own engine's and the background ones;
 * null otherwise. `asked`: the first quit with background bots has asked.
 */
export function menuBarOf(
  platform: string,
  own: Engine,
  background: Background = null,
  asked = false,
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
        // What waits from Slack or Discord is a yes or a no too (#4187).
        card: task.waitingFor ?? (openServiceWaits(task).length > 0 ? "approval" : null),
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
    { kind: "action", label: quitLine(own, background, asked), action: "quit" },
  );
  return { count: working > 0 ? String(working) : "", lines };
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

/** A windowless session adds a local Stop above any menu the person already has. */
export function computerMenuTemplate(
  current: ComputerActivity | null,
  usual: ReturnType<typeof menuBarTemplate>,
) {
  if (!current) return usual;
  const name = noticeName(current.name ?? "");
  const label =
    current.kind === "bot" && current.waiting
      ? "Waiting while you use the Mac"
      : current.kind === "bot"
        ? `${name ?? "A bot"} is using this Mac`
        : `${name ?? "A paired device"} is ${current.kind} this Mac`;
  return [
    { label, enabled: false },
    { label: "Stop computer use", click: current.stop },
    ...(usual.length ? [{ type: "separator" as const }, ...usual] : []),
  ];
}

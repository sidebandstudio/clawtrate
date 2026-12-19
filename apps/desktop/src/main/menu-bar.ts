// Bots on this Mac keep working with the window closed: while the app works with this Mac's own
// engine, closing its last window leaves Clawtrate in the macOS menu bar, its engine running,
// with the bots waiting and working. With bots on another computer, closing the window closes the
// app, and there is no menu bar item. Windows and Linux quit when their last window closes.

import { noticeName, type ClawtrateState, type NoticeTarget } from "@clawtrate/core";
import type { ComputerActivity } from "@clawtrate/engine";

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
 * Whether the app keeps running when its last window closes, rather than quitting: while bots
 * live on this Mac, on macOS, where the app works with its own engine, not another computer's.
 */
export function staysOnLastClose(platform: string, engine: Engine): boolean {
  return (
    platform === "darwin" && engine !== null && engine.connection.otherComputer?.current !== true
  );
}

/** Count a bot once even when several tasks are running. */
function workingBotIds(engine: NonNullable<Engine>): string[] {
  return Object.keys(engine.tasksByBot).filter((id) =>
    engine.tasksByBot[id]!.some((task) => task.status === "running"),
  );
}

export function quitQuestion(
  engine: NonNullable<Engine>,
  platform: "darwin" | "win32" = "darwin",
): string | null {
  const working = workingBotIds(engine);
  if (!working.length) return null;
  const where = platform === "win32" ? " on this PC" : "";
  const action = platform === "win32" ? "Exit" : "Quit";
  if (working.length > 1)
    return `${working.length} bots are still working${where}. ${action} and stop them?`;
  const bot = engine.bots.find((bot) => bot.id === working[0]);
  return `${noticeName(bot?.name ?? "") ?? "A bot"} is still working${where}. ${action} and stop it?`;
}

/** The menu bar item while bots live on this Mac; null otherwise. */
export function menuBarOf(platform: string, engine: Engine): MenuBar | null {
  if (!engine || !staysOnLastClose(platform, engine)) return null;
  const working = workingBotIds(engine).length;
  const waiting = engine.bots.flatMap((bot) => {
    const task = engine.tasksByBot[bot.id]?.find((task) => task.status === "waiting");
    return task ? [{ bot, task }] : [];
  });
  const first = waiting[0];
  const { gatewayId } = engine.connection;
  const lines: MenuBarLine[] = [];
  if (first && gatewayId && first.task.sessionId) {
    const { bot, task } = first;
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
        card: task.waitingFor ?? null,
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
    { kind: "action", label: "Quit and stop bots on this Mac", action: "quit" },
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
    current.kind === "bot"
      ? `${name ?? "A bot"} is using this Mac`
      : `${name ?? "A paired device"} is ${current.kind} this Mac`;
  return [
    { label, enabled: false },
    { label: "Stop computer use", click: current.stop },
    ...(usual.length ? [{ type: "separator" as const }, ...usual] : []),
  ];
}

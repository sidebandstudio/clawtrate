import {
  avatarFor,
  avatarScene,
  avatarVariation,
  WIDGET_COLORS,
  WIDGET_TEXT_MAX_CHARS,
  type AvatarChoice,
  type AvatarState,
  type ClawtrateState,
  type ShownWidget,
  type Task,
} from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import { tapOf, type Tap } from "./host/push.ts";

type KeptWidget = Omit<Tap, "engineId"> & { id: string; widget: ShownWidget };
type Working = Omit<Tap, "engineId"> & {
  turnId: string;
  state: "working" | "needsYou";
  since: number;
};
type Status = Working["state"] | "done" | "failed" | "stopped";

export type Widgets = {
  keep(engineId: string, json: string): Promise<void>;
  working(engineId: string, json: string): Promise<void>;
  faces(engineId: string, keep: string[], changed: Record<string, string>): Promise<void>;
  widgetToken(): Promise<string | null>;
  widgetPush(engineId: string, json: string | null): Promise<void>;
  reload(): Promise<void>;
  activities(engineId: string): Working[];
  forget(engineId?: string): Promise<void>;
  activity(
    engineId: string,
    botId: string,
    taskId: string,
    turnId: string,
    state: Status,
    since: number,
  ): Promise<void>;
  addListener(
    event: "activityTokens",
    listener: (token: { apnsToken: string; engineId?: string; turnId?: string }) => void,
  ): { remove(): void };
};

export function widgetTap(url: string): Tap | null {
  const match =
    /^dev\.clawtrate\.mobile:\/\/task\?engineId=([^&#]+)&botId=([^&#]+)&taskId=([^&#]+)(?:&say=([^&#]+))?$/.exec(
      url,
    );
  if (!match) return null;
  try {
    const [engineId, botId, taskId] = match.slice(1, 4).map(decodeURIComponent);
    const tap = tapOf({ engineId, botId, taskId });
    if (!tap || !match[4]) return tap;
    const say = decodeURIComponent(match[4]);
    if (
      /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(say) ||
      Array.from(say).length > WIDGET_TEXT_MAX_CHARS
    )
      return null;
    return { ...tap, say };
  } catch {
    return null;
  }
}

function face(id: string, choice: AvatarChoice) {
  const variation = avatarVariation(id);
  const scene = (pose: AvatarState) => {
    const { root, fit, shift, muted } = avatarScene(choice, pose, variation, { centred: true });
    return { root, fit, shift, muted };
  };
  const idle = scene("idle");
  return JSON.stringify({
    tint: choice.color in WIDGET_COLORS ? choice.color : "green",
    scenes: {
      working: scene("working"),
      needsYou: scene("waiting"),
      done: scene("done"),
      stopped: idle,
      failed: scene("blocked"),
      idle,
    },
  });
}

export function followWidgets(
  engine: Pick<EngineClient, "store">,
  phone: Widgets,
  ended: () => boolean,
  sample?: string | null,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let kept: string | undefined;
  let working: string | undefined;
  let faces: Map<string, string> | undefined;
  let active: Map<string, Working> | undefined;

  const write = async () => {
    timer = undefined;
    const state: ClawtrateState & { widgets?: KeptWidget[] } = engine.store.get();
    const { connection, bots, tasksByBot, transcripts } = state;
    const engineId = connection.gatewayId;
    const read = state.discovery.tasksRead;
    if (
      ended() ||
      !engineId ||
      connection.status !== "connected" ||
      read?.gatewayId !== engineId ||
      read.connectedAt !== connection.connectedAt
    )
      return;
    active ??= new Map(phone.activities(engineId).map((item) => [item.taskId, item]));
    const json =
      sample ??
      JSON.stringify({
        widgets: (state.widgets ?? []).map(({ id, botId, taskId, widget }) => ({
          id,
          botId,
          taskId,
          widget,
        })),
      });
    const next = new Map<string, Working>();
    const tasks: (Task & { runningTurnId?: string })[] = Object.values(tasksByBot).flat();
    const now = Date.now();
    for (const task of tasks) {
      if (task.status !== "running" && task.status !== "waiting") continue;
      const run = transcripts[task.key]?.runs.findLast(
        (run) => run.state === "running" || run.state === "waiting",
      );
      const previous = active.get(task.key);
      const turnId = task.runningTurnId ?? (run?.bound ? run.id : (previous?.turnId ?? ""));
      const since =
        run?.startedAt ?? task.runStartedAt ?? task.waitingSince ?? task.updatedAt ?? now;
      next.set(task.key, {
        botId: task.botId,
        taskId: task.key,
        turnId,
        state: task.status === "waiting" ? "needsYou" : "working",
        since: previous?.turnId === turnId ? previous.since : since / 1000,
      });
    }
    const names = Object.fromEntries(bots.map(({ id, name }) => [id, name]));
    const choices = new Map<string, string>();
    const changedFaces: Record<string, string> = {};
    for (const bot of bots) {
      const avatar = avatarFor(bot);
      if (avatar.kind !== "creature") continue;
      const key = JSON.stringify(avatar.choice);
      choices.set(bot.id, key);
      if (faces?.get(bot.id) !== key) changedFaces[bot.id] = face(bot.id, avatar.choice);
    }
    const facesChanged = choices.size !== faces?.size || Object.keys(changedFaces).length > 0;
    if (facesChanged) {
      await phone.faces(engineId, [...choices.keys()], changedFaces);
      if (ended()) return;
      faces = choices;
    }
    const items = [...next.values()];
    const board = {
      names,
      items,
      idle: bots[0]?.id,
      tasks: Object.fromEntries(
        tasks.filter((task) => !task.isMain).map((task) => [task.key, task.title]),
      ),
      owners: Object.fromEntries(tasks.map((task) => [task.key, task.botId])),
    };
    const record = JSON.stringify(board);
    const changed = record !== working;
    if (json !== kept) {
      await phone.keep(engineId, json);
      if (ended()) return;
      kept = json;
    } else if (!changed && !facesChanged) return;
    if (changed) {
      await phone.working(engineId, record);
      if (ended()) return;
      working = record;
      const activity = (item: Working, status: Status) =>
        phone
          .activity(engineId, item.botId, item.taskId, item.turnId, status, item.since)
          .catch(() => {});
      for (const item of items) {
        if (
          active.get(item.taskId)?.state !== item.state ||
          active.get(item.taskId)?.turnId !== item.turnId
        )
          void activity(item, item.state);
      }
      for (const item of active.values()) {
        if (next.get(item.taskId)?.turnId === item.turnId) continue;
        const status = tasks.find((task) => task.key === item.taskId)?.status;
        void activity(item, status === "done" || status === "failed" ? status : "stopped");
      }
      active = next;
    }
    await phone.reload();
  };

  // A stream of replies mustn't keep pushing the write further away.
  engine.store.subscribe(() => {
    if (!timer) timer = setTimeout(() => void write().catch(() => {}), 250);
  });
}

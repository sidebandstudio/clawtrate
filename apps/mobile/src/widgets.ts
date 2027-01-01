import {
  avatarFor,
  avatarScene,
  avatarVariation,
  WIDGET_COLORS,
  WIDGET_TEXT_MAX_CHARS,
  WIDGET_BUTTON_CONTROLS,
  type AvatarChoice,
  type AvatarState,
} from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import { tapOf, type Tap } from "./host/push.ts";

type Working = Omit<Tap, "engineId"> & {
  turnId: string;
  state: "working" | "needsYou";
  since: number;
};
/** `replaced`: another run of its task began or waits to, and nothing says how this one ended. */
type Status = Working["state"] | "done" | "failed" | "stopped" | "replaced";

export type Widgets = {
  publish(engineId: string, board: string, widgets: string): Promise<void>;
  faces(engineId: string, keep: string[], changed: Record<string, string>): Promise<void>;
  showWords(on: boolean): boolean;
  widgetToken(): Promise<string | null>;
  widgetPush(engineId: string, json: string | null): Promise<void>;
  reload(): Promise<void>;
  activities(engineId: string): Working[];
  storedEngines(): string[];
  forget(engineId?: string): Promise<void>;
  activity(
    engineId: string,
    botId: string,
    taskId: string,
    turnId: string,
    state: Status,
    since: number,
    mayStart: boolean,
  ): Promise<boolean>;
  addListener(
    event: "activityTokens",
    listener: (token: { apnsToken: string; engineId?: string; turnId?: string }) => void,
  ): { remove(): void };
};

export function widgetTap(url: string): Tap | null {
  const match =
    /^dev\.clawtrate\.mobile:\/\/task\?engineId=([^&#]+)&botId=([^&#]+)&taskId=([^&#]+)(?:&say=([^&#]+)|&appId=([A-Za-z0-9_-]{1,36}))?$/.exec(
      url,
    );
  if (!match) return null;
  try {
    const [engineId, botId, taskId] = match.slice(1, 4).map(decodeURIComponent);
    const tap = tapOf({ engineId, botId, taskId });
    if (tap && match[5]) return { ...tap, appId: match[5] };
    if (!tap || !match[4]) return tap;
    const say = decodeURIComponent(match[4]);
    if (WIDGET_BUTTON_CONTROLS.test(say) || Array.from(say).length > WIDGET_TEXT_MAX_CHARS)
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
  engine: Pick<EngineClient, "store" | "shellSequence" | "widgetVersion">,
  phone: Widgets,
  ended: () => boolean,
  notifications: (botId: string) => boolean,
  sample?: string | null,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let connectedAt: number | null | undefined;
  let kept: string | undefined;
  let working: string | undefined;
  let faces: Map<string, string> | undefined;
  let active = new Map<string, Working>();

  const write = async () => {
    const state = engine.store.get();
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
    // While disconnected, the extension may have replaced the snapshot with a push.
    if (connectedAt !== connection.connectedAt) {
      connectedAt = connection.connectedAt;
      kept = working = undefined;
      // Pushes may have started or changed activities too. One the person dismissed is only known here.
      for (const item of phone.activities(engineId)) active.set(item.taskId, item);
    }
    const sequence = engine.shellSequence;
    const version = engine.widgetVersion();
    const json =
      sample ??
      JSON.stringify({
        widgets: (state.widgets ?? []).map(({ id, botId, taskId, appId, widget }) => ({
          id,
          botId,
          taskId,
          appId,
          widget,
        })),
      });
    const next = new Map<string, Working>();
    const tasks = Object.values(tasksByBot).flat();
    const now = Date.now();
    for (const task of tasks) {
      if (task.status !== "running" && task.status !== "waiting") continue;
      const run = transcripts[task.key]?.runs.findLast(
        (run) => run.state === "running" || run.state === "waiting",
      );
      const previous = active.get(task.key);
      const turnId = task.running?.turnId ?? (run?.bound ? run.id : (previous?.turnId ?? ""));
      const since =
        task.running?.startedAt ?? run?.startedAt ?? task.waitingSince ?? task.updatedAt ?? now;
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
    const changed = record !== working || json !== kept;
    if (changed) {
      await phone.publish(
        engineId,
        JSON.stringify({ ...board, asOf: now, sequence, ...version }),
        json,
      );
      if (ended()) return;
      working = record;
      kept = json;
    }

    const activity = (item: Working, status: Status, mayStart = false) =>
      phone
        .activity(engineId, item.botId, item.taskId, item.turnId, status, item.since, mayStart)
        .catch(() => false);
    // Free the previous turn's slot first. A refused start can try again on the next write.
    for (const item of active.values()) {
      if (ended()) return;
      if (next.get(item.taskId)?.turnId === item.turnId) continue;
      const now = tasks.find((task) => task.key === item.taskId)?.status;
      const status = next.has(item.taskId) || now === "queued" ? "replaced" : now;
      await activity(
        item,
        status === "done" || status === "failed" || status === "replaced" ? status : "stopped",
      );
    }
    for (const item of items) {
      if (ended()) return;
      const previous = active.get(item.taskId);
      // A run shown before is only updated: one that is gone was dismissed by the person.
      if (previous?.turnId === item.turnId) {
        if (previous.state !== item.state) await activity(item, item.state);
      } else if (!notifications(item.botId) || !(await activity(item, item.state, true)))
        next.delete(item.taskId);
    }
    active = next;
    if (changed || facesChanged) await phone.reload();
  };

  let writing = Promise.resolve();
  // A stream of replies mustn't keep pushing the write further away.
  engine.store.subscribe(() => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      writing = writing.then(write).catch(() => {});
    }, 250);
  });
  return () => writing;
}

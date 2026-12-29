import type { ClawtrateState, ShownWidget } from "@clawtrate/core";
import type { EngineClient } from "@clawtrate/engine-client";
import { tapOf, type Tap } from "./host/push.ts";

type KeptWidget = Omit<Tap, "engineId"> & { id: string; widget: ShownWidget };
type Working = Omit<Tap, "engineId"> & { state: "working" | "needsYou"; since: number };
type Status = Working["state"] | "done" | "failed" | "stopped";

export type Widgets = {
  keep(engineId: string, json: string): Promise<void>;
  working(engineId: string, json: string): Promise<void>;
  reload(): Promise<void>;
  activities(engineId: string): Working[];
  forget(engineId?: string): Promise<void>;
  activity(
    engineId: string,
    botId: string,
    taskId: string,
    state: Status,
    since: number,
  ): Promise<void>;
  addListener(
    event: "activityTokens",
    listener: (token: { apnsToken: string } & Partial<Tap>) => void,
  ): { remove(): void };
};

export function widgetTap(url: string): Tap | null {
  const match =
    /^dev\.clawtrate\.mobile:\/\/task\?engineId=([^&]+)&botId=([^&]+)&taskId=([^&]+)$/.exec(url);
  if (!match) return null;
  try {
    const [engineId, botId, taskId] = match.slice(1).map(decodeURIComponent);
    return tapOf({ engineId, botId, taskId });
  } catch {
    return null;
  }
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
    const tasks = Object.values(tasksByBot).flat();
    const now = Date.now();
    for (const task of tasks) {
      if (task.status !== "running" && task.status !== "waiting") continue;
      const run = transcripts[task.key]?.runs.findLast(
        (run) => run.state === "running" || run.state === "waiting",
      );
      const since =
        run?.startedAt ?? task.runStartedAt ?? task.waitingSince ?? task.updatedAt ?? now;
      next.set(task.key, {
        botId: task.botId,
        taskId: task.key,
        state: task.status === "waiting" ? "needsYou" : "working",
        since: active.get(task.key)?.since ?? since / 1000,
      });
    }
    const names = Object.fromEntries(bots.map(({ id, name }) => [id, name]));
    const items = [...next.values()];
    const record = JSON.stringify({ names, items });
    const changed = record !== working;
    if (json !== kept) {
      await phone.keep(engineId, json);
      if (ended()) return;
      kept = json;
    } else if (!changed) return;
    if (changed) {
      await phone.working(engineId, JSON.stringify({ asOf: now, names, items }));
      if (ended()) return;
      working = record;
      const activity = (item: Working, status: Status) =>
        phone.activity(engineId, item.botId, item.taskId, status, item.since).catch(() => {});
      for (const item of items) {
        if (active.get(item.taskId)?.state !== item.state) void activity(item, item.state);
      }
      for (const item of active.values()) {
        if (next.has(item.taskId)) continue;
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

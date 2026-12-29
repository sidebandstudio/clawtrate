import type { ShownWidget } from "@clawtrate/core";
import type { EngineRecord } from "../record.ts";
import type { StateView, StoredEvent } from "../types.ts";
import type { Scope } from "../wire/frames.ts";
import { sealBrief } from "./brief.ts";
import { isPushAddress, type Devices, type DevicesClock } from "./devices.ts";
import { botCodeOf, pushAllowed, PUSH_FAILED_LINE, type PushNotifier } from "./push.ts";
import type { Standing } from "./roles.ts";
import { tells } from "./waits.ts";
import { writesIn } from "./writes.ts";

export type WidgetsFor = (
  state: StateView,
  deviceId: string,
) => readonly {
  id: string;
  botId: string;
  taskId: string;
  widget: ShownWidget;
}[];

type Phone = ReturnType<Devices["pushTargets"]>[number];
type Status = "working" | "needsYou" | "done" | "failed" | "stopped";
interface Activity {
  address?: string;
  sent: Status;
}
interface Run {
  taskId: string;
  since: number;
  phones: Map<string, Activity>;
  cancel: () => void;
}

export function widgetPushes(options: {
  record: EngineRecord;
  devices: Devices;
  notifier: PushNotifier;
  clock: DevicesClock;
  connected(id: string): boolean;
  standing(scopes: readonly Scope[], id: string): Standing | undefined;
  widgets?: WidgetsFor;
  log?: (line: string) => void;
}) {
  const { record, devices, notifier, clock, connected, standing, widgets, log } = options;
  const { engineId } = record;
  const runs = new Map<string, Run>();
  const cooling = new Map<string, { cancel: () => void; changed: boolean }>();
  const phoneOf = (id: string) => devices.pushTargets().find((phone) => phone.id === id);
  const failed = () => log?.(PUSH_FAILED_LINE);
  let closed = false;

  const send = async (phone: Phone, body: { address: string; [key: string]: unknown }) => {
    const status = await notifier.post(body);
    if (closed || status === 200) return;
    if (status === "busy" && body.sealed) {
      const pending = cooling.get(phone.id);
      if (pending) pending.changed = true;
      return;
    }
    if (status !== 400 && status !== 404 && status !== 410) return failed();
    if (!phone.choices || phoneOf(phone.id)?.choices !== phone.choices) return;
    const choices = { ...phone.choices };
    // An older sender rejects both new kinds. Leave alerts alone until the phone registers again.
    if (status !== 410 || body.address === choices.widgets) delete choices.widgets;
    if (status !== 410 || body.address === choices.activityStart) delete choices.activityStart;
    for (const run of runs.values()) {
      const activity = run.phones.get(phone.id);
      if (!choices.activityStart || activity?.address === body.address) run.phones.delete(phone.id);
    }
    devices.setPush(phone.id, phone.address, choices, phone.key);
  };

  const refresh = (phone: Phone) => {
    const { id, choices, key } = phone;
    if (!widgets || !choices?.widgets || !key) return;
    const pending = cooling.get(id);
    if (pending) {
      pending.changed = true;
      return;
    }
    const role = standing(phone.scopes, id);
    if (role === "removed" || role === "unclaimed" || role === "unassigned") return;
    const cancel = clock.after(60_000, () => {
      const changed = cooling.get(id)?.changed;
      cooling.delete(id);
      if (!changed) return;
      const current = phoneOf(id);
      if (current) refresh(current);
    });
    cooling.set(id, { cancel, changed: false });
    try {
      const kept = record.view((state) =>
        widgets(state, id).map(({ id, botId, taskId, widget }) => ({ id, botId, taskId, widget })),
      );
      const text = JSON.stringify({ widgets: kept });
      if (Buffer.byteLength(text) + 103 > 48 * 1024) return failed();
      void send(phone, { address: choices.widgets, sealed: sealBrief(key, text) }).catch(failed);
    } catch {
      failed();
    }
  };

  const update = (turnId: string, run: Run, phone: Phone, address?: string) => {
    const { id, choices, key } = phone;
    if (!choices?.activityStart) return false;
    const { taskId, since, phones } = run;
    const activity = phones.get(id);
    const start = !activity && !address;
    if (start && (connected(id) || clock.now() < since * 1000 + 30_000)) return false;
    const role = standing(phone.scopes, id);
    if (role === "removed" || role === "unclaimed") return false;
    const viewer = { standing: role, owner: role === "original", person: devices.person(id) };
    const current = record.view((state) => {
      const turn = state.turn(turnId);
      const botId = state.task(taskId)?.botId;
      if (!turn || !botId || !writesIn(state, viewer, taskId)) return;
      if (turn.status === "queued") return;
      if (turn.status !== "running") {
        const status: Status = turn.status === "finished" ? "done" : turn.status;
        return { botId, status, end: true };
      }
      const open = state
        .requestsOf(turnId)
        .find(
          (request) =>
            request.status === "open" &&
            tells(state, request, viewer) &&
            pushAllowed(choices, request.kind, botId, taskId, clock.now()),
        );
      return { botId, status: open ? ("needsYou" as const) : ("working" as const), end: false };
    });
    if (!current) return false;
    const { botId, status, end } = current;
    if (!activity && (end || !pushAllowed(choices, "activity", botId, taskId, clock.now())))
      return false;
    const target = address ?? activity?.address ?? (start ? choices.activityStart : undefined);
    if (!target) return false;
    if (address && activity) activity.address = address;
    if (activity?.sent === status) return true;
    if (end) phones.delete(id);
    else phones.set(id, { sent: status, ...(!start && { address: target }) });
    const code = choices.botCode && (key ? botCodeOf(key.auth, engineId, botId) : taskId);
    void send(phone, {
      address: target,
      engineId,
      botId: code ?? botId,
      taskId,
      event: start ? "start" : end ? "end" : "update",
      state: status,
      since,
    }).catch(failed);
    return true;
  };

  return {
    event({ kind, taskId, payload, occurredAt }: StoredEvent) {
      if (
        kind === "widget.made" ||
        kind === "widget.changed" ||
        kind === "widget.removed" ||
        kind === "bot.purged" ||
        (kind === "bot.settled" && payload.entry !== undefined)
      ) {
        for (const phone of devices.pushTargets()) refresh(phone);
        return;
      }
      const { turnId } = payload;
      if (!taskId || typeof turnId !== "string") return;
      if (kind === "turn.began" || kind === "turn.resumed") {
        runs.get(turnId)?.cancel();
        const cancel = clock.after(30_000, () => {
          for (const phone of devices.pushTargets()) update(turnId, run, phone);
        });
        const run: Run = { taskId, since: occurredAt / 1000, phones: new Map(), cancel };
        runs.set(turnId, run);
        return;
      }
      const run = runs.get(turnId);
      if (!run || !(kind === "turn.ended" || kind.startsWith("request."))) return;
      for (const phone of devices.pushTargets()) update(turnId, run, phone);
      if (kind === "turn.ended") {
        run.cancel();
        // A start can still be on its way when the turn ends. End it as soon as its token comes.
        if (run.phones.size) run.cancel = clock.after(300_000, () => runs.delete(turnId));
        else runs.delete(turnId);
      }
    },
    disconnected(id: string) {
      if (closed) return;
      const phone = phoneOf(id);
      if (phone) for (const [turnId, run] of runs) update(turnId, run, phone);
    },
    set(id: string | undefined, payload: Record<string, unknown>) {
      const { taskId, address } = payload;
      if (
        !id ||
        !isPushAddress(address) ||
        typeof taskId !== "string" ||
        !taskId ||
        taskId.length > 256 ||
        Object.keys(payload).length !== 2
      )
        return false;
      const phone = phoneOf(id);
      if (phone)
        for (const [turnId, run] of runs)
          if (run.taskId === taskId && update(turnId, run, phone, address)) return true;
      return false;
    },
    forget(id: string) {
      for (const run of runs.values()) run.phones.delete(id);
    },
    close() {
      closed = true;
      for (const { cancel } of cooling.values()) cancel();
      for (const run of runs.values()) run.cancel();
      runs.clear();
      cooling.clear();
    },
  };
}

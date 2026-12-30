import { deflateRawSync } from "node:zlib";
import type { ShownWidget } from "@clawtrate/core";
import type { EngineRecord } from "../record.ts";
import type { StateView, StoredEvent } from "../types.ts";
import type { Scope } from "../wire/frames.ts";
import { sealBrief } from "./brief.ts";
import { isPushAddress, type Devices, type DevicesClock } from "./devices.ts";
import {
  botCodeOf,
  pushAllowed,
  PUSH_FAILED_LINE,
  type KeptActivity,
  type PushNotifier,
} from "./push.ts";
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
  appId?: string;
  widget: ShownWidget;
}[];

type Phone = ReturnType<Devices["pushTargets"]>[number];
type Status = "working" | "needsYou" | "done" | "failed" | "stopped";
interface Activity {
  route?: string;
  address?: string;
  sent?: Status;
  sending?: boolean;
  retry?: { status: Status; cancel?(): void };
  attempts: number;
}
interface Run {
  turnId: string;
  taskId: string;
  since: number;
  phones: Map<string, Activity>;
  cancel?: () => void;
}

const transient = (status: number | "busy" | undefined) =>
  status === "busy" || status === undefined || status === 429 || status >= 500;

export function widgetPushes(options: {
  record: EngineRecord;
  devices: Devices;
  notifier: PushNotifier;
  clock: DevicesClock;
  connected(id: string): boolean;
  standing(scopes: readonly Scope[], id: string): Standing | undefined;
  widgets: WidgetsFor;
  version(): { startedAt: number; revision: number };
  log?: (line: string) => void;
}) {
  const { record, devices, notifier, clock, connected, standing, widgets, log } = options;
  const { engineId } = record;

  const runs = new Map<string, Run>();
  const cooling = new Map<
    string,
    { cancel: () => void; changed: boolean; retry: boolean; sending: boolean }
  >();
  // The runs each closed phone last heard of, for its "Working now" widget.
  const heard = new Map<string, string>();
  let changedAt = -Infinity;
  const phoneOf = (id: string) => devices.pushTargets().find((phone) => phone.id === id);
  const failed = () => log?.(PUSH_FAILED_LINE);
  let closed = false;
  let queued = false;

  const drop = (run: Run, id: string) => {
    run.phones.get(id)?.retry?.cancel?.();
    if (run.phones.delete(id)) devices.keepActivity(id, run.turnId);
  };
  const forgetWidgets = (id: string) => {
    const entry = cooling.get(id);
    if (entry) {
      entry.cancel();
      entry.changed = entry.retry = false;
      if (!entry.sending) cooling.delete(id);
    }
    heard.delete(id);
  };
  const forget = (id: string) => {
    forgetWidgets(id);
    for (const run of runs.values()) drop(run, id);
  };

  const send = async (phone: Phone, body: { address: string; [key: string]: unknown }) => {
    const status = await notifier.post(body);
    if (closed || !phone.choices || (status !== 400 && status !== 404 && status !== 410))
      return status;
    const current = phoneOf(phone.id);
    if (current?.choices !== phone.choices) return status;
    const choices = { ...phone.choices };
    if (status !== 410) {
      // An older sender rejects both new kinds. Leave alerts alone until registration.
      forget(phone.id);
      delete choices.widgets;
      delete choices.activityStart;
      delete choices.activities;
    } else if (body.sealed !== undefined) delete choices.widgets;
    else if (body.event === "start") delete choices.activityStart;
    else return status;
    devices.setPush(phone.id, current.address, choices, phone.key);
    return status;
  };

  const viewerOf = (phone: Phone, role: Standing | undefined) => ({
    standing: role,
    owner: role === "original",
    person: devices.person(phone.id),
  });

  // Most replies take seconds, and Apple allows a phone a few dozen refreshes a day: so a run counts
  // once it has lasted, asks for something, or is already on the phone.
  const working = (phone: Phone, all = false) => {
    const viewer = viewerOf(phone, standing(phone.scopes, phone.id));
    const known = heard.get(phone.id);
    return record.view((state) => {
      return [...runs.values()].flatMap(({ turnId, taskId, since }) => {
        const botId = state.task(taskId)?.botId;
        if (!botId || state.turn(turnId)?.status !== "running") return [];
        const asks = state
          .requestsOf(turnId)
          .some((request) => request.status === "open" && tells(state, request, viewer));
        const lasted = clock.now() >= since * 1000 + 30_000;
        if (!all && !asks && !lasted && !known?.includes(turnId)) return [];
        return [{ botId, taskId, turnId, state: asks ? "needsYou" : "working", since }];
      });
    });
  };

  const hear = (phone: Phone) => {
    if (!phone.choices?.widgets || connected(phone.id)) return;
    if (JSON.stringify(working(phone)) !== heard.get(phone.id)) refresh(phone);
  };

  const refresh = (phone: Phone, attempt = 0) => {
    const { id, choices, key } = phone;
    if (!choices?.widgets || !key || !devices.ownerApproval(id)()) return;
    const pending = cooling.get(id);
    if (pending) {
      pending.changed = true;
      return;
    }
    let elapsed = false;
    const next = () => {
      if (cooling.get(id) !== entry) return;
      if (entry.sending) {
        elapsed = true;
        return;
      }
      cooling.delete(id);
      if (!entry.changed && !entry.retry) return;
      const current = phoneOf(id);
      if (current) refresh(current, entry.changed ? 0 : attempt + 1);
    };
    const left = Math.min(60_000, (choices.widgetSentAt ?? -Infinity) + 60_000 - clock.now());
    const entry = {
      cancel: clock.after(left > 0 ? left : 60_000, next),
      changed: left > 0,
      retry: false,
      sending: false,
    };
    cooling.set(id, entry);
    if (left > 0) return;
    try {
      let kept = record.view((state) =>
        widgets(state, id).map(({ id, botId, taskId, appId, widget }) => ({
          id,
          botId,
          taskId,
          appId,
          widget,
        })),
      );
      const now = working(phone);
      heard.set(id, JSON.stringify(now));
      const version = options.version();
      const asOf = clock.now();
      const sequence = record.sequence();
      const pack = () =>
        deflateRawSync(
          JSON.stringify({ engineId, ...version, sequence, asOf, widgets: kept, working: now }),
        );
      let data = pack();
      while (data.length + 103 > 48 * 1024) {
        const count = kept.reduce((n, item) => Math.max(n, item.widget.moments.length), 0);
        if (count > 1) {
          kept = kept.map(({ widget, ...ids }) => {
            const first = Math.max(
              0,
              widget.moments.findLastIndex((item) => item.at <= clock.now()),
            );
            const moments = widget.moments.slice(first, first + Math.ceil(count / 2));
            return { ...ids, widget: { ...widget, moments } };
          });
        } else if (kept.length > 1) kept.length = Math.ceil(kept.length / 2);
        else if (now.length > 1) now.length = Math.ceil(now.length / 2);
        else return failed();
        data = pack();
      }
      const sealed = sealBrief(key, data);
      devices.widgetSent(id, clock.now());
      entry.sending = true;
      const code = botCodeOf(id, engineId, "widgets");
      void send(phone, { address: choices.widgets, engineId: code, ...version, sealed })
        .then((status) => {
          if (cooling.get(id) !== entry || status === 200) return;
          if (transient(status) && attempt < 2) {
            entry.retry = true;
            if (attempt === 1 && !entry.changed) {
              entry.cancel();
              elapsed = false;
              entry.cancel = clock.after(120_000, next);
            }
          } else if (transient(status)) failed();
        })
        .catch(failed)
        .finally(() => {
          entry.sending = false;
          if (elapsed || phoneOf(id)?.choices !== choices) next();
        });
    } catch {
      failed();
    }
  };

  const save = (run: Run, id: string, activity: Activity) => {
    const { sent, address } = activity;
    const kept: KeptActivity = { turnId: run.turnId, since: run.since };
    if (activity.route) kept.route = activity.route;
    if (address) kept.address = address;
    if (sent === "working" || sent === "needsYou") kept.sent = sent;
    devices.keepActivity(id, run.turnId, kept);
  };

  const update = (run: Run, phone: Phone, address?: string): boolean => {
    const { id, choices, key } = phone;
    const { turnId, taskId, since, phones } = run;
    const known = phones.get(id);
    if (!choices || (!choices.activityStart && !known)) return false;
    const start = !address && !known?.address && !known?.sent;
    if (start && (connected(id) || clock.now() < since * 1000 + 30_000)) return false;
    const role = standing(phone.scopes, id);
    if (role === "removed" || role === "unclaimed") return false;
    const viewer = viewerOf(phone, role);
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
        .some(
          (request) =>
            request.status === "open" &&
            tells(state, request, viewer) &&
            pushAllowed(choices, request.kind, botId, taskId, clock.now()),
        );
      return { botId, status: open ? ("needsYou" as const) : ("working" as const), end: false };
    });
    if (!current) return false;
    const { botId, status, end } = current;
    if ((!known || start) && (end || !pushAllowed(choices, "activity", botId, taskId, clock.now())))
      return false;
    const activity: Activity = known ?? { attempts: 0 };
    if (!activity.route) {
      if (!key || known) return false;
      activity.route = sealBrief(key, JSON.stringify({ engineId, botId, taskId, turnId }));
    }
    if (address && activity.address !== address) {
      activity.address = address;
      phones.set(id, activity);
      save(run, id, activity);
    }
    if (!choices.activityStart && !end) return true;
    if (activity.sending || activity.retry?.status === status) return true;
    if (activity.retry) {
      activity.retry.cancel?.();
      delete activity.retry;
      activity.attempts = 0;
    }
    if (activity.sent === status) return true;
    const target = start ? choices.activityStart : activity.address;
    if (!target) return false;
    phones.set(id, activity);
    // If the engine stops before the answer, another start could create a duplicate.
    if (start) save(run, id, { ...activity, sent: status });
    activity.sending = true;
    const again = () => {
      if (closed || phones.get(id) !== activity) return;
      const current = phoneOf(id);
      if (current) update(run, current);
    };
    void send(phone, {
      address: target,
      route: activity.route,
      event: start ? "start" : end ? "end" : "update",
      state: status,
      since,
    })
      .then((result) => {
        if (closed || phones.get(id) !== activity) return;
        activity.sending = false;
        if (!start && target !== activity.address) return again();
        if (!start && result === 410) {
          delete activity.address;
          save(run, id, activity);
          return;
        }
        if (
          result === 200 ||
          (start && (result === undefined || result === 502 || activity.address))
        ) {
          if (end) return drop(run, id);
          activity.sent = status;
          activity.attempts = 0;
          save(run, id, activity);
        } else if (transient(result) && activity.attempts < 5) {
          const delay = result === 429 ? 60_000 : 1000 * 2 ** activity.attempts;
          activity.attempts++;
          activity.retry = {
            status,
            cancel: clock.after(delay, () => {
              delete activity.retry;
              again();
            }),
          };
        } else {
          if (result !== 410) failed();
          if (start || end) return drop(run, id);
          // Exhaust this update only. A later end still needs the address.
          activity.retry = { status };
        }
        // The turn may have changed while this request was in flight.
        again();
      })
      .catch(failed);
    return true;
  };

  const expire = (run: Run, endedAt: number) => {
    run.cancel?.();
    // A start may still be on its way. Give its token five minutes to arrive.
    const remove = () => {
      for (const id of run.phones.keys()) drop(run, id);
      runs.delete(run.turnId);
    };
    const left = endedAt + 300_000 - clock.now();
    if (!run.phones.size || left <= 0) remove();
    else run.cancel = clock.after(left, remove);
  };

  return {
    restore() {
      for (const phone of devices.pushTargets()) {
        for (const kept of phone.choices?.activities ?? []) {
          const { turnId, since } = kept;
          const turn = record.view((state) => state.turn(turnId));
          if (!turn || (turn.endedAt !== null && turn.endedAt + 300_000 <= clock.now())) {
            devices.keepActivity(phone.id, turnId);
            continue;
          }
          const run = runs.get(turnId) ?? { turnId, taskId: turn.taskId, since, phones: new Map() };
          runs.set(turnId, run);
          run.phones.set(phone.id, { ...kept, attempts: 0 });
          update(run, phone);
          if (turn.endedAt !== null) expire(run, turn.endedAt);
        }
        hear(phone);
      }
    },
    event({ kind, taskId, payload, occurredAt }: StoredEvent) {
      if (
        kind === "widget.made" ||
        kind === "widget.moved" ||
        kind === "widget.changed" ||
        kind === "widget.removed" ||
        kind === "bot.purged" ||
        (kind === "bot.settled" && payload.entry !== undefined)
      ) {
        // One App write can change several widgets before the next push is allowed.
        if (queued) return;
        queued = true;
        queueMicrotask(() => {
          queued = false;
          if (!closed) for (const phone of devices.pushTargets()) refresh(phone);
        });
        return;
      }
      const { turnId } = payload;
      if (!taskId || typeof turnId !== "string") return;
      const run = runs.get(turnId);
      if (kind === "turn.began" || kind === "turn.resumed") {
        const active: Run = run ?? { turnId, taskId, since: occurredAt / 1000, phones: new Map() };
        active.cancel?.();
        active.cancel = clock.after(30_000, () => {
          for (const phone of devices.pushTargets()) {
            update(active, phone);
            hear(phone);
          }
        });
        runs.set(turnId, active);
        return;
      }
      if (!run || !(kind === "turn.ended" || kind.startsWith("request."))) return;
      changedAt = clock.now();
      for (const phone of devices.pushTargets()) {
        update(run, phone);
        hear(phone);
      }
      if (kind === "turn.ended") expire(run, occurredAt);
    },
    disconnected(id: string) {
      if (closed) return;
      const phone = phoneOf(id);
      if (!phone) return;
      for (const run of runs.values()) update(run, phone);
      // It showed every run until now, or stopped listening up to a minute ago: what it holds isn't
      // known, so the next change is sent whatever it is, and one just missed at once.
      heard.set(id, `?${JSON.stringify(working(phone, true))}`);
      if (clock.now() - changedAt < 60_000) hear(phone);
    },
    set(id: string | undefined, payload: Record<string, unknown>) {
      const { turnId, address } = payload;
      if (
        !id ||
        !isPushAddress(address) ||
        typeof turnId !== "string" ||
        turnId.length > 256 ||
        Object.keys(payload).length !== 2
      )
        return false;
      const run = runs.get(turnId);
      const phone = phoneOf(id);
      return !!run && !!phone && update(run, phone, address);
    },
    forgetWidgets,
    forget,
    close() {
      closed = true;
      for (const { cancel } of cooling.values()) cancel();
      for (const run of runs.values()) {
        run.cancel?.();
        for (const activity of run.phones.values()) activity.retry?.cancel?.();
      }
      runs.clear();
      cooling.clear();
    },
  };
}

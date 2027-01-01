// Notifications to a device with no socket open: the engine asks a sender to notify the push
// address the device gave. What is sent names the moment's kind and ids, and the sender has its
// own fixed words for each kind. A bot's words leave only as a brief sealed to the device's key.
import { createHash } from "node:crypto";
import { ALLOW_ONCE } from "@clawtrate/agents";
import { stillOff, type OffForAWhile } from "@clawtrate/core";
import type { StateView, StoredEvent } from "../types.ts";
import { ENGINE_PUSH, httpsAddressProblem } from "../address.ts";
import { sealBrief, type PushKey } from "./brief.ts";

/**
 * What happened: a question or an approval card waits, a turn ended finished or failed, its
 * machine disconnected before its end was known, or a routine's run ended with a reply.
 */
export type PushKind = "question" | "approval" | "finished" | "failed" | "disconnected" | "routine";

/** The kinds a device switches off: `failed` switches `disconnected` off with it. */
const PUSH_KINDS: readonly string[] = ["question", "approval", "finished", "failed", "routine"];

/** The environment setting that names the sender's address, https only. */
export const PUSH_URL_ENV = "CLAWTRATE_ENGINE_PUSH_URL";
/** A notification's whole body is this many bytes at most: a brief that won't fit is omitted. */
export const PUSH_BODY_MAX_BYTES = 4096;
/** A network error or a 5xx is tried once more, this long after. */
export const PUSH_RETRY_MS = 1000;
/** An attempt the sender has not answered by then counts as a network error. */
export const PUSH_TIMEOUT_MS = 10_000;
/** The line logged for a notification that could not be sent: nothing of its address or answer. */
export const PUSH_FAILED_LINE = "A notification to a device could not be sent.";
/** The sender's answer that the address is no longer valid: it is dropped from the device. */
export const PUSH_GONE_STATUS = 410;
/** At most this many sends at once; one more while they are in flight is dropped, with the fixed line. */
export const PUSH_MAX_IN_FLIGHT = 16;
/** The line logged at start when `CLAWTRATE_ENGINE_PUSH_URL` is set but can't be used. */
export const PUSH_URL_UNUSABLE_LINE =
  "Notifications are off: CLAWTRATE_ENGINE_PUSH_URL is not an https address that can be used.";

/**
 * The sender's address for an engine started with `env`: its `CLAWTRATE_ENGINE_PUSH_URL` when set,
 * else the build's. Https only: a setting that is not turns notifications off (`unusable`), with no
 * fall-back to the build's; none sends nothing.
 */
export function pushUrlFrom(env: Readonly<Record<string, string | undefined>>): {
  url?: string;
  unusable?: true;
} {
  const set = env[PUSH_URL_ENV]?.trim() || undefined;
  const url = set ?? ENGINE_PUSH;
  if (url === undefined) return {};
  if (httpsAddressProblem(url) === undefined) return { url };
  return set === undefined ? {} : { unusable: true };
}

/** Whether the engine may be given `url` as the sender's: https, or http to a loopback address literal. */
export function pushUrlAllowed(url: string): boolean {
  try {
    const { protocol, hostname, username, password } = new URL(url);
    if (username !== "" || password !== "") return false;
    if (protocol === "https:") return true;
    return protocol === "http:" && ["127.0.0.1", "[::1]"].includes(hostname);
  } catch {
    return false;
  }
}

export interface PushMoment {
  kind: PushKind;
  engineId: string;
  botId: string;
  taskId: string;
  /** The request it tells of, looked at again before a second try. Never part of what is sent. */
  waiting?: { turnId: string; requestId: string };
  /** The bot's words for the moment (`briefOf`), never sent but sealed. */
  brief?: string;
  /** The approval a device may answer from the notification (`answerableApproval`), sent only with its brief. */
  approval?: { turnId: string; requestId: string };
}

/** A device with a push address, and the key its briefs are sealed to when it gave one. */
export interface PushTarget {
  id: string;
  address: string;
  key: PushKey | null;
  choices?: PushChoices | null;
}

/** Sets this use of a device's `auth` apart from the sealing of its briefs. */
const BOT_CODE = "clawtrate-bot-code-1";
/**
 * What stands for the bot in a notification: a bot's id is made from its name, and only a device
 * that holds `auth` can tell which bot the code is. The app makes the same one, so its form stays.
 */
export const botCodeOf = (auth: string, engineId: string, botId: string): string =>
  createHash("sha256")
    .update([BOT_CODE, auth, engineId, botId].join(":"), "utf8")
    .digest("base64url")
    .slice(0, 22);

/** `botCode`: the device takes a code for the bot, and with no key its task's id. */
export function pushBody(
  address: string,
  moment: PushMoment,
  key: PushKey | null,
  botCode = false,
): string {
  const { kind, engineId, taskId, brief, approval } = moment;
  const coded = key === null ? taskId : botCodeOf(key.auth, engineId, moment.botId);
  const botId = botCode ? coded : moment.botId;
  // Older senders require a string and use the app title when it is empty.
  const body = { address, kind, engineId, botId, taskId, botName: "" };
  if (key !== null && brief !== undefined) {
    // An approval is offered for an answer only beside its brief: never Allow on words that don't
    // say what it allows.
    const sealed = JSON.stringify({ ...body, ...approval, brief: sealBrief(key, brief) });
    if (Buffer.byteLength(sealed) <= PUSH_BODY_MAX_BYTES) return sealed;
  }
  return JSON.stringify(body);
}

/**
 * The kind of notification `event` is the moment of, or none: an open request is a question or an
 * approval card, and a turn's end is `finished` or `failed`. A stopped turn sends nothing, but for
 * one the engine stopped at the turn limit, which nobody asked for: it is `failed`. A
 * routine's own run that finished is `routine` when it left a reply, and nothing when it did not,
 * nor for a brief routine whose delivery leaves out the phone, nor for a brief's run whose routine
 * is no longer a brief. Nor does one that ended with a question of its own unanswered, which was
 * told as it was asked, but for a brief, which is there to read all the same. Nor does the answer to
 * a message from Slack or Discord.
 */
export function pushKindOf(event: StoredEvent, state: StateView): PushKind | undefined {
  const { kind, payload } = event;
  if (kind === "request.changed") {
    if (payload.status !== "open") return undefined;
    return payload.kind === "approval" ? "approval" : "question";
  }
  if (kind !== "turn.ended") return undefined;
  if (payload.status === "failed") {
    // Its message had failed already, and was told of then: only why is known now.
    if (payload.late === true) return undefined;
    return payload.failureKind === "machine-away" ? "disconnected" : "failed";
  }
  if (payload.status === "stopped" && payload.stopReason === "limit") return "failed";
  if (payload.status !== "finished") return undefined;
  // The handoff itself only started the work. Its task will notify when the work is done.
  if (typeof payload.delegatedTaskId === "string") return undefined;
  const turn = typeof payload.turnId === "string" ? state.turn(payload.turnId) : undefined;
  const message = turn === undefined ? undefined : state.message(turn.messageId);
  // Its person has the answer where they asked, or is told what waits for them (`chat/`).
  if (message?.via !== undefined) return undefined;
  if (turn === undefined || message?.checkInId == null) return "finished";
  // Only a list handed to the turn by its routine uses that routine's phone setting.
  // A plain run can call start_brief itself and still gets its ordinary notification.
  const brief = state.briefHandoff(turn.id)?.checkInId === message.checkInId;
  if (brief) {
    const checkIn = state.checkIn(message.checkInId);
    if (checkIn?.purpose !== "brief" || checkIn.deliver?.phone !== true) return undefined;
  }
  const unanswered = state
    .requestsOf(turn.id)
    .some(({ kind, status }) => kind === "question" && (status === "open" || status === "closed"));
  if (unanswered && !brief) return undefined;
  // A handed file's message names no turn; one turn of a task runs at a time, so a file handed
  // since this one started is its own.
  const replied = state
    .messages(turn.taskId)
    .some(
      (each) =>
        each.role === "bot" &&
        (each.turnId === turn.id
          ? each.text.trim() !== "" || each.file !== null
          : each.turnId === null &&
            each.file !== null &&
            each.createdAt >= (turn.startedAt ?? Infinity)),
    );
  return replied ? "routine" : undefined;
}

/**
 * The approval `event` opens, when a notification may offer to answer it as its card does: one
 * that can be allowed once, asks for no permission of the computer's, which only the Mac's own
 * settings or its owner grant, and is a command or a file change.
 */
export function answerableApproval(
  event: StoredEvent,
  state: StateView,
): PushMoment["approval"] | undefined {
  const { turnId, requestId } = event.payload;
  if (typeof turnId !== "string" || typeof requestId !== "string") return undefined;
  const request = state.request(turnId, requestId);
  if (request?.kind !== "approval" || request.action?.computer || request.text) return undefined;
  // Only a command or a file change: a tool can go out as the person, and a Codex connector's name
  // carries no `mcp__`. Only its card, showing the exact call, answers it.
  const kind = request.action?.kind;
  if (kind !== "command" && kind !== "file_change") return undefined;
  return request.options.some((option) => ALLOW_ONCE.has(option.id))
    ? { turnId, requestId }
    : undefined;
}

/** A time of day on the device's clock: an hour (0 to 23) and a minute (0 to 59). */
export interface PushClockTime {
  hour: number;
  minute: number;
}

export interface KeptActivity {
  route?: string;
  turnId: string;
  since: number;
  address?: string;
  sent?: "working" | "needsYou";
}

/**
 * What a device chose about its notifications, as `device.push.set` gives them with its address:
 * quiet hours in its own time zone, the kinds and the bots it switched off, tasks with their own
 * On or Off, which is over their bot's switch, and whether a code stands for the bot.
 */
export interface PushChoices {
  widgets?: string;
  activityStart?: string;
  // Engine only. The phone can supply an address for one turn through device.activity.set.
  activities?: KeptActivity[];
  widgetSentAt?: number;
  /** As the desktop's `QuietHours`: `on: false` is none at all. */
  quiet?: { on?: boolean; from: PushClockTime; to: PushClockTime; timeZone: string };
  /** Kinds the device wants none of, whatever the bot or task. */
  offKinds?: PushKind[];
  off?: string[];
  offUntil?: Pick<OffForAWhile, "device" | "bots">;
  tasks?: { taskId: string; on: boolean }[];
  /** Its notifications carry a code for the bot (`botCodeOf`) in place of the bot's id. */
  botCode?: true;
}

/** Each list of bots or tasks holds this many at most. */
export const PUSH_CHOICES_MAX = 1000;

/** An object of no keys but `keys`: what a newer phone adds is refused, never ignored. */
const only = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  !Array.isArray(value) &&
  Object.keys(value).every((key) => keys.includes(key));

const isId = (value: unknown): value is string =>
  typeof value === "string" && /^[\x21-\x7e]{1,128}$/.test(value);

const clockTime = (value: unknown): PushClockTime | undefined => {
  if (!only(value, ["hour", "minute"])) return undefined;
  const { hour, minute } = value;
  return Number.isInteger(hour) &&
    Number.isInteger(minute) &&
    (hour as number) >= 0 &&
    (hour as number) <= 23 &&
    (minute as number) >= 0 &&
    (minute as number) <= 59
    ? { hour: hour as number, minute: minute as number }
    : undefined;
};

const timeZoneOf = (value: unknown): string | undefined => {
  if (typeof value !== "string" || value.length > 64) return undefined;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return undefined;
  }
};

/**
 * The choices in a `device.push.set` payload, from the phone: none given is none at all, as for a
 * payload with an address alone. Undefined when any part given can't be used.
 */
export function pushChoicesFrom(payload: Record<string, unknown>): PushChoices | undefined {
  if (
    !only(payload, ["address", "key", "quiet", "offKinds", "off", "offUntil", "tasks", "botCode"])
  )
    return undefined;
  const { quiet, offKinds, off, offUntil, tasks, botCode } = payload;
  const choices: PushChoices = {};
  if (quiet !== undefined) {
    if (!only(quiet, ["on", "from", "to", "timeZone"])) return undefined;
    const { on, from, to, timeZone } = quiet;
    const start = clockTime(from);
    const end = clockTime(to);
    const zone = timeZoneOf(timeZone);
    if (start === undefined || end === undefined || zone === undefined) return undefined;
    if (on !== undefined && typeof on !== "boolean") return undefined;
    choices.quiet = { ...(on === undefined ? {} : { on }), from: start, to: end, timeZone: zone };
  }
  if (offKinds !== undefined) {
    if (
      !Array.isArray(offKinds) ||
      !offKinds.every((kind) => typeof kind === "string" && PUSH_KINDS.includes(kind)) ||
      new Set(offKinds).size !== offKinds.length
    )
      return undefined;
    choices.offKinds = offKinds as PushKind[];
  }
  if (off !== undefined) {
    if (!Array.isArray(off) || off.length > PUSH_CHOICES_MAX || !off.every(isId)) return undefined;
    choices.off = off;
  }
  if (offUntil !== undefined) {
    if (!only(offUntil, ["device", "bots"])) return undefined;
    const { device, bots } = offUntil;
    const moment = (value: unknown): value is number =>
      typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
    if (device !== null && !moment(device)) return undefined;
    if (!Array.isArray(bots) || bots.length > PUSH_CHOICES_MAX) return undefined;
    const ends: OffForAWhile["bots"] = [];
    for (const bot of bots as unknown[]) {
      if (!only(bot, ["id", "until"]) || !isId(bot.id) || !moment(bot.until)) return undefined;
      ends.push({ id: bot.id, until: bot.until });
    }
    choices.offUntil = { device, bots: ends };
  }
  if (tasks !== undefined) {
    if (!Array.isArray(tasks) || tasks.length > PUSH_CHOICES_MAX) return undefined;
    const own: { taskId: string; on: boolean }[] = [];
    for (const each of tasks as unknown[]) {
      if (!only(each, ["taskId", "on"])) return undefined;
      const { taskId, on } = each;
      if (!isId(taskId) || typeof on !== "boolean") return undefined;
      own.push({ taskId, on });
    }
    choices.tasks = own;
  }
  if (botCode !== undefined) {
    if (botCode !== true) return undefined;
    choices.botCode = true;
  }
  return choices;
}

/**
 * Whether a moment of `kind` in the bot's task reaches a device with `choices` at `now`, as the
 * desktop decides (`noticesBetween`): never inside quiet hours, which run from the start's minute
 * until the end's on the device's clock, across midnight when the start is later, and are none when
 * the two are equal or `on` is false; never for a kind switched off; else by the task's own On or
 * Off, else by its bot's switch. Nothing is kept for later.
 */
export function pushAllowed(
  choices: PushChoices | null,
  kind: PushKind | "activity",
  botId: string,
  taskId: string,
  now: number,
): boolean {
  if (choices === null) return true;
  const { quiet, offKinds = [], off = [], tasks = [], offUntil } = choices;
  if (offUntil?.device != null && stillOff(offUntil.device, now)) return false;
  if (kind !== "activity" && offKinds.includes(kind === "disconnected" ? "failed" : kind))
    return false;
  if (quiet !== undefined && quiet.on !== false) {
    const minuteOf = (time: PushClockTime) => time.hour * 60 + time.minute;
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: quiet.timeZone,
      hourCycle: "h23",
      hour: "numeric",
      minute: "numeric",
    }).formatToParts(now);
    const part = (type: string) => Number(parts.find((each) => each.type === type)?.value);
    const at = part("hour") * 60 + part("minute");
    const from = minuteOf(quiet.from);
    const to = minuteOf(quiet.to);
    const inForce = from < to ? at >= from && at < to : from > to && (at >= from || at < to);
    if (inForce) return false;
  }
  const own = tasks.find((each) => each.taskId === taskId);
  if (own) return own.on;
  return (
    !off.includes(botId) &&
    !offUntil?.bots.some(({ id, until }) => id === botId && stillOff(until, now))
  );
}

/** The time and the timers a notifier uses: the server's own. */
export interface PushClock {
  now(): number;
  after(ms: number, fn: () => void): () => void;
}

export interface PushNotifierOptions {
  /** The sender's address. */
  url: string;
  clock: PushClock;
  /** The sender said `address` is no longer valid for the device `id`. */
  gone(id: string, address: string): void;
  /** The device as it is now, if it still keeps this address and wants this notification. */
  kept(id: string, address: string, moment: PushMoment): PushTarget | undefined;
  log?: (line: string) => void;
}

export interface PushNotifier {
  post(body: object): Promise<number | "busy" | undefined>;
  /** Sends `moment` to each target on its own, after this call returns; it never throws. */
  notify(targets: readonly PushTarget[], moment: PushMoment): void;
  /** Ends what is being sent and sends nothing more. */
  close(): void;
}

export function createPushNotifier(options: PushNotifierOptions): PushNotifier {
  const { url, clock, gone, kept, log = () => {} } = options;
  const closing = new AbortController();
  let inFlight = 0;
  let screensInFlight = 0;
  const timers = new Set<() => void>();
  const wait = (ms: number): Promise<void> =>
    new Promise((resolve) => {
      const cancel = clock.after(ms, () => {
        timers.delete(cancel);
        resolve();
      });
      timers.add(cancel);
    });

  /** One attempt: the sender's status, or undefined for no answer. Nothing of the answer is kept. */
  const attempt = async (body: string): Promise<number | undefined> => {
    const timeout = new AbortController();
    const cancel = clock.after(PUSH_TIMEOUT_MS, () => timeout.abort());
    try {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        redirect: "error",
        signal: AbortSignal.any([closing.signal, timeout.signal]),
      });
      await response.body?.cancel().catch(() => {});
      return response.status;
    } catch {
      return undefined;
    } finally {
      cancel();
    }
  };

  const bodyFor = ({ address, key, choices }: PushTarget, moment: PushMoment): string =>
    pushBody(address, moment, key, choices?.botCode === true);

  const deliver = async (target: PushTarget, moment: PushMoment): Promise<void> => {
    let status = await attempt(bodyFor(target, moment));
    if ((status === undefined || status >= 500) && !closing.signal.aborted) {
      await wait(PUSH_RETRY_MS);
      const now = kept(target.id, target.address, moment);
      if (now === undefined) return;
      // Made again: it may have asked for a code for the bot, or given another key, meanwhile.
      status = await attempt(bodyFor(now, moment));
    }
    if (closing.signal.aborted) return;
    if (status === PUSH_GONE_STATUS) return gone(target.id, target.address);
    if (status === undefined || status < 200 || status >= 300) log(PUSH_FAILED_LINE);
  };

  return {
    async post(body) {
      if (closing.signal.aborted || screensInFlight >= 4) return "busy";
      screensInFlight++;
      try {
        return await attempt(JSON.stringify(body));
      } finally {
        screensInFlight--;
      }
    },
    notify(targets, moment) {
      if (closing.signal.aborted) return;
      let dropped = false;
      for (const target of targets) {
        if (inFlight >= PUSH_MAX_IN_FLIGHT) {
          dropped = true;
          continue;
        }
        inFlight += 1;
        void deliver(target, moment)
          .catch(() => {})
          .finally(() => (inFlight -= 1));
      }
      if (dropped) log(PUSH_FAILED_LINE);
    },
    close() {
      closing.abort();
      for (const cancel of timers) cancel();
      timers.clear();
    },
  };
}

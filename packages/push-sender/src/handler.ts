// The sender, free of any one host: a fetch-style handler over a store and an APNs client.
import { CUT_OFF_NOTICE, NOTICE_WORDS } from "@clawtrate/core";
import type { Apns } from "./apns.ts";
import type { Store } from "./store.ts";

/**
 * Option A's fixed words: the desktop's four sentences, the routine's own, and a run whose machine
 * disconnected before its end was known, which never says the run failed.
 */
export const PUSH_WORDS = {
  ...NOTICE_WORDS,
  routine: "Finished a routine.",
  disconnected: CUT_OFF_NOTICE,
} as const;
export type PushKind = keyof typeof PUSH_WORDS;

const MAX_SEALED_CHARS = (48 * 1024 * 4) / 3;
export const MAX_BODY_BYTES = 4096;
/** The longest id the engine's body may carry, for each of `engineId`, `botId` and `taskId`. */
export const MAX_ID_CHARS = 256;
// The fixed alert and three fully escaped ids take at most 1,746 of APNs' 4,096 bytes.
export const MAX_BRIEF_CHARS = 2304;
/** APNs refuses a larger payload. */
export const APNS_MAX_BYTES = 4096;
/** The category whose actions answer an approval on the phone: "Allow" and "Don't allow". */
export const APPROVAL_CATEGORY = "approval";
/** The longest address the engine keeps. */
export const MAX_ADDRESS_CHARS = 512;
/** An APNs device token, hex. Apple's are 64 characters today and may grow. */
const TOKEN = /^[0-9a-f]{64,200}$/i;

/** Pushes one address may be sent in a window; more answer 429. */
export const PUSHES_PER_ADDRESS = 10;
export const PUSH_WINDOW_MS = 60_000;
/** Registrations one client may make in a window, and all clients together; more answer 429. */
export const REGISTERS_PER_CLIENT = 20;
export const REGISTERS_PER_WINDOW = 1000;
export const REGISTER_WINDOW_MS = 60 * 60_000;

export const GONE_LINE = "A push address is gone; it was dropped.";
export const UNDELIVERED_LINE = "APNs did not take a notification";

export interface HandlerOptions {
  store: Store;
  apns: Apns;
  now?: () => number;
  log?: (line: string) => void;
}

/** Handles one request from `client`, the address the host saw it come from. */
export type Handler = (request: Request, client: string) => Promise<Response>;

/** At most `max` takes per key in each fixed window. Keys are forgotten when the window ends. */
function windowLimit(max: number, windowMs: number, now: () => number, maxKeys = Infinity) {
  let start = now();
  const counts = new Map<string, number>();
  return (key: string): boolean => {
    if (now() - start >= windowMs) {
      start = now();
      counts.clear();
    }
    const count = counts.get(key) ?? 0;
    if (count >= max || (count === 0 && counts.size >= maxKeys)) return false;
    counts.set(key, count + 1);
    return true;
  };
}

async function readJson(request: Request, max = MAX_BODY_BYTES) {
  if (request.body === null) return undefined;
  const pieces: Uint8Array[] = [];
  let size = 0;
  for await (const piece of request.body as AsyncIterable<Uint8Array>) {
    size += piece.byteLength;
    if (size > max) return undefined;
    pieces.push(piece);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(pieces).toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? { body: value as Record<string, unknown>, size }
      : undefined;
  } catch {
    return undefined;
  }
}

const printable = (value: unknown, max: number): value is string =>
  typeof value === "string" &&
  value.length >= 1 &&
  value.length <= max &&
  /^[\x21-\x7e]+$/.test(value);

const answer = (status: number, body?: object): Response =>
  body === undefined
    ? new Response(null, { status })
    : Response.json(body, { status, headers: { "cache-control": "no-store" } });

export function apnsPayload(moment: {
  kind: PushKind;
  engineId: string;
  botId: string;
  taskId: string;
  brief?: string;
  approval?: { turnId: string; requestId: string };
}): object {
  const { kind, engineId, botId, taskId, brief, approval } = moment;
  const payload = {
    aps: {
      alert: { title: "Clawtrate", body: PUSH_WORDS[kind] },
      sound: "default",
      // Lets the phone's Notification Service Extension open the brief before iOS shows the alert.
      ...(brief !== undefined && { "mutable-content": 1 }),
    },
    engineId,
    botId,
    taskId,
    kind,
    ...(brief !== undefined && { brief }),
  };
  if (approval === undefined) return payload;
  const answerable = {
    ...payload,
    aps: { ...payload.aps, category: APPROVAL_CATEGORY },
    ...approval,
  };
  // The brief says what is asked: without room for both, the notification only opens the task.
  return Buffer.byteLength(JSON.stringify(answerable)) <= APNS_MAX_BYTES ? answerable : payload;
}

export function createHandler(options: HandlerOptions): Handler {
  const { store, apns, now = Date.now, log = () => {} } = options;
  const clientReads = windowLimit(20, PUSH_WINDOW_MS, now, 10_000);
  const reads = windowLimit(10, PUSH_WINDOW_MS, now);
  const refreshes = windowLimit(4, PUSH_WINDOW_MS, now);
  const starts = windowLimit(10, REGISTER_WINDOW_MS, now);
  const urgent = windowLimit(10, REGISTER_WINDOW_MS, now);
  const pushLimit = windowLimit(PUSHES_PER_ADDRESS, PUSH_WINDOW_MS, now);
  const registrations = () => {
    const perClient = windowLimit(
      REGISTERS_PER_CLIENT,
      REGISTER_WINDOW_MS,
      now,
      REGISTERS_PER_WINDOW,
    );
    const total = windowLimit(REGISTERS_PER_WINDOW, REGISTER_WINDOW_MS, now);
    return (client: string) => perClient(client) && total("");
  };
  const alerts = registrations();
  const screens = registrations();

  const register = async (request: Request, client: string): Promise<Response> => {
    const {
      apnsToken,
      environment,
      address,
      for: purpose = "alerts",
    } = (await readJson(request))?.body ?? {};
    const allowed = purpose === "alerts" ? alerts : screens;
    if (!allowed(client)) return answer(429);
    if (
      typeof apnsToken !== "string" ||
      !TOKEN.test(apnsToken) ||
      apnsToken.length % 2 !== 0 ||
      (purpose !== "alerts" &&
        purpose !== "widgets" &&
        purpose !== "activity-start" &&
        purpose !== "activity") ||
      (environment !== "development" && environment !== "production") ||
      (address !== undefined && !printable(address, MAX_ADDRESS_CHARS))
    ) {
      return answer(400);
    }
    const kept = store.register({ token: apnsToken.toLowerCase(), environment, purpose }, address);
    return kept === undefined ? answer(429) : answer(200, { address: kept });
  };

  const widgets = async (request: Request, client: string): Promise<Response> => {
    if (!clientReads(client)) return answer(429);
    const body = (await readJson(request))?.body;
    if (!body || !printable(body.address, MAX_ADDRESS_CHARS) || Object.keys(body).length !== 1)
      return answer(400);
    const { address } = body;
    if (store.find(address)?.purpose !== "widgets") return answer(410);
    if (!reads(address)) return answer(429);
    const sealed = store.widgets(address);
    return sealed.length === 0 ? answer(204) : answer(200, { sealed });
  };

  const push = async (request: Request): Promise<Response> => {
    const parsed = await readJson(request, MAX_SEALED_CHARS + MAX_BODY_BYTES);
    if (!parsed) return answer(400);
    const { body, size } = parsed;
    const { address, kind, engineId, botId, taskId, brief, turnId, requestId } = body;
    if (!printable(address, MAX_ADDRESS_CHARS)) return answer(400);
    const device = store.find(address);
    if (device === undefined) return answer(410);
    const { token, environment, purpose } = device;
    if (size > MAX_BODY_BYTES && purpose !== "widgets") return answer(400);
    let sent;
    if (purpose === "widgets") {
      const { sealed, startedAt, revision } = body;
      let version;
      if (startedAt !== undefined || revision !== undefined) {
        if (
          typeof startedAt !== "number" ||
          !Number.isSafeInteger(startedAt) ||
          startedAt < 0 ||
          typeof revision !== "number" ||
          !Number.isSafeInteger(revision) ||
          revision < 0
        )
          return answer(400);
        version = { startedAt, revision };
      }
      if (
        Object.keys(body).some(
          (key) => !["address", "engineId", "sealed", "startedAt", "revision"].includes(key),
        ) ||
        !printable(engineId, MAX_ID_CHARS) ||
        (sealed !== undefined &&
          (typeof sealed !== "string" ||
            !sealed.length ||
            sealed.length > MAX_SEALED_CHARS ||
            Buffer.from(sealed, "base64url").toString("base64url") !== sealed))
      )
        return answer(400);
      if (!refreshes(address)) return answer(429);
      if (sealed !== undefined) store.keep(address, engineId, sealed, version);
      sent = await apns.send(
        token,
        environment,
        { aps: { "content-changed": true } },
        "widgets",
        5,
      );
    } else {
      if (purpose === "alerts") {
        if (
          !printable(engineId, MAX_ID_CHARS) ||
          !printable(botId, MAX_ID_CHARS) ||
          !printable(taskId, MAX_ID_CHARS)
        )
          return answer(400);
        const approval = turnId !== undefined || requestId !== undefined;
        if (
          typeof kind !== "string" ||
          !Object.hasOwn(PUSH_WORDS, kind) ||
          (brief !== undefined &&
            (typeof brief !== "string" ||
              brief.length > MAX_BRIEF_CHARS ||
              !/^[A-Za-z0-9_-]+$/.test(brief))) ||
          (approval &&
            (kind !== "approval" ||
              !printable(turnId, MAX_ID_CHARS) ||
              !printable(requestId, MAX_ID_CHARS)))
        ) {
          return answer(400);
        }
        if (!pushLimit(address)) return answer(429);
        sent = await apns.send(
          token,
          environment,
          apnsPayload({
            kind: kind as PushKind,
            engineId,
            botId,
            taskId,
            ...(brief !== undefined && { brief }),
            ...(approval && {
              approval: { turnId: turnId as string, requestId: requestId as string },
            }),
          }),
          "alert",
          10,
        );
      } else {
        const { event, state, since, route } = body;
        const start = event === "start";
        const waiting = state === "needsYou";
        if (
          Object.keys(body).length !== 5 ||
          typeof route !== "string" ||
          route.length > MAX_BRIEF_CHARS ||
          !/^[A-Za-z0-9_-]+$/.test(route) ||
          (purpose === "activity-start" ? !start : event !== "update" && event !== "end") ||
          (event === "end"
            ? state !== "done" && state !== "stopped" && state !== "failed"
            : !waiting && state !== "working") ||
          typeof since !== "number" ||
          !Number.isFinite(since) ||
          since < 0 ||
          since > 253402300799
        )
          return answer(400);
        if (!(start ? starts(address) : pushLimit(address)) || (waiting && !urgent(address)))
          return answer(429);
        const timestamp = Math.floor(now() / 1000);
        const aps = {
          timestamp,
          ...(event === "end"
            ? { "dismissal-date": timestamp + 30 }
            : { "stale-date": timestamp + 3600 }),
          event,
          "content-state": { state, since },
          ...(start && {
            "attributes-type": "BotActivity",
            attributes: { route },
            "input-push-token": 1,
          }),
          ...((start || waiting) && {
            alert: { title: "Clawtrate", body: waiting ? "Needs you" : "Working" },
          }),
        };
        sent = await apns.send(token, environment, { aps }, "liveactivity", waiting ? 10 : 5);
      }
    }
    if (sent.status === 200) return answer(200);
    if (sent.status === 410 || (sent.status === 400 && sent.reason === "BadDeviceToken")) {
      // Not dropped when the phone registered a new token meanwhile: the engine's retry gets it.
      if (!store.drop(address, device.token)) return answer(503);
      log(GONE_LINE);
      return answer(410);
    }
    const reason =
      sent.reason &&
      [
        "BadTopic",
        "ServiceUnavailable",
        "InternalServerError",
        "TooManyRequests",
        "TopicDisallowed",
        "ExpiredProviderToken",
        "InvalidProviderToken",
      ].includes(sent.reason)
        ? ` ${sent.reason}`
        : "";
    log(`${UNDELIVERED_LINE}: ${sent.status ?? "no answer"}${reason}.`);
    // A start with no answer may already be on the Lock Screen.
    if (purpose === "activity-start" && (sent.status === 429 || sent.status === 503))
      return answer(sent.status);
    return answer(502);
  };

  return async (request, client) => {
    const { pathname } = new URL(request.url);
    if (pathname !== "/" && pathname !== "/register" && pathname !== "/widgets") return answer(404);
    if (request.method !== "POST") return answer(405);
    if (pathname === "/widgets") return widgets(request, client);
    return pathname === "/register" ? register(request, client) : push(request);
  };
}

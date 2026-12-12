// The sender, free of any one host: a fetch-style handler over a store and an APNs client.
// `POST /register` turns a phone's APNs token into a push address; `POST /` takes the engine's
// body for an address and sends the alert. It logs fixed lines and statuses alone: never a body, a
// token or an address.
import { NOTICE_WORDS } from "@clawtrate/core";
import type { Apns } from "./apns.ts";
import type { ApnsEnvironment, Store } from "./store.ts";

/** Option A's fixed words: the desktop's four sentences, and the routine's own. */
export const PUSH_WORDS = { ...NOTICE_WORDS, routine: "Finished a routine." } as const;
export type PushKind = keyof typeof PUSH_WORDS;

/** The largest body either route reads. The engine's is at most 2,048 bytes. */
export const MAX_BODY_BYTES = 4096;
/** The longest id the engine's body may carry, for each of `engineId`, `botId` and `taskId`. */
export const MAX_ID_CHARS = 256;
/** The longest brief, sealed and base64url, the engine sends. Its own are under 800. */
export const MAX_BRIEF_CHARS = 1024;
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

/** The body as JSON when it is an object within MAX_BODY_BYTES, else undefined. */
async function readJson(request: Request): Promise<Record<string, unknown> | undefined> {
  if (request.body === null) return undefined;
  const pieces: Uint8Array[] = [];
  let size = 0;
  for await (const piece of request.body as AsyncIterable<Uint8Array>) {
    size += piece.byteLength;
    if (size > MAX_BODY_BYTES) return undefined;
    pieces.push(piece);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(pieces).toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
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

/**
 * What APNs is sent for one moment: option A's sentence, the ids the phone opens the task with, and
 * the brief as the engine sealed it. `mutable-content` lets the phone's extension name the bot and
 * open the brief; when it fails or runs out of time, iOS shows the sentence.
 */
export function apnsPayload(moment: {
  kind: PushKind;
  engineId: string;
  botId: string;
  taskId: string;
  brief?: string;
}): object {
  const { kind, engineId, botId, taskId, brief } = moment;
  return {
    aps: { alert: { body: PUSH_WORDS[kind] }, sound: "default", "mutable-content": 1 },
    engineId,
    botId,
    taskId,
    kind,
    ...(brief !== undefined && { brief }),
  };
}

export function createHandler(options: HandlerOptions): Handler {
  const { store, apns, now = Date.now, log = () => {} } = options;
  const pushLimit = windowLimit(PUSHES_PER_ADDRESS, PUSH_WINDOW_MS, now);
  // No more clients in a window than registrations all of them may make, so a flood from many
  // clients can't grow the per-client count without end.
  const clientLimit = windowLimit(
    REGISTERS_PER_CLIENT,
    REGISTER_WINDOW_MS,
    now,
    REGISTERS_PER_WINDOW,
  );
  const allLimit = windowLimit(REGISTERS_PER_WINDOW, REGISTER_WINDOW_MS, now);

  const register = async (request: Request, client: string): Promise<Response> => {
    // The client's own count first: what it refuses spends nothing of every phone's shared count.
    if (!clientLimit(client) || !allLimit("")) return answer(429);
    const body = await readJson(request);
    const { apnsToken, environment, address } = body ?? {};
    if (
      typeof apnsToken !== "string" ||
      !TOKEN.test(apnsToken) ||
      (environment !== "development" && environment !== "production") ||
      (address !== undefined && !printable(address, MAX_ADDRESS_CHARS))
    ) {
      return answer(400);
    }
    const device = { token: apnsToken.toLowerCase(), environment: environment as ApnsEnvironment };
    return answer(200, { address: store.register(device, address) });
  };

  const push = async (request: Request): Promise<Response> => {
    const body = await readJson(request);
    const { address, kind, engineId, botId, taskId, brief } = body ?? {};
    if (
      !printable(address, MAX_ADDRESS_CHARS) ||
      typeof kind !== "string" ||
      !Object.hasOwn(PUSH_WORDS, kind) ||
      !printable(engineId, MAX_ID_CHARS) ||
      !printable(botId, MAX_ID_CHARS) ||
      !printable(taskId, MAX_ID_CHARS) ||
      (brief !== undefined &&
        (typeof brief !== "string" ||
          brief.length > MAX_BRIEF_CHARS ||
          !/^[A-Za-z0-9_-]+$/.test(brief)))
    ) {
      return answer(400);
    }
    const device = store.find(address);
    if (device === undefined) return answer(410);
    if (!pushLimit(address)) return answer(429);
    const sent = await apns.send(
      device.token,
      device.environment,
      apnsPayload({
        kind: kind as PushKind,
        engineId,
        botId,
        taskId,
        ...(brief !== undefined && { brief }),
      }),
    );
    if (sent.status === 200) return answer(200);
    if (sent.status === 410 || (sent.status === 400 && sent.reason === "BadDeviceToken")) {
      // Not dropped when the phone registered a new token meanwhile: the engine's retry gets it.
      if (!store.drop(address, device.token)) return answer(503);
      log(GONE_LINE);
      return answer(410);
    }
    const reason = /^[A-Za-z]{1,64}$/.test(sent.reason ?? "") ? ` ${sent.reason}` : "";
    log(`${UNDELIVERED_LINE}: ${sent.status ?? "no answer"}${reason}.`);
    // The engine tries a 5xx once more.
    return answer(502);
  };

  return async (request, client) => {
    const { pathname } = new URL(request.url);
    if (pathname !== "/" && pathname !== "/register") return answer(404);
    if (request.method !== "POST") return answer(405);
    return pathname === "/register" ? register(request, client) : push(request);
  };
}

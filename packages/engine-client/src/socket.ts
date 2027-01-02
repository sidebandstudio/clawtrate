// The socket the client is handed, and what it takes from the engine. The client only sets the
// handlers, so any socket with the browser's shape fits: a browser's, React Native's, or `ws`.
import type { ServerFrame } from "@clawtrate/engine/wire";

/** How this device's request to be marked as the owner's own ended (`device.mark.ended`). */
export type MarkEnd = Extract<ServerFrame, { t: "device.mark.ended" }>["end"];

/** A handler the client sets; each socket calls it with its own event. */
type Handler = ((event: never) => void) | null;

export interface EngineSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number): void;
  /**
   * How many bytes came in so far, whole messages or not, where the socket can say. A message's own
   * are among them by the time it is handed over.
   */
  received?(): number;
  /** It ends by itself when it isn't open in time, which only whoever dialled it knows. */
  readonly timed?: boolean;
  onopen: Handler;
  onmessage: Handler;
  onclose: Handler;
  onerror: Handler;
}

/** `WebSocket.OPEN` everywhere. */
export const OPEN = 1;

type Members = Record<string, unknown>;

const isObject = (value: unknown): value is Members =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const strings = (frame: Members, keys: readonly string[]) =>
  keys.every((key) => typeof frame[key] === "string");
const numbers = (frame: Members, keys: readonly string[]) =>
  keys.every((key) => Number.isSafeInteger(frame[key]));
const arrays = (frame: Members, keys: readonly string[]) =>
  keys.every((key) => Array.isArray(frame[key]) && (frame[key] as unknown[]).every(isObject));

/** Every way a request to be marked as the owner's own ends. */
const MARK_ENDS: ReadonlySet<unknown> = new Set<MarkEnd>([
  "marked",
  "declined",
  "failed",
  "gone",
  "expired",
  "wrong",
  "replaced",
]);

/** What each frame must hold for the client to fold it. */
const CHECKS: Record<string, (frame: Members) => boolean> = {
  welcome: (f) =>
    strings(f, ["engineId", "startId", "version"]) &&
    numbers(f, ["protocol"]) &&
    Array.isArray(f.scopes) &&
    f.scopes.every((scope) => typeof scope === "string") &&
    (f.device === undefined || (isObject(f.device) && strings(f.device, ["id", "token"]))) &&
    (f.computer === undefined ||
      (isObject(f.computer) && strings(f.computer, ["host", "os", "arch"]))) &&
    (f.lan === undefined ||
      (isObject(f.lan) &&
        numbers(f.lan, ["port"]) &&
        strings(f.lan, ["pin"]) &&
        Array.isArray(f.lan.addresses) &&
        f.lan.addresses.every((address) => typeof address === "string") &&
        (f.lan.name === undefined || typeof f.lan.name === "string"))),
  refused: (f) =>
    f.reason === "protocol" ||
    f.reason === "credential" ||
    f.reason === "malformed" ||
    f.reason === "revoked",
  result: (f) =>
    strings(f, ["id"]) &&
    (f.ok === true
      ? numbers(f, ["sequence"]) &&
        Array.isArray(f.made) &&
        (f.at === undefined || numbers(f, ["at"]))
      : f.ok === false && strings(f, ["reason"])),
  answer: (f) =>
    strings(f, ["id"]) && (f.ok === true || (f.ok === false && strings(f, ["reason"]))),
  shell: (f) =>
    numbers(f, ["sequence"]) &&
    arrays(f, ["tasks", "bots"]) &&
    (f.marks === undefined || typeof f.marks === "string") &&
    (f.changed === undefined ||
      (isObject(f.changed) &&
        numbers(f.changed, ["nth", "of"]) &&
        Array.isArray(f.changed.at) &&
        Array.isArray(f.changed.gone) &&
        (f.changed.lost === undefined || Array.isArray(f.changed.lost)) &&
        (f.changed.news === undefined || Array.isArray(f.changed.news)))),
  "task.events": (f) =>
    strings(f, ["taskId"]) &&
    arrays(f, ["events"]) &&
    (f.events as Members[]).every(
      (event) => numbers(event, ["sequence"]) && isObject(event.payload),
    ),
  "task.snapshot": (f) =>
    strings(f, ["taskId"]) &&
    numbers(f, ["sequence"]) &&
    (f.task === null || isObject(f.task)) &&
    arrays(f, ["messages", "turns", "items", "requests"]) &&
    (f.waits === undefined || arrays(f, ["waits"])),
  "task.live": (f) => strings(f, ["taskId", "turnId", "messageId", "text"]),
  "task.trying-again": (f) =>
    strings(f, ["taskId", "turnId"]) &&
    (f.trying === null || (isObject(f.trying) && numbers(f.trying, ["attempt", "of"]))),
  "join.waiting": (f) =>
    numbers(f, ["expiresAt"]) && (f.command === undefined || strings(f, ["command"])),
  "join.ended": (f) => f.end === "declined" || f.end === "expired",
  "device.paired": (f) => strings(f, ["codeId", "deviceId", "name"]) && numbers(f, ["pairedAt"]),
  "device.mark.ended": (f) => MARK_ENDS.has(f.end),
  // An engine from before `app` leaves it out.
  "device.marked": (f) =>
    strings(f, ["deviceId", "name"]) && (f.app === undefined || typeof f.app === "boolean"),
  "device.joined": (f) =>
    strings(f, ["deviceId", "name"]) &&
    isObject(f.by) &&
    (f.by.name === undefined || typeof f.by.name === "string"),
  "device.others": (f) =>
    Array.isArray(f.deviceIds) && f.deviceIds.every((id) => typeof id === "string"),
  "bot.purged": (f) =>
    strings(f, ["botId"]) &&
    (f.folder === undefined || f.folder === "trash" || f.folder === "deleted") &&
    (f.copy === undefined ||
      (isObject(f.copy) &&
        strings(f.copy, ["failure"]) &&
        (f.copy.file === undefined || strings(f.copy, ["file"])))),
  "computers.request": (f) =>
    strings(f, ["requestId", "action"]) &&
    [f.computer, f.found, f.address, f.kind].every(
      (each) => each === undefined || typeof each === "string",
    ) &&
    [f.name, f.was].every((each) => each == null || typeof each === "string"),
  "app-settings.request": (f) =>
    strings(f, ["requestId", "do"]) &&
    [f.setting, f.value, f.was, f.of].every(
      (each) => each === undefined || typeof each === "string",
    ),
  pong: () => true,
  part: (f) => strings(f, ["text"]) && (f.last === undefined || f.last === true),
};

/** A frame the engine sent, or undefined for anything the client cannot fold. */
export function decodeServerFrame(data: unknown): ServerFrame | undefined {
  if (typeof data !== "string") return undefined;
  let frame: unknown;
  try {
    frame = JSON.parse(data);
  } catch {
    return undefined;
  }
  if (!isObject(frame) || typeof frame.t !== "string" || !Object.hasOwn(CHECKS, frame.t)) {
    return undefined;
  }
  return CHECKS[frame.t]!(frame) ? (frame as ServerFrame) : undefined;
}

import type { Duplex } from "node:stream";
import { z } from "zod";
import type {
  ComputerAction,
  ComputerActivity,
  ComputerPreview,
  ComputerResult,
} from "../computer.ts";

const id = z.int().positive();
const pixel = z.int().min(0).max(16383);
const point = { x: pixel, y: pixel };
const permission = z.enum(["accessibility", "recording"]);
type Gesture = Exclude<ComputerAction, { action: "check" | "quiet" | "settings" | "screenshot" }>;
const gesture: z.ZodType<Gesture> = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["click", "double_click", "right_click", "move"]), ...point }),
  z.strictObject({ action: z.literal("drag"), ...point, to: z.strictObject(point) }),
  z.strictObject({
    action: z.literal("scroll"),
    ...point,
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.int().min(1).max(100),
  }),
  z.strictObject({
    action: z.literal("key"),
    key: z.string().min(1).max(80),
    modifiers: z.array(z.enum(["cmd", "shift", "ctrl", "alt"])).max(24),
  }),
  z.strictObject({ action: z.literal("type"), text: z.string().min(1).max(4096) }),
]);
const shot = z.strictObject({ action: z.literal("screenshot") });
const action: z.ZodType<ComputerAction> = z.union([
  shot,
  gesture,
  z.strictObject({ action: z.literal("check") }),
  z.strictObject({ action: z.literal("quiet") }),
  z.strictObject({ action: z.literal("settings"), permission }),
]);
const name = z.string().max(1024);
const actor = z.union([
  z.strictObject({ kind: z.literal("bot"), name, waiting: z.literal(true).optional() }),
  z
    .strictObject({ kind: z.enum(["watching", "controlling"]), name: name.optional() })
    .transform(({ kind, name }) => ({ kind, name })),
]);

/**
 * The app and an added Mac's engine are updated apart, and each ends the session on a message it
 * doesn't know. An engine that knows `person` numbers its questions from here, which an app from
 * before it takes as any other number. One from before it numbers them from 1, so an app answers it
 * `stale` instead: that bot looks again. An engine asks `quiet` and shows `waiting` only after
 * `person`, which only an app that knows both has answered.
 */
export const KNOWS_PERSON_FROM = 1_000_000;
/** The same for `old`. */
export const KNOWS_OLD_FROM = 2_000_000;
/** The same for `behind` and `elsewhere`. */
export const KNOWS_BEHIND_FROM = 3_000_000;
/** Stop at the Mac can precede a final typing count. */
export const KNOWS_STOP_FROM = 4_000_000;
/** A bind from here on can hear whether the app understands a release request. */
export const KNOWS_RELEASE_FROM = 5_000_000;

// Each direction has a closed vocabulary. No paths, launch arguments, raw driver commands
// or persisted frames cross the private stream.
export const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("show"), actor }),
  z.strictObject({ op: z.literal("close"), target: z.enum(["bot", "control", "preview"]) }),
  z.strictObject({ op: z.literal("bot"), id, action }),
  z.strictObject({ op: z.literal("setup"), id }),
  z.strictObject({ op: z.enum(["full", "mini"]), id }),
  z.strictObject({ op: z.literal("bind"), id }),
  z.strictObject({ op: z.literal("release"), id }),
  z.strictObject({ op: z.literal("input"), id, action: gesture, until: z.int().positive() }),
]);
export type Request = z.infer<typeof request>;
export type Operation = Extract<Request, { id: number }>;
export type Lane = "bot" | "control" | "full" | "mini";
export function lane(op: Operation["op"]): Lane {
  if (op === "bind" || op === "input" || op === "release") return "control";
  return op === "setup" ? "bot" : op;
}

export function show({ stop: _stop, ...actor }: ComputerActivity): Request {
  return { op: "show", actor };
}

const result = z.union([
  z.strictObject({
    status: z.enum([
      "ready",
      "failed",
      "confirmed",
      "sent",
      "stale",
      "locked",
      "display",
      "recording",
      "accessibility",
      "confirmation",
      "capture-failed",
      "dialog",
      "own-window",
      "behind",
      "elsewhere",
      "person",
      "old",
    ]),
    typed: z.strictObject({ count: z.int().min(0), unsure: z.literal(true).optional() }).optional(),
  }),
  z.strictObject({
    status: z.literal("frame"),
    jpeg: z
      .string()
      .min(1)
      .max(3 * 1024 * 1024),
  }),
  z.strictObject({
    status: z.literal("picture"),
    png: z.string(),
    width: id.max(1440),
    height: id.max(1440),
  }),
]) satisfies z.ZodType<ComputerPreview | ComputerResult>;
export const response = z.union([
  z.strictObject({ version: z.literal(1) }),
  z.strictObject({ stopped: z.literal(true) }),
  z.strictObject({ id, result, canRelease: z.literal(true).optional() }),
]);
export type Response = z.infer<typeof response>;

// Both peers receive an already authenticated stream. A partial line has the same size
// limit as a complete message. Never log the contents, even on a parse or transport error.
export function readChannel<T>(
  socket: Duplex,
  schema: z.ZodType<T>,
  receive: (message: T) => void,
  stop: () => void,
) {
  const limit = Object.is(schema, request) ? 32 * 1024 : 16 * 1024 * 1024;
  const chunks: Buffer[] = [];
  let length = 0;
  socket.once("error", stop).once("end", stop).once("close", stop);
  socket.on("data", (chunk: Buffer) => {
    try {
      let start = 0;
      while (start < chunk.length && !socket.destroyed) {
        const newline = chunk.indexOf(10, start);
        const part = chunk.subarray(start, newline < 0 ? chunk.length : newline);
        length += part.length;
        if (length > limit) return stop();
        chunks.push(part);
        if (newline < 0) return;
        const message = schema.safeParse(JSON.parse(Buffer.concat(chunks, length).toString()));
        chunks.length = length = 0;
        if (!message.success) return stop();
        receive(message.data);
        start = newline + 1;
      }
    } catch {
      stop();
    }
  });
}

export function send(socket: Duplex, value: Request | Response) {
  if (socket.destroyed) return;
  try {
    socket.write(JSON.stringify(value) + "\n");
  } catch {
    socket.destroy();
  }
}

// What the app and an added Mac's engine could say to each other before either knew that a bot waits
// for the person (#4626), as those releases read it. Never brought up to date with
// `src/mac/channel.ts`: they are still installed.
import { z } from "zod";

const id = z.int().positive();
const pixel = z.int().min(0).max(16383);
const point = { x: pixel, y: pixel };
const permission = z.enum(["accessibility", "recording"]);
const gesture = z.discriminatedUnion("action", [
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
const action = z.union([
  shot,
  gesture,
  z.strictObject({ action: z.literal("check") }),
  z.strictObject({ action: z.literal("settings"), permission }),
]);
const name = z.string().max(1024);
const actor = z.union([
  z.strictObject({ kind: z.literal("bot"), name }),
  z
    .strictObject({ kind: z.enum(["watching", "controlling"]), name: name.optional() })
    .transform(({ kind, name }) => ({ kind, name })),
]);

export const request = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("show"), actor }),
  z.strictObject({ op: z.literal("close"), target: z.enum(["bot", "control", "preview"]) }),
  z.strictObject({ op: z.literal("bot"), id, action }),
  z.strictObject({ op: z.literal("setup"), id }),
  z.strictObject({ op: z.enum(["full", "mini"]), id }),
  z.strictObject({ op: z.literal("bind"), id }),
  z.strictObject({ op: z.literal("input"), id, action: gesture, until: z.int().positive() }),
]);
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
]);
export const response = z.union([
  z.strictObject({ version: z.literal(1) }),
  z.strictObject({ id, result }),
]);

// The wire as the server takes it: the frames (`frames.ts`) and the largest frame a client may send.
import { BOT_CREATE_CONTENT_MAX_BYTES } from "../bots/bot.ts";

export * from "./frames.ts";

/** What a frame holds besides the largest values it carries. */
const FRAME_ROOM_BYTES = 64 * 1024;
/**
 * After `hello`, a client frame over this many bytes is refused as malformed. The largest command
 * is a new bot with its picture, job, instructions and soul (`BOT_CREATE_CONTENT_MAX_BYTES`
 * together) and the rest of the frame.
 */
export const MAX_CLIENT_FRAME_BYTES = BOT_CREATE_CONTENT_MAX_BYTES + FRAME_ROOM_BYTES;

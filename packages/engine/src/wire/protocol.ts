// The wire as the server takes it: the frames (`frames.ts`) and the largest frame a client may send.
import { PICTURE_MAX_BASE64 } from "../bots/bot.ts";

export * from "./frames.ts";

/** What a frame holds besides the largest value it carries. */
const FRAME_ROOM_BYTES = 64 * 1024;
/**
 * After `hello`, a client frame over this many bytes is refused as malformed. The largest command
 * is a bot's picture: its base64 and the rest of the frame.
 */
export const MAX_CLIENT_FRAME_BYTES = PICTURE_MAX_BASE64 + FRAME_ROOM_BYTES;

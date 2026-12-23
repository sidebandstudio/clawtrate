// The whole exchange between two bots in one task (#4326), as the engine reads it from its record.
import type { ChatFile } from "./types.ts";

/** Where a message stands in the exchange, as the engine gave it: what the read before it starts at. */
export type ExchangePlace = { at: number; n: number };

/** One message between two bots, whole. */
export type ExchangeMessage = {
  /** The same on every read. */
  id: string;
  /** The bot that wrote it. */
  botId: string;
  /** The other bot's task it was sent to, or written in: its files are read from there. */
  taskKey: string;
  text: string;
  at: number;
  files: ChatFile[];
  /** `text` is only its start. */
  cut?: true;
  /** It was replied to, and the reply went with the task it was written in. */
  replyGone?: true;
};

export type ExchangeRead =
  | {
      status: "page";
      /** Oldest first. */
      messages: ExchangeMessage[];
      /** How many times the task's bot messaged the other in all. */
      asked: number;
      /** Where the messages before these end; null when there are none. */
      earlier: ExchangePlace | null;
      /** Where nothing is before these: older ones, in the other bot's tasks, aren't in it. */
      older?: true;
    }
  /** The engine is from before it could read one. */
  | { status: "unsupported" };

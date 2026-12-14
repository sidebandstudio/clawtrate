// A bot's picture file as the screens draw it: a `data:` URL read from the engine once for each
// change of it (`pictureRev`) on each connection. A read that fails is tried again at the next
// change or the next connection, never in between.
import type { ShellBot } from "@clawtrate/engine/wire";

/** A picture file the engine read (`bot.picture`), by its file name. */
export interface PictureRead {
  file: string;
  bytes: string;
}

const TYPES: Record<string, string> = {
  "picture.png": "image/png",
  "picture.jpg": "image/jpeg",
  "picture.webp": "image/webp",
};

export const pictureUrl = (read: PictureRead) =>
  `data:${TYPES[read.file] ?? "image/png"};base64,${read.bytes}`;

export interface BotPictures {
  /** What `bot` is drawn with: its file's last read while the next is read; null for no file. */
  urlOf(bot: ShellBot): string | null;
  /** Reads the picture of each ready bot not read yet at its `pictureRev` on this connection. */
  follow(bots: readonly ShellBot[]): void;
  /** A new connection: each picture is read again. */
  restart(): void;
  /** Another engine, or none: nothing read is kept. */
  forget(): void;
}

/** `read` reads a bot's file; `shown` is told each picture read, for the bot to be drawn with it. */
export function createBotPictures(
  read: (botId: string) => Promise<PictureRead | null>,
  shown: (botId: string, url: string | null) => void,
): BotPictures {
  const urls = new Map<string, string>();
  let asked = new Map<string, number>();
  return {
    urlOf: (bot) => (typeof bot.picture === "string" ? (urls.get(bot.id) ?? null) : null),
    follow(bots) {
      for (const bot of bots) {
        if (typeof bot.picture !== "string") urls.delete(bot.id);
        if (typeof bot.picture !== "string" || bot.status !== "ready") continue;
        const rev = bot.pictureRev;
        if (asked.get(bot.id) === rev) continue;
        const round = asked;
        round.set(bot.id, rev);
        read(bot.id).then(
          (file) => {
            // A later change, connection or engine is read on its own.
            if (asked !== round || round.get(bot.id) !== rev) return;
            if (file === null) urls.delete(bot.id);
            else urls.set(bot.id, pictureUrl(file));
            shown(bot.id, urls.get(bot.id) ?? null);
          },
          () => {},
        );
      }
    },
    restart() {
      asked = new Map();
    },
    forget() {
      asked = new Map();
      urls.clear();
    },
  };
}

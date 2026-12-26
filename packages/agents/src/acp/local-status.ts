// What a program an adapter started says of itself while it runs, beside the protocol.

import { request } from "node:http";
import { LOCAL_HOST, LOCAL_USER, type LocalAccess } from "./local-access.ts";

/** How long one answer may take, and how long it may be. */
const ANSWER_MS = 3_000;
const ANSWER_MAX_BYTES = 1024 * 1024;

/**
 * What the program started with `access` answers to one GET of `path`, or a POST of `body`, read as
 * JSON; undefined for any answer but a whole one with `status`, and for none in time. With
 * `untilItEnds` it has as long as the program runs. It never fails.
 */
export function askLocal(
  { port, password }: LocalAccess,
  path: string,
  body?: object,
  untilItEnds = false,
  status = 200,
): Promise<unknown> {
  if (port === undefined) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const asked = request(
      {
        host: LOCAL_HOST,
        port,
        path,
        ...(body && { method: "POST", headers: { "content-type": "application/json" } }),
        ...(password === undefined ? {} : { auth: `${LOCAL_USER}:${password}` }),
        agent: false,
        ...(!untilItEnds && { signal: AbortSignal.timeout(ANSWER_MS) }),
      },
      (answer) => {
        const pieces: Buffer[] = [];
        let size = 0;
        answer.on("error", () => resolve(undefined));
        answer.on("close", () => resolve(undefined));
        if (answer.statusCode !== status) return void answer.destroy();
        answer.on("data", (piece: Buffer) => {
          size += piece.length;
          if (size > ANSWER_MAX_BYTES) answer.destroy();
          else pieces.push(piece);
        });
        answer.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(pieces).toString("utf8")));
          } catch {
            resolve(undefined);
          }
        });
      },
    );
    asked.on("error", () => resolve(undefined));
    asked.end(body && JSON.stringify(body));
  });
}

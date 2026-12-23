// A file on its way through, one piece at a time: never in memory whole and never kept.
import { discordAnswer } from "./discord.ts";
import { randomToken } from "./crypto.ts";
import type { CallAnswer } from "./slack.ts";
import type { FileSource } from "./room.ts";

/** How long a file may take. */
const FILE_TIMEOUT_MS = 5 * 60_000;

/** Fails once more than `max` bytes came, or fewer than `exact` when that is given. */
function counted(max: number, exact?: number): TransformStream<Uint8Array, Uint8Array> {
  let size = 0;
  return new TransformStream({
    transform(piece, out) {
      size += piece.byteLength;
      if (size > max) throw new Error("A file larger than its bound.");
      out.enqueue(piece);
    },
    flush() {
      if (exact !== undefined && size !== exact) throw new Error("A file cut short.");
    },
  });
}

type Lane = TransformStream<Uint8Array, Uint8Array>;
/**
 * Lets exactly `size` bytes through. Cloudflare counts them itself, outside the time a request may
 * compute, and gives the request its length this way alone; elsewhere the header does.
 */
function exactly(size: number): Lane {
  const { FixedLengthStream } = globalThis as { FixedLengthStream?: new (size: number) => Lane };
  return FixedLengthStream ? new FixedLengthStream(size) : counted(size, size);
}
const streamed = (
  body: ReadableStream<Uint8Array>,
  size: number,
  headers: Record<string, string>,
): RequestInit =>
  ({
    method: "POST",
    headers: { ...headers, "content-length": String(size) },
    body,
    duplex: "half",
    redirect: "manual",
    signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
  }) as RequestInit;

export async function readFile(send: typeof fetch, source: FileSource): Promise<Response | null> {
  const response = await send(source.url, {
    headers: {
      "accept-encoding": "identity",
      ...(source.token !== undefined && { authorization: `Bearer ${source.token}` }),
    },
    // Its own host or nothing: a redirect would take the sign-in elsewhere.
    redirect: "manual",
    signal: AbortSignal.timeout(FILE_TIMEOUT_MS),
  });
  const { headers } = response;
  // A length the host gave is held to by the connection itself, so nothing has to be counted here.
  const given = headers.has("content-encoding") ? null : headers.get("content-length");
  const length = Number(given ?? 0);
  if (response.status !== 200 || !response.body || length > source.max) {
    await response.body?.cancel();
    return null;
  }
  const body = given === null ? response.body.pipeThrough(counted(source.max)) : response.body;
  return new Response(body, {
    headers: { "content-type": "application/octet-stream", "cache-control": "no-store" },
  });
}

export async function putFile(
  send: typeof fetch,
  url: string,
  body: ReadableStream<Uint8Array>,
  size: number,
): Promise<boolean> {
  const response = await send(
    url,
    streamed(body.pipeThrough(exactly(size)), size, {
      "content-type": "application/octet-stream",
    }),
  );
  await response.body?.cancel();
  return response.status === 200;
}

/** One file with the post it belongs to, as Discord takes them. */
export async function postFile(
  send: typeof fetch,
  { url, payload }: { url: string; payload: string },
  name: string,
  body: ReadableStream<Uint8Array>,
  size: number,
): Promise<CallAnswer> {
  const mark = randomToken(18);
  const text = new TextEncoder();
  const head = text.encode(
    `--${mark}\r\ncontent-disposition: form-data; name="payload_json"\r\ncontent-type: application/json\r\n\r\n${payload}\r\n` +
      `--${mark}\r\ncontent-disposition: form-data; name="files[0]"; filename="${name}"\r\ncontent-type: application/octet-stream\r\n\r\n`,
  );
  const tail = text.encode(`\r\n--${mark}--\r\n`);
  const all = head.length + size + tail.length;
  const { readable, writable } = exactly(all);
  const write = async (piece: Uint8Array, last = false) => {
    const writer = writable.getWriter();
    await writer.write(piece);
    if (last) await writer.close();
    writer.releaseLock();
  };
  // The file goes from one stream to the other by itself. Cut short or too long, the whole does not
  // come to its length, so Discord never gets the end of it.
  void write(head)
    .then(() => body.pipeTo(writable, { preventClose: true }))
    .then(() => write(tail, true))
    .catch(() => {});
  try {
    return await discordAnswer(
      await send(
        url,
        streamed(readable, all, { "content-type": `multipart/form-data; boundary=${mark}` }),
      ),
    );
  } catch {
    return { ok: null };
  }
}

/** A name that can stand in a header and in no other way than as a name. */
export function fileName(value: string | null): string | null {
  if (value === null || value.length > 1024) return null;
  try {
    const name = decodeURIComponent(value)
      .replace(/[\p{Cc}\p{Cf}"\\/]/gu, "_")
      .trim();
    return name !== "" && name.length <= 255 ? name : null;
  } catch {
    return null;
  }
}

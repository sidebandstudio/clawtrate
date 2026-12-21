// A first installation has no app to run the desktop updater. Use its bounded transfer
// with the build's own origin and the exact matching Mac archives. Never follow a redirect.
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdtemp, open, rmdir, unlink, type FileHandle } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DOWNLOAD_TIMEOUT_MS,
  FEED_TIMEOUT_MS,
  IDLE_TIMEOUT_MS,
  MAX_DOWNLOAD_BYTES,
  MAX_FEED_BYTES,
  open as get,
  readAll,
  Transfer,
} from "../desktop-transfer.ts";

type Source = Readonly<{ origin: string; version: string; arch: string }>;
type Zip = { url: URL; size: number; sha512: string };

function unavailable(): never {
  throw new Error("Computer use is unavailable on this Mac.");
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function zipFor(text: string, { origin, version, arch }: Source): Zip {
  const data: unknown = JSON.parse(text);
  if (
    !object(data) ||
    data.format !== 1 ||
    data.track !== "nightly" ||
    data.version !== version ||
    data.buildFeed !== origin + "/mac/feed.json" ||
    typeof data.releaseDate !== "string" ||
    !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,3})?Z$/.test(data.releaseDate) ||
    new Date(data.releaseDate).toISOString().slice(0, 19) !== data.releaseDate.slice(0, 19) ||
    !object(data.files) ||
    Object.keys(data.files).length !== 2
  )
    return unavailable();

  // Refuse a mixed feed even if the other Mac's archive would not be fetched here.
  let selected: Zip | undefined;
  for (const target of ["arm64", "x64"]) {
    const entry = data.files["mac-" + target];
    if (!object(entry)) return unavailable();
    const { size, sha512 } = entry;
    const url =
      origin + "/artifacts/" + version + "/Clawtrate-" + version + "-mac-" + target + ".zip";
    if (
      entry.url !== url ||
      typeof size !== "number" ||
      !Number.isSafeInteger(size) ||
      size < 1 ||
      size > MAX_DOWNLOAD_BYTES ||
      typeof sha512 !== "string" ||
      !/^[A-Za-z0-9+/]{86}==$/.test(sha512) ||
      Buffer.from(sha512, "base64").toString("base64") !== sha512
    )
      return unavailable();
    if (arch === target) selected = { url: new URL(url), size, sha512 };
  }
  return selected ?? unavailable();
}

async function transfer<T>(
  signal: AbortSignal,
  timeout: number,
  read: (request: Transfer) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  const request = new Transfer(timeout, IDLE_TIMEOUT_MS);
  const cancel = () => request.stop("unreachable");
  signal.addEventListener("abort", cancel, { once: true });
  try {
    const result = await read(request);
    request.signal.throwIfAborted();
    return result;
  } finally {
    signal.removeEventListener("abort", cancel);
    request.done();
  }
}

// Both handles are open before the first archive byte. Unlink immediately. Only the
// read-only handle can outlive the write, and neither a name nor a URL reaches the installer.
async function privateFile(
  write: (file: FileHandle) => Promise<void>,
  read: (file: FileHandle) => Promise<void>,
) {
  const dir = await mkdtemp(join(tmpdir(), "clawtrate-app-"));
  const path = join(dir, "archive");
  let output: FileHandle | undefined;
  let input: FileHandle | undefined;
  try {
    try {
      output = await open(path, "wx", 0o600);
      input = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    } finally {
      if (output) await unlink(path);
      await rmdir(dir);
    }
    const from = await input.stat();
    const to = await output.stat();
    if (!from.isFile() || from.dev !== to.dev || from.ino !== to.ino || from.nlink !== 0)
      return unavailable();
    await write(output);
    await output.close();
    output = undefined;
    await read(input);
  } finally {
    await Promise.all([input?.close(), output?.close()]);
  }
}

async function download(zip: Zip, output: FileHandle, request: Transfer) {
  const response = await get(zip.url, request, zip.size, "Clawtrate");
  try {
    const length = response.headers["content-length"];
    if (length !== undefined && length !== String(zip.size)) return unavailable();
    let size = 0;
    for await (const chunk of response) {
      request.signal.throwIfAborted();
      request.touch();
      size += chunk.length;
      if (size > zip.size) return unavailable();
      await output.writeFile(chunk);
    }
    if (!response.complete || size !== zip.size) return unavailable();
  } finally {
    response.destroy();
  }
}

async function verify(input: FileHandle, zip: Zip, signal: AbortSignal) {
  const hash = createHash("sha512");
  // Positional reads leave the descriptor at byte zero for the native archive reader.
  const chunk = Buffer.alloc(64 * 1024);
  let offset = 0;
  while (offset < zip.size) {
    signal.throwIfAborted();
    const { bytesRead } = await input.read(chunk, 0, chunk.length, offset);
    if (!bytesRead) return unavailable();
    hash.update(chunk.subarray(0, bytesRead));
    offset += bytesRead;
  }
  if (
    offset !== zip.size ||
    (await input.stat()).size !== zip.size ||
    hash.digest("base64") !== zip.sha512
  )
    return unavailable();
}

/** The engine and the first app come from the same selected Mac build. */
export function isMacSource({ origin, version, arch }: Source): boolean {
  try {
    return (
      (arch === "arm64" || arch === "x64") &&
      /^https:\/\/[a-z0-9.-]{1,253}$/.test(origin) &&
      new URL(origin).origin === origin &&
      /^\d{1,6}\.\d{1,6}\.\d{1,6}-beta\.\d{8}\.\d{1,12}$/.test(version)
    );
  } catch {
    return false;
  }
}

/** Called after a fresh Allow. The signed installer must separately check the app inside. */
export async function withMacArchive(
  { origin, version, arch }: Source,
  signal: AbortSignal,
  install: (descriptor: number, signal: AbortSignal) => Promise<void>,
): Promise<void> {
  try {
    if (!isMacSource({ origin, version, arch })) return unavailable();
    const feed = await transfer(signal, FEED_TIMEOUT_MS, async (request) => {
      const response = await get(
        new URL(origin + "/mac/feed.json"),
        request,
        MAX_FEED_BYTES,
        "Clawtrate",
      );
      return readAll(response, request, MAX_FEED_BYTES);
    });
    const zip = zipFor(new TextDecoder("utf-8", { fatal: true }).decode(feed), {
      origin,
      version,
      arch,
    });
    await privateFile(
      (output) =>
        transfer(signal, DOWNLOAD_TIMEOUT_MS, (request) => download(zip, output, request)),
      async (input) => {
        await verify(input, zip, signal);
        signal.throwIfAborted();
        await install(input.fd, signal);
        signal.throwIfAborted();
      },
    );
  } catch {
    // A network, file or installer error may include a private path.
    return unavailable();
  }
}

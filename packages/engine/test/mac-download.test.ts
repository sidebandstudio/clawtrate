import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { fstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { rootCertificates } from "node:tls";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withMacArchive } from "../src/mac/download.ts";
import {
  FEED_TIMEOUT_MS,
  IDLE_TIMEOUT_MS,
  MAX_DOWNLOAD_BYTES,
  MAX_FEED_BYTES,
} from "../src/desktop-transfer.ts";

const network = vi.hoisted(() => ({ get: vi.fn(), dir: "" }));
vi.mock("node:https", () => ({ get: network.get }));
vi.mock(import("node:os"), async (original) => {
  const actual = await original();
  return { ...actual, tmpdir: () => network.dir || actual.tmpdir() };
});

const origin = "https://trial.invalid";
const version = "0.3.0-beta.20261210.1";
const buildFeed = origin + "/mac/feed.json";
const source = { origin, version, arch: "arm64" };
const refused = "Computer use is unavailable on this Mac.";
const bytes = Buffer.alloc(65_543, 42);
const sha512 = createHash("sha512").update(bytes).digest("base64");
const archive = (arch: string) => ({
  size: bytes.length,
  url: origin + "/artifacts/" + version + "/Clawtrate-" + version + "-mac-" + arch + ".zip",
  sha512,
});
const feed = {
  format: 1,
  version,
  buildFeed,
  track: "nightly",
  releaseDate: "2026-12-10T05:00:00.000Z",
  files: { "mac-arm64": archive("arm64"), "mac-x64": archive("x64") },
};

type Reply = {
  status?: number;
  headers?: Record<string, string>;
  complete?: boolean;
  body?: Buffer | string;
  pending?: (response: PassThrough) => void;
};

function reply({ status = 200, headers = {}, body, complete = true, pending }: Reply) {
  network.get.mockImplementationOnce(
    (_url: URL, { signal }: { signal: AbortSignal }, send: (stream: PassThrough) => void) => {
      const request = new EventEmitter();
      const response = Object.assign(new PassThrough(), { statusCode: status, headers, complete });
      signal.addEventListener(
        "abort",
        () => {
          request.emit("error", new Error("private address"));
          response.destroy();
        },
        { once: true },
      );
      queueMicrotask(() => {
        send(response);
        if (pending) pending(response);
        else response.end(body);
      });
      return request;
    },
  );
}

beforeEach(() => {
  network.dir = mkdtempSync(join(tmpdir(), "desktop-download-test-"));
  network.get.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
  const dir = network.dir;
  network.dir = "";
  try {
    expect(readdirSync(dir)).toEqual([]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it.each(["arm64", "x64"])(
  "#3348: a fresh Allow passes only the checked %s ZIP as a read-only, unnamed descriptor",
  async (arch) => {
    const { signal } = new AbortController();
    reply({ body: JSON.stringify(feed) });
    reply({
      headers: { "content-length": String(bytes.length) },
      pending(response) {
        const entries = readdirSync(network.dir, { recursive: true });
        expect(entries).toHaveLength(0);
        response.write(bytes.subarray(0, 7));
        response.end(bytes.subarray(7));
      },
    });
    let descriptor = -1;
    await withMacArchive({ ...source, arch }, signal, async (fd, cancel) => {
      descriptor = fd;
      expect(cancel).toBe(signal);
      expect(readdirSync(network.dir)).toEqual([]);
      expect(fstatSync(fd)).toMatchObject({ nlink: 0, size: bytes.length });
      expect(() => writeSync(fd, "x")).toThrow();
      expect(readFileSync(fd)).toEqual(bytes);
    });
    expect(descriptor).toBeGreaterThan(2);
    expect(() => fstatSync(descriptor)).toThrow();
    expect(network.get.mock.calls.map(([url]) => url.href)).toEqual([buildFeed, archive(arch).url]);
    for (const [, options] of network.get.mock.calls) {
      expect(options).toMatchObject({
        ca: [...rootCertificates],
        rejectUnauthorized: true,
        agent: false,
      });
    }
  },
);

it.each([
  ["credentials", { origin: "https://id@trial.example.com" }],
  ["http", { origin: "http://trial.invalid" }],
  ["path", { origin: origin + "/other" }],
  ["host normalization", { origin: "https://TRIAL.invalid" }],
  ["query", { origin: origin + "?feed" }],
  ["missing version", { version: "" }],
  ["version path", { version: version + "/../test" }],
  ["architecture", { arch: "other" }],
] as const)(
  "#3348: an invalid installation source (%s) makes no request",
  async (_reason, patch) => {
    const install = vi.fn();
    await expect(
      withMacArchive({ ...source, ...patch }, new AbortController().signal, install),
    ).rejects.toThrow(refused);
    expect(install).not.toHaveBeenCalled();
    expect(network.get).not.toHaveBeenCalled();
  },
);

it.each([
  ["older version", { version: "0.2.0-beta.20261210.1" }],
  ["unbound feed", { buildFeed: undefined }],
  ["different origin", { buildFeed: "https://else.invalid/mac/feed.json" }],
  ["another track", { track: "stable" }],
  ["unknown format", { format: 2 }],
  ["impossible time", { releaseDate: "2026-02-30T00:00:00Z" }],
  ["no second ZIP", { files: { "mac-arm64": archive("arm64") } }],
  ["extra package", { files: { ...feed.files, other: {} } }],
] as const)("#3348: the first install rejects a desktop feed with %s", async (_reason, patch) => {
  reply({ body: JSON.stringify({ ...feed, ...patch }) });
  const install = vi.fn();
  await expect(withMacArchive(source, new AbortController().signal, install)).rejects.toThrow(
    refused,
  );
  expect(network.get).toHaveBeenCalledTimes(1);
  expect(install).not.toHaveBeenCalled();
});

it.each([
  ["changed host", { url: "https://else.invalid/app.zip" }],
  ["wrong architecture", { url: archive("arm64").url }],
  ["secret query", { url: archive("x64").url + "?download" }],
  ["different path", { url: archive("x64").url.replace("/artifacts/", "/other/../artifacts/") }],
  ["missing hash", { sha512: undefined }],
  ["short hash", { sha512: "123" }],
  ["empty", { size: 0 }],
  ["fractional", { size: 4.5 }],
  ["over limit", { size: MAX_DOWNLOAD_BYTES + 1 }],
] as const)(
  "#3348: a bad second Mac ZIP (%s) prevents even the first download",
  async (_reason, patch) => {
    const files = { ...feed.files, "mac-x64": { ...archive("x64"), ...patch } };
    reply({ body: JSON.stringify({ ...feed, files }) });
    const install = vi.fn();
    await expect(withMacArchive(source, new AbortController().signal, install)).rejects.toThrow(
      refused,
    );
    expect(network.get).toHaveBeenCalledTimes(1);
    expect(install).not.toHaveBeenCalled();
  },
);

const redirect = { status: 302, headers: { location: archive("arm64").url } };
it.each<[string, Reply]>([
  ["a feed redirect", redirect],
  ["a partial response", { status: 206, body: JSON.stringify(feed) }],
  ["a cut feed", { body: JSON.stringify(feed), complete: false }],
  ["an oversized feed", { body: JSON.stringify(feed).padEnd(MAX_FEED_BYTES + 1) }],
  ["invalid JSON", { body: "not a feed" }],
])("#3348: first installation stops at %s", async (_reason, response) => {
  reply(response);
  const install = vi.fn();
  await expect(withMacArchive(source, new AbortController().signal, install)).rejects.toThrow(
    refused,
  );
  expect(network.get).toHaveBeenCalledTimes(1);
  expect(install).not.toHaveBeenCalled();
});

it.each<[string, Reply]>([
  ["redirect", redirect],
  ["short content length", { headers: { "content-length": "2" }, body: bytes }],
  ["excess content length", { headers: { "content-length": String(bytes.length + 1) } }],
  ["short body", { body: bytes.subarray(1) }],
  ["excess body", { body: Buffer.concat([bytes, bytes]) }],
  ["wrong bytes", { body: Buffer.alloc(bytes.length) }],
  ["incomplete transfer", { body: bytes, complete: false }],
])("#3348: a ZIP with %s never reaches the Mac installer", async (_reason, response) => {
  reply({ body: JSON.stringify(feed) });
  reply(response);
  const install = vi.fn();
  await expect(withMacArchive(source, new AbortController().signal, install)).rejects.toThrow(
    refused,
  );
  expect(network.get).toHaveBeenCalledTimes(2);
  expect(install).not.toHaveBeenCalled();
});

it.each(["feed", "archive"])("#3348: a stalled %s ends the first installation", async (when) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const ready = Promise.withResolvers<void>();
  if (when === "archive") reply({ body: JSON.stringify(feed) });
  reply({ pending: () => ready.resolve() });
  const install = vi.fn();
  const result = expect(
    withMacArchive(source, new AbortController().signal, install),
  ).rejects.toThrow(refused);
  await ready.promise;
  await vi.advanceTimersByTimeAsync(when === "feed" ? FEED_TIMEOUT_MS : IDLE_TIMEOUT_MS);
  await result;
  expect(install).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["before", "feed", "archive", "installer", "late answer"])(
  "#3348: stopping at %s drops the Mac transfer and closes any open file",
  async (when) => {
    const stop = new AbortController();
    const pending = (response: PassThrough) => {
      response.write("partial");
      setImmediate(() => stop.abort());
    };
    if (when === "before") stop.abort();
    reply(when === "feed" ? { pending } : { body: JSON.stringify(feed) });
    reply(when === "archive" ? { pending } : { body: bytes });
    let descriptor: number | undefined;
    await expect(
      withMacArchive(source, stop.signal, async (fd) => {
        descriptor = fd;
        stop.abort();
        if (when === "late answer") return;
        throw new Error("private installer path");
      }),
    ).rejects.toThrow(refused);
    expect(network.get).toHaveBeenCalledTimes(when === "before" ? 0 : when === "feed" ? 1 : 2);
    if (when === "installer" || when === "late answer") {
      expect(descriptor).toBeDefined();
      expect(() => fstatSync(descriptor!)).toThrow();
    } else expect(descriptor).toBeUndefined();
  },
);

// The Windows update path against a feed server of the test's own: a feed signed with a key made
// here, its signature beside it, and the installer it names. No real key and no other host.

import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MAX_FEED_BYTES } from "@clawtrate/engine/desktop-transfer";
import {
  feedSignatureValid,
  MAX_SIGNATURE_BYTES,
  readWindowsFeed,
  signedFeed,
} from "../../src/main/update/windows-feed.ts";
import {
  bytes,
  engineFor,
  feedServer,
  payload,
  tempDir,
  type FeedServer,
  type Handler,
} from "./harness.ts";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { privateKey, pem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}
const release = keyPair();
const other = keyPair();
const spare = keyPair();

let server: FeedServer;
let dir: { path: string; remove(): void };
beforeEach(async () => {
  server = await feedServer();
  dir = tempDir();
});
afterEach(async () => {
  try {
    dir.remove();
  } finally {
    await server.close();
  }
});

function windowsFeed(
  file: { size: number; sha512: string },
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    format: 1,
    product: "dev.clawtrate.desktop",
    platform: "win-x64",
    track: "nightly",
    version: "0.3.0",
    releaseDate: "2026-12-01T00:00:00.000Z",
    files: { "win-x64": { url: `${server.origin}/Clawtrate-0.3.0-win-x64.exe`, ...file } },
    ...extra,
  };
}

/** Serves the feed's exact bytes, and a signature over `signed` (the same bytes unless given). */
function serve(
  feed: Record<string, unknown>,
  options: { by?: typeof release; signed?: string } = {},
) {
  const text = JSON.stringify(feed);
  serveBytes(Buffer.from(text), {
    ...(options.by && { by: options.by }),
    ...(options.signed !== undefined && { signed: Buffer.from(options.signed) }),
  });
}

function serveBytes(body: Buffer, options: { by?: typeof release; signed?: Buffer } = {}) {
  const signature = sign(null, options.signed ?? body, (options.by ?? release).privateKey);
  server.route("/windows/feed.json", bytes(body));
  server.route("/windows/feed.json.sig", bytes(Buffer.from(signature.toString("base64") + "\n")));
}

/** What a check asks for where the server has no `feed.signed`. */
const TWO = ["/windows/feed.signed", "/windows/feed.json", "/windows/feed.json.sig"];

const sign64 = (body: Buffer, by: typeof release) =>
  Buffer.from(sign(null, body, by.privateKey).toString("base64"));
const signatureOf = (body: Buffer) => sign64(body, release);
const oneFile = (feed: Buffer) => signedFeed(feed, signatureOf(feed));

const answering =
  (status: number, headers = {}): Handler =>
  (_request, response) =>
    void response.writeHead(status, headers).end();

const windowsEngine = (
  currentVersion = "0.2.0",
  feed = "feed.json",
  signedFeedKeys = [release.pem],
) =>
  engineFor(server, join(dir.path, "updates"), {
    feedAddress: `${server.origin}/windows/${feed}`,
    platform: "win32",
    arch: "x64",
    track: "nightly",
    currentVersion,
    signedFeedKeys,
  });

it.each([
  ["the first", release, { kind: "available", version: "0.3.0" }],
  ["the second", spare, { kind: "available", version: "0.3.0" }],
  ["neither", other, { kind: "failed", cause: "feed-signature-refused" }],
])(
  "#9003: with two release keys, a Windows check answers a feed signed by %s as the list says",
  async (_which, by, answer) => {
    const file = payload();
    serve(windowsFeed({ size: file.body.length, sha512: file.sha512 }), { by });
    const { engine } = windowsEngine("0.2.0", "feed.json", [release.pem, spare.pem]);
    expect(await engine.check()).toMatchObject(answer);
    expect(server.requests).toEqual(TWO);
  },
);

it("#4005: a Windows check takes a feed signed by a release key and keeps the installer it names", async () => {
  const file = payload();
  serve(windowsFeed({ size: file.body.length, sha512: file.sha512 }));
  server.route("/Clawtrate-0.3.0-win-x64.exe", bytes(file.body));
  const { engine } = windowsEngine();
  expect(await engine.check()).toEqual({
    kind: "available",
    version: "0.3.0",
    releaseDate: "2026-12-01T00:00:00.000Z",
  });
  const ready = await engine.download();
  expect(ready).toMatchObject({ kind: "ready", version: "0.3.0" });
  if (ready.kind === "ready") expect(readFileSync(ready.path).equals(file.body)).toBe(true);
  expect(server.requests).toEqual([
    "/windows/feed.signed",
    "/windows/feed.json",
    "/windows/feed.json.sig",
    "/Clawtrate-0.3.0-win-x64.exe",
  ]);
});

it.each([
  ["another key", { by: other }],
  ["other bytes", { signed: JSON.stringify({ format: 1 }) }],
])(
  "#4005: a Windows check refuses a feed signed with %s and downloads nothing",
  async (_name, options) => {
    const file = payload();
    serve(windowsFeed({ size: file.body.length, sha512: file.sha512 }), options);
    const { engine } = windowsEngine();
    expect(await engine.check()).toEqual({
      kind: "failed",
      stage: "check",
      cause: "feed-signature-refused",
    });
    expect(engine.newer).toBeNull();
    expect(await engine.download()).toMatchObject({ kind: "failed" });
    expect(server.requests).toEqual(TWO);
  },
);

it("#4005: a Windows check without the feed's signature offers nothing", async () => {
  const file = payload();
  server.route(
    "/windows/feed.json",
    bytes(
      Buffer.from(JSON.stringify(windowsFeed({ size: file.body.length, sha512: file.sha512 }))),
    ),
  );
  const { engine } = windowsEngine();
  expect(await engine.check()).toMatchObject({ kind: "failed", stage: "check", status: 404 });
  expect(engine.newer).toBeNull();
});

it.each([
  ["another product", { product: "dev.example.other" }],
  ["another platform", { platform: "mac-arm64" }],
  ["no product", { product: undefined }],
])("#4005: a signed Windows feed naming %s is refused", async (_name, extra) => {
  const file = payload();
  serve(windowsFeed({ size: file.body.length, sha512: file.sha512 }, extra));
  const { engine } = windowsEngine();
  expect(await engine.check()).toEqual({ kind: "failed", stage: "check", cause: "malformed-feed" });
});

it("#4005: a signed Windows feed with a field the Windows feed does not have is refused", async () => {
  const file = payload();
  serve(windowsFeed({ size: file.body.length, sha512: file.sha512 }, { comment: "release notes" }));
  const { engine } = windowsEngine();
  expect(await engine.check()).toEqual({ kind: "failed", stage: "check", cause: "malformed-feed" });
  expect(engine.newer).toBeNull();
});

it("#4005: a signed Windows feed whose installer has a field the Windows feed does not have is refused", async () => {
  const file = payload();
  serve(
    windowsFeed({
      size: file.body.length,
      sha512: file.sha512,
      contentType: "application/octet-stream",
    } as { size: number; sha512: string }),
  );
  const { engine } = windowsEngine();
  expect(await engine.check()).toEqual({ kind: "failed", stage: "check", cause: "malformed-feed" });
  expect(engine.newer).toBeNull();
});

it("#4005: a signed Windows feed that starts with a UTF-8 byte order mark is refused", async () => {
  const file = payload();
  const text = JSON.stringify(windowsFeed({ size: file.body.length, sha512: file.sha512 }));
  serveBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]));
  const { engine } = windowsEngine();
  expect(await engine.check()).toEqual({ kind: "failed", stage: "check", cause: "malformed-feed" });
});

it("#4005: the Windows feed reader refuses a signed feed over the app's 64 KiB limit and bytes that are not UTF-8", () => {
  const file = payload();
  const text = JSON.stringify(windowsFeed({ size: file.body.length, sha512: file.sha512 }));
  const ordinary = Buffer.from(text);
  expect(readWindowsFeed(ordinary, signatureOf(ordinary), [release.pem])).toEqual({
    ok: true,
    text,
  });
  const large = Buffer.concat([ordinary, Buffer.alloc(MAX_FEED_BYTES + 1 - ordinary.length, " ")]);
  expect(readWindowsFeed(large, signatureOf(large), [release.pem])).toEqual({
    ok: false,
    cause: "too-large",
  });
  const latin1 = Buffer.from(text.replace("nightly", "nightl\u00ff"), "latin1");
  expect(readWindowsFeed(latin1, signatureOf(latin1), [release.pem])).toEqual({
    ok: false,
    cause: "malformed-feed",
  });
});

it.each(["0.2.0", "0.3.0"])(
  "#4005: a Mac check refuses a feed with the Windows feed's fields before comparing it with %s",
  async (running) => {
    const file = payload();
    serve(windowsFeed({ size: file.body.length, sha512: file.sha512 }));
    const { engine } = engineFor(server, join(dir.path, "updates"), {
      feedAddress: `${server.origin}/windows/feed.json`,
      track: "nightly",
      currentVersion: running,
    });
    expect(await engine.check()).toEqual({
      kind: "failed",
      stage: "check",
      cause: "malformed-feed",
    });
    expect(server.requests).toEqual(["/windows/feed.json"]);
  },
);

it("#4005: a signed Windows feed that also names a Mac file is refused", async () => {
  const file = payload();
  const feed = windowsFeed({ size: file.body.length, sha512: file.sha512 });
  const files = feed.files as Record<string, unknown>;
  serve({ ...feed, files: { ...files, "mac-arm64": files["win-x64"] } });
  const { engine } = windowsEngine();
  expect(await engine.check()).toEqual({ kind: "failed", stage: "check", cause: "malformed-feed" });
});

it.each(["0.3.0", "0.4.0"])(
  "#4005: a signed Windows feed offering a version no newer than %s offers nothing",
  async (running) => {
    const file = payload();
    serve(windowsFeed({ size: file.body.length, sha512: file.sha512 }));
    const { engine } = windowsEngine(running);
    expect(await engine.check()).toEqual({ kind: "up-to-date", latest: "0.3.0" });
    expect(await engine.download()).toEqual({ kind: "up-to-date", latest: "0.3.0" });
    expect(server.requests).toEqual(TWO);
  },
);

it("#4005: an installer whose bytes differ from the signed feed's digest is not kept", async () => {
  const file = payload();
  serve(windowsFeed({ size: file.body.length, sha512: file.sha512 }));
  const changed = Buffer.from(file.body);
  changed.writeUInt8(changed.at(-1)! ^ 1, changed.length - 1);
  server.route("/Clawtrate-0.3.0-win-x64.exe", bytes(changed));
  const { engine } = windowsEngine();
  await engine.check();
  expect(await engine.download()).toEqual({
    kind: "failed",
    stage: "download",
    cause: "hash-mismatch",
  });
});

it("#4005: a feed signature is one base64 Ed25519 signature, with at most a final newline", () => {
  const feed = Buffer.from("{}");
  const good = sign(null, feed, release.privateKey).toString("base64");
  expect(feedSignatureValid(feed, Buffer.from(good), [release.pem])).toBe(true);
  expect(feedSignatureValid(feed, Buffer.from(good + "\n"), [other.pem, release.pem])).toBe(true);
  for (const bad of [good + "\n\n", " " + good, good.slice(0, -2), ""])
    expect(feedSignatureValid(feed, Buffer.from(bad), [release.pem])).toBe(false);
  expect(feedSignatureValid(feed, Buffer.from(good), ["not a key"])).toBe(false);
});

/** The feed that names the test's installer, as its exact bytes, served as two files. */
function twoFiles(): Buffer {
  const file = payload();
  const feed = Buffer.from(
    JSON.stringify(windowsFeed({ size: file.body.length, sha512: file.sha512 })),
  );
  serveBytes(feed);
  return feed;
}

it("#5696: a Windows check reads the feed and its signature from one file, so two of different releases beside it change nothing", async () => {
  const feed = twoFiles();
  server.route("/windows/feed.signed", bytes(oneFile(feed)));
  // As the site's cache can hold them for some minutes: the new feed, the signature before it.
  server.route("/windows/feed.json.sig", bytes(signatureOf(Buffer.from("the feed before"))));
  const { engine } = windowsEngine();
  expect(await engine.check()).toMatchObject({ kind: "available", version: "0.3.0" });
  expect(server.requests).toEqual(["/windows/feed.signed"]);
});

it.each<[string, (feed: Buffer) => Buffer | Handler, Record<string, unknown>]>([
  [
    "signed by another key",
    (feed) => signedFeed(feed, sign64(feed, other)),
    { cause: "feed-signature-refused" },
  ],
  [
    "with one byte changed",
    (feed) => Buffer.from(oneFile(feed).toString().replace("0.3.0", "0.3.1")),
    { cause: "feed-signature-refused" },
  ],
  [
    "cut in the feed",
    (feed) => oneFile(feed).subarray(0, 200),
    { cause: "feed-signature-refused" },
  ],
  [
    "cut in the signature",
    (feed) => oneFile(feed).subarray(0, 50),
    { cause: "feed-signature-refused" },
  ],
  ["with no signature", (feed) => feed, { cause: "feed-signature-refused" }],
  ["that is empty", () => Buffer.alloc(0), { cause: "feed-signature-refused" }],
  [
    "with a feed past its limit",
    (feed) => oneFile(Buffer.concat([feed, Buffer.alloc(MAX_FEED_BYTES + 1 - feed.length, " ")])),
    { cause: "too-large" },
  ],
  [
    "past both limits",
    () => Buffer.alloc(MAX_SIGNATURE_BYTES + MAX_FEED_BYTES + 1, " "),
    { cause: "too-large" },
  ],
  ["the server refuses", () => answering(403), { cause: "http-status", status: 403 }],
  ["the server says is gone for good", () => answering(410), { cause: "http-status", status: 410 }],
  [
    "sent on to another address",
    () => answering(302, { location: "/windows/feed.json" }),
    { cause: "redirect-refused", status: 302 },
  ],
  ["cut off on the way", () => (request) => request.socket.destroy(), { cause: "unreachable" }],
  ["the server fails to give", () => answering(503), { cause: "http-status", status: 503 }],
])(
  "#5696: one file %s offers nothing, and the two beside it, though right, are never read",
  async (_which, served, failed) => {
    const answer = served(twoFiles());
    server.route("/windows/feed.signed", Buffer.isBuffer(answer) ? bytes(answer) : answer);
    const { engine } = windowsEngine();
    expect(await engine.check()).toEqual({ kind: "failed", stage: "check", ...failed });
    expect(engine.newer).toBeNull();
    expect(server.requests).toEqual(["/windows/feed.signed"]);
  },
);

it("#5696: a Windows feed of any other name has no such file beside it, and none is asked for", async () => {
  const feed = twoFiles();
  server.route("/windows/trial.json", bytes(feed));
  server.route("/windows/trial.json.sig", bytes(signatureOf(feed)));
  const { engine } = windowsEngine("0.2.0", "trial.json");
  expect(await engine.check()).toMatchObject({ kind: "available" });
  expect(server.requests).toEqual(["/windows/trial.json", "/windows/trial.json.sig"]);
});

it("#5696: takes a Windows feed of the largest size from the one file", async () => {
  const feed = twoFiles();
  const largest = Buffer.concat([feed, Buffer.alloc(MAX_FEED_BYTES - feed.length, " ")]);
  server.route("/windows/feed.signed", bytes(oneFile(largest)));
  const { engine } = windowsEngine();
  expect(await engine.check()).toMatchObject({ kind: "available" });
});

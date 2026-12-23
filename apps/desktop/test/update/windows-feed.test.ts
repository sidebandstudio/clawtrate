// The Windows update path against a feed server of the test's own: a feed signed with a key made
// here, its signature beside it, and the installer it names. No real key and no other host.

import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MAX_FEED_BYTES } from "@clawtrate/engine/desktop-transfer";
import { feedSignatureValid, readWindowsFeed } from "../../src/main/update/windows-feed.ts";
import { bytes, engineFor, feedServer, payload, tempDir, type FeedServer } from "./harness.ts";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { privateKey, pem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}
const release = keyPair();
const other = keyPair();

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

const signatureOf = (body: Buffer) =>
  Buffer.from(sign(null, body, release.privateKey).toString("base64"));

const windowsEngine = (currentVersion = "0.2.0") =>
  engineFor(server, join(dir.path, "updates"), {
    feedAddress: `${server.origin}/windows/feed.json`,
    platform: "win32",
    arch: "x64",
    track: "nightly",
    currentVersion,
    signedFeedKeys: [release.pem],
  });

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
    expect(server.requests).toEqual(["/windows/feed.json", "/windows/feed.json.sig"]);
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
    expect(server.requests).toEqual(["/windows/feed.json", "/windows/feed.json.sig"]);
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

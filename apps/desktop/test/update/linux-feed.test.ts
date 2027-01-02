// The Linux update path against a feed server of the test's own: a feed signed with a key made
// here, served as the site serves it, its signature and its exact bytes in one file, naming a
// package for each processor. No real key and no other host. A Linux build only learns that a
// newer version exists: it downloads nothing, and keeps no update folder.

import { generateKeyPairSync, sign } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseFeed } from "../../src/main/update/feed.ts";
import type { UpdateInstaller } from "../../src/main/update/install.ts";
import { DesktopUpdateService } from "../../src/main/update/service.ts";
import { readSignedFeed, signedFeed } from "../../src/main/update/windows-feed.ts";
import { bytes, engineFor, feedServer, payload, tempDir, type FeedServer } from "./harness.ts";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return { privateKey, pem: publicKey.export({ type: "spki", format: "pem" }).toString() };
}
const release = keyPair();
const deb = payload(1000);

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

const file = (key: string) => ({
  url: `${server.origin}/Clawtrate-0.3.0-${key}.deb`,
  size: deb.body.length,
  sha512: deb.sha512,
});

/** The Linux feed, with a package for each processor unless `files` names others. */
function linuxFeed(
  extra: Record<string, unknown> = {},
  files: Record<string, unknown> = {
    "linux-x64": file("linux-x64"),
    "linux-arm64": file("linux-arm64"),
  },
): Record<string, unknown> {
  return {
    format: 1,
    product: "dev.clawtrate.desktop",
    platform: "linux",
    track: "nightly",
    version: "0.3.0",
    releaseDate: "2026-12-01T00:00:00.000Z",
    files,
    ...extra,
  };
}

const signatureOf = (body: Buffer) =>
  Buffer.from(sign(null, body, release.privateKey).toString("base64"));

/** Serves a feed's exact bytes and their signature in one file, as the site does. */
function serve(feed: Record<string, unknown>): Buffer {
  const body = Buffer.from(JSON.stringify(feed));
  server.route("/linux/feed.signed", bytes(signedFeed(body, signatureOf(body))));
  return body;
}

const linuxEngine = (arch = "x64") =>
  engineFor(server, join(dir.path, "updates"), {
    feedAddress: `${server.origin}/linux/feed.json`,
    platform: "linux",
    arch,
    track: "nightly",
    currentVersion: "0.2.0",
    signedFeedKeys: [release.pem],
  });

const malformed = { kind: "failed", stage: "check", cause: "malformed-feed" };

it.each(["x64", "arm64"])(
  "#6985: a Linux %s build takes a feed signed for Linux that names its own package",
  async (arch) => {
    serve(linuxFeed());
    const { engine } = linuxEngine(arch);
    expect(await engine.check()).toEqual({
      kind: "available",
      version: "0.3.0",
      releaseDate: "2026-12-01T00:00:00.000Z",
    });
    expect(server.requests).toEqual(["/linux/feed.signed"]);
  },
);

it.each<[string, () => Record<string, unknown>]>([
  ["the Windows feed", () => linuxFeed({ platform: "win-x64" }, { "win-x64": file("win-x64") })],
  ["a feed that names no package", () => linuxFeed({}, {})],
  ["a feed naming one platform per processor", () => linuxFeed({ platform: "linux-x64" })],
  ["a feed of another product", () => linuxFeed({ product: "dev.example.other" })],
  [
    "a feed with a field the Linux feed does not have",
    () => linuxFeed({ comment: "release notes" }),
  ],
])("#6985: a Linux x64 build refuses %s and offers nothing", async (_which, feed) => {
  serve(feed());
  const { engine } = linuxEngine("x64");
  expect(await engine.check()).toEqual(malformed);
  expect(engine.newer).toBeNull();
});

it.each(["win-x64", "mac-arm64", "linux-ia32"])(
  "#6985: a Linux feed that also names %s is refused",
  async (other) => {
    serve(linuxFeed({}, { "linux-x64": file("linux-x64"), [other]: file("linux-x64") }));
    const { engine } = linuxEngine("x64");
    expect(await engine.check()).toEqual(malformed);
  },
);

it("#6985: a Linux build whose processor's package the feed lacks is up to date or offered nothing", async () => {
  serve(linuxFeed({}, { "linux-arm64": file("linux-arm64") }));
  const newer = linuxEngine("x64").engine;
  expect(await newer.check()).toEqual({
    kind: "failed",
    stage: "check",
    cause: "no-file-for-this-system",
  });
  expect(newer.newer).toBeNull();
  serve(linuxFeed({ version: "0.2.0" }, { "linux-arm64": file("linux-arm64") }));
  expect(await linuxEngine("x64").engine.check()).toEqual({ kind: "up-to-date", latest: "0.2.0" });
});

it("#6985: a Linux build says a new version exists even when its package is larger than a download may be", async () => {
  serve(linuxFeed({}, { "linux-x64": { ...file("linux-x64"), size: 4 * 1024 ** 3 } }));
  expect(await linuxEngine("x64").engine.check()).toEqual({
    kind: "available",
    version: "0.3.0",
    releaseDate: "2026-12-01T00:00:00.000Z",
  });
});

it("#6985: a Linux package with a field the Linux feed does not have is refused", async () => {
  serve(linuxFeed({}, { "linux-x64": { ...file("linux-x64"), kind: "deb" } }));
  expect(await linuxEngine("x64").engine.check()).toEqual(malformed);
});

it("#6985: the signed feed reader takes a Linux feed only for a Linux build", () => {
  const body = Buffer.from(JSON.stringify(linuxFeed({}, { "linux-x64": file("linux-x64") })));
  const signature = signatureOf(body);
  const read = (key: Parameters<typeof readSignedFeed>[3]) =>
    readSignedFeed(body, signature, [release.pem], key);
  for (const key of ["linux-x64", "linux-arm64"] as const)
    expect(read(key)).toEqual({ ok: true, text: body.toString() });
  for (const key of ["win-x64", "mac-arm64", "mac-x64", null] as const)
    expect(read(key)).toEqual({ ok: false, cause: "malformed-feed" });
});

it("#6985: only a Linux build reads Linux packages, and only from a feed that names nothing else", () => {
  const url = new URL(`${server.origin}/feed.json`);
  const read = (files: Record<string, unknown>, key: Parameters<typeof parseFeed>[2]) =>
    parseFeed(JSON.stringify(linuxFeed({}, files)), url, key, { port: server.port }, "nightly");
  const linux = { "linux-x64": file("linux-x64") };
  const mac = { "mac-arm64": file("mac-arm64") };
  expect(read(linux, "linux-x64")).toMatchObject({ ok: true, feed: { file: { size: 1000 } } });
  expect(read(mac, "mac-arm64")).toMatchObject({ ok: true, feed: { file: { size: 1000 } } });
  // A Mac build, and the release tools, which read the Mac feed for no system, refuse a Linux
  // package beside the Mac files, as every released Mac build does.
  for (const key of ["mac-arm64", "win-x64", null] as const) {
    expect(read({ ...mac, ...linux }, key), String(key)).toEqual({
      ok: false,
      cause: "malformed-feed",
    });
    expect(read(linux, key), String(key)).toEqual({ ok: false, cause: "malformed-feed" });
  }
  expect(read({ ...mac, ...linux }, "linux-x64")).toEqual({ ok: false, cause: "malformed-feed" });
});

it("#6985: a Windows build and a Mac build refuse the Linux feed", async () => {
  const body = serve(linuxFeed());
  server.route("/linux/feed.json", bytes(body));
  const windows = engineFor(server, join(dir.path, "updates"), {
    feedAddress: `${server.origin}/linux/feed.json`,
    platform: "win32",
    arch: "x64",
    track: "nightly",
    currentVersion: "0.2.0",
    signedFeedKeys: [release.pem],
  }).engine;
  expect(await windows.check()).toEqual(malformed);
  const mac = engineFor(server, join(dir.path, "updates"), {
    feedAddress: `${server.origin}/linux/feed.json`,
    track: "nightly",
    currentVersion: "0.2.0",
  }).engine;
  expect(await mac.check()).toEqual(malformed);
  expect(server.requests).toEqual(["/linux/feed.signed", "/linux/feed.json"]);
});

/** A packaged Linux x64 build's update service, as build-info.ts starts it. */
function linuxService(downloadDir: string) {
  const refused = async () => {
    throw Error("A Linux build installs nothing");
  };
  const installer: UpdateInstaller = {
    unavailable: "linux-package",
    inspect: refused,
    launch: refused,
  };
  return DesktopUpdateService.start({
    packaged: true,
    version: "0.2.0",
    platform: "linux",
    arch: "x64",
    downloadDir,
    releaseDate: null,
    store: { get: async () => null, set: async () => {} },
    changed: () => {},
    feeds: { stable: null, nightly: `${server.origin}/linux/feed.json` },
    loopbackHttpForTests: { port: server.port },
    signedFeedKeys: [release.pem],
    installer,
  });
}

it("#6985: a Linux build offers a newer version from its signed feed and downloads nothing", async () => {
  serve(linuxFeed());
  server.route("/Clawtrate-0.3.0-linux-x64.deb", bytes(deb.body));
  const service = await linuxService(join(dir.path, "updates"));
  try {
    expect(service.get()).toMatchObject({
      selectedTrack: "nightly",
      install: { kind: "unavailable-in-this-build", reason: "linux-package" },
    });
    await service.check("nightly", service.get().revision);
    const { state } = service.get();
    expect(state).toMatchObject({ kind: "offered", version: "0.3.0" });
    if (state.kind !== "offered") return;
    expect((await service.download(state.offerId)).outcome).toBe("invalid");
    expect((await service.setBackgroundDownload(true)).outcome).toBe("invalid");
    expect(service.get().state).toEqual(state);
    expect(server.requests.filter((request) => request.endsWith(".deb"))).toEqual([]);
  } finally {
    service.shutdown();
  }
});

it("#6985: a Linux build checks without an update folder, so a group-writable ~/.config stops nothing", async () => {
  // Debian, Ubuntu and Fedora give each account a group of its own and a umask that lets it
  // write, so `~/.config` is group-writable there, and the update folder's guard refuses what is
  // inside it. A Linux build keeps no update folder: it neither clears nor makes one.
  serve(linuxFeed());
  const config = join(dir.path, "config");
  const updates = join(config, "Clawtrate", "updates");
  mkdirSync(updates, { recursive: true, mode: 0o700 });
  chmodSync(config, 0o775);
  writeFileSync(join(updates, "left"), "");
  const service = await linuxService(updates);
  try {
    expect(service.get().preferenceIssue).toBeNull();
    await service.check("nightly", service.get().revision);
    expect(service.get()).toMatchObject({
      preferenceIssue: null,
      state: { kind: "offered", version: "0.3.0" },
    });
    expect(existsSync(join(updates, "left"))).toBe(true);
    expect(server.requests).toEqual(["/linux/feed.signed"]);
  } finally {
    service.shutdown();
  }
});

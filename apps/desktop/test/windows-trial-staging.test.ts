// The Windows upgrade trial's own staging server (e2e-packaged/windows-beta/staging.ts), started on a
// free port of 127.0.0.1 and read by the app's own update engine as a Windows build. The keys and
// the certificate are made here. The certificate is installed nowhere: a stand-in for the system's
// store holds it.

import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { get, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import type * as Tls from "node:tls";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  feedReadBy,
  lastFeedRead,
  ONE_FILE_SINCE,
  staging,
  TWO_FILES_CASE,
  uncovered,
  type SignedFeed,
} from "../../../e2e-packaged/windows-beta/staging.ts";
import { OUTCOMES, type Outcome } from "../packaging/windows-beta.ts";
import {
  makeWindowsFeed,
  signWindowsFeed,
  WINDOWS_BETA_FEED_URL,
} from "../packaging/windows-feed.ts";
import { UpdateEngine } from "../src/main/update/engine.ts";
import { readWindowsFeed } from "../src/main/update/windows-feed.ts";
import { payload, tempDir } from "./update/harness.ts";

const store = vi.hoisted(() => ({ system: [] as string[] }));
vi.mock("node:tls", async (importOriginal) => {
  const tls = await importOriginal<typeof Tls>();
  return {
    ...tls,
    getCACertificates: (type?: "default" | "bundled" | "system" | "extra") =>
      type === "system" ? store.system : tls.getCACertificates(type),
  };
});

const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const releaseKey = publicKey.export({ type: "spki", format: "pem" }).toString();
const signingKey = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const installer = payload(1000).body;

const FOLDER = "/updates/channel/beta/windows";
const ONE = `${FOLDER}/feed.signed`;
const TWO = [`${FOLDER}/feed.json`, `${FOLDER}/feed.json.sig`];
const INSTALLER = "/windows-trial/candidate/Clawtrate-0.3.1-win-x64.exe";

let dir: { path: string; remove(): void };
let certificate: { key: Buffer; cert: Buffer };
let server: Server | undefined;

beforeAll(() => {
  dir = tempDir();
  const key = join(dir.path, "server.key");
  const cert = join(dir.path, "server.pem");
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-256", "-nodes"],
      ...["-days", "1", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1"],
      ...["-keyout", key, "-out", cert],
    ],
    { stdio: "ignore" },
  );
  certificate = { key: readFileSync(key), cert: readFileSync(cert) };
  store.system = [certificate.cert.toString()];
});
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
});
afterAll(() => dir.remove());

/** The case `name`'s server with the candidate's feed, `changed` first, and the installed 0.3.0. */
async function start(name: Outcome, changed = (served: SignedFeed) => served) {
  const staged = staging(name);
  server = await staged.listen(certificate, 0);
  const origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const folder = join(dir.path, name);
  mkdirSync(folder, { recursive: true });
  const path = join(folder, "Clawtrate-0.3.1-win-x64.exe");
  writeFileSync(path, installer);
  const feed = Buffer.from(
    makeWindowsFeed({
      installer: path,
      version: "0.3.1",
      releaseDate: "2026-12-21T00:00:00.000Z",
      folder: `${origin}/windows-trial/candidate/`,
    }),
  );
  const signature = Buffer.from(signWindowsFeed(feed, signingKey));
  // What the server was asked before a feed was staged is no part of the case's requests.
  staged.requests.push("/before");
  staged.serve(changed({ feed, signature }), `${origin}${INSTALLER}`, installer);
  const app = new UpdateEngine({
    feedAddress: `${origin}${new URL(WINDOWS_BETA_FEED_URL).pathname}`,
    signedFeedKeys: [releaseKey],
    currentVersion: "0.3.0",
    downloadDir: join(folder, "updates"),
    platform: "win32",
    arch: "x64",
    track: "nightly",
  });
  return { app, origin, requests: staged.requests };
}

it("#5750: the app takes the trial's feed and its signature from the one file, as from the site", async () => {
  const cases = OUTCOMES.filter((name) => name !== TWO_FILES_CASE);
  expect(cases).toHaveLength(OUTCOMES.length - 1);
  for (const name of cases) {
    const { app, requests } = await start(name);
    expect(await app.check(), name).toMatchObject({ kind: "available", version: "0.3.1" });
    expect(requests, name).toEqual([ONE]);
    expect(feedReadBy(name, "0.2.245", requests), name).toMatchObject({
      ok: true,
      seen: { read: [ONE], provesOneFile: true },
    });
    // The feed's installer is there too, and what the app keeps is that file.
    const ready = await app.download();
    expect(ready, name).toMatchObject({ kind: "ready", version: "0.3.1" });
    if (ready.kind === "ready") expect(readFileSync(ready.path).equals(installer)).toBe(true);
    expect(requests, name).toEqual([ONE, INSTALLER]);
    server!.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
});

it("#5750: one upgrade case has no one file, and the app takes the feed from the two beside it", async () => {
  expect(["idle-upgrade", "busy-upgrade"]).toContain(TWO_FILES_CASE);
  const { app, requests } = await start(TWO_FILES_CASE);
  expect(await app.check()).toMatchObject({ kind: "available", version: "0.3.1" });
  expect(requests).toEqual([ONE, ...TWO]);
  expect(feedReadBy(TWO_FILES_CASE, "0.2.245", requests)).toMatchObject({
    ok: true,
    seen: { read: [ONE, ...TWO], provesOneFile: false },
  });
  expect(await app.download()).toMatchObject({ kind: "ready", version: "0.3.1" });
  expect(requests).toEqual([ONE, ...TWO, INSTALLER]);
});

it("#5750: the wrong signature is in the one file, and the app refuses it without asking for another", async () => {
  const { app, requests } = await start("bad-signature-refused", uncovered);
  expect(await app.check()).toEqual({
    kind: "failed",
    stage: "check",
    cause: "feed-signature-refused",
  });
  expect(requests).toEqual([ONE]);
});

it("#5750: an app from before the one file still finds the two beside it, in every case", async () => {
  const fetched = (url: string) =>
    new Promise<Buffer>((resolve, reject) => {
      get(url, { ca: certificate.cert }, (response) => {
        const parts: Buffer[] = [];
        response.on("data", (part: Buffer) => parts.push(part));
        response.on("end", () => resolve(Buffer.concat(parts)));
      }).on("error", reject);
    });
  for (const name of OUTCOMES) {
    const { origin, requests } = await start(name);
    const [feed, signature] = [
      await fetched(`${origin}${TWO[0]}`),
      await fetched(`${origin}${TWO[1]}`),
    ];
    expect(readWindowsFeed(feed, signature, [releaseKey]).ok, name).toBe(true);
    expect(feedReadBy(name, "0.2.244", requests), name).toMatchObject({
      ok: true,
      seen: { version: "0.2.244", read: TWO, provesOneFile: false },
    });
    server!.closeAllConnections();
    await new Promise<void>((resolve) => server!.close(() => resolve()));
  }
});

it("#5750: which files the app must read depends on its own version, and the record says why", () => {
  expect(ONE_FILE_SINCE).toBe("0.2.245");
  const read = (name: Outcome, version: string | null, requests: string[]) =>
    feedReadBy(name, version, requests).ok;
  for (const old of ["0.2.232", "0.2.233", "0.2.244"])
    for (const name of ["idle-upgrade", TWO_FILES_CASE] as const) {
      expect(read(name, old, TWO), `${name} ${old}`).toBe(true);
      // One that asks for the one file is not the build it says it is, whatever it was answered.
      expect(read(name, old, [ONE]), `${name} ${old}`).toBe(false);
      expect(read(name, old, [ONE, ...TWO]), `${name} ${old}`).toBe(false);
      expect(read(name, old, [ONE, ...TWO, ...TWO]), `${name} ${old}`).toBe(false);
    }
  for (const now of ["0.2.245", "0.2.250", "0.3.0"]) {
    expect(read("idle-upgrade", now, [ONE]), now).toBe(true);
    expect(read("idle-upgrade", now, [ONE, ...TWO]), now).toBe(false);
    expect(read(TWO_FILES_CASE, now, [ONE, ...TWO]), now).toBe(true);
    expect(read(TWO_FILES_CASE, now, [ONE]), now).toBe(false);
    // One that skips the one file.
    for (const name of ["idle-upgrade", TWO_FILES_CASE] as const)
      expect(read(name, now, TWO), `${name} ${now}`).toBe(false);
  }
  // An app that gives no version it can be judged by fails, whatever it read.
  for (const requests of [[ONE], TWO, [ONE, ...TWO]])
    for (const none of [null, "", "unknown"])
      expect(read("idle-upgrade", none, requests)).toBe(false);
  expect(feedReadBy("older-version-refused", "0.2.233", TWO).seen).toEqual({
    version: "0.2.233",
    read: TWO,
    expected: TWO,
    why: "builds before 0.2.245 know only the two files",
    provesOneFile: false,
  });
  // A failed read proves nothing either.
  expect(feedReadBy("idle-upgrade", "0.2.244", [ONE]).seen.provesOneFile).toBe(false);
});

it("#5750: the trial tells which files the app's last read of the feed came from", () => {
  // A check from before the feed was staged can end in the case's requests.
  expect(lastFeedRead([...TWO, ONE])).toEqual([ONE]);
  expect(lastFeedRead([ONE, ...TWO, INSTALLER])).toEqual([ONE, ...TWO]);
  // An app from before the one file never asks for it: its last read starts at the feed.
  expect(lastFeedRead([...TWO, ...TWO, INSTALLER])).toEqual(TWO);
  expect(lastFeedRead([])).toEqual([]);
  // The trial starts that server for its case, serves that wrong signature and checks each read.
  const trial = readFileSync(
    new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
    "utf8",
  );
  expect(trial).toContain("const { routes, requests, listen, serve } = staging(name);");
  expect(trial).toContain("const server = await listen(certificate(), 443);");
  expect(trial).toContain('serve(uncovered(feed("candidate")), installerPath,');
  // By the version the app that reads gives for itself, kept in the case's record.
  expect(trial).toContain("feedReadBy(name, first.runningVersion, requests);");
  expect(trial).toContain("result.feedRead = read.seen;");
  expect(trial).toContain('version must read", read.ok, read.seen);');
  expect(trial.split("await checkForUpdate(opened.page)")).toHaveLength(3);
});

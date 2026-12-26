// The Windows upgrade trial's own staging server (e2e-packaged/windows-beta/staging.ts), started on a
// free port of 127.0.0.1 and read by the app's own update engine as a Windows build. The keys and
// the certificate are made here. The certificate is installed nowhere: a stand-in for the system's
// store holds it.

import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import type { Server } from "node:https";
import type { AddressInfo } from "node:net";
import type * as Tls from "node:tls";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  feedRead,
  lastFeedRead,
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
  return { app, requests: staged.requests };
}

it("#5750: the app takes the trial's feed and its signature from the one file, as from the site", async () => {
  const cases = OUTCOMES.filter((name) => name !== TWO_FILES_CASE);
  expect(cases).toHaveLength(OUTCOMES.length - 1);
  for (const name of cases) {
    const { app, requests } = await start(name);
    expect(await app.check(), name).toMatchObject({ kind: "available", version: "0.3.1" });
    expect(requests, name).toEqual([ONE]);
    expect(lastFeedRead(requests), name).toEqual(feedRead(name));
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
  expect(lastFeedRead(requests)).toEqual(feedRead(TWO_FILES_CASE));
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

it("#5750: the trial tells which files the app's last read of the feed came from", () => {
  // A check from before the feed was staged can end in the case's requests.
  expect(lastFeedRead([...TWO, ONE])).toEqual([ONE]);
  expect(lastFeedRead([ONE, ...TWO, INSTALLER])).toEqual([ONE, ...TWO]);
  // An app from before the one file never asks for it, which neither way takes for its own.
  expect(lastFeedRead(TWO)).toEqual(TWO);
  expect(lastFeedRead([])).toEqual([]);
  // The trial starts that server for its case, serves that wrong signature and checks each read.
  const trial = readFileSync(
    new URL("../../../e2e-packaged/windows-beta/trial.ts", import.meta.url),
    "utf8",
  );
  expect(trial).toContain("const { routes, requests, listen, serve } = staging(name);");
  expect(trial).toContain("const server = await listen(certificate(), 443);");
  expect(trial).toContain('serve(uncovered(feed("candidate")), installerPath,');
  expect(trial).toContain("read.join() === feedRead(name).join(),");
  expect(trial.split("await checkForUpdate(opened.page)")).toHaveLength(3);
});

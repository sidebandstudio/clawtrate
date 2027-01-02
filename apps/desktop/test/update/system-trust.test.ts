// Which update requests trust the system's certificate store. The server is the test's own on
// 127.0.0.1, with a certificate from a throwaway authority `openssl` makes in a temporary folder.
// That authority is never installed anywhere: the test puts it in a stand-in for the system's
// store, and the platform is the engine's option.

import { execFileSync } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:https";
import type { AddressInfo } from "node:net";
import type * as Tls from "node:tls";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { UpdateEngine, type UpdateEngineOptions } from "../../src/main/update/engine.ts";
import { readWhatsNew } from "../../src/main/update/whats-new-read.ts";
import { feedFor, payload, tempDir } from "./harness.ts";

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
const installer = payload(1000);

let dir: { path: string; remove(): void };
let server: Server;
let origin: string;
let authority: string;
const routes = new Map<string, Buffer>();
const requests: string[] = [];

function openssl(...args: string[]) {
  execFileSync("openssl", args, { stdio: "ignore" });
}

beforeAll(async () => {
  dir = tempDir();
  const file = (name: string) => join(dir.path, name);
  const curve = [
    "-newkey",
    "ec",
    "-pkeyopt",
    "ec_paramgen_curve:P-256",
    "-pkeyopt",
    "ec_param_enc:named_curve",
    "-nodes",
  ];
  openssl(
    "req",
    "-x509",
    ...curve,
    "-days",
    "1",
    "-subj",
    "/CN=Throwaway test authority",
    "-addext",
    "basicConstraints=critical,CA:TRUE",
    "-addext",
    "keyUsage=critical,keyCertSign",
    "-keyout",
    file("ca.key"),
    "-out",
    file("ca.pem"),
  );
  openssl(
    "req",
    "-new",
    ...curve,
    "-subj",
    "/CN=127.0.0.1",
    "-keyout",
    file("leaf.key"),
    "-out",
    file("leaf.csr"),
  );
  writeFileSync(file("leaf.ext"), "subjectAltName=IP:127.0.0.1\nbasicConstraints=CA:FALSE\n");
  openssl(
    "x509",
    "-req",
    "-sha256",
    "-in",
    file("leaf.csr"),
    "-CA",
    file("ca.pem"),
    "-CAkey",
    file("ca.key"),
    "-set_serial",
    "1",
    "-days",
    "1",
    "-extfile",
    file("leaf.ext"),
    "-out",
    file("leaf.pem"),
  );
  authority = readFileSync(file("ca.pem"), "utf8");
  server = createServer(
    { key: readFileSync(file("leaf.key")), cert: readFileSync(file("leaf.pem")) },
    (request, response) => {
      requests.push(request.url ?? "");
      const body = routes.get(request.url ?? "");
      if (!body) return response.writeHead(404).end();
      response.writeHead(200, { "content-length": body.length });
      response.end(body);
    },
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `https://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const sized = { size: installer.body.length, sha512: installer.sha512 };
  const windows = JSON.stringify({
    format: 1,
    product: "dev.clawtrate.desktop",
    platform: "win-x64",
    track: "nightly",
    version: "0.3.0",
    releaseDate: "2026-12-01T00:00:00.000Z",
    files: { "win-x64": { url: `${origin}/Clawtrate-0.3.0-win-x64.exe`, ...sized } },
  });
  routes.set("/windows/feed.json", Buffer.from(windows));
  routes.set(
    "/windows/feed.json.sig",
    Buffer.from(sign(null, Buffer.from(windows), privateKey).toString("base64") + "\n"),
  );
  routes.set("/Clawtrate-0.3.0-win-x64.exe", installer.body);
  const linux = JSON.stringify({
    format: 1,
    product: "dev.clawtrate.desktop",
    platform: "linux",
    track: "nightly",
    version: "0.3.0",
    releaseDate: "2026-12-01T00:00:00.000Z",
    files: { "linux-x64": { url: `${origin}/Clawtrate-0.3.0-linux-x64.deb`, ...sized } },
  });
  routes.set("/linux/feed.json", Buffer.from(linux));
  routes.set(
    "/linux/feed.json.sig",
    Buffer.from(sign(null, Buffer.from(linux), privateKey).toString("base64") + "\n"),
  );
  routes.set("/mac/feed.json", Buffer.from(JSON.stringify(feedFor(origin, "0.3.0", sized))));
  routes.set("/windows/whats-new.json", Buffer.from(JSON.stringify({ format: 1, builds: [] })));
});

afterAll(async () => {
  server.closeAllConnections();
  try {
    dir.remove();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

beforeEach(() => {
  requests.length = 0;
  store.system = [authority];
});

const engine = (options: Partial<UpdateEngineOptions>) =>
  new UpdateEngine({
    feedAddress: `${origin}/windows/feed.json`,
    currentVersion: "0.2.0",
    downloadDir: join(dir.path, "updates", String(Math.random()).slice(2)),
    platform: "win32",
    arch: "x64",
    track: "nightly",
    ...options,
  });

const unreachable = { kind: "failed", stage: "check", cause: "unreachable" };

it("#4005: a Windows check of a signed feed accepts a server whose authority is only in the system's store", async () => {
  // Without the authority in the system's store, the same server is refused.
  store.system = [];
  expect(await engine({ signedFeedKeys: [releaseKey] }).check()).toEqual(unreachable);
  expect(requests).toEqual([]);

  store.system = [authority];
  const windows = engine({ signedFeedKeys: [releaseKey] });
  expect(await windows.check()).toEqual({
    kind: "available",
    version: "0.3.0",
    releaseDate: "2026-12-01T00:00:00.000Z",
  });
  const ready = await windows.download();
  expect(ready).toMatchObject({ kind: "ready", version: "0.3.0" });
  if (ready.kind === "ready") expect(readFileSync(ready.path).equals(installer.body)).toBe(true);
  expect(requests).toEqual([
    "/windows/feed.signed",
    "/windows/feed.json",
    "/windows/feed.json.sig",
    "/Clawtrate-0.3.0-win-x64.exe",
  ]);
});

it("#4005: on Windows, a request whose answer is not checked against a signature still refuses that server", async () => {
  // A feed read without the release keys.
  expect(await engine({}).check()).toEqual(unreachable);
  // The builds' lists beside the feed are never signed.
  expect(await readWhatsNew(new URL(`${origin}/windows/feed.json`), "Clawtrate/0.2.0")).toBeNull();
  expect(requests).toEqual([]);
});

it("#6985: a Linux check of its signed feed accepts a server whose authority is only in the system's store", async () => {
  const linux = { feedAddress: `${origin}/linux/feed.json`, platform: "linux", arch: "x64" };
  store.system = [];
  expect(await engine({ ...linux, signedFeedKeys: [releaseKey] }).check()).toEqual(unreachable);
  expect(requests).toEqual([]);

  store.system = [authority];
  expect(await engine({ ...linux, signedFeedKeys: [releaseKey] }).check()).toEqual({
    kind: "available",
    version: "0.3.0",
    releaseDate: "2026-12-01T00:00:00.000Z",
  });
  expect(requests).toEqual(["/linux/feed.signed", "/linux/feed.json", "/linux/feed.json.sig"]);
  // Without the release keys, its requests trust Node's own list alone.
  requests.length = 0;
  expect(await engine(linux).check()).toEqual(unreachable);
  expect(requests).toEqual([]);
});

it("#4005: the Mac refuses a server whose authority is only in the system's store", async () => {
  const mac = {
    feedAddress: `${origin}/mac/feed.json`,
    platform: "darwin",
    arch: "arm64",
    track: "stable" as const,
  };
  expect(await engine(mac).check()).toEqual(unreachable);
  // Release keys change nothing on the Mac.
  expect(await engine({ ...mac, signedFeedKeys: [releaseKey] }).check()).toEqual(unreachable);
  expect(requests).toEqual([]);
});

// The checks the app makes by itself: at launch and every hour, out of sight, with nothing
// downloaded unless background downloads are on, and never leaving an older download to install.
import type { DesktopUpdateSnapshot } from "@clawtrate/core";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createUpdatePreferenceStore } from "../../src/main/update/preferences.ts";
import { DesktopUpdateService, QUIET_CHECK_EVERY_MS } from "../../src/main/update/service.ts";
import { bytes, feedFor, feedServer, json, payload, tempDir, type FeedServer } from "./harness.ts";

let server: FeedServer;
let dir: ReturnType<typeof tempDir>;
const snapshots: DesktopUpdateSnapshot[] = [];
const fixture = payload(4000);
const feed = (version: string) =>
  json(
    feedFor(
      server.origin,
      version,
      { size: fixture.body.length, sha512: fixture.sha512 },
      {
        track: "stable",
      },
    ),
  );
beforeEach(async () => {
  server = await feedServer();
  dir = tempDir();
  snapshots.length = 0;
  server.route("/stable", feed("1.1.0"));
  server.route("/files/app.zip", bytes(fixture.body));
});
/** The services a test started, and each write they made to its preferences while it is out. */
const started: DesktopUpdateService[] = [];
const saves = new Set<Promise<unknown>>();
type Store = Parameters<typeof DesktopUpdateService.start>[0]["store"];
/** A store whose writes can be waited for: a check's saved time may still be out when a test ends. */
const followed = (store: Store): Store => ({
  ...store,
  set: (key, value) => {
    const save = store.set(key, value);
    const landed: Promise<unknown> = save.catch(() => {}).finally(() => saves.delete(landed));
    saves.add(landed);
    return save;
  },
});
afterEach(async () => {
  vi.useRealTimers();
  try {
    // The folder goes only once every write has landed: one that lands later would fail the
    // removal, or make the folder again after it.
    for (const service of started.splice(0)) service.shutdown();
    do {
      await Promise.all(saves);
      await new Promise((resolve) => setTimeout(resolve, 0));
    } while (saves.size > 0);
    dir.remove();
  } finally {
    await server.close();
  }
});
const updates = () => join(dir.path, "updates");
const requests = () => server.requests.filter((path) => path !== "/whats-new.json");
const start = async (overrides: Partial<Parameters<typeof DesktopUpdateService.start>[0]> = {}) => {
  const service = await DesktopUpdateService.start({
    packaged: true,
    version: "1.0.0",
    platform: "darwin",
    arch: "arm64",
    downloadDir: updates(),
    releaseDate: null,
    changed: (s) => snapshots.push(s),
    feeds: { stable: server.origin + "/stable", nightly: null },
    loopbackHttpForTests: { port: server.port },
    ...overrides,
    store: followed(
      overrides.store ?? createUpdatePreferenceStore(join(dir.path, "preferences.json")),
    ),
  });
  started.push(service);
  return service;
};
const state = (service: DesktopUpdateService) => service.get().state;
/** Long enough for a loaded machine; a pass is still as quick as the service. */
const settled = { timeout: 10_000 };

it("checks at launch and every hour by itself, and downloads nothing", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  const service = await start();
  expect(requests()).toEqual([]);
  service.checkHourly();
  await vi.waitFor(
    () => expect(state(service)).toMatchObject({ kind: "offered", version: "1.1.0" }),
    settled,
  );
  expect(requests()).toEqual(["/stable"]);
  // Never Checking on the screen: the read is out of sight.
  expect(snapshots.map((s) => s.state.kind)).not.toContain("checking");
  expect(service.get().lastCheck).toMatchObject({ track: "stable" });
  server.route("/stable", feed("1.2.0"));
  // "Offered" shows before the older downloads are cleared; an hour that passes during that
  // clearing is skipped, and the next one reads.
  await vi.waitFor(() => {
    if (requests().length < 2) vi.advanceTimersByTime(QUIET_CHECK_EVERY_MS);
    expect(requests()).toHaveLength(2);
  }, settled);
  await vi.waitFor(
    () => expect(state(service)).toMatchObject({ kind: "offered", version: "1.2.0" }),
    settled,
  );
  expect(requests()).toEqual(["/stable", "/stable"]);
  service.shutdown();
  vi.advanceTimersByTime(QUIET_CHECK_EVERY_MS);
  expect(requests()).toEqual(["/stable", "/stable"]);
  expect(existsSync(updates()) && readdirSync(updates()).length).toBeFalsy();
});

it("leaves the screen as it was when the read fails or finds the same build", async () => {
  const service = await start();
  server.route("/stable", (_req, res) => res.destroy());
  await service.checkQuietly();
  expect(state(service)).toEqual({ kind: "not-checked" });
  server.route("/stable", feed("1.1.0"));
  await service.checkQuietly();
  const { offerId } = state(service) as { offerId: string };
  await service.download(offerId);
  expect(state(service)).toMatchObject({ kind: "verified", offerId, version: "1.1.0" });
  const revision = service.get().revision;
  await service.checkQuietly();
  expect(state(service)).toMatchObject({ kind: "verified", offerId });
  expect(readdirSync(updates())).toEqual([offerId]);
  server.route("/stable", (_req, res) => res.destroy());
  await service.checkQuietly();
  expect(service.get()).toMatchObject({ revision: revision + 1, state: { kind: "verified" } });
});

it("drops a download that is no longer the newest, so Restart can't install it", async () => {
  const service = await start();
  await service.checkQuietly();
  const old = (state(service) as { offerId: string }).offerId;
  await service.download(old);
  expect(state(service)).toMatchObject({ kind: "verified", version: "1.1.0" });
  server.route("/stable", feed("1.2.0"));
  await service.checkQuietly();
  expect(state(service)).toMatchObject({ kind: "offered", version: "1.2.0" });
  expect(existsSync(updates()) && readdirSync(updates()).length).toBeFalsy();
  expect((await service.restart(old)).outcome).toBe("stale");
  expect((await service.download(old)).outcome).toBe("stale");
  expect(requests()).toEqual(["/stable", "/files/app.zip", "/stable"]);
});

/** An installer that accepts every download, as a signed build's does. */
const installer = {
  unavailable: null,
  inspect: async () => null,
  launch: async () => null,
};

it("downloads by itself only with background downloads on, and replaces an older download", async () => {
  const service = await start({ installer });
  await service.checkQuietly();
  expect(requests()).toEqual(["/stable"]);
  expect(service.get().backgroundDownload).toBeUndefined();
  snapshots.length = 0;
  expect((await service.setBackgroundDownload(true)).outcome).toBe("accepted");
  // On while an update is offered: it downloads now, out of sight until it is ready.
  await vi.waitFor(() => expect(state(service)).toMatchObject({ kind: "verified" }), settled);
  expect(snapshots.filter((s) => s.state.kind === "downloading").map((s) => s.state)).toEqual(
    expect.arrayContaining([expect.objectContaining({ background: true })]),
  );
  expect(
    snapshots.filter((s) => s.state.kind === "downloading" && !("background" in s.state)),
  ).toEqual([]);
  // Kept across a restart of the app.
  const next = await start({ installer });
  expect(next.get().backgroundDownload).toBe(true);
  server.route("/stable", feed("1.2.0"));
  await next.checkQuietly();
  await vi.waitFor(
    () => expect(state(next)).toMatchObject({ kind: "verified", version: "1.2.0" }),
    settled,
  );
  expect(readdirSync(updates())).toHaveLength(1);
  expect((await next.setBackgroundDownload(false)).snapshot.backgroundDownload).toBeUndefined();
  expect((await start()).get().backgroundDownload).toBeUndefined();
  expect((await service.setBackgroundDownload("yes")).outcome).toBe("invalid");
});

it("drops a download the feed no longer offers, so Restart can't install it", async () => {
  const service = await start();
  await service.checkQuietly();
  const old = (state(service) as { offerId: string }).offerId;
  await service.download(old);
  expect(state(service)).toMatchObject({ kind: "verified", version: "1.1.0" });
  // The release is withdrawn: the feed offers the running version again.
  server.route("/stable", feed("1.0.0"));
  await service.checkQuietly();
  expect(state(service)).toEqual({ kind: "nothing-newer" });
  expect(existsSync(updates()) && readdirSync(updates()).length).toBeFalsy();
  expect((await service.restart(old)).outcome).toBe("stale");
});

it("reads the feed once at a time: a press while it reads waits for it, then reads", async () => {
  const service = await start();
  const held = Promise.withResolvers<void>();
  server.route("/stable", async (req, res) => {
    await held.promise;
    feed("1.2.0")(req, res);
  });
  const quiet = service.checkQuietly();
  await vi.waitFor(() => expect(requests()).toEqual(["/stable"]), settled);
  // The hour comes round and the person presses Check, both while the first read is held.
  await service.checkQuietly();
  server.route("/stable", feed("1.1.0"));
  const press = service.check("stable", service.get().revision);
  expect(state(service)).toEqual({ kind: "checking" });
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect(requests()).toEqual(["/stable"]);
  held.resolve();
  expect((await press).outcome).toBe("accepted");
  await quiet;
  // The press read after the first read ended, and its answer stands.
  expect(requests()).toEqual(["/stable", "/stable"]);
  expect(state(service)).toMatchObject({ kind: "offered", version: "1.1.0" });
});

it("writes the preferences one at a time, so a track change and the switch both stay", async () => {
  // Like the real file: each write reads what is there, then replaces it.
  let saved: Record<string, string> = {};
  const store = {
    get: async (key: string) => saved[key] ?? null,
    set: async (key: string, value: string) => {
      const read = { ...saved };
      await new Promise((resolve) => setTimeout(resolve, 50));
      saved = { ...read, [key]: value };
    },
  };
  const service = await start({
    installer,
    store,
    feeds: { stable: server.origin + "/stable", nightly: server.origin + "/nightly" },
  });
  await Promise.all([service.setBackgroundDownload(true), service.chooseTrack("nightly")]);
  expect(saved).toEqual({ backgroundDownload: "true", selectedTrack: "nightly" });
});

it("never downloads unasked on a build that can't install what it would fetch", async () => {
  const service = await start({
    installer: { ...installer, unavailable: "build-not-signed" as const },
  });
  expect((await service.setBackgroundDownload(true)).outcome).toBe("invalid");
  expect(service.get().backgroundDownload).toBeUndefined();
  // Even with the choice kept from a build that could.
  const store = createUpdatePreferenceStore(join(dir.path, "preferences.json"));
  await store.set("backgroundDownload", "true");
  const kept = await start({
    installer: { ...installer, unavailable: "no-installer-path" as const },
  });
  await kept.checkQuietly();
  expect(state(kept)).toMatchObject({ kind: "offered", version: "1.1.0" });
  expect(requests()).toEqual(["/stable"]);
});

// The checks the app makes by itself: at launch and every hour, out of sight, with nothing
// downloaded unless background downloads are on, and never leaving an older download to install.
import type { DesktopUpdateReply, DesktopUpdateSnapshot } from "@clawtrate/core";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createUpdatePreferenceStore } from "../../src/main/update/preferences.ts";
import { DesktopUpdateService, QUIET_CHECK_EVERY_MS } from "../../src/main/update/service.ts";
import { updateSettings } from "../../src/main/update/update-settings.ts";
import { bytes, feedFor, feedServer, json, payload, tempDir, type FeedServer } from "./harness.ts";

/**
 * Folder clearing that a test can hold, as a slow clear would hold it: the next clear starts,
 * says so and waits until the test lets it go. One told to fail then removes nothing. Every other
 * clear runs as it would.
 */
const clearing = vi.hoisted(() => ({
  next: null as null | { entered: () => void; released: Promise<void>; fails: boolean },
}));
vi.mock(import("../../src/main/private-update-directory.ts"), async (original) => {
  const real = await original();
  return {
    ...real,
    clearUpdateDirectory: async (root: string) => {
      const hold = clearing.next;
      clearing.next = null;
      if (hold) {
        hold.entered();
        await hold.released;
        if (hold.fails) throw new Error("EBUSY: the folder is in use");
      }
      return real.clearUpdateDirectory(root);
    },
  };
});
/** Holds the next folder clearing: `entered` once it has started, `release` lets it finish. */
const holdNextClear = ({ fails = false } = {}) => {
  const entered = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  clearing.next = { entered: entered.resolve, released: released.promise, fails };
  return { entered: entered.promise, release: released.resolve };
};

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
  clearing.next = null;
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

/** A Windows build as the update service sees it: its feed key, and an installer that accepts. */
const windows = {
  platform: "win32",
  arch: "x64",
  installer,
  feeds: { stable: "", nightly: null },
};
const windowsFeed = (version: string, file = "/files/setup.exe") =>
  json(
    feedFor(
      server.origin,
      version,
      { size: fixture.body.length, sha512: fixture.sha512 },
      {
        track: "stable",
        files: {
          "win-x64": {
            url: server.origin + file,
            size: fixture.body.length,
            sha512: fixture.sha512,
          },
        },
      },
    ),
  );
const startWindows = (overrides: Partial<Parameters<typeof start>[0]> = {}) => {
  server.route("/stable", windowsFeed("1.1.0"));
  server.route("/files/setup.exe", bytes(fixture.body));
  return start({
    ...windows,
    feeds: { stable: server.origin + "/stable", nightly: null },
    ...overrides,
  });
};
type Offered = Extract<DesktopUpdateSnapshot["state"], { kind: "offered" }>;

it("#8696: on Windows a failed download stays beside the offer the app finds by itself, until the person tries again", async () => {
  const service = await startWindows();
  const works = bytes(fixture.body);
  server.route("/files/setup.exe", (_req, res) => res.destroy());
  await service.checkQuietly();
  await service.download((state(service) as Offered).offerId);
  const failure = state(service);
  expect(failure).toMatchObject({ kind: "failed", stage: "download" });
  const lastFailure = { version: "1.1.0", track: "stable", state: failure };
  await service.checkQuietly();
  expect(service.get()).toMatchObject({
    state: { kind: "offered", version: "1.1.0" },
    lastFailure,
  });
  // Looking again isn't trying again.
  await service.check("stable", service.get().revision);
  expect(service.get()).toMatchObject({ state: { kind: "offered" }, lastFailure });
  // A newer version doesn't take the failure over: it stays the older one's.
  server.route("/stable", windowsFeed("1.2.0"));
  await service.checkQuietly();
  expect(service.get()).toMatchObject({
    state: { kind: "offered", version: "1.2.0" },
    lastFailure,
  });
  snapshots.length = 0;
  server.route("/files/setup.exe", works);
  await service.download((state(service) as Offered).offerId);
  expect(snapshots.map((s) => s.state.kind)).toContain("downloading");
  expect(snapshots.filter((s) => s.lastFailure)).toEqual([]);
  expect(state(service)).toMatchObject({ kind: "verified", version: "1.2.0" });
});

it("#8696: on Windows the app still tries a failed download again by itself, and only success ends the reason", async () => {
  const service = await startWindows();
  server.route("/files/setup.exe", (_req, res) => res.destroy());
  await service.setBackgroundDownload(true);
  await service.checkQuietly();
  expect(service.get().lastFailure).toMatchObject({ version: "1.1.0", state: state(service) });
  snapshots.length = 0;
  await service.checkQuietly();
  expect(requests().filter((path) => path === "/files/setup.exe")).toHaveLength(2);
  const kinds = snapshots.map((s) => s.state.kind);
  expect(kinds).toEqual(expect.arrayContaining(["offered", "downloading", "failed"]));
  expect(snapshots.filter((s) => !s.lastFailure)).toEqual([]);
  server.route("/files/setup.exe", bytes(fixture.body));
  await service.checkQuietly();
  expect(state(service).kind).toBe("verified");
  expect(service.get().lastFailure).toBeUndefined();
});

it("#8696: on Windows a failed hand-over stays, also once the app downloaded the update again", async () => {
  const launch = vi.fn(async (): Promise<"installer-failed" | null> => "installer-failed");
  const service = await startWindows({
    installer: { ...installer, launch },
    quitAfterLaunch: () => {},
  });
  await service.checkQuietly();
  const first = (state(service) as Offered).offerId;
  await service.download(first);
  await service.restart(first);
  const lastFailure = {
    version: "1.1.0",
    track: "stable",
    state: { kind: "handoff-failed", version: "1.1.0", reason: "installer-failed" },
  };
  expect(service.get()).toMatchObject({ state: lastFailure.state, lastFailure });
  await service.checkQuietly();
  expect(service.get()).toMatchObject({ state: { kind: "offered" }, lastFailure });
  // The app's own download fails first, then works: neither says the hand-over would.
  server.route("/files/setup.exe", (_req, res) => res.destroy());
  await service.setBackgroundDownload(true);
  await vi.waitFor(() => expect(state(service).kind).toBe("failed"), settled);
  expect(service.get().lastFailure).toEqual(lastFailure);
  server.route("/files/setup.exe", bytes(fixture.body));
  await service.checkQuietly();
  expect(service.get().install.kind).toBe("restart-available");
  expect(service.get().lastFailure).toEqual(lastFailure);
  // Cancel at the question is no try.
  const { offerId } = state(service) as { offerId: string };
  await service.restart(offerId, () => "cancel");
  expect(service.get().lastFailure).toEqual(lastFailure);
  // Nor at the second one, right before the installer.
  const answers = ["stop", "cancel"] as const;
  let asked = 0;
  await service.restart(offerId, () => answers[asked++]);
  expect(asked).toBe(2);
  expect(launch).toHaveBeenCalledOnce();
  expect(service.get()).toMatchObject({ state: { kind: "verified" }, lastFailure });
  launch.mockResolvedValue(null);
  await service.restart(offerId);
  expect(launch).toHaveBeenCalledTimes(2);
  expect(service.get().lastFailure).toBeUndefined();
});

/** What a Windows start finds of an update that didn't go in before it. */
const attempt = {
  target: "1.1.0",
  from: "1.0.0",
  track: "stable",
  time: "2026-11-23T00:00:00.000Z",
  phase: "handoff",
};

it("#8696: too little room for the update leaves the reason an earlier one failed", async () => {
  const launch = vi.fn(async (): Promise<"installer-failed" | null> => "installer-failed");
  const hasRoom = vi.fn(async () => true);
  const service = await startWindows({
    installer: { ...installer, launch },
    quitAfterLaunch: () => {},
    hasRoom,
  });
  await service.checkQuietly();
  const first = (state(service) as Offered).offerId;
  await service.download(first);
  await service.restart(first, () => undefined);
  const { lastFailure } = service.get();
  expect(lastFailure).toMatchObject({ version: "1.1.0", state: { reason: "installer-failed" } });
  await service.checkQuietly();
  const { offerId } = state(service) as Offered;
  // A download the app made by itself, so the reason still stands as Restart is pressed.
  await service.download(offerId, true);
  hasRoom.mockResolvedValue(false);
  await service.restart(offerId, () => undefined);
  expect(launch).toHaveBeenCalledOnce();
  expect(service.get()).toMatchObject({
    state: { kind: "verified", offerId },
    install: { kind: "restart-available" },
    lastFailure: { ...lastFailure, noRoom: "1.1.0" },
  });
  // Room was made: Cancel at the second question leaves only the older reason.
  hasRoom.mockResolvedValue(true);
  const answers = ["stop", "cancel"] as const;
  let asked = 0;
  await service.restart(offerId, () => answers[asked++]);
  expect(asked).toBe(2);
  expect(service.get().lastFailure).toEqual(lastFailure);
  // The update goes to the installer.
  launch.mockResolvedValue(null);
  await service.restart(offerId, () => undefined);
  expect(launch).toHaveBeenCalledTimes(2);
  expect(service.get().lastFailure).toBeUndefined();
});

it("#8696: what didn't fit is the version that was measured, not the one that failed or a newer one", async () => {
  const launch = vi.fn(async () => "installer-failed" as const);
  let room = true;
  const service = await startWindows({
    installer: { ...installer, launch },
    quitAfterLaunch: () => {},
    hasRoom: async () => room,
  });
  await service.checkQuietly();
  const first = (state(service) as Offered).offerId;
  await service.download(first);
  await service.restart(first, () => undefined);
  const { lastFailure } = service.get();
  room = false;
  const stopped = async () => {
    await service.checkQuietly();
    await vi.waitFor(() => expect(state(service).kind).toBe("verified"), settled);
    await service.restart((state(service) as Offered).offerId, () => undefined);
  };
  await service.setBackgroundDownload(true);
  await stopped();
  expect(service.get().lastFailure).toEqual({ ...lastFailure, noRoom: "1.1.0" });
  // A newer one is found, and its download fails: nothing measured it.
  server.route("/stable", windowsFeed("1.2.0"));
  server.route("/files/setup.exe", (_req, res) => res.destroy());
  await service.checkQuietly();
  expect(state(service)).toMatchObject({ kind: "failed", lastOffer: { version: "1.2.0" } });
  expect(service.get().lastFailure).toEqual({ ...lastFailure, noRoom: "1.1.0" });
  // Downloaded and measured, it doesn't fit either. What failed is still the older one.
  server.route("/files/setup.exe", bytes(fixture.body));
  await stopped();
  expect(state(service)).toMatchObject({ kind: "verified", version: "1.2.0" });
  expect(service.get().lastFailure).toEqual({ ...lastFailure, noRoom: "1.2.0" });
  expect(launch).toHaveBeenCalledOnce();
});

it("#8696: quitting while the free space is read puts nothing back", async () => {
  const asked = Promise.withResolvers<void>();
  const room = Promise.withResolvers<boolean>();
  const service = await startWindows({
    quitAfterLaunch: () => {},
    hasRoom: () => {
      asked.resolve();
      return room.promise;
    },
  });
  await service.checkQuietly();
  const { offerId } = state(service) as Offered;
  await service.download(offerId);
  const pending = service.restart(offerId, () => undefined);
  await asked.promise;
  service.shutdown();
  const closed = service.get();
  room.resolve(false);
  expect((await pending).outcome).toBe("superseded");
  expect(service.get()).toEqual(closed);
});

it.each(["too little room", "Cancel at the second question"])(
  "#8696: %s leaves what the start said about an update that didn't go in",
  async (stop) => {
    const store = createUpdatePreferenceStore(join(dir.path, "preferences.json"));
    await store.set("attempt", JSON.stringify(attempt));
    const room = stop !== "too little room";
    const service = await startWindows({
      store,
      quitAfterLaunch: () => {},
      hasRoom: async () => room,
    });
    const { lastAttempt } = service.get();
    expect(lastAttempt).toMatchObject({ kind: "old-version-running", target: "1.1.0" });
    await service.checkQuietly();
    const { offerId } = state(service) as Offered;
    await service.download(offerId, true);
    const answers = ["stop", "cancel"] as const;
    let asked = 0;
    await service.restart(offerId, () => answers[asked++]);
    expect(asked).toBe(room ? 2 : 1);
    expect(state(service).kind).toBe("verified");
    expect(service.get().lastAttempt).toEqual(lastAttempt);
  },
);

it("#8696: too little room is no failed try of its own", async () => {
  const service = await startWindows({ quitAfterLaunch: () => {}, hasRoom: async () => false });
  await service.checkQuietly();
  const { offerId } = state(service) as Offered;
  await service.download(offerId);
  await service.restart(offerId, () => undefined);
  expect(service.get()).toMatchObject({ state: { kind: "verified", offerId }, lastAttempt: null });
  expect(service.get()).not.toHaveProperty("lastFailure");
});

it("#8696: on Windows a download that changed after its check stays under its version", async () => {
  const service = await startWindows();
  await service.checkQuietly();
  const { offerId } = state(service) as Offered;
  await service.download(offerId);
  const folder = join(updates(), offerId);
  writeFileSync(join(folder, readdirSync(folder)[0]!), "changed");
  await vi.waitFor(() => expect(service.get().state.kind).toBe("failed"), settled);
  await service.checkQuietly();
  expect(service.get()).toMatchObject({
    state: { kind: "offered" },
    lastFailure: { version: "1.1.0", state: { reason: "artifact-changed" } },
  });
});

it("#8696: a Mac offers the update again as before, with no failure kept", async () => {
  const service = await start({ installer });
  server.route("/files/app.zip", (_req, res) => res.destroy());
  await service.checkQuietly();
  await service.download((state(service) as Offered).offerId);
  expect(state(service).kind).toBe("failed");
  await service.checkQuietly();
  expect(state(service).kind).toBe("offered");
  expect(snapshots.filter((s) => "lastFailure" in s)).toEqual([]);
});

it("#5946: Windows clears an old download and never fetches a new one for an all-users install", async () => {
  mkdirSync(updates());
  writeFileSync(join(updates(), "older.exe"), fixture.body);
  const store = createUpdatePreferenceStore(join(dir.path, "preferences.json"));
  await store.set("backgroundDownload", "true");
  const service = await startWindows({
    store,
    installer: { ...installer },
    windowsRegistration: async () => "all",
  });
  expect(existsSync(updates())).toBe(true);
  expect(service.get().backgroundDownload).toBe(true);
  await service.checkQuietly();
  expect(service.get().install).toEqual({
    kind: "unavailable-in-this-build",
    reason: "windows-all-users",
  });
  const offer = state(service) as Offered;
  expect(offer.kind).toBe("offered");
  expect((await service.download(offer.offerId)).outcome).toBe("invalid");
  expect((await service.download(offer.offerId, true)).outcome).toBe("invalid");
  expect(state(service)).toEqual(offer);
  expect(snapshots.some((s) => s.state.kind === "downloading")).toBe(false);
  expect(snapshots.some((s) => s.install.kind === "restart-available")).toBe(false);
  expect(requests()).toEqual(["/stable"]);
  expect(existsSync(updates())).toBe(false);
});

it("#5946: a slow Windows check leaves the offer visible and a press waits for the single-user answer", async () => {
  const held = Promise.withResolvers<"absent">();
  const read = vi.fn(() => held.promise);
  const service = await startWindows({ installer: { ...installer }, windowsRegistration: read });
  expect(read).not.toHaveBeenCalled();
  await service.setBackgroundDownload(true);
  const quiet = service.checkQuietly();
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce(), settled);
  const offer = state(service) as Offered;
  expect(offer.kind).toBe("offered");
  const press = service.download(offer.offerId);
  expect(state(service)).toEqual(offer);
  expect(requests()).toEqual(["/stable"]);
  held.resolve("absent");
  expect((await press).outcome).toBe("accepted");
  await quiet;
  expect(read).toHaveBeenCalledOnce();
  expect(requests()).toEqual(["/stable", "/files/setup.exe"]);
  expect(service.get().install.kind).toBe("restart-available");
  expect(snapshots.some((s) => s.state.kind === "downloading" && s.state.background)).toBe(false);
});

it("#5946: a manual check returns the offer while a person's Download waits for Windows", async () => {
  const held = Promise.withResolvers<"absent">();
  const read = vi.fn(() => held.promise);
  const service = await startWindows({ installer: { ...installer }, windowsRegistration: read });
  const { snapshot } = await service.check("stable", service.get().revision);
  const offer = snapshot.state as Offered;
  expect(offer.kind).toBe("offered");
  expect(read).toHaveBeenCalledOnce();
  await service.setBackgroundDownload(true);
  const press = service.download(offer.offerId);
  expect(requests()).toEqual(["/stable"]);
  held.resolve("absent");
  expect((await press).outcome).toBe("accepted");
  expect(snapshots.some((s) => s.state.kind === "downloading" && s.state.background)).toBe(false);
  expect(read).toHaveBeenCalledOnce();
  expect(requests()).toEqual(["/stable", "/files/setup.exe"]);
  expect(service.get().install.kind).toBe("restart-available");
});

it("#5946: turning on background downloads during a manual Windows check downloads the eligible offer once", async () => {
  const held = Promise.withResolvers<"absent">();
  const service = await startWindows({
    installer: { ...installer },
    windowsRegistration: () => held.promise,
  });
  await service.check("stable", service.get().revision);
  const offer = state(service) as Offered;
  expect(offer.kind).toBe("offered");
  expect((await service.setBackgroundDownload(true)).snapshot.backgroundDownload).toBe(true);
  expect(requests()).toEqual(["/stable"]);
  held.resolve("absent");
  await vi.waitFor(() => expect(service.checkingWindowsInstallation).toBe(false), settled);
  expect(snapshots.some((s) => s.state.kind === "downloading" && s.state.background)).toBe(true);
  await vi.waitFor(
    () => expect(state(service)).toMatchObject({ kind: "verified", offerId: offer.offerId }),
    settled,
  );
  await service.checkQuietly();
  expect(requests()).toEqual(["/stable", "/files/setup.exe", "/stable"]);
});

it.each([
  ["the switch goes off", "absent"],
  ["a different offer replaces it", "absent"],
  ["the installation is shared", "all"],
  ["the lookup fails", null],
] as const)(
  "#5946: Windows leaves a pending background download alone when %s",
  async (reason, answer) => {
    const held = Promise.withResolvers<"absent" | "all" | null>();
    const service = await startWindows({
      installer: { ...installer },
      windowsRegistration: () => held.promise,
    });
    await service.check("stable", service.get().revision);
    await service.setBackgroundDownload(true);
    if (reason === "the switch goes off") await service.setBackgroundDownload(false);
    if (reason === "a different offer replaces it") {
      server.route("/stable", windowsFeed("1.2.0"));
      await service.check("stable", service.get().revision);
    }
    held.resolve(answer);
    await vi.waitFor(() => expect(service.checkingWindowsInstallation).toBe(false), settled);
    expect(snapshots.some((s) => s.state.kind === "downloading")).toBe(false);
    expect(requests()).not.toContain("/files/setup.exe");
  },
);

it("#5946: a failed Windows check leaves the saved file alone and a retry downloads without restarting", async () => {
  mkdirSync(updates());
  const older = join(updates(), "older.exe");
  writeFileSync(older, fixture.body);
  const read = vi
    .fn(async () => "absent" as const)
    .mockRejectedValueOnce(Error("Timed out"))
    .mockRejectedValueOnce(Error("Still unavailable"));
  const service = await startWindows({ installer: { ...installer }, windowsRegistration: read });
  await service.checkQuietly();
  const offer = state(service) as Offered;
  expect(offer.kind).toBe("offered");
  expect(service.get().install).toMatchObject({ reason: "windows-registration-failed" });
  expect((await service.download(offer.offerId)).outcome).toBe("invalid");
  expect(existsSync(older)).toBe(true);
  expect(requests()).toEqual(["/stable"]);
  expect((await service.download(offer.offerId)).outcome).toBe("accepted");
  expect(read).toHaveBeenCalledTimes(3);
  expect(service.get().install.kind).toBe("restart-available");
  expect(requests()).toEqual(["/stable", "/files/setup.exe"]);
  await service.checkQuietly();
  expect(service.get().install.kind).toBe("restart-available");
  expect(read).toHaveBeenCalledTimes(3);
});

it("#5946: the next quiet check can download the same Windows offer after an unanswered registration check", async () => {
  const read = vi.fn(async () => "absent" as const).mockRejectedValueOnce(Error("Timed out"));
  const service = await startWindows({ installer: { ...installer }, windowsRegistration: read });
  await service.setBackgroundDownload(true);
  await service.checkQuietly();
  expect(state(service).kind).toBe("offered");
  expect(requests()).toEqual(["/stable"]);
  await service.checkQuietly();
  expect(read).toHaveBeenCalledTimes(2);
  expect(requests()).toEqual(["/stable", "/stable", "/files/setup.exe"]);
  expect(service.get().install.kind).toBe("restart-available");
});

it("#5946: a deferred Windows download waits for the same offer after registration recovers during a feed outage", async () => {
  const read = vi.fn(async () => "absent" as const).mockRejectedValueOnce(Error("Timed out"));
  const service = await startWindows({ installer: { ...installer }, windowsRegistration: read });
  await service.setBackgroundDownload(true);
  await service.checkQuietly();
  const offer = state(service);
  expect(offer.kind).toBe("offered");
  server.route("/stable", (_req, res) => res.destroy());
  await service.checkQuietly();
  expect(read).toHaveBeenCalledTimes(2);
  expect(state(service)).toEqual(offer);
  expect(requests()).toEqual(["/stable", "/stable"]);
  server.route("/stable", windowsFeed("1.1.0"));
  await service.checkQuietly();
  expect(requests()).toEqual(["/stable", "/stable", "/stable", "/files/setup.exe"]);
  expect(service.get().install.kind).toBe("restart-available");
  expect(read).toHaveBeenCalledTimes(2);
});

it("#5946: a Mac reports a bot's accepted download while it clears an older file", async () => {
  const service = await start({ installer });
  const hold = holdNextClear();
  const quiet = service.checkQuietly();
  await hold.entered;
  const answer = await updateSettings(service).update("download");
  expect(requests()).toEqual(["/stable"]);
  hold.release();
  await quiet;
  await vi.waitFor(() => expect(state(service).kind).toBe("verified"), settled);
  expect(requests()).toEqual(["/stable", "/files/app.zip"]);
  expect(answer).toEqual({ update: { state: "downloading", version: "1.1.0", started: true } });
});

it("#312: a Download pressed as the launch check's offer shows waits for older downloads to clear, then downloads it", async () => {
  // The press comes in the very broadcast that first shows the offer, before anything else runs.
  let press: Promise<DesktopUpdateReply> | undefined;
  const service: DesktopUpdateService = await startWindows({
    changed: (s) => {
      snapshots.push(s);
      if (!press && s.state.kind === "offered") press = service.download(s.state.offerId);
    },
  });
  const hold = holdNextClear();
  const quiet = service.checkQuietly();
  await hold.entered;
  // Download is on the screen while the older downloads are still being cleared.
  const shown = state(service) as Offered;
  expect(shown).toMatchObject({ kind: "offered", version: "1.1.0" });
  expect(press).toBeDefined();
  expect(requests()).toEqual(["/stable"]);
  hold.release();
  expect((await press!).outcome).toBe("accepted");
  await quiet;
  expect(state(service)).toMatchObject({ kind: "verified", offerId: shown.offerId });
  expect(requests()).toEqual(["/stable", "/files/setup.exe"]);
  expect(readdirSync(updates())).toEqual([shown.offerId]);
});

it("#312: a window that opens while the launch check clears older downloads can download its offer", async () => {
  const service = await startWindows();
  const hold = holdNextClear();
  const quiet = service.checkQuietly();
  await hold.entered;
  // The window reads what the service holds as it opens, and the person presses at once.
  const opened = service.get();
  expect(opened.state).toMatchObject({ kind: "offered", version: "1.1.0" });
  const { offerId } = opened.state as Offered;
  const press = service.download(offerId);
  hold.release();
  expect((await press).outcome).toBe("accepted");
  await quiet;
  expect(state(service)).toMatchObject({ kind: "verified", offerId });
  expect(requests()).toEqual(["/stable", "/files/setup.exe"]);
});

it("#312: a press for another offer while older downloads clear is stale and downloads nothing", async () => {
  const service = await startWindows();
  const hold = holdNextClear();
  const quiet = service.checkQuietly();
  await hold.entered;
  const press = service.download("stable-an-older-offer");
  hold.release();
  expect((await press).outcome).toBe("stale");
  await quiet;
  expect(state(service)).toMatchObject({ kind: "offered", version: "1.1.0" });
  expect(requests()).toEqual(["/stable"]);
});

it("#312: a track change while older downloads clear makes the held press stale", async () => {
  const service = await startWindows({
    feeds: { stable: server.origin + "/stable", nightly: server.origin + "/nightly" },
  });
  const hold = holdNextClear();
  const quiet = service.checkQuietly();
  await hold.entered;
  const press = service.download((state(service) as Offered).offerId);
  const chosen = service.chooseTrack("nightly");
  hold.release();
  expect((await press).outcome).toBe("stale");
  expect((await chosen).outcome).toBe("accepted");
  await quiet;
  expect(service.get()).toMatchObject({
    selectedTrack: "nightly",
    state: { kind: "not-checked" },
  });
  expect(requests()).toEqual(["/stable"]);
});

it("#312: a press held as the app shuts down downloads nothing", async () => {
  const service = await startWindows();
  const hold = holdNextClear();
  const quiet = service.checkQuietly();
  await hold.entered;
  const press = service.download((state(service) as Offered).offerId);
  service.shutdown();
  hold.release();
  expect((await press).outcome).toBe("invalid");
  await quiet;
  expect(requests()).toEqual(["/stable"]);
});

it("#312: a held press says it couldn't save when the older download can't be cleared, and Check recovers", async () => {
  const service = await startWindows();
  await service.checkQuietly();
  const old = (state(service) as Offered).offerId;
  await service.download(old);
  expect(state(service)).toMatchObject({ kind: "verified", version: "1.1.0" });
  server.route("/stable", windowsFeed("1.2.0", "/files/setup-1.2.0.exe"));
  server.route("/files/setup-1.2.0.exe", bytes(fixture.body));
  snapshots.length = 0;
  const hold = holdNextClear({ fails: true });
  const quiet = service.checkQuietly();
  await hold.entered;
  const shown = state(service) as Offered;
  expect(shown).toMatchObject({ kind: "offered", version: "1.2.0" });
  const press = service.download(shown.offerId);
  hold.release();
  expect((await press).outcome).toBe("accepted");
  await quiet;
  // The older download is still in the folder, so the new one has nowhere to go.
  expect(readdirSync(updates())).toEqual([old]);
  expect(service.get()).toMatchObject({
    preferenceIssue: "update-folder-unavailable",
    state: {
      kind: "failed",
      stage: "download",
      reason: "write-failed",
      retry: "check",
      lastOffer: { version: "1.2.0" },
    },
  });
  // The failed clearing had recorded the issue before the download began, and it stayed.
  expect(
    snapshots.filter((s) => s.state.kind === "downloading").map((s) => s.preferenceIssue),
  ).toEqual(["update-folder-unavailable"]);
  const before = ["/stable", "/files/setup.exe", "/stable"];
  expect(requests()).toEqual(before);
  // Check clears the folder and offers the update again, and this time it downloads.
  expect((await service.check("stable", service.get().revision)).outcome).toBe("accepted");
  expect(service.get()).toMatchObject({
    preferenceIssue: null,
    state: { kind: "offered", version: "1.2.0" },
  });
  const { offerId } = state(service) as Offered;
  expect((await service.download(offerId)).outcome).toBe("accepted");
  expect(state(service)).toMatchObject({ kind: "verified", offerId, version: "1.2.0" });
  expect(readdirSync(updates())).toEqual([offerId]);
  expect(requests()).toEqual([...before, "/stable", "/files/setup-1.2.0.exe"]);
});

it("#312: a press on the offer the launch check just replaced is stale and downloads neither", async () => {
  const service = await startWindows();
  await service.checkQuietly();
  const old = (state(service) as Offered).offerId;
  server.route("/stable", windowsFeed("1.2.0"));
  const hold = holdNextClear();
  const quiet = service.checkQuietly();
  await hold.entered;
  expect(state(service)).toMatchObject({ kind: "offered", version: "1.2.0" });
  const press = service.download(old);
  hold.release();
  expect((await press).outcome).toBe("stale");
  await quiet;
  expect(state(service)).toMatchObject({ kind: "offered", version: "1.2.0" });
  expect(requests()).toEqual(["/stable", "/stable"]);
});

it("#312: a Check pressed while older downloads clear stays refused, and a held Download starts once", async () => {
  const service = await startWindows();
  const hold = holdNextClear();
  const quiet = service.checkQuietly();
  await hold.entered;
  const { offerId } = state(service) as Offered;
  // Two windows show the same offer, and both press.
  const presses = [service.download(offerId), service.download(offerId)];
  expect((await service.check("stable", service.get().revision)).outcome).toBe("busy");
  await service.checkQuietly();
  hold.release();
  const outcomes = (await Promise.all(presses)).map((reply) => reply.outcome);
  expect(outcomes).toEqual(["accepted", "busy"]);
  await quiet;
  expect(state(service)).toMatchObject({ kind: "verified", offerId });
  expect(requests()).toEqual(["/stable", "/files/setup.exe"]);
});

it("#312: with background downloads on, a press while older downloads clear shows its download", async () => {
  const service = await startWindows();
  expect((await service.setBackgroundDownload(true)).outcome).toBe("accepted");
  const downloading = () =>
    snapshots.flatMap(({ state: s }) => (s.kind === "downloading" ? s : []));
  let hold = holdNextClear();
  let quiet = service.checkQuietly();
  await hold.entered;
  const { offerId } = state(service) as Offered;
  const press = service.download(offerId);
  hold.release();
  expect((await press).outcome).toBe("accepted");
  await quiet;
  expect(state(service)).toMatchObject({ kind: "verified", offerId });
  expect(downloading()).not.toEqual([]);
  expect(downloading().filter((s) => s.background)).toEqual([]);
  // A press on the offer that was just replaced doesn't stop the app's own download of the new one.
  server.route("/stable", windowsFeed("1.2.0"));
  snapshots.length = 0;
  hold = holdNextClear();
  quiet = service.checkQuietly();
  await hold.entered;
  const late = service.download(offerId);
  hold.release();
  expect((await late).outcome).not.toBe("accepted");
  await quiet;
  expect(state(service)).toMatchObject({ kind: "verified", version: "1.2.0" });
  expect(downloading()).not.toEqual([]);
  expect(downloading().filter((s) => !s.background)).toEqual([]);
  expect(requests()).toEqual(["/stable", "/files/setup.exe", "/stable", "/files/setup.exe"]);
});

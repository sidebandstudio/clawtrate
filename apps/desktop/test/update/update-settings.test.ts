// How a bot the person asked from this device sets, checks and downloads the app's own updates
// (#3873), over the host's own update service with a feed server of the test's own.
import type { AppSettingAnswer } from "@clawtrate/core";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_SETTINGS } from "../../../../packages/engine/src/app-settings.ts";
import { carryOn } from "../../src/host/app-settings.ts";
import { createUpdatePreferenceStore } from "../../src/main/update/preferences.ts";
import { DesktopUpdateService } from "../../src/main/update/service.ts";
import { UPDATE_SETTINGS, updateSettings } from "../../src/main/update/update-settings.ts";
import { bytes, feedFor, feedServer, json, payload, tempDir, type FeedServer } from "./harness.ts";

const HOME = { id: "home-1", state: {} } as never;
const set = (setting: string, value: string) => ({ do: "set", setting, value }) as const;
const STABLE = { value: "stable", name: "Stable" };
const BETA = { value: "beta", name: "Beta" };

describe("#3873: a bot sets and looks for updates of the app it was asked from", () => {
  let server: FeedServer;
  let dir: ReturnType<typeof tempDir>;
  const started: DesktopUpdateService[] = [];
  const fixture = payload(4000);
  const offers = (version: string, track = "stable") =>
    json(
      feedFor(
        server.origin,
        version,
        { size: fixture.body.length, sha512: fixture.sha512 },
        { track },
      ),
    );
  beforeEach(async () => {
    server = await feedServer();
    dir = tempDir();
    server.route("/stable", offers("1.1.0"));
    server.route("/nightly", offers("1.2.0", "nightly"));
    server.route("/files/app.zip", bytes(fixture.body));
  });
  afterEach(async () => {
    for (const service of started.splice(0)) service.shutdown();
    dir.remove();
    await server.close();
  });
  const feedReads = () => server.requests.filter((path) => path !== "/whats-new.json");

  type Options = Parameters<typeof DesktopUpdateService.start>[0];
  async function app(overrides: Partial<Options> = {}) {
    const launch = vi.fn(async () => null);
    const service = await DesktopUpdateService.start({
      ...{ packaged: true, version: "1.0.0", platform: "darwin", arch: "arm64" },
      ...{ downloadDir: join(dir.path, "updates"), releaseDate: null, changed: () => {} },
      feeds: { stable: `${server.origin}/stable`, nightly: `${server.origin}/nightly` },
      loopbackHttpForTests: { port: server.port },
      store: createUpdatePreferenceStore(join(dir.path, "preferences.json")),
      installer: { unavailable: null, inspect: async () => null, launch },
      ...overrides,
    });
    started.push(service);
    const part = updateSettings(service);
    return {
      ...{ service, part, launch, update: part.update },
      ask: async (ask: Parameters<typeof part.ask>[0]): Promise<AppSettingAnswer> =>
        part.ask(ask, HOME),
    };
  }

  it("#3873: every one of them is one the engine's tools name", () => {
    expect(Object.keys(APP_SETTINGS)).toEqual(expect.arrayContaining([...UPDATE_SETTINGS]));
  });

  it("#3873: updates go to Beta and back, and Undo puts back the one before", async () => {
    const { ask, service } = await app();
    expect(await ask(set("update_channel", "beta"))).toEqual({ set: { from: STABLE, to: BETA } });
    expect(service.get().selectedTrack).toBe("nightly");
    expect(
      await ask({ do: "put-back", setting: "update_channel", value: "stable", was: "beta" }),
    ).toEqual({ set: { from: BETA, to: STABLE } });
    expect(service.get().selectedTrack).toBe("stable");
  });

  it("#3873: back on Stable, a Beta copy says which version keeps running", async () => {
    const version = "1.1.0-beta.20261101.9";
    const { ask } = await app({ version });
    expect(await ask(set("update_channel", "stable"))).toEqual({
      set: { from: BETA, to: STABLE, stays: version },
    });
  });

  it("#3873: downloading in the background and installing while idle are the person's alone", async () => {
    const { ask, service } = await app();
    for (const setting of ["background_download", "idle_install"])
      for (const value of ["on", "off"])
        for (const act of [set(setting, value), { do: "put-back", setting, value, was: "on" }])
          expect(await ask(act as never)).toEqual({ refused: "not-found" });
    const { backgroundDownload, idleInstall } = service.get();
    expect([backgroundDownload, idleInstall]).toEqual([undefined, true]);
    expect(await ask({ do: "read" })).toEqual({
      settings: [{ setting: "update_channel", name: "Stable" }],
    });
  });

  it("#3873: a copy with one channel says so and changes nothing, and a read leaves it out", async () => {
    const { ask } = await app({ feeds: { stable: `${server.origin}/stable`, nightly: null } });
    expect(await ask(set("update_channel", "beta"))).toEqual({ refused: "not-here" });
    expect(await ask({ do: "read" })).toEqual({ settings: [] });
    expect(await ask(set("update_channel", "nightly"))).toEqual({ refused: "not-found" });
  });

  it("#3873: one that couldn't be saved is said not to be", async () => {
    const store = createUpdatePreferenceStore(join(dir.path, "preferences.json"));
    const { ask } = await app({
      store: { ...store, set: async () => Promise.reject(new Error("disk full")) },
    });
    expect(await ask(set("update_channel", "beta"))).toEqual({ refused: "not-saved" });
  });

  it("#5946: a bot neither retries nor queues a download during or after an unanswered Windows check", async () => {
    const held = Promise.withResolvers<null>();
    const read = vi.fn(() => held.promise);
    const file = { size: fixture.body.length, sha512: fixture.sha512 };
    server.route(
      "/stable",
      json(
        feedFor(server.origin, "1.1.0", file, {
          files: { "win-x64": { ...file, url: server.origin + "/files/setup.exe" } },
        }),
      ),
    );
    server.route("/files/setup.exe", bytes(fixture.body));
    const { service, update } = await app({
      platform: "win32",
      arch: "x64",
      windowsRegistration: read,
    });
    const download = vi.spyOn(service, "download");
    expect(await update("download")).toEqual({ update: { state: "busy" } });
    expect(service.get().state.kind).toBe("offered");
    for (const act of ["check", "download"] as const)
      expect(await update(act)).toEqual({ update: { state: "busy" } });
    held.resolve(null);
    await vi.waitFor(() => expect(service.checkingWindowsInstallation).toBe(false));
    for (const act of ["check", "download"] as const)
      expect(await update(act)).toEqual({ update: { state: "failed" } });
    expect(read).toHaveBeenCalledOnce();
    expect(download).not.toHaveBeenCalled();
    expect(feedReads()).toEqual(["/stable"]);
  });

  it("#3873: a check only looks, a download is begun and not waited for, and nothing here ever restarts", async () => {
    const { update, service, launch } = await app();
    expect(await update("check")).toEqual({ update: { state: "offered", version: "1.1.0" } });
    expect(feedReads()).toEqual(["/stable"]);
    let release = () => {};
    server.route("/files/app.zip", (request, response) => {
      release = () => bytes(fixture.body)(request, response);
    });
    expect(await update("download")).toEqual({
      update: { state: "downloading", version: "1.1.0", started: true },
    });
    await vi.waitFor(() => expect(feedReads()).toEqual(["/stable", "/files/app.zip"]));
    // Asked again, there is one already, and this request didn't begin it.
    expect(await update("download")).toEqual({
      update: { state: "downloading", version: "1.1.0" },
    });
    release();
    await vi.waitFor(() => expect(service.get().install.kind).toBe("restart-available"));
    // A check would drop what is downloaded: it says it is ready instead.
    for (const act of ["check", "download"] as const)
      expect(await update(act)).toEqual({ update: { state: "ready", version: "1.1.0" } });
    expect(feedReads()).toEqual(["/stable", "/files/app.zip"]);
    expect(launch).not.toHaveBeenCalled();
  });

  it("#3873: where the person has updates download and install by themselves, it says that of one begun and of one ready", async () => {
    const { update, service } = await app();
    await service.setBackgroundDownload(true);
    const about = { version: "1.1.0", byItself: true };
    expect(await update("download")).toEqual({
      update: { state: "downloading", started: true, ...about },
    });
    await vi.waitFor(() => expect(service.get().install.kind).toBe("restart-available"));
    expect(await update("check")).toEqual({ update: { state: "ready", ...about } });
    await service.setIdleInstall(false);
    expect(await update("check")).toEqual({ update: { state: "ready", version: "1.1.0" } });
  });

  it("#5276: where installing asks for a password, it never says that it installs by itself", async () => {
    const { update, service } = await app({ asksPassword: () => true });
    await service.setBackgroundDownload(true);
    expect(await update("download")).toEqual({
      update: { state: "downloading", version: "1.1.0", started: true },
    });
    await vi.waitFor(() => expect(service.get().install.kind).toBe("restart-available"));
    expect(await update("check")).toEqual({ update: { state: "ready", version: "1.1.0" } });
  });

  it("#8386: a downloaded update that waits for room is said to have failed there, never to be ready", async () => {
    const room = vi.fn(async () => ({ needed: 3_000_000_000, free: 1_800_000_000 }));
    const { update, service, launch } = await app({ room });
    server.route(
      "/stable",
      json(
        feedFor(
          server.origin,
          "1.1.0",
          { size: fixture.body.length, sha512: fixture.sha512 },
          { track: "stable", record: 135 },
        ),
      ),
    );
    await update("download");
    await vi.waitFor(() => expect(service.get().install.kind).toBe("restart-available"));
    expect(await update("check")).toEqual({ update: { state: "ready", version: "1.1.0" } });
    const { state } = service.get();
    await service.restart(state.kind === "verified" ? state.offerId : "");
    expect(service.get().install).toMatchObject({ needsRoom: { needed: 3_000_000_000 } });
    // The download stays, and Settings › Updates says why.
    for (const act of ["check", "download"] as const)
      expect(await update(act)).toEqual({ update: { state: "failed" } });
    expect(feedReads()).toEqual(["/stable", "/files/app.zip"]);
    expect(launch).not.toHaveBeenCalled();
  });

  it("#3873: with nothing newer it says what is running, and one that failed or is under way says that", async () => {
    server.route("/stable", offers("1.0.0"));
    const { update } = await app();
    expect(await update("download")).toEqual({ update: { state: "none", version: "1.0.0" } });
    let release = () => {};
    server.route("/stable", (_request, response) => {
      release = () => response.writeHead(500).end();
    });
    const failing = update("check");
    await vi.waitFor(() => expect(feedReads()).toHaveLength(2));
    expect(await update("check")).toEqual({ update: { state: "busy" } });
    release();
    expect(await failing).toEqual({ update: { state: "failed" } });
  });

  it("#3873: a copy that can't install what it downloads offers it and downloads nothing", async () => {
    const { update } = await app({
      installer: { unavailable: "build-not-signed", inspect: async () => null } as never,
    });
    expect(await update("download")).toEqual({ update: { state: "offered", version: "1.1.0" } });
    expect(feedReads()).toEqual(["/stable"]);
  });

  it("#3873: a look for an update holds up no change of a setting", async () => {
    const { part } = await app();
    let ask: (request: unknown, answer: (value: unknown) => void) => void = () => {};
    const client = {
      carryAppSettings: (listener: typeof ask) => ((ask = listener), () => {}),
    } as never;
    // The app's one line of changes, held up for good.
    carryOn(client, [part], () => new Promise(() => {}));
    const answer = await new Promise((resolve) => ask({ requestId: "r-1", do: "check" }, resolve));
    expect(answer).toEqual({ update: { state: "offered", version: "1.1.0" } });
  });
});

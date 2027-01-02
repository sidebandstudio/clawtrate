// The build's release date, from the constant the build writes to the engine
// that counts F-010 from it. electron-vite replaces `__CLAWTRATE_RELEASE_DATE__`
// with the build's value; here the same value is a global set before the module
// is loaded, which is what the replaced text evaluates to.

import { join } from "node:path";
import { tempDir } from "./harness.ts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { updateDefines } from "../../packaging/update-defines.ts";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("the build's release date", () => {
  it("is the defined constant, and the production engine counts F-010 from it", async () => {
    const defines = updateDefines({ SOURCE_DATE_EPOCH: "1700000000" }, new Date());
    vi.stubGlobal("__CLAWTRATE_RELEASE_DATE__", JSON.parse(defines.__CLAWTRATE_RELEASE_DATE__!));
    vi.stubGlobal("__CLAWTRATE_UPDATE_FEED__", "https://203.0.113.5/stable");
    vi.resetModules();
    const info = await import("../../src/main/update/build-info.ts");
    expect(info.BUILD_RELEASE_DATE).toBe("2023-11-14T22:13:20.000Z");
    const { UpdateEngine } = await import("../../src/main/update/engine.ts");
    vi.spyOn(UpdateEngine.prototype, "newer", "get").mockReturnValue({
      version: "0.2.0",
      releaseDate: "2023-11-29T00:00:00.000Z",
    });
    const ages: boolean[] = [];
    vi.spyOn(UpdateEngine.prototype, "check").mockImplementationOnce(async function (
      this: InstanceType<typeof UpdateEngine>,
    ) {
      ages.push(
        this.updateRequired(new Date("2023-11-28T22:13:20.000Z")),
        this.updateRequired(new Date("2023-11-28T22:13:20.001Z")),
      );
      return { kind: "not-configured" };
    });
    const dir = tempDir();
    try {
      const service = await info.startDesktopUpdates({
        version: "0.1.0",
        packaged: true,
        platform: "darwin",
        arch: "arm64",
        downloadDir: join(dir.path, "updates"),
        changed: () => {},
        store: { get: async () => null, set: async () => {} },
      });
      await service.check("stable", service.get().revision);
      expect(ages).toEqual([false, true]);
    } finally {
      dir.remove();
      vi.restoreAllMocks();
    }
  });
});

it.each([
  ["darwin", false, "build-not-signed"],
  ["darwin", true, "no-verified-download"],
  ["linux", false, "linux-package"],
  ["freebsd", false, "no-installer-path"],
] as const)(
  "the production %s host with Mac signing %s reports %s",
  async (platform, signed, reason) => {
    vi.stubGlobal("__CLAWTRATE_SIGNED_MAC__", signed);
    const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
    const dir = tempDir();
    try {
      const fake = vi.fn(() => {
        throw Error("unexpected installer");
      });
      const service = await startDesktopUpdates({
        version: "1.0.0",
        packaged: true,
        platform,
        arch: "x64",
        changed() {},
        quitAfterLaunch: fake,
        store: { get: async () => null, set: async () => {} },
        downloadDir: join(dir.path, "updates"),
        ...({ installer: { unavailable: null, inspect: fake, launch: fake } } as object),
      });
      expect(service.get().install).toEqual({ kind: "unavailable-in-this-build", reason });
      expect((await service.restart("absent")).outcome).toBe("stale");
      service.shutdown();
      expect(fake).not.toHaveBeenCalled();
    } finally {
      dir.remove();
    }
  },
);

it("#5730: a signed Mac build that runs from macOS's hidden place downloads nothing by itself", async () => {
  vi.stubGlobal("__CLAWTRATE_SIGNED_MAC__", true);
  const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
  const dir = tempDir();
  try {
    const service = await startDesktopUpdates({
      version: "1.0.0",
      packaged: true,
      platform: "darwin",
      arch: "arm64",
      changed() {},
      store: { get: async () => null, set: async () => {} },
      downloadDir: join(dir.path, "updates"),
      misplaced: "mac-translocated",
    });
    expect(service.get().install).toEqual({
      kind: "unavailable-in-this-build",
      reason: "mac-translocated",
    });
    expect((await service.setBackgroundDownload(true)).outcome).toBe("invalid");
    // The person moved it to Applications while it was open.
    const before = service.get();
    service.misplaced("mac-in-applications");
    expect(service.get()).toMatchObject({
      revision: before.revision + 1,
      state: before.state,
      install: { kind: "unavailable-in-this-build", reason: "mac-in-applications" },
    });
    service.shutdown();
  } finally {
    dir.remove();
  }
});

it.each([
  { tracks: [] },
  { tracks: ["stable"] },
  { tracks: ["nightly"] },
  { tracks: ["stable", "nightly"] },
])("exposes the sources compiled for this build ($tracks)", async ({ tracks }) => {
  const env = {
    CLAWTRATE_UPDATE_FEED_URL: tracks.includes("stable")
      ? "https://stable.invalid/feed"
      : undefined,
    CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: tracks.includes("nightly")
      ? "https://nightly.invalid/feed"
      : undefined,
  };
  for (const [name, value] of Object.entries(updateDefines(env, new Date()))) {
    vi.stubGlobal(name, JSON.parse(value));
  }
  const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
  const dir = tempDir();
  try {
    const service = await startDesktopUpdates({
      version: "0.1.0",
      packaged: true,
      platform: "darwin",
      arch: "arm64",
      downloadDir: join(dir.path, "updates"),
      changed: () => {},
      store: { get: async () => null, set: async () => {} },
    });
    expect(service.get().tracks).toEqual(
      tracks.map((track) => ({ track, source: track + ".invalid" })),
    );
  } finally {
    dir.remove();
  }
});

it.each([undefined, "AB".repeat(32)])(
  "signed Windows x64 keeps Restart unavailable pending the installed trial with or without a pin",
  async (pin) => {
    const flags = updateDefines(
      { WIN_CSC_LINK: "fixture", CLAWTRATE_WINDOWS_UPDATE_CERT_SHA256: pin },
      new Date(),
    );
    vi.stubGlobal("__CLAWTRATE_SIGNED_WINDOWS__", JSON.parse(flags.__CLAWTRATE_SIGNED_WINDOWS__!));
    const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
    const dir = tempDir();
    try {
      const service = await startDesktopUpdates({
        version: "1.0.0",
        packaged: true,
        platform: "win32",
        arch: "x64",
        downloadDir: join(dir.path, "updates"),
        store: { get: async () => null, set: async () => {} },
        changed() {},
        quitAfterLaunch() {},
      });
      expect(service.get().install).toEqual({
        kind: "unavailable-in-this-build",
        reason: "windows-install-pending-trial",
      });
    } finally {
      dir.remove();
    }
  },
);

it("#308: a Windows build signed after packaging keeps Restart unavailable pending the installed trial", async () => {
  const flags = updateDefines({ CLAWTRATE_WINDOWS_SIGNING: "after-packaging" }, new Date());
  vi.stubGlobal("__CLAWTRATE_SIGNED_WINDOWS__", JSON.parse(flags.__CLAWTRATE_SIGNED_WINDOWS__!));
  const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
  const dir = tempDir();
  try {
    const service = await startDesktopUpdates({
      version: "1.0.0",
      packaged: true,
      platform: "win32",
      arch: "x64",
      downloadDir: join(dir.path, "updates"),
      store: { get: async () => null, set: async () => {} },
      changed() {},
      quitAfterLaunch() {},
    });
    expect(service.get().install).toEqual({
      kind: "unavailable-in-this-build",
      reason: "windows-install-pending-trial",
    });
  } finally {
    dir.remove();
  }
});

it("#4005: a packaged unsigned Windows x64 build installs, checking its feed with the release keys", async () => {
  vi.stubGlobal("__CLAWTRATE_NIGHTLY_UPDATE_FEED__", "https://windows.invalid/feed.json");
  const shell = await import("../../src/main/private-update-directory.ts");
  const probe = vi.spyOn(shell, "runUpdatePowerShell").mockResolvedValue({
    stdout: "absent\r\n",
    stderr: "",
  });
  const { UPDATE_KEYS } = await import("../../../../packages/engine/src/update-keys.ts");
  const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
  const { UpdateEngine } = await import("../../src/main/update/engine.ts");
  const keys: unknown[] = [];
  vi.spyOn(UpdateEngine.prototype, "check").mockImplementation(async function (
    this: InstanceType<typeof UpdateEngine>,
  ) {
    keys.push(
      (this as unknown as { options: { signedFeedKeys?: unknown } }).options.signedFeedKeys,
    );
    return { kind: "up-to-date", latest: "1.0.0" };
  });
  const dir = tempDir();
  try {
    for (const packaged of [true, false]) {
      const service = await startDesktopUpdates({
        version: "1.0.0",
        packaged,
        platform: "win32",
        arch: "x64",
        downloadDir: join(dir.path, `updates-${packaged}`),
        store: { get: async () => null, set: async () => {} },
        changed() {},
      });
      expect(service.get().install).toEqual({
        kind: "unavailable-in-this-build",
        reason: packaged ? "no-verified-download" : "build-not-signed",
      });
      await service.check("nightly", service.get().revision);
      service.shutdown();
    }
    // The packaged build checks the feed's signature with the release keys; a development
    // build checks for nothing.
    expect(keys).toEqual([UPDATE_KEYS]);
    expect(probe).toHaveBeenCalledOnce();
  } finally {
    dir.remove();
    vi.restoreAllMocks();
  }
});

it("#6985: a Linux build checks its feed with the release keys and offers no download", async () => {
  vi.stubGlobal("__CLAWTRATE_NIGHTLY_UPDATE_FEED__", "https://linux.invalid/feed.json");
  const { UPDATE_KEYS } = await import("../../../../packages/engine/src/update-keys.ts");
  const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
  const { UpdateEngine } = await import("../../src/main/update/engine.ts");
  const keys: unknown[] = [];
  vi.spyOn(UpdateEngine.prototype, "check").mockImplementation(async function (
    this: InstanceType<typeof UpdateEngine>,
  ) {
    keys.push(
      (this as unknown as { options: { signedFeedKeys?: unknown } }).options.signedFeedKeys,
    );
    return { kind: "available", version: "1.1.0", releaseDate: "2026-12-01T00:00:00.000Z" };
  });
  const dir = tempDir();
  try {
    for (const arch of ["x64", "arm64"])
      for (const packaged of [true, false]) {
        const service = await startDesktopUpdates({
          version: "1.0.0",
          packaged,
          platform: "linux",
          arch,
          downloadDir: join(dir.path, `updates-${arch}-${packaged}`),
          store: { get: async () => null, set: async () => {} },
          changed() {},
        });
        expect(service.get().install).toEqual({
          kind: "unavailable-in-this-build",
          reason: "linux-package",
        });
        await service.check("nightly", service.get().revision);
        const { state } = service.get();
        if (packaged) {
          expect(state).toMatchObject({ kind: "offered", version: "1.1.0" });
          if (state.kind === "offered")
            expect((await service.download(state.offerId)).outcome).toBe("invalid");
        } else expect(state).toMatchObject({ reason: "development-build" });
        expect((await service.setBackgroundDownload(true)).outcome).toBe("invalid");
        service.shutdown();
      }
    // Each packaged build checks the feed's signature with the release keys; a development
    // build checks for nothing.
    expect(keys).toEqual([UPDATE_KEYS, UPDATE_KEYS]);
  } finally {
    dir.remove();
    vi.restoreAllMocks();
  }
});

it.each([
  ["all\r\n", "windows-all-users"],
  ["", "windows-registration-failed"],
  [null, "windows-registration-failed"],
] as const)(
  "#5946: the first update check reads the Windows registration and reports %j as %s",
  async (answer, reason) => {
    vi.stubGlobal("__CLAWTRATE_UPDATE_FEED__", "https://windows.invalid/feed.json");
    const shell = await import("../../src/main/private-update-directory.ts");
    const probe = vi.spyOn(shell, "runUpdatePowerShell");
    if (answer === null) probe.mockRejectedValue(Error("Unreadable registration"));
    else probe.mockResolvedValue({ stdout: answer, stderr: "" });
    const { startDesktopUpdates, WINDOWS_INSTALL_KEY } =
      await import("../../src/main/update/build-info.ts");
    const { UpdateEngine } = await import("../../src/main/update/engine.ts");
    vi.spyOn(UpdateEngine.prototype, "check").mockResolvedValue({
      kind: "failed",
      stage: "check",
      cause: "unreachable",
    });
    const dir = tempDir();
    try {
      const service = await startDesktopUpdates({
        version: "1.0.0",
        packaged: true,
        platform: "win32",
        arch: "x64",
        downloadDir: join(dir.path, "updates"),
        store: { get: async () => null, set: async () => {} },
        changed() {},
      });
      expect(probe).not.toHaveBeenCalled();
      await service.check("stable", service.get().revision);
      const [script, values, timeout, signal] = probe.mock.calls[0]!;
      expect(timeout).toBe(60_000);
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(script).toContain("OpenBaseKey('LocalMachine','Registry64')");
      expect(script).toContain("GetValue('InstallLocation'");
      expect(values.CLAWTRATE_UPDATE_KEY).toBe(WINDOWS_INSTALL_KEY);
      await vi.waitFor(() =>
        expect(service.get().install).toEqual({ kind: "unavailable-in-this-build", reason }),
      );
      if (reason === "windows-all-users")
        expect((await service.setBackgroundDownload(true)).outcome).toBe("invalid");
      service.shutdown();
    } finally {
      dir.remove();
      vi.restoreAllMocks();
    }
  },
);

it("#6079: the updater a build starts gets the pause of this computer's runs", async () => {
  const { startDesktopUpdates } = await import("../../src/main/update/build-info.ts");
  const { DesktopUpdateService } = await import("../../src/main/update/service.ts");
  const start = vi.spyOn(DesktopUpdateService, "start").mockResolvedValue({} as never);
  try {
    const pauseRuns = async () => {};
    const hasRoom = async () => true;
    await startDesktopUpdates({
      version: "1.0.0",
      packaged: true,
      platform: "win32",
      arch: "x64",
      changed() {},
      store: { get: async () => null, set: async () => {} },
      downloadDir: "updates",
      pauseRuns,
      hasRoom,
    });
    expect(start.mock.calls[0]![0].pauseRuns).toBe(pauseRuns);
    expect(start.mock.calls[0]![0].hasRoom).toBe(hasRoom);
  } finally {
    start.mockRestore();
  }
});

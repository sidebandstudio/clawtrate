// F-501 F-502 F-503 F-504 F-505: setting OpenClaw up on this computer
// (docs/design/setup.md §10, §19), against stand-ins only: the downloads are
// served from loopback out of a temporary folder, the installer and
// `openclaw` are scripts of the test's, a stand-in service manager answers
// for launchd or systemd, and every folder is under a temporary home. The
// real install runs only on hosted runners (.github/workflows/setup-install.yml).
//
// Each case below fails without the code it names: the comment beside it
// says what it would catch.

import type { SetupInstall } from "@clawtrate/core";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { rename } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CHECKED_INSTALL_NODE,
  DARWIN_GIT,
  QUIET_DISCOVERY_ARGS,
  commands,
  computerPlace,
  download,
  InstallRefusedError,
  Installer,
  installSupported,
  layout,
  onboardingFacts,
  onHostedRunner,
  patchInstaller,
  readAnswering,
  readInstallerLine,
  readOnboarding,
  readServiceInstall,
  REPLACED_FUNCTIONS,
  rmdirIfSame,
  runsCheckedInstall,
  serviceArgv,
  STATUS_WAIT_MS,
  stagingDir,
  unlinkIfSame,
  type InstallOptions,
} from "../src/setup/install.ts";
import { installTarget, PINS } from "../src/setup/install-pins.ts";
import {
  InstallRunner,
  markedGroupRuns,
  processGroup,
  processStart,
  type GroupMark,
  type InstallRequest,
  type Started,
} from "../src/setup/install-runner.ts";
import { standIn, type StandIn } from "./fixtures/install-stand-in.ts";

let open: StandIn[] = [];
afterEach(async () => {
  await Promise.all(open.map((stand) => stand.close()));
  open = [];
});

async function make(options: Parameters<typeof standIn>[0] = {}): Promise<StandIn> {
  const stand = await standIn(options);
  open.push(stand);
  return stand;
}

const runner = new InstallRunner();

/** An installer for a stand-in; `asked` collects every program it was allowed to start. */
function installer(
  stand: StandIn,
  extra: Partial<InstallOptions> = {},
  asked: InstallRequest[] = [],
): Installer {
  return new Installer({
    place: stand.place,
    pins: stand.pins,
    run: (request, check) => {
      check(request);
      asked.push(request);
      return runner.run(request, check);
    },
    personsApp: false,
    accountHome: homedir(),
    env: {},
    statusWaitMs: 1_000,
    trashSetup: async (bundle) => {
      const trash = join(stand.root, "Trash");
      mkdirSync(trash, { recursive: true });
      await rename(bundle, join(trash, basename(bundle)));
    },
    sleep: (ms) => new Promise((done) => setTimeout(done, Math.min(ms, 50))),
    ...extra,
  });
}

async function runAll(install: Installer) {
  const seen: SetupInstall[] = [];
  const outcome = await install.run((progress) => seen.push(progress));
  return { outcome, seen };
}

const json = (file: string) => JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** Every file under a folder with its bytes: what a refusal must leave exactly as it was. */
function inventory(dir: string): string {
  if (!existsSync(dir)) return "(absent)";
  const out: string[] = [];
  const walk = (at: string) => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    )) {
      const path = join(at, entry.name);
      // A folder is an entry too: an empty one that went is a change.
      if (entry.isDirectory()) {
        out.push(`${path}/`);
        walk(path);
      } else out.push(`${path} ${readFileSync(path, "base64")}`);
    }
  };
  walk(dir);
  return out.join("\n");
}

describe("F-502 F-503 F-504 F-505: the whole way through", () => {
  it("F-502 F-503 F-504 F-505: downloads and checks both files, installs from the checked tarball with the checked Node.js, writes the profile's config, installs its service on its own, and waits for its status", async () => {
    const stand = await make();
    const { outcome, seen } = await runAll(installer(stand));
    expect(outcome).toMatchObject({ ok: true, port: expect.any(Number) });
    const port = (outcome as { port: number }).port;
    expect(port).toBeGreaterThanOrEqual(1024);
    expect(port).not.toBe(18789);

    // The steps in order, and the Node.js line once the installer reported it used the checked one.
    expect(seen.map((step) => step.step)).toEqual([0, 1, 1, 2, 3, 4]);
    expect(seen.at(-1)).toEqual({ step: 4, nodeChecked: true, failure: null });
    expect(stand.requests).toEqual(expect.arrayContaining(["/openclaw.tgz", "/node.tgz"]));

    // Exactly the installer from the checked tarball, with its path as the version (F-503).
    const at = layout(stand.place, stand.pins);
    expect(stand.calls()).toEqual([
      `install-cli --json --runtime-only --npm --version ${at.tarball} --prefix ${stand.place.programDir}`,
      `openclaw ${[
        "--profile clawtrate onboard --non-interactive --accept-risk --auth-choice skip",
        "--gateway-bind loopback --gateway-auth token",
        `--gateway-port ${port} --no-install-daemon --skip-health --skip-skills --json`,
      ].join(" ")}`,
      `openclaw ${QUIET_DISCOVERY_ARGS.join(" ")}`,
      `openclaw --profile clawtrate gateway install --port ${port} --json`,
      "openclaw --profile clawtrate gateway status --json",
    ]);
    // OpenClaw's onboarding service install, the path to its lingering helper, is never asked for.
    expect(stand.marked("linger-reached")).toBe(false);
    // F-504: no provider flag and no model key, in the arguments or the environment.
    expect(stand.calls().join(" ")).not.toMatch(/api-key|--token|anthropic|openai/i);
    // The downloads left staging only once checked; the checked Node.js is where the installer looks.
    expect(readdirSync(stand.appData).sort()).toEqual(["openclaw", "openclaw-install.json"]);
    expect(existsSync(at.tarball) && existsSync(at.nodeTarball)).toBe(true);
    expect(existsSync(join(at.nodeDir, "bin", "node"))).toBe(true);

    // F-505: the clawtrate profile's own service, registered once, for this port, running this install.
    expect(stand.registered()).toEqual([`register clawtrate ${port}`]);
    expect(stand.place.serviceFile).toMatch(/ai\.openclaw\.clawtrate\.plist$/);
    const argv = serviceArgv("darwin", readFileSync(stand.place.serviceFile, "utf8"));
    expect(argv && runsCheckedInstall(argv, stand.place, stand.pins, port)).toBe(true);

    // One id, version, profile and stage in all three records (§10).
    const own = json(stand.place.recordFile);
    expect(own).toMatchObject({
      version: "2026.10.6",
      profile: "clawtrate",
      programDir: stand.place.programDir,
      stateDir: stand.place.stateDir,
      service: "ai.openclaw.clawtrate",
      port,
      stage: "installed",
    });
    // The program folder's record is written once: no stage.
    expect(json(at.record)).toEqual({ id: own.id, version: "2026.10.6", profile: "clawtrate" });
    expect(json(at.owner)).toEqual({ id: own.id });
  });

  it("F-503: npm's configuration is two separate empty files, its own cache in the program folder and the public registry, and nothing else of the person's environment reaches the installer", async () => {
    const stand = await make();
    const before = process.env.CLAWTRATE_TEST_SECRET;
    process.env.CLAWTRATE_TEST_SECRET = "must-not-pass";
    try {
      await runAll(installer(stand));
    } finally {
      if (before === undefined) delete process.env.CLAWTRATE_TEST_SECRET;
      else process.env.CLAWTRATE_TEST_SECRET = before;
    }
    const at = layout(stand.place, stand.pins);
    const env = Object.fromEntries(
      stand
        .installerEnv()
        .map((line) => [line.slice(0, line.indexOf("=")), line.slice(line.indexOf("=") + 1)]),
    );
    expect(env.NPM_CONFIG_USERCONFIG).toBe(at.npmUser);
    expect(env.NPM_CONFIG_GLOBALCONFIG).toBe(at.npmGlobal);
    expect(env.NPM_CONFIG_CACHE).toBe(at.npmCache);
    expect(at.npmCache.startsWith(`${stand.place.programDir}/`)).toBe(true);
    expect(at.npmUser).not.toBe(at.npmGlobal);
    expect(readFileSync(at.npmUser, "utf8")).toBe("");
    expect(readFileSync(at.npmGlobal, "utf8")).toBe("");
    expect(env.npm_config_registry).toBe("https://registry.npmjs.org/");
    // Its temporary files inside the program folder, never a shared one.
    expect(env.TMPDIR).toBe(at.tmp);
    expect(at.tmp.startsWith(`${stand.place.programDir}/`)).toBe(true);
    expect(stand.marked("tmp-elsewhere")).toBe(false);
    expect(env.HOME).toBe(stand.home);
    expect(env.PATH).toBe(
      `${dirname(at.nodeBin)}:${stand.place.programDir}/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    );
    expect(env.CLAWTRATE_TEST_SECRET).toBeUndefined();
    // Only what the install names, and what bash itself sets.
    const named = new Set([
      "HOME",
      "LANG",
      "NO_COLOR",
      "PATH",
      "NPM_CONFIG_USERCONFIG",
      "NPM_CONFIG_GLOBALCONFIG",
      "NPM_CONFIG_CACHE",
      "npm_config_registry",
      "TMPDIR",
    ]);
    const bash = new Set(["PWD", "SHLVL", "_", "OLDPWD"]);
    expect(Object.keys(env).filter((key) => !named.has(key) && !bash.has(key))).toEqual([]);
  });

  it("F-505: on Linux the user manager is asked first, and the service is the profile's own systemd user unit, running this install from a folder whose name has a space", async () => {
    const stand = await make({ platform: "linux" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome.ok).toBe(true);
    const port = (outcome as { port: number }).port;
    expect(stand.manager()[0]).toBe("manager --user show --property=Version --value");
    expect(stand.place.service).toBe("openclaw-gateway-clawtrate.service");
    expect(stand.place.serviceFile).toMatch(
      /\.config\/systemd\/user\/openclaw-gateway-clawtrate\.service$/,
    );
    expect(stand.place.programDir).toContain("App Data");
    const argv = serviceArgv("linux", readFileSync(stand.place.serviceFile, "utf8"));
    expect(argv?.slice(-3)).toEqual(["gateway", "--port", String(port)]);
    expect(argv && runsCheckedInstall(argv, stand.place, stand.pins, port)).toBe(true);
    expect(stand.marked("linger-reached")).toBe(false);
  });
});

describe("F-502 F-503: each failure, named, with what the attempt left", () => {
  it.each(["openclaw", "node"] as const)(
    "F-503: a %s download that doesn't match its fingerprint stops before anything is extracted or run, and the attempt is removed",
    async (wrong) => {
      const stand = await make({ wrong });
      const asked: InstallRequest[] = [];
      const { outcome } = await runAll(installer(stand, {}, asked));
      expect(outcome).toEqual({
        ok: false,
        failure: {
          kind: "fingerprint",
          step: 0,
          exitCode: null,
          classification: null,
          retry: true,
          cleanup: "removed",
        },
      });
      // Nothing was unpacked: extracting before the comparison would show here.
      expect(asked.filter((request) => request.program === stand.place.tar)).toEqual([]);
      expect(stand.calls()).toEqual([]);
      expect(existsSync(stand.place.programDir)).toBe(false);
      expect(existsSync(stand.place.recordFile)).toBe(false);
      expect(existsSync(stand.place.stateDir)).toBe(false);
    },
  );

  it.each([
    ["missing", "download"],
    ["redirect", "download"],
    ["partial", "download"],
    ["short", "download-short"],
  ] as const)(
    "F-502: a download answered %s is named %s, nothing is run, and the attempt is removed",
    async (as, kind) => {
      const stand = await make({ serve: { name: "node", as } });
      const asked: InstallRequest[] = [];
      const { outcome } = await runAll(installer(stand, {}, asked));
      expect(outcome).toMatchObject({
        ok: false,
        failure: { kind, step: 0, retry: true, cleanup: "removed" },
      });
      // A redirect is never followed: the server was asked once for it, and its target, which
      // answers, never.
      expect(stand.requests.filter((path) => path === "/node.tgz")).toHaveLength(1);
      expect(stand.requests.filter((path) => path.startsWith("/redirected-"))).toEqual([]);
      expect(asked.filter((request) => request.program === stand.place.tar)).toEqual([]);
      expect(existsSync(stand.place.programDir)).toBe(false);
    },
  );

  it("F-502: a disk that fills while a download is saved is named as space, not the network", async () => {
    const stand = await make();
    const { outcome } = await runAll(
      installer(stand, { download: async () => ({ ok: false, why: "space" }) }),
    );
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "download-space", step: 0, retry: true, cleanup: "removed" },
    });
    expect(existsSync(stand.place.programDir)).toBe(false);
  });

  it("F-503: when the installer's own Node.js check refuses the checked Node.js, the installer never runs and the attempt is removed", async () => {
    const stand = await make({ scenario: "node-unusable" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "node-not-checked", step: 1, retry: true, cleanup: "removed" },
    });
    expect(stand.calls()).toEqual([]);
    expect(existsSync(stand.place.programDir)).toBe(false);
  });

  it("F-503: when the first Node.js check passes and the installer's own second check fails, the installer ends before its Node.js download", async () => {
    const stand = await make({ scenario: "node-second-check-fails" });
    const { outcome, seen } = await runAll(installer(stand));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "node-not-checked", step: 1, retry: true },
    });
    expect(stand.calls()[0]).toMatch(/^install-cli /);
    // Without the change to the installer's copy, its fallback starts here.
    expect(stand.marked("fallback-fetched")).toBe(false);
    expect(seen.some((step) => step.nodeChecked)).toBe(false);
  });

  it("F-503: an installer whose Node.js step isn't the one this build changes never runs", async () => {
    const stand = await make({ scenario: "installer-unpatchable" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "installer-changed", step: 1, retry: true },
    });
    expect(stand.calls()).toEqual([]);
  });

  it("F-503: an installer that reports starting Node.js itself is stopped at once, and the attempt is removed", async () => {
    const stand = await make({ scenario: "node-start" });
    const started = Date.now();
    const { outcome, seen } = await runAll(installer(stand));
    // The stand-in would sleep 20 s after "start"; it was ended when it said it.
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "node-not-checked", step: 1, retry: true },
    });
    expect(seen.some((step) => step.nodeChecked)).toBe(false);
    expect(stand.calls().filter((line) => line.startsWith("openclaw"))).toEqual([]);
    expect(existsSync(stand.place.programDir)).toBe(false);
  });

  it("F-502: an installer that stops names its exit code, and the attempt is removed", async () => {
    const stand = await make({ scenario: "installer-fails" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toEqual({
      ok: false,
      failure: {
        kind: "installer",
        step: 1,
        exitCode: 1,
        classification: null,
        retry: true,
        cleanup: "removed",
      },
    });
    expect(existsSync(stand.place.programDir)).toBe(false);
  });

  it("F-502: a program the installer left running is ended with it, so nothing appears after the attempt is removed", async () => {
    const stand = await make({ scenario: "descendant" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "installer", cleanup: "removed" },
    });
    expect(existsSync(stand.place.programDir)).toBe(false);
    // The stand-in's descendant would write 3 s after it started.
    await pause(3_500);
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(stand.marked("late")).toBe(false);
  }, 30_000);

  it("F-503: an installed program that isn't the checked tarball's is refused before onboarding", async () => {
    const stand = await make({ scenario: "wrong-program" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "no-program", step: 1, retry: true, cleanup: "removed" },
    });
    expect(stand.calls().filter((line) => line.startsWith("openclaw"))).toEqual([]);
  });

  it.each(["state-before-onboard", "service-before-onboard"] as const)(
    "F-501: a clawtrate profile or service that appears while the installer runs (%s) stops it before onboarding, and is left exactly as it came",
    async (scenario) => {
      const stand = await make({ scenario });
      const { outcome } = await runAll(installer(stand));
      expect(outcome).toMatchObject({
        ok: false,
        failure: { kind: "changed", step: 2, retry: false, cleanup: "removed" },
      });
      expect(stand.calls().filter((line) => line.startsWith("openclaw"))).toEqual([]);
      if (scenario === "state-before-onboard")
        expect(inventory(stand.place.stateDir)).toBe(
          `${join(stand.place.stateDir, "keep-me")} ${Buffer.from("someone's\n").toString("base64")}`,
        );
      else expect(readFileSync(stand.place.serviceFile, "utf8")).toBe("someone's\n");
      expect(stand.registered()).toEqual([]);
      expect(existsSync(stand.place.programDir)).toBe(false);
    },
  );

  it("F-502: onboarding's failure class is kept, and once onboarding has begun nothing is removed and trying again isn't offered", async () => {
    const stand = await make({ scenario: "onboard-fails" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toEqual({
      ok: false,
      failure: {
        kind: "onboard",
        step: 2,
        exitCode: 1,
        classification: "startup-blocked",
        retry: false,
        cleanup: "kept",
      },
    });
    expect(existsSync(stand.place.programDir)).toBe(true);
    expect(json(stand.place.recordFile)).toMatchObject({ stage: "onboarding" });
    expect(await installer(stand).recovery()).toMatchObject({ action: "inspect" });
    // A later install refuses while it is there.
    const again = await runAll(installer(stand));
    expect(again.outcome).toMatchObject({ ok: false, failure: { kind: "exists", step: -1 } });
  });

  it("F-505: if the service install leaves no job or definition, the owned profile is rolled back and retry works", async () => {
    const stand = await make({ scenario: "service-fails" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "service", step: 2, exitCode: 1, retry: true, cleanup: "removed" },
    });
    for (const path of [stand.place.stateDir, stand.place.programDir, stand.place.recordFile])
      expect(existsSync(path)).toBe(false);
    expect(stand.calls().some((line) => line.includes("uninstall"))).toBe(false);
    expect((await runAll(installer(stand))).outcome.ok).toBe(true);
  });

  it("F-505: a replaced profile owner record is kept when service install fails", async () => {
    const stand = await make({ scenario: "service-fails" });
    const owner = layout(stand.place, stand.pins).owner;
    const installed = installer(stand, {
      run: async (request, check) => {
        const result = await runner.run(request, check);
        if (request.args.slice(2, 4).join(" ") === "gateway install") {
          unlinkSync(owner);
          writeFileSync(owner, "another owner", { mode: 0o600 });
        }
        return result;
      },
    });
    expect((await runAll(installed)).outcome).toMatchObject({
      ok: false,
      failure: { kind: "service", retry: false, cleanup: "unproven" },
    });
    expect(readFileSync(owner, "utf8")).toBe("another owner");
    expect(existsSync(stand.place.programDir)).toBe(true);
  });

  it("F-505: a loaded service without a definition prevents rollback", async () => {
    const stand = await make({ scenario: "service-fails" });
    const installed = installer(stand, {
      run: async (request, check) => {
        const result = await runner.run(request, check);
        if (request.args.slice(2, 4).join(" ") === "gateway install")
          writeFileSync(join(stand.home, "stand-in-loaded"), "");
        return result;
      },
    });
    expect((await runAll(installed)).outcome).toMatchObject({
      ok: false,
      failure: { kind: "service", retry: false, cleanup: "unproven" },
    });
    expect(existsSync(stand.place.stateDir)).toBe(true);
    expect(existsSync(stand.place.programDir)).toBe(true);
    expect(await installer(stand).recovery()).toEqual({ action: "inspect", location: "profile" });
  });

  it.each(["continue", "replace"] as const)(
    "F-505: %s can recover after the app quits between onboarding and service installation",
    async (action) => {
      const stand = await make();
      const stop = new AbortController();
      const interrupted = installer(stand, {
        signal: stop.signal,
        run: async (request, check) => {
          const result = await runner.run(request, check);
          if (request.args.includes("onboard")) stop.abort();
          return result;
        },
      });
      expect((await runAll(interrupted)).outcome).toMatchObject({
        ok: false,
        failure: { kind: "service", cleanup: "kept" },
      });
      expect(stand.calls().some((line) => line.includes("gateway install"))).toBe(false);
      const awake = installer(stand);
      const pending = await awake.recovery();
      expect(pending?.action).toBe("replace");
      expect(await awake.run(() => {}, action, pending?.id)).toMatchObject({ ok: true });
      expect(stand.calls().filter((line) => line.includes(" onboard "))).toHaveLength(
        action === "replace" ? 2 : 1,
      );
      expect(stand.requests).toHaveLength(action === "replace" ? 4 : 2);
      expect(await awake.recovery()).toBeNull();
    },
  );

  it.each([false, true])(
    "F-505: Remove and start again preserves added and edited profile files (Trash unavailable: %s)",
    async (unavailable) => {
      const stand = await make();
      const stop = new AbortController();
      const interrupted = installer(stand, {
        signal: stop.signal,
        run: async (request, check) => {
          const result = await runner.run(request, check);
          if (request.args.includes("onboard")) stop.abort();
          return result;
        },
      });
      await runAll(interrupted);
      const config = join(stand.place.stateDir, "openclaw.json");
      const edited = readFileSync(config, "utf8") + "\n";
      writeFileSync(config, edited);
      writeFileSync(join(stand.place.stateDir, "my-notes.txt"), "Please keep this.");
      writeFileSync(join(stand.place.programDir, "program-notes.txt"), "Keep this too.");

      const awake = installer(
        stand,
        unavailable
          ? {
              trashSetup: async () => {
                throw new Error("Trash unavailable");
              },
            }
          : {},
      );
      const pending = await awake.recovery();
      expect(pending?.action).toBe("replace");
      const progress: SetupInstall[] = [];
      const outcome = await awake.run((update) => progress.push(update), "replace", pending?.id);
      if (unavailable) {
        expect(outcome).toMatchObject({ ok: false, failure: { kind: "trash" } });
        expect(readFileSync(config, "utf8")).toBe(edited);
        expect(readFileSync(join(stand.place.stateDir, "my-notes.txt"), "utf8")).toBe(
          "Please keep this.",
        );
        expect(readFileSync(join(stand.place.programDir, "program-notes.txt"), "utf8")).toBe(
          "Keep this too.",
        );
        expect(await awake.recovery()).toEqual(pending);
        expect(await awake.run(() => {}, "continue", pending?.id)).toMatchObject({ ok: true });
      } else {
        expect(outcome).toMatchObject({ ok: true });
        expect(progress).toContainEqual(expect.objectContaining({ foldersTrashed: true }));
        const bundle = join(stand.root, "Trash", "Unfinished OpenClaw setup");
        const saved = join(bundle, "Gateway profile");
        expect(readFileSync(join(bundle, "Program", "program-notes.txt"), "utf8")).toBe(
          "Keep this too.",
        );
        expect(readFileSync(join(saved, "openclaw.json"), "utf8")).toBe(edited);
        expect(readFileSync(join(saved, "my-notes.txt"), "utf8")).toBe("Please keep this.");
        expect(existsSync(join(stand.place.stateDir, "my-notes.txt"))).toBe(false);
        expect(stand.calls().filter((line) => line.includes(" onboard "))).toHaveLength(2);
      }
    },
  );

  it.each(["continue", "replace"] as const)(
    "F-505: %s recovers the folders saved by an interrupted Remove",
    async (action) => {
      const stand = await make();
      const stop = new AbortController();
      const interrupted = installer(stand, {
        signal: stop.signal,
        run: async (request, check) => {
          const result = await runner.run(request, check);
          if (request.args.includes("onboard")) stop.abort();
          return result;
        },
      });
      await runAll(interrupted);
      writeFileSync(join(stand.place.stateDir, "notes.txt"), "keep me");
      const failing = installer(stand, {
        trashSetup: async () => {
          mkdirSync(stand.place.stateDir);
          throw new Error("Trash unavailable");
        },
      });
      const original = await failing.recovery();
      expect(await failing.run(() => {}, "replace", original?.id)).toMatchObject({
        ok: false,
        failure: { kind: "trash" },
      });
      const location = join(
        dirname(stand.place.programDir),
        ".openclaw-removing",
        "Unfinished OpenClaw setup",
      );
      expect(readFileSync(join(location, "Gateway profile", "notes.txt"), "utf8")).toBe("keep me");
      const awake = installer(stand);
      const saved = await awake.recovery();
      expect(saved).toEqual({ id: original?.id, action: "staged", location: "staging" });
      expect(await awake.run(() => {}, "continue", saved?.id)).toMatchObject({
        ok: false,
        failure: { kind: "restore" },
      });
      expect(await awake.recovery()).toEqual(saved);
      // Clear the test's empty obstruction. Clawtrate did not replace it when it rolled back.
      rmdirSync(stand.place.stateDir);
      expect(await awake.run(() => {}, action, saved?.id)).toMatchObject({ ok: true });
      const notes =
        action === "continue"
          ? join(stand.place.stateDir, "notes.txt")
          : join(stand.root, "Trash", "Unfinished OpenClaw setup", "Gateway profile", "notes.txt");
      expect(readFileSync(notes, "utf8")).toBe("keep me");
      expect(existsSync(dirname(location))).toBe(false);
      expect(stand.calls().filter((line) => line.includes(" onboard "))).toHaveLength(
        action === "replace" ? 2 : 1,
      );
    },
  );

  it.each([false, true])(
    "F-505: an interruption after the Trash move can still finish removal (record cleared: %s)",
    async (cleared) => {
      const stand = await make();
      const stop = new AbortController();
      const interrupted = installer(stand, {
        signal: stop.signal,
        run: async (request, check) => {
          const result = await runner.run(request, check);
          if (request.args.includes("onboard")) stop.abort();
          return result;
        },
      });
      await runAll(interrupted);
      const trash = join(stand.root, "Trash");
      mkdirSync(trash);
      const since = installer(stand, {
        trashSetup: async (bundle) => {
          await rename(bundle, join(trash, basename(bundle)));
          throw new Error("interrupted after the move");
        },
      });
      const original = await since.recovery();
      expect(await since.run(() => {}, "replace", original?.id)).toMatchObject({ ok: false });
      if (cleared) unlinkSync(stand.place.recordFile);
      const awake = installer(stand);
      expect(await awake.recovery()).toEqual({
        id: original?.id,
        action: "finish",
        location: "staging",
      });
      expect(await awake.run(() => {}, "continue", original?.id)).toMatchObject({ ok: false });
      expect(await awake.run(() => {}, "replace", original?.id)).toMatchObject({ ok: true });
      expect(existsSync(join(trash, "Unfinished OpenClaw setup", "Program"))).toBe(true);
      expect(existsSync(join(trash, "Unfinished OpenClaw setup", "Gateway profile"))).toBe(true);
      expect(await awake.recovery()).toBeNull();
    },
  );

  it.each([
    "before receipt",
    "empty receipt",
    "before the first move",
    "after restoring",
    "unknown contents",
    "empty receipt, unknown contents",
  ] as const)("F-505: a look handles unfinished removal bookkeeping (%s)", async (window) => {
    const stand = await make();
    const stop = new AbortController();
    const interrupted = installer(stand, {
      signal: stop.signal,
      run: async (request, check) => {
        const result = await runner.run(request, check);
        if (request.args.includes("onboard")) stop.abort();
        return result;
      },
    });
    await runAll(interrupted);
    // Each look is a new installer, as in the app.
    const pending = await installer(stand).recovery();
    const root = join(dirname(stand.place.programDir), ".openclaw-removing");
    const bundle = join(root, "Unfinished OpenClaw setup");
    mkdirSync(root, { mode: 0o700 });
    mkdirSync(bundle, { mode: 0o700 });
    const identity = (path: string) => {
      const { dev, ino } = statSync(path);
      return `${dev}:${ino}`;
    };
    const program = identity(stand.place.programDir);
    const profile = identity(stand.place.stateDir);
    if (window === "after restoring" || window === "before the first move") {
      writeFileSync(
        join(root, "receipt.json"),
        JSON.stringify({
          id: pending?.id,
          record: identity(stand.place.recordFile),
          program,
          marker: identity(join(stand.place.programDir, ".clawtrate-install.json")),
          bundle: identity(bundle),
        }),
        { mode: 0o600 },
      );
      if (window === "after restoring") rmdirSync(bundle);
    } else if (window.endsWith("unknown contents")) {
      writeFileSync(join(bundle, "notes.txt"), "don't touch");
    }
    // Quit after the receipt's exclusive open and before its write: zero bytes.
    if (window.startsWith("empty receipt"))
      writeFileSync(join(root, "receipt.json"), "", { mode: 0o600 });
    const awake = installer(stand);
    const unknown = window.endsWith("unknown contents");
    if (unknown) {
      expect(await awake.recovery()).toEqual({ action: "inspect", location: "staging" });
      expect(await awake.run(() => {}, "continue", pending?.id)).toMatchObject({ ok: false });
      expect(readFileSync(join(bundle, "notes.txt"), "utf8")).toBe("don't touch");
      expect(existsSync(join(root, "receipt.json"))).toBe(window.startsWith("empty receipt"));
    } else {
      expect(await awake.recovery()).toEqual(pending);
      expect(existsSync(root)).toBe(false);
    }
    expect(identity(stand.place.programDir)).toBe(program);
    expect(identity(stand.place.stateDir)).toBe(profile);
    if (!unknown)
      expect(await awake.run(() => {}, "continue", pending?.id)).toMatchObject({ ok: true });
  });

  it("F-505: a removal stopped after its receipt went, before its folder did, starts clean", async () => {
    const stand = await make();
    const stop = new AbortController();
    await runAll(
      installer(stand, {
        signal: stop.signal,
        run: async (request, check) => {
          const result = await runner.run(request, check);
          if (request.args.includes("onboard")) stop.abort();
          return result;
        },
      }),
    );
    // What the Trash move and the record's and receipt's unlinks leave: an empty removal folder.
    const trash = join(stand.root, "Trash");
    mkdirSync(trash, { recursive: true });
    renameSync(stand.place.programDir, join(trash, "program"));
    renameSync(stand.place.stateDir, join(trash, "profile"));
    unlinkSync(stand.place.recordFile);
    const root = join(dirname(stand.place.programDir), ".openclaw-removing");
    mkdirSync(root, { mode: 0o700 });
    const awake = installer(stand);
    expect(await awake.recovery()).toBeNull();
    expect(existsSync(root)).toBe(false);
    // Anything inside keeps it named and left alone.
    mkdirSync(root, { mode: 0o700 });
    writeFileSync(join(root, "notes.txt"), "don't touch");
    expect(await awake.recovery()).toEqual({ action: "inspect", location: "staging" });
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("don't touch");
  });

  it("F-505: an orphaned profile and service are reported and left as they are", async () => {
    const stand = await make();
    mkdirSync(stand.place.stateDir);
    mkdirSync(dirname(stand.place.serviceFile), { recursive: true });
    writeFileSync(join(stand.place.stateDir, "notes.txt"), "existing profile");
    writeFileSync(stand.place.serviceFile, "existing service");
    const awake = installer(stand);
    expect(await awake.recovery()).toEqual({ action: "inspect", location: "profile" });
    expect(await awake.run(() => {}, "replace", "unknown")).toMatchObject({ ok: false });
    expect(readFileSync(join(stand.place.stateDir, "notes.txt"), "utf8")).toBe("existing profile");
    expect(readFileSync(stand.place.serviceFile, "utf8")).toBe("existing service");
  });

  it("F-505: Continue loads an existing owned service without rewriting it", async () => {
    const stand = await make();
    const interrupted = installer(stand, {
      run: async (request, check) => {
        const result = await runner.run(request, check);
        if (request.args.slice(2, 4).join(" ") !== "gateway install") return result;
        unlinkSync(join(stand.home, "stand-in-loaded"));
        return { ...result, exitCode: 1 };
      },
    });
    expect((await runAll(interrupted)).outcome).toMatchObject({
      ok: false,
      failure: { kind: "service", cleanup: "kept" },
    });
    const awake = installer(stand);
    const pending = await awake.recovery();
    expect(pending?.action).toBe("continue");
    expect(await awake.run(() => {}, "replace", pending?.id)).toMatchObject({ ok: false });
    expect(await awake.run(() => {}, "continue", "different-attempt")).toMatchObject({ ok: false });
    expect(await awake.run(() => {}, "continue", pending?.id)).toMatchObject({ ok: true });
    expect(stand.manager().filter((line) => line.includes("bootstrap"))).toHaveLength(1);
    expect(stand.calls().filter((line) => line.includes("gateway install"))).toHaveLength(1);
  });

  it("F-505: on Linux, Continue starts its own unit that is loaded and not running", async () => {
    const stand = await make({ platform: "linux" });
    const interrupted = installer(stand, {
      run: async (request, check) => {
        const result = await runner.run(request, check);
        if (request.args.slice(2, 4).join(" ") !== "gateway install") return result;
        // The unit is written and loaded, and stopped before the app saw it answer.
        writeFileSync(join(stand.home, "stand-in-stopped"), "");
        return { ...result, exitCode: 1 };
      },
    });
    expect((await runAll(interrupted)).outcome).toMatchObject({
      ok: false,
      failure: { kind: "service", cleanup: "kept" },
    });
    const awake = installer(stand);
    const pending = await awake.recovery();
    expect(pending?.action).toBe("continue");
    expect(await awake.run(() => {}, "continue", pending?.id)).toMatchObject({ ok: true });
    expect(stand.manager().filter((line) => line.includes("--user start"))).toHaveLength(1);
    expect(stand.calls().filter((line) => line.includes("gateway install"))).toHaveLength(1);
  });

  it("F-504: the service starts with Bonjour, wide-area discovery and Tailscale exposure off", async () => {
    const stand = await make();
    const checked = installer(stand, {
      run: async (request, check) => {
        if (request.args.slice(2, 4).join(" ") === "gateway install") {
          const profile = json(join(stand.place.stateDir, "openclaw.json"));
          expect(profile).not.toHaveProperty("discovery.wideArea.domain");
          expect(profile).toMatchObject({
            discovery: { mdns: { mode: "off" } },
            gateway: { tailscale: { mode: "off" } },
          });
        }
        return runner.run(request, check);
      },
    });
    expect((await runAll(checked)).outcome.ok).toBe(true);
  });

  it("F-502: on Linux, a session without a reachable user manager stops before anything is downloaded or made", async () => {
    const stand = await make({ scenario: "no-user-manager", platform: "linux" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toEqual({
      ok: false,
      failure: {
        kind: "user-service",
        step: -1,
        exitCode: null,
        classification: null,
        retry: false,
        cleanup: "none",
      },
    });
    expect(stand.requests).toEqual([]);
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(existsSync(stand.place.recordFile)).toBe(false);
  });

  it("F-505: a gateway that first answers after ninety seconds can still finish setup", async () => {
    const stand = await make();
    let clock = 0;
    const budgets: number[] = [];
    const slow = installer(stand, {
      statusWaitMs: STATUS_WAIT_MS,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      run: async (request, check) => {
        if (request.args.slice(2, 4).join(" ") === "gateway status") {
          check(request);
          budgets.push(request.timeoutMs);
          if (clock < 90_000)
            return {
              exitCode: 0,
              stdout: "{}",
              timedOut: false,
              tooLarge: false,
              stopped: false,
              failed: false,
              lingering: false,
            };
        }
        return runner.run(request, check);
      },
    });
    expect((await runAll(slow)).outcome).toMatchObject({ ok: true });
    expect(clock).toBe(90_000);
    expect(budgets[0]).toBe(30_000);
  });

  it("F-502: a gateway that doesn't answer within the wait is named at the last step", async () => {
    const stand = await make({ scenario: "not-answering" });
    // A clock of the test's: each wait moves it, so the retries and the deadline don't depend on speed.
    let clock = 0;
    const { outcome } = await runAll(
      installer(stand, {
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
        statusWaitMs: 5_000,
      }),
    );
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "not-answering", step: 3, retry: false, cleanup: "kept" },
    });
    // At 0, 2 and 4 s. The deadline stops any further query.
    expect(stand.calls().filter((line) => line.endsWith("gateway status --json"))).toHaveLength(3);
  });
});

describe("F-501 F-502: nothing there before, and the narrowed retry", () => {
  it.each([
    ["the profile's state folder", (stand: StandIn) => mkdirSync(stand.place.stateDir)],
    [
      "the profile's service",
      (stand: StandIn) => {
        mkdirSync(join(stand.place.serviceFile, ".."), { recursive: true });
        writeFileSync(stand.place.serviceFile, "someone's");
      },
    ],
    [
      "a program folder without Clawtrate's records",
      (stand: StandIn) => {
        mkdirSync(stand.place.programDir);
        writeFileSync(join(stand.place.programDir, "someone's"), "x");
      },
    ],
    [
      "Clawtrate's record without its program folder",
      (stand: StandIn) => writeFileSync(stand.place.recordFile, '{"id":"x","stage":"installed"}'),
    ],
  ])(
    "F-501: with %s already there it refuses before downloading anything, and leaves everything byte for byte",
    async (_name, plant) => {
      const stand = await make();
      plant(stand);
      const before = [inventory(stand.home), inventory(stand.appData)];
      const { outcome } = await runAll(installer(stand));
      expect(outcome).toEqual({
        ok: false,
        failure: {
          kind: "exists",
          step: -1,
          exitCode: null,
          classification: null,
          retry: false,
          cleanup: "none",
        },
      });
      expect(stand.requests).toEqual([]);
      expect(stand.calls()).toEqual([]);
      const home = inventory(stand.home)
        .split("\n")
        .filter((line) => !line.includes("stand-in-"))
        .join("\n");
      expect([home, inventory(stand.appData)]).toEqual([
        before[0]!
          .split("\n")
          .filter((line) => !line.includes("stand-in-"))
          .join("\n"),
        before[1],
      ]);
    },
  );

  it("F-501: a clawtrate job or unit the service manager has, defined anywhere, is something there", async () => {
    const stand = await make({ scenario: "loaded-elsewhere" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "exists", step: -1 } });
    expect(stand.requests).toEqual([]);
  });

  it("F-501: a place that can't be read is not taken for an empty one", async () => {
    const stand = await make();
    // `Library` as a file: the service file's folder can't be looked into.
    writeFileSync(join(stand.home, "Library"), "not a folder");
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "write", step: -1 } });
    expect(stand.requests).toEqual([]);
  });

  it("F-502: a write of the program folder's record that fails removes only the empty folder this attempt made, and offers Try again", async () => {
    const stand = await make();
    const at = layout(stand.place, stand.pins);
    const full = (file: string, when: "open" | "write") => {
      if (file === at.record && when === "write")
        throw Object.assign(new Error("full"), { code: "ENOSPC" });
    };
    const { outcome } = await runAll(installer(stand, { beforeWrite: full }));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "write", step: -1, retry: true, cleanup: "removed" },
    });
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(existsSync(stand.place.recordFile)).toBe(false);
  });

  it("F-502: a write that fails later, before onboarding, is the same early failure, with the attempt removed", async () => {
    const stand = await make();
    const at = layout(stand.place, stand.pins);
    const full = (file: string, when: "open" | "write") => {
      if (file === at.npmUser && when === "write")
        throw Object.assign(new Error("full"), { code: "ENOSPC" });
    };
    const { outcome } = await runAll(installer(stand, { beforeWrite: full }));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "write", step: 1, retry: true, cleanup: "removed" },
    });
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(existsSync(stand.place.recordFile)).toBe(false);
  });

  it("F-502: an attempt of Clawtrate's that never reached onboarding, left by an earlier run, is proven, offered to the look as not an OpenClaw, removed, and the install goes on", async () => {
    const stand = await make();
    const at = layout(stand.place, stand.pins);
    mkdirSync(join(stand.place.programDir, "bin"), { recursive: true });
    writeFileSync(at.openclaw, "#!/bin/sh\n");
    const record = {
      id: "0c6b1a52-1111-4222-8333-944455556666",
      version: "2026.10.6",
      profile: "clawtrate",
      programDir: stand.place.programDir,
      stateDir: stand.place.stateDir,
      service: stand.place.service,
      port: null,
      stage: "installing",
    };
    writeFileSync(stand.place.recordFile, JSON.stringify(record));
    writeFileSync(
      at.record,
      JSON.stringify({ id: record.id, version: "2026.10.6", profile: "clawtrate" }),
    );
    // Its staging folder, beside the program folder, named by its id.
    mkdirSync(stagingDir(stand.place, record.id));
    writeFileSync(join(stagingDir(stand.place, record.id), "part"), "x");
    const install = installer(stand);
    expect(await install.site()).toBe("leftover");
    expect(await install.leftoverProgram()).toBe(at.openclaw);
    const { outcome } = await runAll(install);
    expect(outcome.ok).toBe(true);
    expect(json(stand.place.recordFile).id).not.toBe(record.id);
    expect(existsSync(stagingDir(stand.place, record.id))).toBe(false);
    expect(readdirSync(stand.appData).sort()).toEqual(["openclaw", "openclaw-install.json"]);
  });

  it("F-502: an attempt whose records disagree on id, version or stage, or that reached onboarding, is never removed", async () => {
    const stand = await make();
    const at = layout(stand.place, stand.pins);
    mkdirSync(stand.place.programDir, { recursive: true });
    const base = {
      id: "a",
      version: "2026.10.6",
      profile: "clawtrate",
      programDir: stand.place.programDir,
      stateDir: stand.place.stateDir,
      stage: "installing",
    };
    const folder = { id: "a", version: "2026.10.6", profile: "clawtrate" };
    const cases: Array<[object, object]> = [
      [{ ...base, stage: "onboarding" }, folder],
      [{ ...base, id: "b" }, folder],
      [base, { ...folder, version: "2026.9.37" }],
      // A folder record with a stage, as an earlier build wrote it.
      [base, { ...folder, stage: "installing" }],
    ];
    for (const [own, there] of cases) {
      writeFileSync(stand.place.recordFile, JSON.stringify(own));
      writeFileSync(at.record, JSON.stringify(there));
      const install = installer(stand);
      expect(await install.site()).toBe("exists");
      expect(await install.leftoverProgram()).toBeNull();
      expect(await install.discard()).toBe(false);
    }
    expect(existsSync(stand.place.programDir)).toBe(true);
  });

  it("F-505: a service command counts as this install's only in the exact shape the pinned writer gives it", async () => {
    const stand = await make();
    const { outcome } = await runAll(installer(stand));
    const port = (outcome as { port: number }).port;
    const at = layout(stand.place, stand.pins);
    const argv = serviceArgv("darwin", readFileSync(stand.place.serviceFile, "utf8"))!;
    const runs = (command: string[], place = stand.place) =>
      runsCheckedInstall(command, place, stand.pins, port);
    expect(runs(argv)).toBe(true);
    expect(runs(argv.filter((arg) => !arg.startsWith("--max-old-space-size")))).toBe(true);
    expect(runs(argv.map((arg) => (arg === String(port) ? String(port + 1) : arg)))).toBe(false);
    expect(runs(argv.map((arg) => (arg === at.installedIndex ? "/elsewhere/index.js" : arg)))).toBe(
      false,
    );
    // Another program first, the old arguments after it: never this install (the review's probe).
    expect(runs(["/usr/bin/true", ...argv])).toBe(false);
    expect(runs([...argv.slice(0, 3), "/usr/bin/true", ...argv.slice(3)])).toBe(false);
    expect(runs([...argv, "--verbose"])).toBe(false);
    // Another wrapper than the profile's own.
    expect(runs(["/bin/sh", "/tmp/wrapper.sh", ...argv.slice(2)])).toBe(false);
    // On Linux: the checked Node.js first, with nothing before it.
    const linux = { ...stand.place, platform: "linux" as const };
    const bare = argv.slice(3);
    expect(runs(bare, linux)).toBe(true);
    expect(runs(["/usr/bin/true", ...bare], linux)).toBe(false);
    expect(runs([bare[0]!, "--inspect", ...bare.slice(1)], linux)).toBe(false);
  });
});

describe("F-501 F-503: what may run, and where", () => {
  it("F-501: a real install refuses to start outside a person's app or a hosted runner, before anything is downloaded", async () => {
    let downloads = 0;
    let runs = 0;
    const place = computerPlace({
      home: "/nonexistent-home",
      appData: "/nonexistent-app-data",
      platform: "darwin",
      target: "darwin-arm64",
      env: {},
    });
    const install = new Installer({
      place,
      pins: PINS,
      run: async () => {
        runs += 1;
        throw new Error("must not run");
      },
      personsApp: false,
      accountHome: homedir(),
      env: {
        CI: "true",
        GITHUB_ACTIONS: "true",
        VITEST: "true",
        RUNNER_ENVIRONMENT: "github-hosted",
      },
      download: async () => {
        downloads += 1;
        return { ok: false, why: "network" };
      },
    });
    await expect(install.run(() => {})).rejects.toBeInstanceOf(InstallRefusedError);
    expect(downloads + runs).toBe(0);
    expect(
      onHostedRunner({ CI: "true", GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted" }),
    ).toBe(true);
    expect(
      onHostedRunner({ CI: "true", GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }),
    ).toBe(false);
    expect(onHostedRunner({ CI: "true" })).toBe(false);
  });

  it("F-501: a stand-in refuses a home outside the system's temporary root, or downloads from anywhere but loopback", async () => {
    const stand = await make();
    const outside = installer(stand, {
      place: { ...stand.place, home: homedir() },
    });
    await expect(outside.run(() => {})).rejects.toBeInstanceOf(InstallRefusedError);
    const remote = installer(stand, {
      pins: {
        ...stand.pins,
        openclaw: { ...stand.pins.openclaw, url: "https://registry.npmjs.org/x.tgz" },
      },
    });
    await expect(remote.run(() => {})).rejects.toBeInstanceOf(InstallRefusedError);
    expect(stand.requests).toEqual([]);
  });

  it("F-503: the runner starts only the install's own commands, for this place", async () => {
    const stand = await make();
    const asked: string[][] = [];
    const install = installer(stand, {
      run: async (request, check) => {
        asked.push([request.program, ...request.args]);
        // The same command with one argument changed is refused before it starts.
        expect(() => check({ ...request, args: [...request.args, "--force"] })).toThrow(
          /doesn't run/,
        );
        expect(() => check({ ...request, program: "/bin/sh" })).toThrow(/doesn't run/);
        check(request);
        return runner.run(request, check);
      },
    });
    const { outcome } = await runAll(install);
    expect(outcome.ok).toBe(true);
    const port = (outcome as { port: number }).port;
    const allowed = commands(stand.place, stand.pins, port).map((command) => [
      command.program,
      ...command.args,
    ]);
    for (const command of asked) expect(allowed).toContainEqual(command);
    const at = layout(stand.place, stand.pins);
    expect(
      asked
        .map((command) => command[0])
        .filter((program) => program !== stand.place.serviceManager),
    ).toEqual([
      "/usr/bin/tar",
      "/usr/bin/tar",
      "/bin/bash",
      "/bin/bash",
      at.openclaw,
      at.openclaw,
      at.openclaw,
      at.openclaw,
    ]);
    // Check the job at preflight, before onboarding, and on both sides of the discovery write.
    expect(asked.filter((command) => command[0] === stand.place.serviceManager)).toHaveLength(4);
  });

  it("F-501: the systems offered are macOS and glibc Linux on arm64 and x64, and nothing else", () => {
    expect(installTarget("darwin", "arm64", false)).toBe("darwin-arm64");
    expect(installTarget("darwin", "x64", false)).toBe("darwin-x64");
    expect(installTarget("linux", "x64", true)).toBe("linux-x64");
    expect(installTarget("linux", "arm64", true)).toBe("linux-arm64");
    expect(installTarget("linux", "x64", false)).toBeNull();
    expect(installTarget("win32", "x64", false)).toBeNull();
    expect(installTarget("freebsd", "x64", false)).toBeNull();
    expect(installTarget("linux", "arm", true)).toBeNull();
  });

  it("F-503: the pins are OpenClaw 2026.11.11's published integrity and Node.js 24.22.1's published SHA-256", () => {
    expect(PINS.version).toBe("2026.11.11");
    expect(PINS.openclaw.url).toBe("https://registry.npmjs.org/openclaw/-/openclaw-2026.11.11.tgz");
    // Written out in full here, from the registry's dist.integrity and nodejs.org's SHASUMS256.txt.
    expect(PINS.openclaw.integrity).toBe(
      "sha512-WtdcNM9j4J65Uv/+0qoy44ydBLno1M2BN5S93kOZ1YYHGBJG9VsHT2TPmx1K1HnzjBbfMfEzL5RjTlRXN3TqTA==",
    );
    expect(PINS.nodeVersion).toBe("24.22.1");
    const published: Record<string, string> = {
      "darwin-arm64": "89c682593d76cd44233fa53b1563264e7de9cbb189cad169135c5b4fadfbc0a7",
      "darwin-x64": "d132557e7ee2b85af08b0c8c34338e65c6430f2238d01f727728ef42dc83b035",
      "linux-arm64": "33c37be234ba8bee041961047b19160f4d7d0f164e8e246f78bdd10feff148b3",
      "linux-x64": "eb6728e77c576a35162c122c45ccadf224d89ff00abc8dae46cc2897c6002d7c",
    };
    expect(Object.keys(PINS.node).sort()).toEqual(Object.keys(published).sort());
    for (const [target, node] of Object.entries(PINS.node)) {
      expect(node.url).toBe(`https://nodejs.org/dist/v24.22.1/node-v24.22.1-${target}.tar.gz`);
      expect(node.sha256).toBe(published[target]);
    }
  });

  it("F-503: the installer's copy replaces its whole Node.js step and temporary folder, only when each is defined once with the checked text", () => {
    const fixture = (name: string) =>
      readFileSync(new URL(`./fixtures/install-cli-6ea542f/${name}.sh`, import.meta.url), "utf8");
    const installNode = fixture("install_node");
    const tmp = fixture("prepare_tmpdir");
    // The fixtures are the pinned text, by the hashes the build checks.
    expect(createHash("sha256").update(installNode).digest("hex")).toBe(
      REPLACED_FUNCTIONS.install_node,
    );
    expect(createHash("sha256").update(tmp).digest("hex")).toBe(REPLACED_FUNCTIONS.prepare_tmpdir);
    const script = `#!/usr/bin/env bash\nbefore() {\n  :\n}\n${installNode}${tmp}after() {\n  :\n}\n`;
    const patched = patchInstaller(script)!;
    expect(patched).toContain(CHECKED_INSTALL_NODE);
    // Nothing of the pinned step's other branches is left: no package manager, system runtime or download.
    for (const word of [
      "install_alpine_node",
      "apk",
      "freebsd",
      "download_file",
      "SHASUMS256",
      "/tmp",
    ])
      expect(patched, word).not.toContain(word);
    expect(patched).toContain("before() {\n  :\n}\n");
    expect(patched).toContain("after() {\n  :\n}\n");
    // Defined twice, changed by a character, or without its end: nothing runs.
    expect(patchInstaller(script + installNode)).toBeNull();
    expect(patchInstaller(script.replace("    return\n", "    return 0\n"))).toBeNull();
    expect(patchInstaller(script.replace("is_musl_linux", "is_musl"))).toBeNull();
    expect(patchInstaller(script.replace("TMPFILES+=", "TMPFILE+="))).toBeNull();
    expect(patchInstaller(`#!/usr/bin/env bash\n${installNode.slice(0, -2)}`)).toBeNull();
    expect(patchInstaller(`#!/usr/bin/env bash\n${installNode}`)).toBeNull();
  });
});

describe("F-504: workspace Git on a Mac", () => {
  it("F-504: the installer, onboarding and service share the checked runtime's Git guard", async () => {
    const stand = await make();
    const asked: InstallRequest[] = [];
    expect((await runAll(installer(stand, {}, asked))).outcome.ok).toBe(true);
    const runtime = dirname(layout(stand.place, stand.pins).nodeBin);
    expect(readFileSync(join(runtime, "git"), "utf8")).toBe(DARWIN_GIT);
    const calls = asked.filter(
      (request) =>
        request.args.includes("--runtime-only") ||
        request.args.includes("onboard") ||
        request.args.slice(2, 4).join(" ") === "gateway install",
    );
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.env.PATH?.split(":")[0]).toBe(runtime);
    expect(serviceArgv("darwin", readFileSync(stand.place.serviceFile, "utf8"))).toContain(
      layout(stand.place, stand.pins).nodeBin,
    );
  });

  it("F-504: Git fails quietly with no developer tools and forwards to real Git when available", async () => {
    const { home } = await make();
    const apple = join(home, "apple-stub");
    const marker = join(home, "called-apple");
    const xcode = join(home, "xcode-select");
    const brew = join(home, "brew-git");
    const developer = join(home, "developer");
    const git = join(home, "git");
    writeFileSync(apple, `#!/bin/sh\n: > '${marker}'\nexit 1\n`, { mode: 0o700 });
    writeFileSync(xcode, "#!/bin/sh\nexit 1\n", { mode: 0o700 });
    writeFileSync(
      git,
      DARWIN_GIT.replaceAll("/usr/bin/git", apple)
        .replaceAll("/usr/bin/xcode-select", xcode)
        .replaceAll("/opt/homebrew/bin/git", brew)
        .replaceAll("/usr/local/bin/git", join(home, "other-git"))
        .replaceAll("$developer" + apple, "$developer/usr/bin/git"),
      { mode: 0o700 },
    );
    const run = () => spawnSync(git, ["--version"], { env: { PATH: home }, encoding: "utf8" });
    expect(run().status).toBe(127);
    expect(existsSync(marker)).toBe(false);
    symlinkSync(apple, brew);
    expect(run().status).toBe(127);
    expect(existsSync(marker)).toBe(false);
    mkdirSync(join(developer, "usr", "bin"), { recursive: true });
    writeFileSync(xcode, `#!/bin/sh\nprintf '%s\n' '${developer}'\n`, { mode: 0o700 });
    writeFileSync(
      join(developer, "usr", "bin", "git"),
      '#!/bin/sh\nprintf "real git %s\n" "$1"\n',
      { mode: 0o700 },
    );
    expect(run()).toMatchObject({ status: 0, stdout: "real git --version\n" });
    expect(existsSync(marker)).toBe(false);
  });
});

describe("F-502 F-503: downloads", () => {
  it("F-503: a download is exactly the pinned URL with status 200 and the declared length, or it has no digest", async () => {
    const dir = (await make()).root;
    const server = createServer((request, response) => {
      if (request.url === "/ok") response.writeHead(200).end("bytes");
      else if (request.url === "/moved") response.writeHead(302, { location: "/ok" }).end();
      else if (request.url === "/range") response.writeHead(206).end("bytes");
      else {
        response.writeHead(200, { "content-length": "100" });
        response.write("bytes", () => response.socket?.destroy());
      }
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    try {
      const get = (path: string, name: string) =>
        download(`${base}${path}`, join(dir, name), "sha256", "hex");
      expect(await get("/ok", "a")).toEqual({
        ok: true,
        digest: createHash("sha256").update("bytes").digest("hex"),
      });
      expect(await get("/moved", "b")).toEqual({ ok: false, why: "network" });
      expect(await get("/range", "c")).toEqual({ ok: false, why: "network" });
      expect(await get("/short", "d")).toEqual({ ok: false, why: "short" });
      // A file it can't create is a write of its own, not the network.
      expect(await get("/ok", "missing-folder/e")).toEqual({ ok: false, why: "write" });
    } finally {
      await new Promise<void>((done) => server.close(() => done()));
    }
  });

  it("F-502: a download that keeps trickling in ends at its total deadline", async () => {
    const dir = (await make()).root;
    // A byte every 50 ms, without end: the stall timer is reset each time and never fires.
    const server = createServer((_request, response) => {
      response.writeHead(200);
      const drip = setInterval(() => response.write("b"), 50);
      response.on("close", () => clearInterval(drip));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/slow`;
    try {
      const result = await Promise.race([
        download(url, join(dir, "slow"), "sha256", "hex", undefined, 400),
        pause(5_000).then(() => "unsettled" as const),
      ]);
      expect(result).toEqual({ ok: false, why: "network" });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    }
  }, 20_000);
});

describe("F-502: the runner ends what it started", () => {
  it("F-502: stopping a program ends its whole process group and waits for it", async () => {
    const stand = await make();
    const marker = join(stand.root, "late");
    const ready = join(stand.root, "ready");
    // The descendant says it runs before it waits to write: a stop of the leader alone fails then.
    const request: InstallRequest = {
      program: "/bin/bash",
      args: ["-c", '( : > "$1"; sleep 1; : > "$2" ) & sleep 30', "x", ready, marker],
      env: { PATH: "/usr/bin:/bin" },
      cwd: stand.root,
      timeoutMs: 60_000,
      maxBytes: 1024,
    };
    const own = new InstallRunner();
    const running = own.run(request, () => {});
    for (let waited = 0; !existsSync(ready); waited += 25) {
      expect(waited, "the descendant runs").toBeLessThan(10_000);
      await pause(25);
    }
    expect(own.running()).toHaveLength(1);
    own.stopAll();
    await running;
    expect(own.running()).toEqual([]);
    await pause(1_500);
    expect(existsSync(marker)).toBe(false);
  }, 30_000);

  it("F-502: once the app quits nothing more starts, and close waits for what runs", async () => {
    const stand = await make();
    const own = new InstallRunner();
    const request: InstallRequest = {
      program: "/bin/sleep",
      args: ["30"],
      env: { PATH: "/usr/bin:/bin" },
      cwd: stand.root,
      timeoutMs: 60_000,
      maxBytes: 1024,
    };
    const running = own.run(request, () => {});
    await pause(100);
    await own.close(5_000);
    expect(own.running()).toEqual([]);
    expect((await running).exitCode).not.toBe(0);
    expect(await own.run(request, () => {})).toMatchObject({ failed: true });
  }, 30_000);
});

describe("F-502 F-503 F-505: reading what the programs print", () => {
  it("F-503: the installer's NDJSON: the Node.js step and done; anything else is ignored", () => {
    let seen = { node: null, done: false, version: null } as Parameters<
      typeof readInstallerLine
    >[0];
    for (const line of [
      "added 345 packages",
      '{"event":"step","name":"node","status":"skip","path":"/p/tools/node-v24.22.1"}',
      "{not json",
      '{"event":"error","message":"x"}',
      '{"event":"done","ok":true,"version":"OpenClaw 2026.10.6 (fe06181)"}',
    ])
      seen = readInstallerLine(seen, line);
    expect(seen).toEqual({ node: "skip", done: true, version: "OpenClaw 2026.10.6 (fe06181)" });
    expect(readInstallerLine(seen, '{"event":"step","name":"node","status":"start"}').node).toBe(
      "start",
    );
  });

  it("F-505: onboarding counts only the profile's config for a loopback gateway on the chosen port with token sign-in, and no service of its own", () => {
    const ok = (gateway: object, installDaemon = false) =>
      JSON.stringify({ ok: true, gateway, installDaemon, skipHealth: true });
    const good = { port: 40001, bind: "loopback", authMode: "token" };
    expect(readOnboarding(ok(good), 40001)).toEqual({ ok: true });
    expect(readOnboarding(ok(good), 40002).ok).toBe(false);
    expect(readOnboarding(ok({ ...good, bind: "lan" }), 40001).ok).toBe(false);
    expect(readOnboarding(ok({ ...good, authMode: "none" }), 40001).ok).toBe(false);
    expect(readOnboarding(ok(good, true), 40001).ok).toBe(false);
    expect(readOnboarding("banner\n" + ok(good), 40001)).toEqual({ ok: true });
    // Printed over several lines, after lines of text.
    const pretty = JSON.stringify(JSON.parse(ok(good)), null, 2);
    expect(readOnboarding(`Config written\n{ not this\n${pretty}\n`, 40001)).toEqual({
      ok: true,
    });
    expect(readOnboarding('{"ok":false,"classification":"not-listening"}', 40001)).toEqual({
      ok: false,
      classification: "not-listening",
    });
    expect(readOnboarding('{"ok":false,"classification":"made-up"}', 40001)).toEqual({
      ok: false,
      classification: null,
    });
  });

  it("F-505: the service install counts only a service it installed and loaded, never one already there", () => {
    expect(
      readServiceInstall(
        '{"ok":true,"action":"install","result":"installed","service":{"loaded":true}}',
      ),
    ).toBe(true);
    expect(readServiceInstall('{"ok":true,"action":"install","result":"already-installed"}')).toBe(
      false,
    );
    expect(
      readServiceInstall(
        '{"ok":true,"action":"install","result":"installed","service":{"loaded":false}}',
      ),
    ).toBe(false);
    expect(readServiceInstall('{"ok":false,"action":"install"}')).toBe(false);
  });

  it("F-505: a service file's command, as launchd and systemd read it", () => {
    const plist = `<plist><dict><key>ProgramArguments</key>\n<array>\n<string>/a b/node</string>\n<string>x&amp;y&lt;z</string>\n</array></dict></plist>`;
    expect(serviceArgv("darwin", plist)).toEqual(["/a b/node", "x&y<z"]);
    const unit = `[Service]\nExecStart="/a b/node" --flag "/c\\"d/entry.js" gateway --port 40001 100%%\n`;
    expect(serviceArgv("linux", unit)).toEqual([
      "/a b/node",
      "--flag",
      '/c"d/entry.js',
      "gateway",
      "--port",
      "40001",
      "100%",
    ]);
    expect(serviceArgv("linux", "ExecStart=a\nExecStart=b\n")).toBeNull();
    expect(serviceArgv("darwin", "<plist/>")).toBeNull();
  });

  it("F-502: the host's log of onboarding names only words it knows, booleans and whether the port was the chosen one", () => {
    const facts = onboardingFacts(
      JSON.stringify({
        ok: false,
        gateway: { port: 40002, bind: "/srv/a-path", authMode: "token" },
        installDaemon: false,
        classification: "a message with a token sk-123",
        secretKey: "x",
      }),
      40001,
    );
    expect(facts).toBe("ok=false port=other bind=other auth=token daemon=false class=other");
    expect(onboardingFacts("not json", 40001)).toBe("json=absent");
  });

  it("F-505: the status counts only an answering gateway of the tested version on the chosen port", () => {
    const status = (rpc: boolean, version: string, port: number) =>
      JSON.stringify({ rpc: { ok: rpc }, gateway: { version, port } });
    expect(readAnswering(status(true, "2026.10.6", 40001), 40001, "2026.10.6")).toBe(true);
    expect(readAnswering(status(false, "2026.10.6", 40001), 40001, "2026.10.6")).toBe(false);
    expect(readAnswering(status(true, "2026.9.37", 40001), 40001, "2026.10.6")).toBe(false);
    expect(readAnswering(status(true, "2026.10.6", 18789), 40001, "2026.10.6")).toBe(false);
  });
});

describe("F-501 F-502 F-503: the review's closing cases", () => {
  it("F-503: on a musl-classified Linux with apk on the path, the installer's package-manager branch is never reached: the checked Node.js is used", async () => {
    const stand = await make({ scenario: "alpine", platform: "linux" });
    const { outcome, seen } = await runAll(installer(stand));
    expect(outcome.ok).toBe(true);
    expect(seen.some((step) => step.nodeChecked)).toBe(true);
    // Without the whole-function replacement the pinned step's Alpine branch runs here.
    expect(stand.marked("package-manager-reached")).toBe(false);
  });

  it("F-503: an installer that can't make its temporary folder in the program folder fails, and never falls back to the shared /tmp", async () => {
    const stand = await make({ scenario: "tmp-unusable" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "installer", step: 1, retry: true, cleanup: "removed" },
    });
    // Without the replaced prepare_tmpdir the pinned one makes a folder under /tmp (here, a marker).
    expect(stand.marked("tmp-fallback")).toBe(false);
    expect(existsSync(join(stand.home, "stand-in-shared-tmp"))).toBe(false);
  });

  it("F-503: the raw downloads arrive in the attempt's own staging folder beside the program folder, and reach it only once both are checked", async () => {
    const stand = await make();
    const id = "7d1f2c3b-0000-4000-8000-000000000001";
    const staged: string[] = [];
    const during: string[][] = [];
    const get: typeof download = async (url, file, ...rest) => {
      staged.push(file);
      const result = await download(url, file, ...rest);
      during.push(readdirSync(stand.place.programDir).sort());
      return result;
    };
    const { outcome } = await runAll(installer(stand, { download: get, newId: () => id }));
    expect(outcome.ok).toBe(true);
    const staging = stagingDir(stand.place, id);
    expect(join(staging, "..")).toBe(stand.appData);
    expect(staged.map((file) => join(file, ".."))).toEqual([staging, staging]);
    // While they were unchecked, the program folder held only its record: no downloads, no staging.
    expect(during).toEqual([[".clawtrate-install.json"], [".clawtrate-install.json"]]);
    expect(existsSync(staging)).toBe(false);
  });

  it("F-501: a clawtrate service present at the check just before its install stops it there: the install is never called, and the service is left as it came", async () => {
    const stand = await make({ scenario: "service-after-onboard" });
    const { outcome } = await runAll(installer(stand));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "changed", step: 2, retry: false, cleanup: "kept" },
    });
    expect(stand.calls().some((line) => line.includes("gateway install"))).toBe(false);
    expect(readFileSync(stand.place.serviceFile, "utf8")).toBe("someone's\n");
    expect(stand.registered()).toEqual([]);
  });

  it.each(["darwin", "linux"] as const)(
    "F-501: on %s a clawtrate service that appears during the service install is detected by reading the definition back, left in place, and said so",
    async (platform) => {
      const stand = await make({ scenario: "service-during-install", platform });
      const lines: string[] = [];
      const { outcome } = await runAll(installer(stand, { log: (line) => lines.push(line) }));
      expect(outcome).toMatchObject({
        ok: false,
        failure: { kind: "service-appeared", step: 2, retry: false, cleanup: "kept" },
      });
      // Left as it is: the other program's definition, and no status asked of it.
      expect(readFileSync(stand.place.serviceFile, "utf8")).toContain("/usr/bin/true");
      expect(stand.calls().some((line) => line.endsWith("gateway status --json"))).toBe(false);
      expect(json(stand.place.recordFile)).toMatchObject({ stage: "onboarded" });
      expect(lines.join("\n")).toMatch(/appeared while it was being installed/);
    },
  );

  it("F-502: a file that appears in the program folder as the attempt makes its record is never touched, nor is the folder", async () => {
    const stand = await make();
    const at = layout(stand.place, stand.pins);
    const plant = (file: string, when: "open" | "write") => {
      if (file === at.record && when === "open") writeFileSync(at.record, "someone's\n");
    };
    const { outcome } = await runAll(installer(stand, { beforeWrite: plant }));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "changed", step: -1, retry: false, cleanup: "unproven" },
    });
    expect(readFileSync(at.record, "utf8")).toBe("someone's\n");
    expect(stand.requests).toEqual([]);
  });

  it("F-502: a write that fails removes only the file it made, by its identity: one put in its place is left", async () => {
    const stand = await make();
    const at = layout(stand.place, stand.pins);
    const swap = (file: string, when: "open" | "write") => {
      if (file !== at.record || when !== "write") return;
      // Another file takes the path, then the write fails.
      unlinkSync(at.record);
      writeFileSync(at.record, "someone's\n");
      throw Object.assign(new Error("full"), { code: "ENOSPC" });
    };
    const { outcome } = await runAll(installer(stand, { beforeWrite: swap }));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "write", step: -1, retry: false, cleanup: "unproven" },
    });
    expect(readFileSync(at.record, "utf8")).toBe("someone's\n");
  });

  it("F-502: a disk that fills as the onboarding stage is written leaves one record at `installing`, and the attempt and its empty state folder are removed", async () => {
    const stand = await make();
    const full = (file: string, when: "open" | "write") => {
      // The stage `onboarding`, as it is written.
      if (file.endsWith(".onboarding.next") && when === "write")
        throw Object.assign(new Error("full"), { code: "ENOSPC" });
    };
    const { outcome } = await runAll(installer(stand, { beforeWrite: full }));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "write", step: 2, retry: true, cleanup: "removed" },
    });
    expect(stand.calls().filter((line) => line.startsWith("openclaw"))).toEqual([]);
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(existsSync(stand.place.recordFile)).toBe(false);
    expect(existsSync(stand.place.stateDir)).toBe(false);
    expect(readdirSync(stand.appData)).toEqual([]);
  });

  it("F-502: an earlier attempt moved aside while the service manager is asked is never removed in its replacement's place", async () => {
    const stand = await make();
    const at = layout(stand.place, stand.pins);
    const id = "0c6b1a52-1111-4222-8333-944455556666";
    mkdirSync(stand.place.programDir);
    writeFileSync(
      stand.place.recordFile,
      JSON.stringify({
        id,
        version: "2026.10.6",
        profile: "clawtrate",
        programDir: stand.place.programDir,
        stateDir: stand.place.stateDir,
        service: stand.place.service,
        port: null,
        stage: "installing",
      }),
    );
    writeFileSync(at.record, JSON.stringify({ id, version: "2026.10.6", profile: "clawtrate" }));
    const aside = join(stand.root, "moved-aside");
    let asked = 0;
    const install = installer(stand, {
      run: async (request, check) => {
        check(request);
        // During the second question to the service manager (the earlier attempt's removal):
        // the attempt is moved aside and someone else's folder and record take its place.
        if (request.program === stand.place.serviceManager && (asked += 1) === 2) {
          renameSync(stand.place.programDir, aside);
          mkdirSync(stand.place.programDir);
          writeFileSync(join(stand.place.programDir, "keep-me"), "someone's\n");
          writeFileSync(stand.place.recordFile, '{"someone":"else"}');
        }
        return runner.run(request, check);
      },
    });
    const { outcome } = await runAll(install);
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "exists", step: -1 } });
    expect(readFileSync(join(stand.place.programDir, "keep-me"), "utf8")).toBe("someone's\n");
    expect(readFileSync(stand.place.recordFile, "utf8")).toBe('{"someone":"else"}');
    expect(existsSync(join(aside, ".clawtrate-install.json"))).toBe(true);
    expect(stand.requests).toEqual([]);
  });

  it("F-502: a quit that came first downloads nothing and makes nothing", async () => {
    const stand = await make();
    const quit = new AbortController();
    quit.abort();
    const writes: string[] = [];
    const { outcome } = await runAll(
      installer(stand, { signal: quit.signal, beforeWrite: (file) => void writes.push(file) }),
    );
    expect(outcome).toMatchObject({ ok: false, failure: { cleanup: "none" } });
    expect(writes).toEqual([]);
    expect(stand.requests).toEqual([]);
    expect(existsSync(stand.place.programDir)).toBe(false);
  });

  it("F-502: a download whose signal was aborted before it started asks nothing and writes nothing", async () => {
    const stand = await make();
    const quit = new AbortController();
    quit.abort();
    const file = join(stand.root, "never");
    const result = await download(stand.pins.openclaw.url, file, "sha512", "base64", quit.signal);
    expect(result).toEqual({ ok: false, why: "network" });
    expect(stand.requests).toEqual([]);
    expect(existsSync(file)).toBe(false);
  });
});

describe("F-502 F-503: the CodeRabbit round's cases", () => {
  it("F-502: a process group that can't be confirmed ended after SIGKILL ends the step in bounded time, and says so", async () => {
    const stand = await make();
    const own = new InstallRunner({ alive: () => true, graceMs: 100, killWaitMs: 300 });
    const started = Date.now();
    const result = await own.run(
      {
        program: "/usr/bin/true",
        args: [],
        env: { PATH: "/usr/bin:/bin" },
        cwd: stand.root,
        timeoutMs: 5_000,
        maxBytes: 1024,
      },
      () => {},
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.lingering).toBe(true);
  }, 20_000);

  it("F-502: a step whose leader survives being stopped still settles, as still running", async () => {
    const stand = await make();
    // The leader is the test's own sleep; its exit and close never reach the runner, as with a
    // leader the kernel can't end. The signals go to that sleep's own group alone.
    const deaf = ((program: string, args: string[], options: object) => {
      const child = nodeSpawn(program, args, options);
      const once = child.once.bind(child);
      child.once = ((event: string, listener: (...args: unknown[]) => void) =>
        event === "exit" || event === "close" ? child : once(event, listener)) as typeof child.once;
      return child;
    }) as unknown as typeof nodeSpawn;
    const own = new InstallRunner({
      spawn: deaf,
      alive: () => true,
      graceMs: 100,
      killWaitMs: 200,
    });
    const result = await Promise.race([
      own.run(
        {
          program: "/bin/sleep",
          args: ["30"],
          env: { PATH: "/usr/bin:/bin" },
          cwd: stand.root,
          timeoutMs: 200,
          maxBytes: 1024,
        },
        () => {},
      ),
      new Promise<"unsettled">((done) => setTimeout(() => done("unsettled"), 4_000)),
    ]);
    expect(result).toMatchObject({ timedOut: true, lingering: true, exitCode: null });
    expect(own.running()).toHaveLength(1);
  }, 20_000);

  it("F-502: a group whose end couldn't be confirmed counts as running until a signal 0 finds it gone", async () => {
    const stand = await make();
    let up = true;
    const own = new InstallRunner({ alive: () => up, graceMs: 100, killWaitMs: 200 });
    expect(own.stillRunning()).toBe(false);
    const result = await own.run(
      {
        program: "/bin/sleep",
        args: ["30"],
        env: { PATH: "/usr/bin:/bin" },
        cwd: stand.root,
        timeoutMs: 200,
        maxBytes: 1024,
      },
      () => {},
    );
    expect(result).toMatchObject({ timedOut: true, lingering: true });
    // What an attempt's record keeps of it: the group's id and its leader's start, read at its start.
    expect(result.group).toEqual({ pgid: expect.any(Number), start: expect.any(String) });
    // Its step is over and the runner no longer tracks it as one; it is still reported.
    for (let waited = 0; own.running().length > 0; waited += 50) {
      expect(waited, "the group's step ends").toBeLessThan(10_000);
      await pause(50);
    }
    expect(own.stillRunning()).toBe(true);
    up = false;
    expect(own.stillRunning()).toBe(false);
  }, 20_000);

  it("F-502: while an earlier attempt's program may still run, Try again moves nothing, and once it ends the leftover goes and setup proceeds", async () => {
    const stand = await make();
    let left = false;
    const programsLeft = () => left;
    const { outcome } = await runAll(
      installer(stand, {
        programsLeft,
        run: async (request, check) => {
          const result = await runner.run(request, check);
          if (!request.args.includes("--runtime-only")) return result;
          left = true;
          return { ...result, lingering: true };
        },
      }),
    );
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "installer", step: 1, retry: false, cleanup: "running" },
    });
    const identity = (path: string) => {
      const { dev, ino } = statSync(path);
      return `${dev}:${ino}`;
    };
    const program = identity(stand.place.programDir);
    const record = identity(stand.place.recordFile);
    // A new attempt, as Try again makes: refused before anything is made or moved.
    expect((await runAll(installer(stand, { programsLeft }))).outcome).toMatchObject({
      ok: false,
      failure: { kind: "running", step: -1, cleanup: "none" },
    });
    expect(identity(stand.place.programDir)).toBe(program);
    expect(identity(stand.place.recordFile)).toBe(record);
    // The earlier group has ended: the leftover is removed and the install goes on.
    left = false;
    expect((await runAll(installer(stand, { programsLeft }))).outcome).toMatchObject({ ok: true });
  });

  it.each(["continue", "replace"] as const)(
    "F-502: while an earlier attempt's program may still run, %s after onboarding moves nothing",
    async (action) => {
      const stand = await make();
      const stop = new AbortController();
      await runAll(
        installer(stand, {
          signal: stop.signal,
          run: async (request, check) => {
            const result = await runner.run(request, check);
            if (request.args.includes("onboard")) stop.abort();
            return result;
          },
        }),
      );
      const pending = await installer(stand).recovery();
      expect(pending).not.toBeNull();
      const held = installer(stand, { programsLeft: () => true });
      expect(await held.run(() => {}, action, pending?.id)).toMatchObject({
        ok: false,
        failure: { kind: "running", step: -1 },
      });
      expect(existsSync(stand.place.stateDir)).toBe(true);
      expect(existsSync(stand.place.programDir)).toBe(true);
      expect(existsSync(stand.place.recordFile)).toBe(true);
      expect(stand.calls().filter((line) => line.includes("gateway install"))).toHaveLength(0);
    },
  );

  it("F-502: an attempt one of whose programs may still be running keeps its files: the cleanup is unproven", async () => {
    const stand = await make({ scenario: "installer-fails" });
    const { outcome } = await runAll(
      installer(stand, {
        run: async (request, check) => {
          check(request);
          const result = await runner.run(request, check);
          return request.args.includes("--runtime-only") ? { ...result, lingering: true } : result;
        },
      }),
    );
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "installer", retry: false, cleanup: "running" },
    });
    expect(existsSync(stand.place.programDir)).toBe(true);
  });

  it("F-502: a step that exits 0 while its process group lives on doesn't lead to onboarding", async () => {
    const stand = await make();
    const { outcome } = await runAll(
      installer(stand, {
        run: async (request, check) => {
          check(request);
          const result = await runner.run(request, check);
          return request.args.includes("--runtime-only") ? { ...result, lingering: true } : result;
        },
      }),
    );
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "installer", step: 1, retry: false, cleanup: "running" },
    });
    expect(stand.calls().some((line) => line.includes("onboard"))).toBe(false);
    expect(existsSync(stand.place.stateDir)).toBe(false);
    expect(existsSync(stand.place.programDir)).toBe(true);
  });

  it("F-502: a status read whose process group outlives it ends setup at once, still running, even when a later read would pass", async () => {
    const stand = await make();
    let statusReads = 0;
    const { outcome } = await runAll(
      installer(stand, {
        run: async (request, check) => {
          const result = await runner.run(request, check);
          if (!request.args.includes("status")) return result;
          statusReads += 1;
          return statusReads === 1 ? { ...result, lingering: true } : result;
        },
      }),
    );
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "not-answering", step: 3, retry: false, cleanup: "running" },
    });
    expect(statusReads).toBe(1);
    // Nothing says setup finished, and the attempt's files are where they were.
    expect(json(stand.place.recordFile)).toMatchObject({ stage: "onboarded" });
    expect(existsSync(stand.place.programDir)).toBe(true);
    expect(existsSync(stand.place.stateDir)).toBe(true);
  });

  describe("after the app restarts, a group an earlier attempt left may still run (r4726579205)", () => {
    /** The stamp `processStart` reads for a process of the test's own. */
    const stampOf = async (pid: number) => {
      const found = await processStart(pid);
      if (typeof found !== "object") throw new Error(`no start for ${pid}: ${found}`);
      return found.start;
    };
    /** A process of the test's own, leading its own group: the earlier attempt's survivor. */
    const survivor = () => nodeSpawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" });
    /** The earlier app process: its installer step's group outlives the step, as `mark`. */
    async function earlier(stand: StandIn, mark: GroupMark) {
      const { outcome } = await runAll(
        installer(stand, {
          run: async (request, check) => {
            const result = await runner.run(request, check);
            return request.args.includes("--runtime-only")
              ? { ...result, lingering: true, group: mark }
              : result;
          },
        }),
      );
      expect(outcome).toMatchObject({
        ok: false,
        failure: { kind: "installer", cleanup: "running" },
      });
      expect(json(stand.place.recordFile)).toMatchObject({ stage: "installing", groups: [mark] });
    }

    it("F-502: with the group alive, a new app process moves nothing and says it is still running", async () => {
      const stand = await make();
      const left = survivor();
      try {
        const mark = { pgid: left.pid!, start: await stampOf(left.pid!) };
        await earlier(stand, mark);
        const where = () => {
          const { dev, ino } = statSync(stand.place.programDir);
          return `${dev}:${ino} ${readFileSync(stand.place.recordFile, "utf8")}`;
        };
        const before = where();
        // A new installer knows nothing of the earlier runner: only the record.
        const after = installer(stand);
        expect(await after.running()).toBe(true);
        expect((await runAll(after)).outcome).toMatchObject({
          ok: false,
          failure: { kind: "running", step: -1, cleanup: "none" },
        });
        expect(where()).toBe(before);
      } finally {
        left.kill("SIGKILL");
      }
    });

    it("F-502: with the group gone, a new app process clears the earlier attempt and sets up", async () => {
      const stand = await make();
      const left = survivor();
      const mark = { pgid: left.pid!, start: await stampOf(left.pid!) };
      await earlier(stand, mark);
      const gone = new Promise((done) => left.once("exit", done));
      left.kill("SIGKILL");
      await gone;
      const after = installer(stand);
      expect(await after.running()).toBe(false);
      expect((await runAll(after)).outcome).toMatchObject({ ok: true });
      expect(json(stand.place.recordFile)).toMatchObject({ stage: "installed" });
      expect(json(stand.place.recordFile).groups).toBeUndefined();
    });

    it("F-502: when the recorded number belongs to another process now, nothing is sent to it and setup goes on", async () => {
      const stand = await make();
      const other = survivor();
      const kills = vi.spyOn(process, "kill");
      try {
        // The recorded leader started at another time: this process only has its number.
        const now = await stampOf(other.pid!);
        await earlier(stand, { pgid: other.pid!, start: `${now.slice(0, now.indexOf(":"))}:0` });
        expect((await runAll(installer(stand))).outcome).toMatchObject({ ok: true });
        const sent = kills.mock.calls.filter(([pid]) => Math.abs(pid) === other.pid);
        expect(sent).toEqual([]);
        expect(other.exitCode).toBeNull();
        expect(other.signalCode).toBeNull();
      } finally {
        kills.mockRestore();
        other.kill("SIGKILL");
      }
    });

    it("F-502: a group that outlives a step of Continue is kept in the record, so after a restart nothing moves", async () => {
      const stand = await make();
      const stop = new AbortController();
      // An earlier app process quit just after onboarding: the checkpoint Continue resumes.
      await runAll(
        installer(stand, {
          signal: stop.signal,
          run: async (request, check) => {
            const result = await runner.run(request, check);
            if (request.args.includes("onboard")) stop.abort();
            return result;
          },
        }),
      );
      const pending = await installer(stand).recovery();
      expect(pending).toMatchObject({ action: "replace" });
      const left = survivor();
      try {
        const mark = { pgid: left.pid!, start: await stampOf(left.pid!) };
        // This app process: Continue's status read outlives itself.
        const resumed = installer(stand, {
          run: async (request, check) => {
            const result = await runner.run(request, check);
            return request.args.includes("status")
              ? { ...result, lingering: true, group: mark }
              : result;
          },
        });
        expect(await resumed.run(() => {}, "continue", pending!.id)).toMatchObject({
          ok: false,
          failure: { kind: "not-answering", step: 3, cleanup: "running" },
        });
        // Without the fix: no `groups`, and the next app process could continue over it.
        expect(json(stand.place.recordFile)).toMatchObject({ stage: "onboarded", groups: [mark] });
        const reopened = installer(stand);
        expect(await reopened.running()).toBe(true);
        const installs = stand.calls().filter((line) => line.includes("gateway install")).length;
        expect(await reopened.run(() => {}, "continue", pending!.id)).toMatchObject({
          ok: false,
          failure: { kind: "running", step: -1 },
        });
        expect(stand.calls().filter((line) => line.includes("gateway install"))).toHaveLength(
          installs,
        );
        expect(existsSync(stand.place.stateDir)).toBe(true);
        expect(existsSync(stand.place.programDir)).toBe(true);
      } finally {
        left.kill("SIGKILL");
      }
    });

    it("F-502: a group that can't be written into the record stops setup as a write failure, not one to go on from", async () => {
      const stand = await make();
      let lingered = false;
      const { outcome } = await runAll(
        installer(stand, {
          run: async (request, check) => {
            const result = await runner.run(request, check);
            if (!request.args.includes("--runtime-only")) return result;
            lingered = true;
            return { ...result, lingering: true, group: { pgid: 999_999, start: "utc:x" } };
          },
          // The disk is full by the time the group's record is written.
          beforeWrite: (path) => {
            if (lingered && path.startsWith(`${stand.place.recordFile}.`))
              throw Object.assign(new Error("no space left"), { code: "ENOSPC" });
          },
        }),
      );
      expect(outcome).toMatchObject({
        ok: false,
        failure: { kind: "write", step: 1, retry: false, cleanup: "running" },
      });
      expect(json(stand.place.recordFile).groups).toBeUndefined();
    });
  });

  describe("telling one process from a later one with its number (macOS stamps)", () => {
    const script = (stand: StandIn, name: string, body: string) => {
      const file = join(stand.root, name);
      writeFileSync(file, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
      return file;
    };
    const zoned = (pid: number, zone: string) =>
      execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], {
        env: { PATH: "/usr/bin:/bin", LC_ALL: "C", TZ: zone },
        encoding: "utf8",
      }).trim();

    it.skipIf(process.platform !== "darwin")(
      "F-502: a process's stamp is its start in UTC, the same whatever the time zone",
      async () => {
        const left = nodeSpawn("/bin/sleep", ["30"], { detached: true, stdio: "ignore" });
        const zone = process.env.TZ;
        try {
          const stamps = [];
          for (const each of ["UTC", "America/New_York", "Pacific/Kiritimati"]) {
            process.env.TZ = each;
            stamps.push(await processStart(left.pid!));
          }
          expect(new Set(stamps.map((each) => JSON.stringify(each))).size).toBe(1);
          // Without UTC: the system's own zone, which a change of zone moves.
          expect(stamps[0]).toEqual({ start: `utc:${zoned(left.pid!, "UTC0")}` });
          expect(zoned(left.pid!, "Pacific/Kiritimati")).not.toBe(zoned(left.pid!, "UTC0"));
        } finally {
          if (zone === undefined) delete process.env.TZ;
          else process.env.TZ = zone;
          left.kill("SIGKILL");
        }
      },
    );

    it("F-502: a lookup that fails or times out is not known, never ended, and holds", async () => {
      const stand = await make();
      const failing = script(stand, "ps-fails", "exit 2");
      const slow = script(stand, "ps-slow", "exec /bin/sleep 5");
      const how = { platform: "darwin" as const, timeoutMs: 300 };
      expect(await processStart(process.pid, { ...how, ps: failing })).toBe("unknown");
      expect(await processStart(process.pid, { ...how, ps: slow })).toBe("unknown");
      // No process with the number: `ps` exits 1 and prints nothing.
      const none = script(stand, "ps-none", "exit 1");
      expect(await processStart(process.pid, { ...how, ps: none })).toBe("absent");
      const asked: number[] = [];
      const alive = (pgid: number) => (asked.push(pgid), false);
      const mark = { pgid: 4242, start: "utc:Sat Nov 28 15:00:00 2026" };
      expect(await markedGroupRuns(mark, async () => "unknown", alive)).toBe(true);
      // Nothing is asked of the group on a lookup that wasn't answered.
      expect(asked).toEqual([]);
    });

    it("F-502: a stamp written before stamps were in UTC proves nothing: it holds, and isn't taken for another process", async () => {
      const alive = () => false;
      const now = async (): Promise<Started> => ({ start: "utc:Sat Nov 28 15:00:00 2026" });
      // A local-time stamp from before this form: no `utc:` or `ticks:` prefix.
      const older = { pgid: 4242, start: "Sat Nov 28 10:00:00 2026" };
      expect(await markedGroupRuns(older, now, alive)).toBe(true);
      // A stamp of this form for another start is another process.
      const other = { pgid: 4242, start: "utc:Sat Nov 28 09:00:00 2026" };
      expect(await markedGroupRuns(other, now, alive)).toBe(false);
      expect(
        await markedGroupRuns({ pgid: 4242, start: "utc:Sat Nov 28 15:00:00 2026" }, now, alive),
      ).toBe(true);
    });

    it("F-502: the runner sends no signal to a number its leader no longer holds", async () => {
      const stand = await make();
      const children: ReturnType<typeof nodeSpawn>[] = [];
      const spawn = ((program: string, args: string[], options: object) => {
        const child = nodeSpawn(program, args, options);
        children.push(child);
        return child;
      }) as unknown as typeof nodeSpawn;
      // The leader's start as read when it began, then another process's at every later read.
      let reads = 0;
      const identify = async (): Promise<Started> => ({ start: `utc:read ${++reads}` });
      const own = new InstallRunner({ spawn, identify, graceMs: 100, killWaitMs: 200 });
      const kills = vi.spyOn(process, "kill");
      try {
        const step = own.run(
          {
            program: "/bin/sleep",
            args: ["30"],
            env: { PATH: "/usr/bin:/bin" },
            cwd: stand.root,
            timeoutMs: 200,
            maxBytes: 1024,
          },
          () => {},
        );
        // Past the step's limit and the end it asks for.
        for (let waited = 0; reads < 2; waited += 50) {
          expect(waited, "the end looks the leader up again").toBeLessThan(10_000);
          await pause(50);
        }
        await pause(500);
        const pid = children[0]!.pid!;
        const sent = kills.mock.calls.filter(
          ([target, signal]) => Math.abs(target) === pid && signal !== 0 && signal !== undefined,
        );
        // Without the check: SIGTERM to the group's number.
        expect(sent).toEqual([]);
        // The test ends its own child, by its handle, and the step settles.
        children[0]!.kill("SIGKILL");
        await step;
      } finally {
        kills.mockRestore();
        for (const child of children) child.kill("SIGKILL");
      }
    }, 20_000);

    it("F-502: `ps` exiting 1 with a message of its own is not known; only its silent answer is no process", async () => {
      const stand = await make();
      const how = { platform: "darwin" as const, timeoutMs: 2_000 };
      // What `ps` prints when it can't read the process table, with exit 1 and nothing on stdout.
      const failing = script(
        stand,
        "ps-message",
        "echo 'ps: sysctl: Cannot allocate memory' >&2\nexit 1",
      );
      // Without the rule: taken as no process, and the group is asked with signal 0.
      expect(await processStart(process.pid, { ...how, ps: failing })).toBe("unknown");
      expect(
        await processStart(process.pid, { ...how, ps: script(stand, "ps-none", "exit 1") }),
      ).toBe("absent");
    });

    it("F-502: on Linux, a read of the process's start that misses its deadline is not known (r4727709659)", async () => {
      const how = { platform: "linux" as const, timeoutMs: 100 };
      const stat = "4242 (sleep) S 1 4242 4242 0 -1 4194560 0 0 0 0 0 0 0 0 20 0 1 0 987654 0 0";
      expect(await processStart(4242, { ...how, readStat: async () => stat })).toEqual({
        start: "ticks:987654",
      });
      expect(await processGroup(4242, { ...how, readStat: async () => stat })).toBe(4242);
      const gone = Object.assign(new Error("no such file"), { code: "ENOENT" });
      expect(await processStart(4242, { ...how, readStat: () => Promise.reject(gone) })).toBe(
        "absent",
      );
      // A read that never ends: without the deadline, this never answers.
      const stalled = processStart(4242, { ...how, readStat: () => new Promise<string>(() => {}) });
      const late = pause(2_000).then(() => "no answer");
      expect(await Promise.race([stalled, late])).toBe("unknown");
    });

    it("F-502: the runner sends no signal when its leader can't be looked up just before it (r4728102027)", async () => {
      const stand = await make();
      const children: ReturnType<typeof nodeSpawn>[] = [];
      const spawn = ((program: string, args: string[], options: object) => {
        const child = nodeSpawn(program, args, options);
        children.push(child);
        return child;
      }) as unknown as typeof nodeSpawn;
      // Its start when it began; no answer at every later lookup.
      let reads = 0;
      const identify = async (): Promise<Started> =>
        ++reads === 1 ? { start: "utc:first" } : "unknown";
      const own = new InstallRunner({ spawn, identify, graceMs: 100, killWaitMs: 200 });
      const kills = vi.spyOn(process, "kill");
      try {
        const result = await own.run(
          {
            program: "/bin/sleep",
            args: ["30"],
            env: { PATH: "/usr/bin:/bin" },
            cwd: stand.root,
            timeoutMs: 200,
            maxBytes: 1024,
          },
          () => {},
        );
        const pid = children[0]!.pid!;
        const sent = kills.mock.calls.filter(
          ([target, signal]) => target === -pid && signal !== 0 && signal !== undefined,
        );
        // Without the fix: SIGTERM, then SIGKILL, to a number no lookup vouched for.
        expect(sent).toEqual([]);
        expect(result).toMatchObject({ lingering: true, group: { pgid: pid, start: "utc:first" } });
        kills.mockRestore();
        process.kill(-pid, "SIGKILL");
      } finally {
        kills.mockRestore();
        for (const child of children) child.kill("SIGKILL");
      }
    }, 20_000);

    it("F-502: the runner looks its leader up again before SIGKILL too, and sends nothing once the number is another's", async () => {
      const stand = await make();
      const children: ReturnType<typeof nodeSpawn>[] = [];
      const spawn = ((program: string, args: string[], options: object) => {
        const child = nodeSpawn(program, args, options);
        children.push(child);
        return child;
      }) as unknown as typeof nodeSpawn;
      // The same start when it began and before SIGTERM; another process's before SIGKILL.
      let reads = 0;
      const identify = async (): Promise<Started> => ({
        start: ++reads <= 2 ? "utc:first" : "utc:another",
      });
      const own = new InstallRunner({ spawn, identify, graceMs: 100, killWaitMs: 200 });
      const kills = vi.spyOn(process, "kill");
      try {
        const step = own.run(
          {
            program: "/bin/sh",
            // A group that ignores SIGTERM, so the end reaches its SIGKILL.
            args: ["-c", "trap '' TERM; /bin/sleep 30"],
            env: { PATH: "/usr/bin:/bin" },
            cwd: stand.root,
            timeoutMs: 200,
            maxBytes: 1024,
          },
          () => {},
        );
        for (let waited = 0; reads < 3; waited += 50) {
          expect(waited, "the end looks the leader up before SIGKILL").toBeLessThan(10_000);
          await pause(50);
        }
        await pause(300);
        const pid = children[0]!.pid!;
        const sent = kills.mock.calls
          .filter(([target, signal]) => target === -pid && signal !== 0 && signal !== undefined)
          .map(([, signal]) => signal);
        // SIGTERM while the number was the leader's; without the second check, SIGKILL too.
        expect(sent).toEqual(["SIGTERM"]);
        kills.mockRestore();
        // The test ends its own child's group, by its number, and the step settles.
        process.kill(-pid, "SIGKILL");
        await step;
      } finally {
        kills.mockRestore();
        for (const child of children) child.kill("SIGKILL");
      }
    }, 20_000);
  });

  describe("the record holds before each command, and what it keeps is read whole (r4727709665)", () => {
    /** A process of the test's own, leading its own group: a step's survivor. */
    const survivor = () => nodeSpawn("/bin/sleep", ["60"], { detached: true, stdio: "ignore" });
    const full = () => Object.assign(new Error("no space left"), { code: "ENOSPC" });
    /** An earlier app process that quit just after onboarding: the checkpoint Continue resumes. */
    async function onboardedThenQuit(
      stand: StandIn,
      before: (request: InstallRequest) => void = () => {},
    ) {
      const stop = new AbortController();
      await runAll(
        installer(stand, {
          signal: stop.signal,
          run: async (request, check) => {
            before(request);
            const result = await runner.run(request, check);
            if (request.args.includes("onboard")) stop.abort();
            return result;
          },
        }),
      );
      const pending = await installer(stand).recovery();
      expect(pending).toMatchObject({ action: "replace" });
      return pending!.id!;
    }

    it("F-502: when Continue's group can't be written into the record, the hold stays: after a restart Continue is refused and nothing moves", async () => {
      const stand = await make();
      const id = await onboardedThenQuit(stand);
      const left = survivor();
      try {
        let lingered = false;
        const resumed = installer(stand, {
          run: async (request, check) => {
            const result = await runner.run(request, check);
            if (!request.args.includes("status")) return result;
            lingered = true;
            return { ...result, lingering: true, group: { pgid: left.pid!, start: "utc:x" } };
          },
          // The disk is full by the time the group's mark is written.
          beforeWrite: (path) => {
            if (lingered && path.endsWith(".kept.next")) throw full();
          },
        });
        expect(await resumed.run(() => {}, "continue", id)).toMatchObject({
          ok: false,
          failure: { kind: "write", step: 3, retry: false, cleanup: "running" },
        });
        // Without the hold: a valid `onboarded` record with no group, and Continue goes on.
        expect(json(stand.place.recordFile)).toMatchObject({ stage: "onboarded", hold: true });
        const reopened = installer(stand);
        expect(await reopened.running()).toBe(true);
        // The record alone still proves the checkpoint: only the hold stops Continue.
        expect(await installer(stand).recovery()).toMatchObject({ id, action: "continue" });
        const installs = stand.calls().filter((line) => line.includes("gateway install")).length;
        expect(await reopened.run(() => {}, "continue", id)).toMatchObject({
          ok: false,
          failure: { kind: "running", step: -1 },
        });
        expect(stand.calls().filter((line) => line.includes("gateway install"))).toHaveLength(
          installs,
        );
        expect(existsSync(stand.place.stateDir)).toBe(true);
        expect(existsSync(stand.place.programDir)).toBe(true);
      } finally {
        left.kill("SIGKILL");
      }
    });

    it("F-502: a command whose hold can't be written is never started, and setup stops as a write failure", async () => {
      const stand = await make();
      const { outcome } = await runAll(
        installer(stand, {
          beforeWrite: (path) => {
            if (path.endsWith(".onboarding.kept.next")) throw full();
          },
        }),
      );
      expect(outcome).toMatchObject({ ok: false, failure: { kind: "write", step: 2 } });
      // Without the rule: onboarding runs with nothing in the record to say so.
      expect(stand.calls().filter((line) => line.includes("onboard"))).toEqual([]);
      expect(existsSync(stand.place.recordFile)).toBe(false);
    });

    it("F-502: a command that ends cleanly leaves no hold and no group, and Continue goes on as before", async () => {
      const stand = await make();
      const during: Record<string, unknown>[] = [];
      const id = await onboardedThenQuit(stand, (request) => {
        if (request.args.includes("onboard")) during.push(json(stand.place.recordFile));
      });
      // While onboarding ran, the record held; once it ended, nothing is left of it.
      expect(during).toMatchObject([{ stage: "onboarding", hold: true }]);
      const record = json(stand.place.recordFile);
      expect(record).toMatchObject({ stage: "onboarded" });
      expect(record.hold).toBeUndefined();
      expect(record.groups).toBeUndefined();
      expect(await installer(stand).run(() => {}, "continue", id)).toMatchObject({ ok: true });
      const done = json(stand.place.recordFile);
      expect(done).toMatchObject({ stage: "installed" });
      expect(done.hold).toBeUndefined();
      expect(done.groups).toBeUndefined();
    });

    it("F-502: a run whose last command ends cleanly, with no stage written after it, leaves no hold", async () => {
      const stand = await make({ scenario: "not-answering" });
      let clock = 0;
      const { outcome } = await runAll(
        installer(stand, {
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
          statusWaitMs: 5_000,
        }),
      );
      expect(outcome).toMatchObject({ ok: false, failure: { kind: "not-answering", step: 3 } });
      // Without the rule: the last status read's hold stays, and setup is held for good.
      expect(json(stand.place.recordFile).hold).toBeUndefined();
      expect(await installer(stand).running()).toBe(false);
    });

    it("F-502: a look's check of the service manager at a saved checkpoint is held in the record before it starts (r4728102029)", async () => {
      const stand = await make();
      await onboardedThenQuit(stand);
      const left = survivor();
      try {
        const start = await processStart(left.pid!);
        if (typeof start !== "object") throw new Error(`no start: ${start}`);
        const mark = { pgid: left.pid!, start: start.start };
        // After a reopen: the look's check outlives itself.
        const look = installer(stand, {
          run: async (request, check) => {
            const result = await runner.run(request, check);
            return request.program === stand.place.serviceManager
              ? { ...result, lingering: true, group: mark }
              : result;
          },
        });
        await look.recovery();
        // Without the fix: no checkpoint to write to, and the next app process knows nothing.
        expect(json(stand.place.recordFile)).toMatchObject({ stage: "onboarded", groups: [mark] });
        expect(await installer(stand).running()).toBe(true);
      } finally {
        left.kill("SIGKILL");
      }
    });

    it("F-502: when that check's hold can't be written, the check isn't run and nothing is offered", async () => {
      const stand = await make();
      await onboardedThenQuit(stand);
      const asked: InstallRequest[] = [];
      const look = installer(
        stand,
        {
          beforeWrite: (path) => {
            if (path.endsWith(".kept.next")) throw full();
          },
        },
        asked,
      );
      const recovery = await look.recovery();
      expect(asked.filter((request) => request.program === stand.place.serviceManager)).toEqual([]);
      expect(recovery?.action).not.toBe("replace");
      expect(recovery?.action).not.toBe("continue");
    });

    for (const [state, text] of [
      ["empty", () => ""],
      ["cut off", () => '{"id":"'],
      [
        "whole but not moved into place",
        (record: Record<string, unknown>) => JSON.stringify({ ...record, hold: true }),
      ],
    ] as const)
      it(`F-502: a scratch file left ${state} by a write that was stopped is replaced, and never holds by itself (r4728102040)`, async () => {
        const stand = await make();
        const id = await onboardedThenQuit(stand);
        const left = `${stand.place.recordFile}.${id}.onboarded.kept.next`;
        writeFileSync(left, text(json(stand.place.recordFile)), { mode: 0o600 });
        expect(await installer(stand).running()).toBe(false);
        // Without the fix: every hold write finds the file there, and Continue never goes on.
        expect(await installer(stand).run(() => {}, "continue", id)).toMatchObject({ ok: true });
        expect(existsSync(left)).toBe(false);
      });

    it("F-502: with such a scratch file left, a recorded group that still runs still refuses Continue", async () => {
      const stand = await make();
      const id = await onboardedThenQuit(stand);
      const live = survivor();
      try {
        const record = json(stand.place.recordFile);
        const start = await processStart(live.pid!);
        if (typeof start !== "object") throw new Error(`no start: ${start}`);
        writeFileSync(
          stand.place.recordFile,
          JSON.stringify({ ...record, groups: [{ pgid: live.pid!, start: start.start }] }),
          { mode: 0o600 },
        );
        writeFileSync(`${stand.place.recordFile}.${id}.onboarded.kept.next`, "", { mode: 0o600 });
        expect(await installer(stand).run(() => {}, "continue", id)).toMatchObject({
          ok: false,
          failure: { kind: "running", step: -1 },
        });
        expect(existsSync(stand.place.stateDir)).toBe(true);
      } finally {
        live.kill("SIGKILL");
      }
    });

    it("F-502: a status read whose start mark can't be written is a write failure, not a pass (r4728102034)", async () => {
      const stand = await make();
      let failing = false;
      const { outcome } = await runAll(
        installer(stand, {
          run: (request, check, onGroup) =>
            runner.run(request, check, async (mark) => {
              failing = request.args.includes("status");
              try {
                await onGroup?.(mark);
              } finally {
                failing = false;
              }
            }),
          beforeWrite: (path) => {
            if (failing && path.endsWith(".kept.next")) throw full();
          },
        }),
      );
      // Without the fix: the read passes, and setup ends as installed.
      expect(outcome).toMatchObject({ ok: false, failure: { kind: "write", step: 3 } });
      expect(json(stand.place.recordFile).stage).toBe("onboarded");
    });

    it("F-502: once a command has started, its group's mark replaces the hold, and is taken out when it ends", async () => {
      const stand = await make();
      const during: Record<string, unknown>[] = [];
      const marks: GroupMark[] = [];
      // A start of its own: the step's program may have exited before a real lookup.
      const stamped = new InstallRunner({ identify: async () => ({ start: "utc:stamp" }) });
      const { outcome } = await runAll(
        installer(stand, {
          run: (request, check, onGroup) =>
            stamped.run(request, check, async (mark) => {
              await onGroup?.(mark);
              if (!request.args.includes("onboard")) return;
              marks.push(mark);
              during.push(json(stand.place.recordFile));
            }),
        }),
      );
      expect(outcome).toMatchObject({ ok: true });
      // A quit or force-quit now leaves a group a later app process can look up.
      expect(marks).toHaveLength(1);
      expect(marks[0]!.start).toBe("utc:stamp");
      expect(during).toEqual([expect.objectContaining({ stage: "onboarding", groups: marks })]);
      expect(during[0]!.hold).toBeUndefined();
      expect(json(stand.place.recordFile).groups).toBeUndefined();
    });

    it("F-502: a record that is there but can't be read holds; one that isn't there doesn't (r4727709667)", async () => {
      const stand = await make();
      expect(await installer(stand).running()).toBe(false);
      writeFileSync(stand.place.recordFile, "{}", { mode: 0o600 });
      chmodSync(stand.place.recordFile, 0o000);
      try {
        // Without the rule: read as no groups, and setup moves on.
        expect(await installer(stand).running()).toBe(true);
        expect((await runAll(installer(stand))).outcome).toMatchObject({
          ok: false,
          failure: { kind: "running", step: -1 },
        });
      } finally {
        chmodSync(stand.place.recordFile, 0o600);
      }
    });

    it("F-502: the app's own process and group, and a mark in a record that isn't whole, are never asked about", async () => {
      const stand = await make();
      await onboardedThenQuit(stand);
      const whole = json(stand.place.recordFile);
      const asked: number[] = [];
      const groupRuns = async (mark: GroupMark) => (asked.push(mark.pgid), true);
      const own = await processGroup(process.pid);
      expect(own).not.toBeNull();
      const keep = (record: Record<string, unknown>) =>
        writeFileSync(stand.place.recordFile, JSON.stringify(record), { mode: 0o600 });
      keep({
        ...whole,
        groups: [
          { pgid: process.pid, start: "utc:x" },
          { pgid: own, start: null },
        ],
      });
      // Without the rule: a group of this app's number is asked about, and holds.
      expect(await installer(stand, { groupRuns }).running()).toBe(false);
      expect(asked).toEqual([]);
      const { profile: _profile, ...partial } = whole;
      keep({ ...partial, groups: [{ pgid: 4242, start: "utc:x" }] });
      expect(await installer(stand, { groupRuns }).running()).toBe(false);
      keep({ groups: [{ pgid: 4242, start: "utc:x" }] });
      expect(await installer(stand, { groupRuns }).running()).toBe(false);
      expect(asked).toEqual([]);
      // The same mark in the whole record is asked about.
      keep({ ...whole, groups: [{ pgid: 4242, start: "utc:x" }] });
      expect(await installer(stand, { groupRuns }).running()).toBe(true);
      expect(asked).toEqual([4242]);
    });

    for (const [probe, when] of [
      [2, "before the folders move"],
      [3, "after the folders moved"],
    ] as const)
      it(`F-505: a removal's service check ${when} whose group outlives it leaves the receipt valid, and recovery clears it (r4727709662)`, async () => {
        const stand = await make({ scenario: "service-fails" });
        let installed = false;
        let probes = 0;
        const mark = { pgid: 999_999, start: "utc:x" };
        const { outcome } = await runAll(
          installer(stand, {
            run: async (request, check) => {
              const result = await runner.run(request, check);
              if (request.args.slice(2, 4).join(" ") === "gateway install") installed = true;
              else if (installed && request.program === stand.place.serviceManager)
                if (++probes === probe) return { ...result, lingering: true, group: mark };
              return result;
            },
          }),
        );
        expect(outcome).toMatchObject({ ok: false, failure: { kind: "service" } });
        expect(json(stand.place.recordFile)).toMatchObject({ stage: "onboarded", groups: [mark] });
        expect(existsSync(stand.place.stateDir)).toBe(true);
        expect(existsSync(stand.place.programDir)).toBe(true);
        // Once the group has ended, a later app process finds the attempt as it was. Without the
        // fix: the receipt no longer matches the record, and the place can only be inspected.
        const later = installer(stand, { groupRuns: async () => false });
        expect(await later.recovery()).toMatchObject({ action: "replace" });
        expect(existsSync(join(dirname(stand.place.programDir), ".openclaw-removing"))).toBe(false);
      });
  });

  it("F-502: a reader of the output that throws stops the step instead of leaving it unresolved", async () => {
    const stand = await make();
    const own = new InstallRunner();
    const result = await own.run(
      {
        program: "/bin/sh",
        args: ["-c", "echo one; sleep 20"],
        env: { PATH: "/usr/bin:/bin" },
        cwd: stand.root,
        timeoutMs: 30_000,
        maxBytes: 1024,
        onLine: () => {
          throw new Error("a reader's bug");
        },
      },
      () => {},
    );
    expect(result.stopped).toBe(true);
    expect(own.running()).toEqual([]);
  }, 30_000);

  it("F-502: a named pipe where a record should be is never waited on: the look's question about a leftover answers", async () => {
    const stand = await make();
    const at = layout(stand.place, stand.pins);
    mkdirSync(stand.place.programDir);
    writeFileSync(
      at.record,
      JSON.stringify({ id: "a", version: "2026.10.6", profile: "clawtrate" }),
    );
    execFileSync("/usr/bin/mkfifo", [stand.place.recordFile]);
    const answer = await Promise.race([
      installer(stand).leftoverProgram(),
      pause(3_000).then(() => "still waiting"),
    ]);
    expect(answer).toBeNull();
  });

  it("F-502: a staging folder that was in the attempt's way is never removed as its own", async () => {
    const stand = await make();
    const id = "7d1f2c3b-0000-4000-8000-000000000002";
    const staging = stagingDir(stand.place, id);
    mkdirSync(staging);
    writeFileSync(join(staging, "keep-me"), "someone's\n");
    const { outcome } = await runAll(installer(stand, { newId: () => id }));
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "write", step: 0, retry: false, cleanup: "unproven" },
    });
    expect(readFileSync(join(staging, "keep-me"), "utf8")).toBe("someone's\n");
  });

  it("F-502: onboarding that never started (the app quitting) returns the attempt to before onboarding and removes it", async () => {
    const stand = await make();
    const { outcome } = await runAll(
      installer(stand, {
        run: async (request, check) => {
          check(request);
          if (request.args.includes("onboard"))
            return {
              exitCode: null,
              stdout: "",
              timedOut: false,
              tooLarge: false,
              stopped: false,
              failed: true,
              lingering: false,
            };
          return runner.run(request, check);
        },
      }),
    );
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "onboard", step: 2, retry: true, cleanup: "removed" },
    });
    expect(existsSync(stand.place.stateDir)).toBe(false);
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(existsSync(stand.place.recordFile)).toBe(false);
  });

  it("F-502: a scratch path of the reservation that stays doesn't block a later stage", async () => {
    const stand = await make();
    const id = "7d1f2c3b-0000-4000-8000-000000000003";
    const at = layout(stand.place, stand.pins);
    const plant = (file: string, when: "open" | "write") => {
      // After the reservation, a file takes the reservation's scratch path (its removal failed).
      if (file === at.npmUser && when === "open")
        writeFileSync(`${stand.place.recordFile}.${id}.installing.next`, "left\n");
    };
    const { outcome } = await runAll(installer(stand, { newId: () => id, beforeWrite: plant }));
    expect(outcome.ok).toBe(true);
    expect(json(stand.place.recordFile)).toMatchObject({ id, stage: "installed" });
  });

  it("F-502: a removal whose target can't be looked at isn't counted as done", async () => {
    const stand = await make();
    const dir = join(stand.root, "closed");
    mkdirSync(dir);
    const file = join(dir, "made");
    writeFileSync(file, "x");
    const made = statSync(file);
    chmodSync(dir, 0o600);
    try {
      expect(await unlinkIfSame(file, made)).toBe(false);
      expect(await rmdirIfSame(join(dir, "sub"), made)).toBe(false);
    } finally {
      chmodSync(dir, 0o700);
    }
    expect(existsSync(file)).toBe(true);
    expect(await unlinkIfSame(join(stand.root, "never-there"), made)).toBe(true);
  });

  it("F-501: setting up is offered only where the home and app data are paths the install's runner passes", () => {
    // Account folders under a root of the test's own, never a real home's.
    const at = (name: string) => [`/srv/accounts/${name}`, `/srv/accounts/${name}/App Data`];
    expect(installSupported(...(at("someone") as [string, string]))).toBe(true);
    expect(installSupported(...(at("o'neil") as [string, string]))).toBe(false);
    expect(installSupported(...(at("a$b") as [string, string]))).toBe(false);
    expect(installSupported("relative", "/x")).toBe(false);
  });
});

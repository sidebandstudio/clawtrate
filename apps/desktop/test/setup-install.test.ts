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
import { INSTALL_OPENCLAW_VERSION, INSTALL_OPENCLAW_VERSIONS } from "@clawtrate/core";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  lutimesSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  statSync,
  utimesSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { rename } from "node:fs/promises";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { basename, dirname, join, sep } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  CHECKED_INSTALL_NODE,
  DARWIN_GIT,
  QUIET_DISCOVERY_ARGS,
  commands,
  computerPlace,
  download,
  FIRST_START_MS,
  InstallRefusedError,
  Installer,
  installSupported,
  layout,
  LEGACY_QUIET_MS,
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
  SETTING_TRIES,
  STATUS_WAIT_MS,
  stagingDir,
  unlinkIfSame,
  type InstallOptions,
} from "../src/setup/install.ts";
import { installTarget, PINS } from "../src/setup/install-pins.ts";
import {
  KEEPER_GONE_CHECKS,
  takeLock,
  testLock,
  type HeldLock,
} from "../src/setup/attempt-lock.ts";
import {
  InstallRunner,
  type InstallRequest,
  type InstallResult,
} from "../src/setup/install-runner.ts";
import { standIn, type StandIn } from "./fixtures/install-stand-in.ts";
import { lingeringKeeper } from "./fixtures/lingering-keeper.ts";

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
/** Every entry under each path, links not followed, changed at `then`: an attempt left quiet. */
function ageAll(paths: readonly string[], then: Date) {
  // One folder at a time, never through a link: a link's own time changes, not its target's.
  const age = (entry: string) => {
    const stat = lstatSync(entry);
    if (stat.isSymbolicLink()) return lutimesSync(entry, then, then);
    if (stat.isDirectory()) for (const name of readdirSync(entry)) age(join(entry, name));
    utimesSync(entry, then, then);
  };
  for (const path of paths) if (existsSync(path)) age(path);
}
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
      expect(saved).toEqual({
        id: original?.id,
        action: "staged",
        location: "staging",
        version: stand.pins.version,
      });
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
        // The version its record names, while the record is there.
        ...(cleared ? {} : { version: stand.pins.version }),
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
    const awake = installer(stand);
    const pending = await awake.recovery();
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

  it("F-502: on Linux, a unit-state probe whose program outlives it never lets setup succeed, even when the gateway answers", async () => {
    const stand = await make({ platform: "linux" });
    // An earlier run: the unit is written and running, and the service install's answer was lost.
    const interrupted = installer(stand, {
      run: async (request, check) => {
        const result = await runner.run(request, check);
        return request.args.slice(2, 4).join(" ") === "gateway install"
          ? { ...result, exitCode: 1 }
          : result;
      },
    });
    await runAll(interrupted);
    const pending = await installer(stand).recovery();
    expect(pending?.action).toBe("continue");
    let probes = 0;
    const lingeringProbe = (extra: Partial<InstallOptions> = {}) =>
      installer(stand, {
        ...extra,
        run: async (request, check) => {
          const result = await runner.run(request, check);
          if (!request.args.includes("--property=ActiveState")) return result;
          probes += 1;
          return { ...result, lingering: true };
        },
      });
    // Without the rule: the probe reads as a running unit, the gateway answers, and setup
    // ends as installed while the probe's program may still run.
    expect(await lingeringProbe().run(() => {}, "continue", pending?.id)).toMatchObject({
      ok: false,
      failure: { kind: "not-answering", step: 3, retry: false, cleanup: "running" },
    });
    expect(probes).toBe(1);
    // Once the runner says the probe's program has ended, the gateway that answers finishes it.
    expect(
      await lingeringProbe({ programsLeft: () => false }).run(() => {}, "continue", pending?.id),
    ).toMatchObject({ ok: true });
    expect(probes).toBe(2);
  });

  it("F-505: a service install whose program outlived it and has since ended says its files were removed, not that a program still runs", async () => {
    const stand = await make({ scenario: "service-fails" });
    const { outcome } = await runAll(
      installer(stand, {
        // The runner's own answer: the group has ended by the time the failure is handled.
        programsLeft: () => false,
        run: async (request, check) => {
          const result = await runner.run(request, check);
          return request.args.slice(2, 4).join(" ") === "gateway install"
            ? { ...result, lingering: true }
            : result;
        },
      }),
    );
    // Without the rule: "still running" and the files kept, though both folders went to the Trash.
    expect(outcome).toMatchObject({
      ok: false,
      failure: { kind: "service", step: 2, retry: true, cleanup: "removed" },
    });
    expect(existsSync(stand.place.stateDir)).toBe(false);
    expect(existsSync(stand.place.programDir)).toBe(false);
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
    expect(budgets[0]).toBe(FIRST_START_MS);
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

describe("#1306: OpenClaw's first starts after a fresh install, and a setting write tried once more", () => {
  /** What the runner resolves when a command's limit fires and its group has ended. */
  const LIMIT_FIRED: InstallResult = {
    exitCode: null,
    stdout: "",
    timedOut: true,
    tooLarge: false,
    stopped: false,
    failed: false,
    lingering: false,
  };
  const discovery = (request: InstallRequest) =>
    request.args.length === QUIET_DISCOVERY_ARGS.length &&
    request.args.every((arg, at) => arg === QUIET_DISCOVERY_ARGS[at]);
  const onboarding = (request: InstallRequest) => request.args.includes("onboard");
  const serviceInstall = (request: InstallRequest) =>
    request.args.slice(2, 4).join(" ") === "gateway install";

  /**
   * The install's runner, on which the `n`th command of one kind takes `takes(n)` ms: past the
   * limit it is asked with, the limit fires as the runner's own does; within it, the stand-in
   * runs. `asked` collects each of those commands' limits, one per run.
   */
  function slowAt(
    kind: (request: InstallRequest) => boolean,
    takes: (call: number) => number | InstallResult,
    asked: number[],
  ): InstallOptions["run"] {
    return async (request, check) => {
      if (!kind(request)) return runner.run(request, check);
      check(request);
      asked.push(request.timeoutMs);
      const time = takes(asked.length);
      if (typeof time !== "number") return time;
      return time > request.timeoutMs ? { ...LIMIT_FIRED } : runner.run(request, check);
    };
  }

  it("a discovery setting that takes 25 s, past its old 20 s limit, finishes setup in one run", async () => {
    const stand = await make();
    const asked: number[] = [];
    const { outcome } = await runAll(
      installer(stand, { run: slowAt(discovery, () => 25_000, asked) }),
    );
    // Without the longer limit: both tries end at 20 s and the gateway's step fails.
    expect(outcome).toMatchObject({ ok: true });
    expect(asked).toEqual([FIRST_START_MS]);
  });

  it("a discovery setting that never returns fails at the gateway's step after two of its limits, with the files kept, each limit in the log, and Continue offered", async () => {
    const stand = await make();
    const asked: number[] = [];
    const lines: string[] = [];
    const { outcome } = await runAll(
      installer(stand, {
        log: (line) => lines.push(line),
        run: slowAt(discovery, () => Infinity, asked),
      }),
    );
    expect(outcome).toEqual({
      ok: false,
      failure: {
        kind: "onboard",
        step: 2,
        exitCode: null,
        classification: null,
        retry: false,
        cleanup: "kept",
      },
    });
    // The stated bound: two tries, each ended at its limit, and nothing after them.
    expect(asked).toEqual([FIRST_START_MS, FIRST_START_MS]);
    expect(asked.reduce((sum, each) => sum + each, 0)).toBe(SETTING_TRIES * FIRST_START_MS);
    expect(stand.calls().some((line) => line.includes("gateway install"))).toBe(false);
    // Without the log line: nothing says a limit fired.
    expect(
      lines.filter(
        (line) => line === `[install] command discovery reached its limit of ${FIRST_START_MS} ms`,
      ),
    ).toHaveLength(2);
    // What was installed is kept, and trying again goes on from there.
    for (const path of [stand.place.programDir, stand.place.stateDir, stand.place.recordFile])
      expect(existsSync(path), path).toBe(true);
    const found = await installer(stand).recovery();
    expect(found).toMatchObject({ action: "replace", id: expect.any(String) });
    const resumed = await installer(stand).run(() => {}, "continue", (found as { id: string }).id);
    expect(resumed).toMatchObject({ ok: true });
  });

  it("a discovery setting whose first try reaches its limit and whose second finishes: setup finishes, and it ran exactly twice", async () => {
    const stand = await make();
    const asked: number[] = [];
    const { outcome } = await runAll(
      installer(stand, { run: slowAt(discovery, (call) => (call === 1 ? Infinity : 0), asked) }),
    );
    // Without the second try: the gateway's step fails after the first.
    expect(outcome).toMatchObject({ ok: true });
    expect(asked).toHaveLength(2);
  });

  it.each([
    ["onboarding, whose limit fires", onboarding, { ...LIMIT_FIRED }],
    ["the service's install, whose limit fires", serviceInstall, { ...LIMIT_FIRED }],
    [
      "a discovery setting that exits 1",
      discovery,
      { ...LIMIT_FIRED, timedOut: false, exitCode: 1 },
    ],
    [
      "a discovery setting whose limit fires and whose group outlives it",
      discovery,
      { ...LIMIT_FIRED, lingering: true },
    ],
  ])("%s is never run twice", async (_, kind, result) => {
    const stand = await make();
    const asked: number[] = [];
    const { outcome } = await runAll(installer(stand, { run: slowAt(kind, () => result, asked) }));
    expect(outcome.ok).toBe(false);
    expect(asked).toHaveLength(1);
  });

  it("a gateway whose status reads take 60 s each, past their old 30 s limit, and which first answers two minutes in still finishes setup", async () => {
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
        if (request.args.slice(2, 4).join(" ") !== "gateway status")
          return runner.run(request, check);
        check(request);
        budgets.push(request.timeoutMs);
        const started = clock;
        if (60_000 > request.timeoutMs) {
          clock += request.timeoutMs;
          return { ...LIMIT_FIRED };
        }
        clock += 60_000;
        if (started < 120_000)
          return { ...LIMIT_FIRED, timedOut: false, exitCode: 0, stdout: "{}" };
        return runner.run(request, check);
      },
    });
    // Without the longer read limit every read ends at 30 s; without the longer wait the third
    // read, which answers, ends past 150 s.
    expect((await runAll(slow)).outcome).toMatchObject({ ok: true });
    expect(budgets).toEqual([FIRST_START_MS, FIRST_START_MS, FIRST_START_MS]);
    expect(clock).toBe(184_000);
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
      lock: 1,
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
    // The clean-up's lock file went with the attempt it guarded.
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

  it("F-503: an install on a macOS older than 13.5 is refused before anything runs, and one on 13.5 runs", async () => {
    const stand = await make();
    const asked: InstallRequest[] = [];
    const old = installer(stand, { macOSVersion: "13.4.1" }, asked);
    await expect(old.run(() => {})).rejects.toThrow(/needs macOS 13\.5 or later/);
    expect(stand.requests).toEqual([]);
    expect(asked).toEqual([]);
    const { outcome } = await runAll(installer(stand, { macOSVersion: "13.5" }));
    expect(outcome.ok).toBe(true);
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

  it("F-503: the pins are OpenClaw 2026.11.13's published integrity and Node.js 24.22.1's published SHA-256", () => {
    expect(PINS.version).toBe("2026.11.13");
    expect(PINS.openclaw.url).toBe("https://registry.npmjs.org/openclaw/-/openclaw-2026.11.13.tgz");
    // Written out in full here, from the registry's dist.integrity and nodejs.org's SHASUMS256.txt.
    expect(PINS.openclaw.integrity).toBe(
      "sha512-OILKeVkIL4DREGf+s2abDV3Mv9oz3HdBrqXyAq+X66//3R3mFsl3KVQGIi29yYyc/RJppwj3mLB4Y1Q2dEuJEA==",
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
    let opened = 0;
    const full = (file: string, when: "open" | "write") => {
      if (!file.startsWith(`${stand.place.recordFile}.`) || when !== "write") return;
      // The first is the reservation; the second the stage `onboarding`.
      opened += 1;
      if (opened === 2) throw Object.assign(new Error("full"), { code: "ENOSPC" });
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
    // The lock file the clean-up made and held went with the attempt.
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
        lock: 1,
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

/** An earlier app process that quit just after onboarding, its commands holding no lock. */
async function onboardedWithoutLock(stand: StandIn): Promise<string> {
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
  return json(stand.place.recordFile).id as string;
}

// Where the lock can't be tried: outside the block below, which is skipped without `flock`.
describe("F-502: the attempt's lock, where it can't be tried (#1043)", () => {
  it.skipIf(existsSync("/usr/bin/flock"))(
    "F-502: where the lock can't be tried at all (Linux without flock), an earlier attempt holds 16 minutes, then is offered as on main (skipped where flock is installed)",
    async () => {
      const stand = await make();
      // The checkpoint made by commands that held no lock, as there is no flock to take one.
      const id = await onboardedWithoutLock(stand);
      // This computer's lock taken the Linux way, with no `flock` here to take it.
      const blind = { lockPlatform: "linux" as const };
      expect(await installer(stand, blind).running()).toBe(true);
      const then = new Date(Date.now() - LEGACY_QUIET_MS - 60_000);
      ageAll([dirname(stand.place.programDir), stand.place.stateDir], then);
      // Without the rule: held for ever, and Remove can't take a lock it can't try.
      expect(await installer(stand, blind).running()).toBe(false);
      expect(await installer(stand, blind).recovery()).toMatchObject({ id, action: "replace" });
      // A fresh setup elsewhere is unaffected.
      expect(await installer(await make(), blind).running()).toBe(false);
    },
  );
});

// macOS, or Linux with util-linux `flock`, which the lock needs there.
describe.skipIf(
  process.platform !== "darwin" && !(process.platform === "linux" && existsSync("/usr/bin/flock")),
)("F-502: the attempt's lock (#1043)", () => {
  /** Every path under a folder, links named, not followed: what a refusal must leave as it was. */
  const listing = (dir: string) =>
    (readdirSync(dir, { recursive: true }) as string[]).sort().join("\n");
  const lockOf = (stand: StandIn) => join(dirname(stand.place.recordFile), "openclaw-install.lock");
  /** A program of an earlier attempt, as far as the lock goes: a child of the test's that holds it shared. */
  async function holder(stand: StandIn) {
    const file = lockOf(stand);
    const child =
      process.platform === "linux"
        ? // Its own group: the sleep flock starts holds the lock too, and ends with it.
          nodeSpawn("/usr/bin/flock", ["-s", file, "/bin/sleep", "60"], {
            stdio: "ignore",
            detached: true,
          })
        : nodeSpawn(
            process.execPath,
            [
              "-e",
              `const fs = require("node:fs"); fs.openSync(${JSON.stringify(file)}, fs.constants.O_RDWR | fs.constants.O_CREAT | 0x10); setInterval(() => {}, 1000);`,
            ],
            { stdio: "ignore" },
          );
    const gone = new Promise((done) => {
      child.once("exit", done);
      child.once("error", done);
    });
    const end = async () => {
      // On Linux the whole group the test started; on macOS the one process.
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        if (process.platform === "linux") process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      }
      await gone;
    };
    try {
      for (let waited = 0; (await testLock(file, process.platform)) !== "held"; waited += 25) {
        if (waited > 10_000 || child.exitCode !== null)
          throw new Error("the stand-in never held the lock");
        await pause(25);
      }
    } catch (error) {
      // Nothing of the stand-in is left running when it couldn't start.
      await end();
      throw error;
    }
    return {
      stop: async () => {
        await end();
        if (process.platform === "linux")
          for (let waited = 0; (await testLock(file, process.platform)) !== "free"; waited += 25) {
            if (waited > 5_000) throw new Error("the stand-in's lock was never let go");
            await pause(25);
          }
      },
    };
  }
  /** An install whose commands hold the attempt's lock, as the app's are. */
  const locking = (stand: StandIn, extra: Partial<InstallOptions> = {}) =>
    installer(stand, {
      run: (request, check, lock) => runner.run(request, check, lock),
      keepersLetGo: () => runner.keepersLetGo(),
      ...extra,
    });
  /** An earlier app process that quit just after onboarding, its commands holding the lock. */
  async function quitAfterOnboarding(stand: StandIn) {
    const stop = new AbortController();
    await runAll(
      locking(stand, {
        signal: stop.signal,
        run: async (request, check, lock) => {
          const result = await runner.run(request, check, lock);
          if (request.args.includes("onboard")) stop.abort();
          return result;
        },
      }),
    );
    const pending = await installer(stand).recovery();
    expect(pending).toMatchObject({ action: "replace" });
    return pending!.id!;
  }

  it("F-502: (1) a quit at any moment leaves no hold once nothing of the attempt runs, and Continue works", async () => {
    const stand = await make();
    const id = await quitAfterOnboarding(stand);
    // The keepers made the lock file, and every one has let go.
    expect(existsSync(lockOf(stand))).toBe(true);
    expect(await installer(stand).running()).toBe(false);
    expect(await locking(stand).run(() => {}, "continue", id)).toMatchObject({ ok: true });
  });

  it("F-502: (1) while a program of the attempt holds the lock, a new app process holds too; once it has ended, Continue works", async () => {
    const stand = await make();
    const id = await quitAfterOnboarding(stand);
    const alive = await holder(stand);
    const before = listing(stand.appData);
    const record = readFileSync(stand.place.recordFile, "utf8");
    try {
      // A new app process knows nothing in memory: only the lock.
      expect(await installer(stand).running()).toBe(true);
      expect(await locking(stand).run(() => {}, "continue", id)).toMatchObject({
        ok: false,
        failure: { kind: "running", step: -1 },
      });
      expect(listing(stand.appData)).toBe(before);
      expect(readFileSync(stand.place.recordFile, "utf8")).toBe(record);
    } finally {
      await alive.stop();
    }
    expect(await installer(stand).running()).toBe(false);
    expect(await locking(stand).run(() => {}, "continue", id)).toMatchObject({ ok: true });
  });

  it("F-502: (2) looks at once never write or tear the install record", async () => {
    const stand = await make();
    await quitAfterOnboarding(stand);
    const record = readFileSync(stand.place.recordFile, "utf8");
    const file = statSync(stand.place.recordFile);
    const before = readdirSync(stand.appData).sort();
    const looks = [];
    for (let each = 0; each < 6; each += 1) {
      const look = installer(stand);
      looks.push(look.running(), look.recovery(), look.leftoverProgram());
    }
    await Promise.all(looks);
    expect(readFileSync(stand.place.recordFile, "utf8")).toBe(record);
    // Not written at all: the same file, unchanged, not one replaced with the same bytes.
    const after = statSync(stand.place.recordFile);
    expect([after.ino, after.mtimeMs]).toEqual([file.ino, file.mtimeMs]);
    expect(readdirSync(stand.appData).sort()).toEqual(before);
    expect(JSON.parse(record)).toMatchObject({ stage: "onboarded", lock: 1 });
  });

  it("F-505: (3) while a program of the attempt holds the lock, the service is never taken as absent and neither Continue nor Remove is offered", async () => {
    const stand = await make();
    const id = await quitAfterOnboarding(stand);
    const alive = await holder(stand);
    try {
      // Without the rule: no service yet, so Remove and start again.
      expect(await installer(stand).recovery()).toBeNull();
      expect(await locking(stand).run(() => {}, "replace", id)).toMatchObject({
        ok: false,
        failure: { kind: "running", step: -1 },
      });
      expect(existsSync(stand.place.programDir)).toBe(true);
      expect(existsSync(stand.place.stateDir)).toBe(true);
    } finally {
      await alive.stop();
    }
    expect(await installer(stand).recovery()).toMatchObject({ id, action: "replace" });
  });

  it("F-505: (3) a program of the attempt that starts holding the lock during Continue keeps Continue from installing the service", async () => {
    const stand = await make();
    const id = await quitAfterOnboarding(stand);
    const late: { alive?: Awaited<ReturnType<typeof holder>> } = {};
    const installs = () => stand.calls().filter((line) => line.includes("gateway install")).length;
    const before = installs();
    try {
      const outcome = await locking(stand, {
        // Past Continue's first look at the service manager.
        run: async (request, check, lock) => {
          const result = await runner.run(request, check, lock);
          if (request.program === stand.place.serviceManager && !late.alive)
            late.alive = await holder(stand);
          return result;
        },
      }).run(() => {}, "continue", id);
      expect(late.alive).toBeDefined();
      expect(outcome).toMatchObject({ ok: false });
      // Without the rule: "no service" is believed, and the service is installed.
      expect(installs()).toBe(before);
    } finally {
      await late.alive?.stop();
    }
  });

  it("F-502: (4) an older build's unfinished attempt, whose programs hold no lock, holds until nothing of it has changed for 16 minutes", async () => {
    const stand = await make();
    const id = await quitAfterOnboarding(stand);
    // As an older build left it: no `lock` in the record.
    const { lock: _lock, ...older } = json(stand.place.recordFile);
    writeFileSync(stand.place.recordFile, JSON.stringify(older), { mode: 0o600 });
    expect(await installer(stand).running()).toBe(true);
    expect(await locking(stand).run(() => {}, "continue", id)).toMatchObject({
      ok: false,
      failure: { kind: "running", step: -1 },
    });
    // Nothing of it has changed for longer than the longest step and its stop.
    const then = new Date(Date.now() - LEGACY_QUIET_MS - 60_000);
    ageAll([dirname(stand.place.programDir), stand.place.stateDir], then);
    expect(await installer(stand).running()).toBe(false);
    expect(await locking(stand).run(() => {}, "continue", id)).toMatchObject({ ok: true });
  });

  it("F-502: off this computer's own disk, where the lock can't be trusted, an unfinished attempt holds until nothing of it has changed for 16 minutes, then is offered as on main", async () => {
    const stand = await make();
    const id = await quitAfterOnboarding(stand);
    const shared = { onLocalDisk: async () => false };
    // Changed within the bound: no holder can be seen, so it holds.
    expect(await installer(stand, shared).running()).toBe(true);
    expect(await installer(stand, shared).recovery()).toBeNull();
    expect(await locking(stand, shared).run(() => {}, "continue", id)).toMatchObject({
      ok: false,
      failure: { kind: "running", step: -1 },
    });
    // Nothing of it changed for longer than the bound. Without the rule it holds for ever.
    const then = new Date(Date.now() - LEGACY_QUIET_MS - 60_000);
    ageAll([dirname(stand.place.programDir), stand.place.stateDir], then);
    expect(await installer(stand, shared).running()).toBe(false);
    expect(await installer(stand, shared).recovery()).toMatchObject({ id, action: "replace" });
    expect(await locking(stand, shared).run(() => {}, "continue", id)).toMatchObject({
      ok: true,
    });
  });

  it("F-502: off this computer's own disk, a setup with no earlier attempt runs as before, its commands without a keeper", async () => {
    const stand = await make();
    const shared = { onLocalDisk: async () => false };
    expect(await installer(stand, shared).running()).toBe(false);
    expect((await runAll(locking(stand, shared))).outcome).toMatchObject({ ok: true });
    // No keeper ever made the lock file.
    expect(existsSync(lockOf(stand))).toBe(false);
  });

  it("F-502: the early clean-up moves nothing while a program of the attempt holds the lock", async () => {
    const stand = await make();
    // An attempt of this build that stopped before onboarding, its files left.
    const at = layout(stand.place, stand.pins);
    mkdirSync(join(stand.place.programDir, "bin"), { recursive: true });
    writeFileSync(at.openclaw, "#!/bin/sh\n");
    const id = "0c6b1a52-1111-4222-8333-944455556667";
    writeFileSync(
      stand.place.recordFile,
      JSON.stringify({
        id,
        version: stand.pins.version,
        profile: "clawtrate",
        programDir: stand.place.programDir,
        stateDir: stand.place.stateDir,
        service: stand.place.service,
        port: null,
        stage: "installing",
        lock: 1,
      }),
    );
    writeFileSync(
      at.record,
      JSON.stringify({ id, version: stand.pins.version, profile: "clawtrate" }),
    );
    expect(await installer(stand).site()).toBe("leftover");
    const alive = await holder(stand);
    const before = listing(dirname(stand.place.programDir));
    try {
      // Without the rule: the clean-up moves the attempt's folder away under its program.
      // By the attempt's id, as setup's own clean-up asks: no check of the service first.
      expect(await installer(stand).discard(id)).toBe(false);
      expect(listing(dirname(stand.place.programDir))).toBe(before);
    } finally {
      await alive.stop();
    }
    expect(await installer(stand).discard()).toBe(true);
  });

  it("F-505: a clean-up that finds no lock file makes and holds it, so no command starts while it moves", async () => {
    const stand = await make();
    // An earlier attempt whose commands held no lock: no lock file was ever made.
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
    // No look before it either: a look's own clean-up would make the file.
    const id = json(stand.place.recordFile).id as string;
    expect(existsSync(lockOf(stand))).toBe(false);
    const started: InstallResult[] = [];
    const marker = join(stand.root, "ran-during-the-move");
    const result = await installer(stand, {
      // While the folders move: a command of another app process starts on the same lock.
      trashSetup: async (bundle) => {
        started.push(
          await runner.run(
            {
              program: "/usr/bin/touch",
              args: [marker],
              env: { PATH: "/usr/bin:/bin" },
              cwd: stand.root,
              timeoutMs: 5_000,
              maxBytes: 1024,
            },
            () => {},
            lockOf(stand),
          ),
        );
        const trash = join(stand.root, "Trash");
        mkdirSync(trash, { recursive: true });
        await rename(bundle, join(trash, basename(bundle)));
      },
    }).run(() => {}, "replace", id);
    expect(result).toMatchObject({ ok: true });
    // Without the fix: no lock was held, the command took it shared and ran.
    expect(started).toMatchObject([{ failed: true }]);
    expect(existsSync(marker)).toBe(false);
  });

  it("F-505: once a removal has taken everything of the attempt, its lock file goes too", async () => {
    const stand = await make({ scenario: "service-fails" });
    // The commands' keepers made the lock file; the failed service install is rolled back.
    const { outcome } = await runAll(locking(stand));
    expect(outcome).toMatchObject({ ok: false, failure: { kind: "service", cleanup: "removed" } });
    // Without the rule: the empty lock file is left in Clawtrate's app data.
    expect(readdirSync(stand.appData)).toEqual([]);
  });

  it("F-502: an install, the look after it and an uninstall outside Clawtrate leave nothing in its app data, as the hosted install check removes it", async () => {
    for (const commands of [installer, locking] as const) {
      const stand = await make();
      expect((await runAll(commands(stand))).outcome).toMatchObject({ ok: true });
      // The controller's look after the install.
      const look = installer(stand);
      await look.running();
      await look.recovery();
      // The hosted check's own removal: OpenClaw's uninstall takes the profile and its service,
      // then the program folder and Clawtrate's record are deleted.
      rmSync(stand.place.stateDir, { recursive: true, force: true });
      rmSync(stand.place.programDir, { recursive: true, force: true });
      rmSync(stand.place.recordFile, { force: true });
      if (commands === installer) {
        // As the hosted check runs it (its runner takes no lock): nothing is left at once.
        // Without the rule, the look's whole lock made a file that stays.
        expect(readdirSync(stand.appData)).toEqual([]);
      } else {
        // With the app's keepers, their lock file is left until the next look takes it away.
        await installer(stand).recovery();
        expect(readdirSync(stand.appData)).toEqual([]);
      }
    }
  });

  it("F-502: a look with no attempt makes no lock file, and takes away one left after something else removed the attempt", async () => {
    const stand = await make();
    const look = installer(stand);
    await look.running();
    await look.recovery();
    await look.leftoverProgram();
    expect(existsSync(lockOf(stand))).toBe(false);
    // An attempt removed by something else (as an uninstall does): only its lock file is left.
    writeFileSync(lockOf(stand), "", { mode: 0o600 });
    expect(await installer(stand).recovery()).toBeNull();
    expect(readdirSync(stand.appData)).toEqual([]);
  });

  it("F-502: a look at a quiet onboarded checkpoint with no service makes no lock file, though it asks the service manager (r4729176109)", async () => {
    const stand = await make();
    const id = await onboardedWithoutLock(stand);
    expect(existsSync(lockOf(stand))).toBe(false);
    const asked: string[] = [];
    // The look, with a runner that takes the lock it is given, as the app's does.
    const look = installer(stand, {
      run: (request, check, lock) => {
        asked.push(request.program);
        return runner.run(request, check, lock);
      },
    });
    expect(await look.recovery()).toMatchObject({ id, action: "replace" });
    expect(asked).toContain(stand.place.serviceManager);
    // Without the fix: the service manager's check made the file.
    expect(existsSync(lockOf(stand))).toBe(false);
  });

  it("F-502: the host's log has one fixed line for each command: its id, its time and what the lock added, nothing else", async () => {
    const stand = await make();
    const lines: string[] = [];
    let commands = 0;
    const { outcome } = await runAll(
      locking(stand, {
        log: (line) => lines.push(line),
        run: (request, check, lock) => {
          commands += 1;
          return runner.run(request, check, lock);
        },
      }),
    );
    expect(outcome).toMatchObject({ ok: true });
    const timed = lines.filter((line) => line.startsWith("[install] command "));
    expect(timed).toHaveLength(commands);
    for (const line of timed)
      expect(line).toMatch(
        /^\[install\] command (user-manager|service-check|unit-state|service-start|service-manager|onboard|status|discovery|service-install|unpack-node|unpack-openclaw|installer|node-check) took \d+ ms \(lock: \d+ ms before, \d+ ms after\)$/,
      );
    expect(lines.some((line) => line.includes("had not let go"))).toBe(false);
    // No path, argument or user name reaches it.
    expect(timed.join("\n")).not.toContain(stand.root);
  });

  /** The install's own runner, with one kind of command on a runner whose keepers linger. */
  function lingeringAt(stand: StandIn, which: "installer" | "discovery", slow: InstallRunner) {
    const lines: string[] = [];
    const lingers = (request: InstallRequest) =>
      which === "installer"
        ? request.program === stand.place.bash && request.args[0] !== "-c"
        : request.args.length === QUIET_DISCOVERY_ARGS.length &&
          request.args.every((arg, at) => arg === QUIET_DISCOVERY_ARGS[at]);
    const install = locking(stand, {
      log: (line) => lines.push(line),
      run: (request, check, lock, unwatched) =>
        (lingers(request) ? slow : runner).run(request, check, lock, unwatched),
      keepersLetGo: async () => (await runner.keepersLetGo()) && (await slow.keepersLetGo()),
    });
    return { install, lines };
  }
  const RAN_OUT = `[install] a keeper had not let go after ${KEEPER_GONE_CHECKS} waits`;

  it("F-502: a keeper whose group outlives a second after it was ended doesn't end an install, after the installer or after its settings", async () => {
    // The two checks of the service that follow a command: before onboarding, and before the
    // service's install.
    for (const which of ["installer", "discovery"] as const) {
      const stand = await make();
      const { install, lines } = lingeringAt(
        stand,
        which,
        new InstallRunner({ startKeeper: lingeringKeeper(1.5) }),
      );
      // Without the fix: the lock read held a second on, and setup ended with "changed".
      expect((await runAll(install)).outcome, which).toMatchObject({ ok: true });
      expect(lines.filter((line) => line === RAN_OUT)).toEqual([]);
    }
  }, 60_000);

  it("F-502: a keeper still there when the count runs out stops the install as before, nothing moved, and the host's log says so once", async () => {
    const stand = await make();
    const { install, lines } = lingeringAt(
      stand,
      "installer",
      new InstallRunner({ startKeeper: lingeringKeeper(3), keeperChecks: 5 }),
    );
    expect((await runAll(install)).outcome).toMatchObject({
      ok: false,
      failure: { kind: "changed" },
    });
    expect(lines.filter((line) => line === RAN_OUT)).toHaveLength(1);
    expect(existsSync(stand.place.programDir)).toBe(true);
  }, 60_000);

  it("F-502: a clean-up that finds neither an attempt nor a lock file still keeps out a command that starts while it runs", async () => {
    const stand = await make();
    expect(existsSync(lockOf(stand))).toBe(false);
    const started: InstallResult[] = [];
    const marker = join(stand.root, "ran-during-the-clean-up");
    // While the clean-up asks the service manager, another attempt's command starts.
    const cleaner = installer(stand, {
      run: async (request, check, lock) => {
        if (request.program === stand.place.serviceManager && started.length === 0)
          started.push(
            await runner.run(
              {
                program: "/usr/bin/touch",
                args: [marker],
                env: { PATH: "/usr/bin:/bin" },
                cwd: stand.root,
                timeoutMs: 5_000,
                maxBytes: 1024,
              },
              () => {},
              lockOf(stand),
            ),
          );
        return runner.run(request, check, lock);
      },
    });
    expect(await cleaner.discard()).toBe(false);
    // Without the fix: the clean-up held no lock, the command took it shared and ran.
    expect(started).toMatchObject([{ failed: true }]);
    expect(existsSync(marker)).toBe(false);
    // Nothing of an attempt was left, so the lock file it made is gone again.
    expect(existsSync(lockOf(stand))).toBe(false);
  });

  it("F-502: a reading look removes no removal folder another holder made while it looked", async () => {
    const stand = await make();
    await onboardedWithoutLock(stand);
    const root = join(dirname(stand.place.programDir), ".openclaw-removing");
    let held: HeldLock | null = null;
    // Past the look's check for one: another holder takes the lock whole and makes it.
    const look = installer(stand, {
      run: async (request, check, lock) => {
        if (request.program === stand.place.serviceManager && !held) {
          const got = await takeLock(lockOf(stand), process.platform, 0);
          if (typeof got === "string") throw new Error(`not taken: ${got}`);
          held = got;
          mkdirSync(root, { mode: 0o700 });
        }
        return runner.run(request, check, lock);
      },
    });
    try {
      await look.recovery();
      // Without the fix: the look cleared what it took for empty bookkeeping.
      expect(existsSync(root)).toBe(true);
    } finally {
      await (held as HeldLock | null)?.release();
    }
  });

  it("F-502: a reading look clears no removal bookkeeping, a receipt or an empty removal folder, without the whole lock", async () => {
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
    const root = join(dirname(stand.place.programDir), ".openclaw-removing");
    const bundle = join(root, "Unfinished OpenClaw setup");
    const identity = (path: string) => {
      const { dev, ino } = statSync(path);
      return `${dev}:${ino}`;
    };
    // The bookkeeping appears after the look's first check only when another holder makes it
    // under the whole lock, a moment no test can stop at: the look's steps are called as it
    // reaches them, with the whole lock not held.
    const reading = (look: Installer) =>
      (look as unknown as { recoveryHeld(): Promise<unknown> }).recoveryHeld();
    // A removal's receipt, before its first move.
    mkdirSync(bundle, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(root, "receipt.json"),
      JSON.stringify({
        id: pending?.id,
        record: identity(stand.place.recordFile),
        program: identity(stand.place.programDir),
        marker: identity(join(stand.place.programDir, ".clawtrate-install.json")),
        bundle: identity(bundle),
      }),
      { mode: 0o600 },
    );
    await reading(installer(stand));
    expect(existsSync(join(root, "receipt.json"))).toBe(true);
    expect(existsSync(bundle)).toBe(true);
    // With the whole lock, a look clears it.
    expect(await installer(stand).recovery()).toEqual(pending);
    expect(existsSync(root)).toBe(false);
    // An empty removal folder with no attempt: what a removal stopped before its folder went leaves.
    for (const path of [
      stand.place.programDir,
      stand.place.stateDir,
      stand.place.recordFile,
      stand.place.serviceFile,
    ])
      rmSync(path, { recursive: true, force: true });
    mkdirSync(root, { mode: 0o700 });
    await reading(installer(stand));
    expect(existsSync(root)).toBe(true);
    expect(await installer(stand).recovery()).toBeNull();
    expect(existsSync(root)).toBe(false);
  });

  /** The record's `lock`, read again until it goes or two seconds pass. */
  async function lockOnceRewritten(file: string): Promise<unknown> {
    for (let waited = 0; waited < 2_000; waited += 20) {
      if (json(file).lock === undefined) return undefined;
      await pause(20);
    }
    return json(file).lock;
  }

  /**
   * A runner whose keepers never start and whose commands' ends reach it half a second late: a
   * command held at that barrier while the record is read.
   */
  function blindRunner() {
    const slowExit = ((program: string, args: string[], options: object) => {
      const child = nodeSpawn(program, args, options);
      const once = child.once.bind(child);
      child.once = ((event: string, listener: (...args: unknown[]) => void) =>
        event === "exit" || event === "close"
          ? once(event, (...values: unknown[]) => setTimeout(() => listener(...values), 500))
          : once(event, listener)) as typeof child.once;
      return child;
    }) as unknown as typeof nodeSpawn;
    return new InstallRunner({
      spawn: slowExit,
      startKeeper: (() => {
        const child = new EventEmitter();
        setTimeout(
          () => child.emit("error", Object.assign(new Error("spawn"), { code: "EAGAIN" })),
          5,
        );
        return child;
      }) as unknown as ConstructorParameters<typeof InstallRunner>[0] extends infer O
        ? O extends { startKeeper?: infer K }
          ? K
          : never
        : never,
    });
  }

  /**
   * Runs one command on the blind runner, reading the record's `lock` once the runner has said
   * its keeper didn't start, and whether the command was still running then.
   */
  async function runBlind(
    file: string,
    request: InstallRequest,
    check: (request: InstallRequest) => void,
    lock: string | undefined,
    unwatched: (() => void) | undefined,
  ) {
    let running = true;
    let during: Promise<{ lock: unknown; running: boolean }> | null = null;
    const told = () => {
      unwatched?.();
      during = lockOnceRewritten(file).then((value) => ({ lock: value, running }));
    };
    const result = await blindRunner().run(request, check, lock, told);
    running = false;
    return { result, during: () => during };
  }

  it("F-502: a command whose keeper never started drops `lock` from the record, so a later app process holds by the age rule", async () => {
    const stand = await make();
    const stop = new AbortController();
    let during: (() => Promise<unknown> | null) | null = null;
    await runAll(
      installer(stand, {
        signal: stop.signal,
        // Onboarding's keeper alone never starts: the record already said `lock`.
        run: async (request, check, lock, unwatched) => {
          if (!request.args.includes("onboard")) return runner.run(request, check, lock, unwatched);
          const blind = await runBlind(stand.place.recordFile, request, check, lock, unwatched);
          during = blind.during;
          stop.abort();
          return blind.result;
        },
      }),
    );
    // Without the fix: the record still says its commands hold the lock, while onboarding runs.
    expect(await during!()).toEqual({ lock: undefined, running: true });
    expect(json(stand.place.recordFile).lock).toBeUndefined();
    // The lock is free; the record says nothing of it: the age rule holds it.
    expect(await installer(stand).running()).toBe(true);
  });

  it("F-502: a keeper that fails during an unpack drops `lock` from the record while that command runs", async () => {
    const stand = await make();
    let during: (() => Promise<unknown> | null) | null = null;
    await runAll(
      installer(stand, {
        run: async (request, check, lock, unwatched) => {
          if (during || !lock || request.program !== stand.place.tar)
            return runner.run(request, check, lock, unwatched);
          const blind = await runBlind(stand.place.recordFile, request, check, lock, unwatched);
          during = blind.during;
          return blind.result;
        },
      }),
    );
    // Without the fix: the reservation's record keeps `lock`, as nothing set where it stands.
    expect(await during!()).toEqual({ lock: undefined, running: true });
  });

  it("F-502: a keeper that fails in a Continue's first command drops `lock` from the record while that command runs", async () => {
    const stand = await make();
    const stop = new AbortController();
    // An earlier app process quit just after onboarding: the checkpoint Continue takes up.
    await runAll(
      installer(stand, {
        signal: stop.signal,
        run: async (request, check, lock, unwatched) => {
          const result = await runner.run(request, check, lock, unwatched);
          if (request.args.includes("onboard")) stop.abort();
          return result;
        },
      }),
    );
    expect(json(stand.place.recordFile)).toMatchObject({ stage: "onboarded", lock: 1 });
    const pending = await installer(stand).recovery();
    expect(pending).not.toBeNull();
    let during: (() => Promise<unknown> | null) | null = null;
    await installer(stand, {
      run: async (request, check, lock, unwatched) => {
        if (during || !lock) return runner.run(request, check, lock, unwatched);
        const blind = await runBlind(stand.place.recordFile, request, check, lock, unwatched);
        during = blind.during;
        return blind.result;
      },
    }).run(() => {}, "continue", pending!.id);
    // Without the fix: Continue's first command leaves the checkpoint saying `lock`.
    expect(await during!()).toEqual({ lock: undefined, running: true });
  });

  // Root opens a file whatever its mode: the lock can't be made unreadable to it.
  it.skipIf(process.getuid?.() === 0)(
    "F-502: a lock that can't be read on this computer's own disk holds while anything of the attempt changed lately, nested or staged",
    async () => {
      const stand = await make();
      await quitAfterOnboarding(stand);
      const alive = await holder(stand);
      chmodSync(lockOf(stand), 0o000);
      try {
        const then = new Date(Date.now() - LEGACY_QUIET_MS - 60_000);
        ageAll([dirname(stand.place.programDir), stand.place.stateDir], then);
        // A change deep inside the program folder, its parents' times unchanged.
        const nested = (readdirSync(stand.place.programDir, { recursive: true }) as string[]).find(
          (name) =>
            name.split(sep).length >= 3 &&
            lstatSync(join(stand.place.programDir, name)).isFile() &&
            // No link on the way: it is the program folder's own, and moves with it.
            realpathSync(join(stand.place.programDir, name)) ===
              join(realpathSync(stand.place.programDir), name),
        );
        if (!nested) throw new Error("no nested file in the program folder");
        const deep = join(stand.place.programDir, nested);
        const now = new Date();
        utimesSync(deep, now, now);
        // Without the wider check: the top-level times are all old, and it is offered.
        expect(await installer(stand).running()).toBe(true);
        utimesSync(deep, then, then);
        expect(await installer(stand).running()).toBe(false);
        // The program folder staged for removal, and something in it changed lately.
        const bundle = join(
          dirname(stand.place.programDir),
          ".openclaw-removing",
          "Unfinished OpenClaw setup",
        );
        mkdirSync(bundle, { recursive: true });
        renameSync(stand.place.programDir, join(bundle, "Program"));
        // Quiet once the staged tree, the removal folder included, is aged: then the nested
        // file alone is new.
        ageAll([dirname(stand.place.programDir), stand.place.stateDir], then);
        expect(await installer(stand).running()).toBe(false);
        utimesSync(join(bundle, "Program", nested), now, now);
        expect(await installer(stand).running()).toBe(true);
      } finally {
        chmodSync(lockOf(stand), 0o600);
        await alive.stop();
      }
    },
  );

  it("F-505: a removal moves nothing while a program of the attempt holds the lock: no folder is staged or sent to the Trash", async () => {
    const stand = await make();
    const id = await quitAfterOnboarding(stand);
    const late: { alive?: Awaited<ReturnType<typeof holder>> } = {};
    const trashed: string[] = [];
    const install = locking(stand, {
      // Past the look's check: a program of the attempt starts holding the lock while the
      // service manager is asked, before the removal stages anything.
      run: async (request, check, lock) => {
        const result = await runner.run(request, check, lock);
        if (request.program === stand.place.serviceManager && !late.alive)
          late.alive = await holder(stand);
        return result;
      },
      trashSetup: async (bundle) => {
        trashed.push(bundle);
      },
    });
    try {
      expect(await install.run(() => {}, "replace", id)).toMatchObject({
        ok: false,
        failure: { kind: "running", step: -1 },
      });
      expect(late.alive).toBeDefined();
      expect(trashed).toEqual([]);
      expect(existsSync(stand.place.programDir)).toBe(true);
      expect(existsSync(stand.place.stateDir)).toBe(true);
      expect(existsSync(join(dirname(stand.place.programDir), ".openclaw-removing"))).toBe(false);
    } finally {
      await late.alive?.stop();
    }
  });

  it("F-505: a removal stopped part way puts nothing back while a program of the attempt holds the lock", async () => {
    const stand = await make();
    const id = await quitAfterOnboarding(stand);
    // An earlier Remove moved both folders into its bundle and stopped before the Trash: a
    // folder in the program folder's place kept it from putting them back.
    const outcome = await locking(stand, {
      trashSetup: async () => {
        mkdirSync(stand.place.programDir);
        throw new Error("the app stopped here");
      },
    }).run(() => {}, "replace", id);
    expect(outcome).toMatchObject({ ok: false });
    rmdirSync(stand.place.programDir);
    expect(await installer(stand).recovery()).toMatchObject({ id, action: "staged" });
    const before = listing(dirname(stand.place.programDir));
    const alive = await holder(stand);
    try {
      expect(await locking(stand).run(() => {}, "continue", id)).toMatchObject({
        ok: false,
        failure: { kind: "running", step: -1 },
      });
      // Without the rule: both folders are put back while the program still writes.
      expect(listing(dirname(stand.place.programDir))).toBe(before);
    } finally {
      await alive.stop();
    }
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

  it.each([
    [
      "the service's install",
      (args: readonly string[]) => args.slice(2, 4).join(" ") === "gateway install",
      "service",
    ],
    ["onboarding", (args: readonly string[]) => args.includes("onboard"), "onboard"],
    [
      "the discovery settings",
      (args: readonly string[]) => args.includes("--batch-json"),
      "onboard",
    ],
  ] as const)(
    "F-502: a step whose program outlives it after onboarding (%s) keeps the files and says it is still running, so no recovery is offered",
    async (_, matches, kind) => {
      const stand = await make();
      let reached = false;
      const { outcome } = await runAll(
        installer(stand, {
          run: async (request, check) => {
            const result = await runner.run(request, check);
            if (!matches(request.args)) return result;
            reached = true;
            return { ...result, lingering: true };
          },
        }),
      );
      expect(reached).toBe(true);
      // Without the rule: cleanup "kept", and the card offers Continue or Remove beside it.
      expect(outcome).toMatchObject({
        ok: false,
        failure: { kind, step: 2, retry: false, cleanup: "running" },
      });
      expect(existsSync(stand.place.stateDir)).toBe(true);
      expect(existsSync(stand.place.programDir)).toBe(true);
    },
  );

  it("F-502: on Continue, a service start whose program outlives it says it is still running", async () => {
    const stand = await make();
    const interrupted = installer(stand, {
      run: async (request, check) => {
        const result = await runner.run(request, check);
        if (request.args.slice(2, 4).join(" ") !== "gateway install") return result;
        unlinkSync(join(stand.home, "stand-in-loaded"));
        return { ...result, exitCode: 1 };
      },
    });
    await runAll(interrupted);
    const pending = await installer(stand).recovery();
    expect(pending?.action).toBe("continue");
    let reached = false;
    const resumed = installer(stand, {
      run: async (request, check) => {
        const result = await runner.run(request, check);
        if (request.args[0] !== "bootstrap" && request.args[1] !== "start") return result;
        reached = true;
        return { ...result, lingering: true };
      },
    });
    expect(await resumed.run(() => {}, "continue", pending?.id)).toMatchObject({
      ok: false,
      failure: { kind: "service", retry: false, cleanup: "running" },
    });
    expect(reached).toBe(true);
  });

  it("F-502: a service manager's answer whose program outlived it is never taken as no service", async () => {
    const stand = await make();
    const { outcome } = await runAll(
      installer(stand, {
        run: async (request, check) => {
          const result = await runner.run(request, check);
          return request.args[0] === "print" || request.args.includes("--property=LoadState")
            ? { ...result, lingering: true }
            : result;
        },
      }),
    );
    // Without the rule: the probe's "no such service" is believed and the install goes on.
    expect(outcome).toMatchObject({ ok: false, failure: { step: -1, cleanup: "running" } });
    expect(existsSync(stand.place.programDir)).toBe(false);
    expect(stand.calls()).toEqual([]);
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
    expect(existsSync(stand.place.programDir)).toBe(true);
    expect(existsSync(stand.place.stateDir)).toBe(true);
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

/**
 * Each earlier pin's records under the next pin, set here, and under this build's own, so the
 * cases hold whichever is current. The stand-in installs and reports the version its pins name.
 * The next pin's records under 2026.11.12 are a build rolled back after the pin moved on (#1516).
 */
const EARLIER = [
  { records: "2026.11.11", pin: "2026.11.12" },
  { records: "2026.11.10", pin: "2026.11.12" },
  { records: "2026.11.13", pin: "2026.11.12" },
  { records: "2026.11.10", pin: INSTALL_OPENCLAW_VERSION },
  { records: "2026.11.11", pin: INSTALL_OPENCLAW_VERSION },
  { records: "2026.11.12", pin: INSTALL_OPENCLAW_VERSION },
].filter(
  ({ records, pin }, at, all) =>
    records !== pin &&
    all.findIndex((other) => other.records === records && other.pin === pin) === at,
);

/** An installer of the build whose pin is `version`: the stand-in's downloads, named for it. */
const pinnedAs = (stand: StandIn, version: string, extra: Partial<InstallOptions> = {}) =>
  installer(stand, { pins: { ...stand.pins, version }, ...extra });

/** An attempt under `version`'s pin that the app quit after onboarding, before the service. */
async function onboardedUnder(stand: StandIn, version: string) {
  const stop = new AbortController();
  const interrupted = pinnedAs(stand, version, {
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
}

/** An early attempt's two records, as a build pinned to `own` and `there` would have left them. */
function earlyLeftover(stand: StandIn, own: string, there = own) {
  const at = layout(stand.place, stand.pins);
  mkdirSync(join(stand.place.programDir, "bin"), { recursive: true });
  writeFileSync(at.openclaw, "#!/bin/sh\n");
  const id = "0c6b1a52-1111-4222-8333-944455556666";
  writeFileSync(
    stand.place.recordFile,
    JSON.stringify({
      id,
      version: own,
      profile: "clawtrate",
      programDir: stand.place.programDir,
      stateDir: stand.place.stateDir,
      service: stand.place.service,
      port: null,
      stage: "installing",
      lock: 1,
    }),
  );
  writeFileSync(at.record, JSON.stringify({ id, version: there, profile: "clawtrate" }));
  return { id, program: at.openclaw };
}

describe("#1343: an OpenClaw Clawtrate set up under an earlier pin is still its own", () => {
  it("the pin is one of the versions setup installs or has installed, and none of those is taken out", () => {
    expect(INSTALL_OPENCLAW_VERSIONS).toContain(INSTALL_OPENCLAW_VERSION);
    expect(INSTALL_OPENCLAW_VERSIONS).toContain(PINS.version);
    for (const shipped of ["2026.11.10", "2026.11.11", "2026.11.12", "2026.11.13"])
      expect(INSTALL_OPENCLAW_VERSIONS).toContain(shipped);
  });

  describe.each(EARLIER)("records naming $records, under a pin of $pin", ({ records, pin }) => {
    it.each(["running", "stopped"] as const)(
      "(a, b) a completed install whose gateway is %s is proved: no card of an earlier setup, and the look's own card is shown",
      async (state) => {
        const stand = await make();
        expect((await runAll(pinnedAs(stand, records))).outcome).toMatchObject({ ok: true });
        if (state === "stopped") writeFileSync(join(stand.home, "stand-in-stopped"), "");
        const later = pinnedAs(stand, pin);
        // Without the rule: "can't tell what an earlier setup left" at the profile.
        expect(await later.recovery()).toBeNull();
        expect(await later.leftoverProgram()).toBeNull();
        expect(json(stand.place.recordFile)).toMatchObject({
          stage: "installed",
          version: records,
        });
      },
    );

    it("(c) an early attempt is Clawtrate's own: proved, removed, and a new attempt installs the pin", async () => {
      const stand = await make();
      const left = earlyLeftover(stand, records);
      const later = pinnedAs(stand, pin);
      // Without the rule: an existing install, which setup won't replace.
      expect(await later.site()).toBe("leftover");
      expect(await later.leftoverProgram()).toBe(left.program);
      expect(await later.recovery()).toBeNull();
      expect((await runAll(later)).outcome).toMatchObject({ ok: true });
      expect(json(stand.place.recordFile)).toMatchObject({ stage: "installed", version: pin });
      expect(json(layout(stand.place, stand.pins).record).version).toBe(pin);
      expect(json(stand.place.recordFile).id).not.toBe(left.id);
    });

    it("(d) an onboarded attempt offers Continue and Remove, and Continue finishes it as its own version from the program already there", async () => {
      const stand = await make();
      await onboardedUnder(stand, records);
      const downloads = stand.requests.length;
      const later = pinnedAs(stand, pin);
      const found = await later.recovery();
      // "replace": both Continue and Remove and start again are offered.
      expect(found).toEqual({ id: expect.any(String), action: "replace", version: records });
      const seen: SetupInstall[] = [];
      expect(await later.run((step) => seen.push(step), "continue", found?.id)).toMatchObject({
        ok: true,
      });
      // Nothing was downloaded: the program the earlier attempt installed is the one used.
      expect(stand.requests).toHaveLength(downloads);
      expect(seen).toContainEqual(expect.objectContaining({ step: 2, version: records }));
      expect(seen.every((step) => step.version === undefined || step.version === records)).toBe(
        true,
      );
      // Its gateway answered with the attempt's own version, and the records still name it.
      expect(json(stand.place.recordFile)).toMatchObject({
        id: found?.id,
        stage: "installed",
        version: records,
      });
      expect(json(layout(stand.place, stand.pins).record).version).toBe(records);
      expect(await later.recovery()).toBeNull();
    });

    it("(d) Remove and start again on that attempt moves it to the Trash and installs the pin", async () => {
      const stand = await make();
      await onboardedUnder(stand, records);
      const later = pinnedAs(stand, pin);
      const found = await later.recovery();
      const seen: SetupInstall[] = [];
      expect(await later.run((step) => seen.push(step), "replace", found?.id)).toMatchObject({
        ok: true,
      });
      expect(seen).toContainEqual(expect.objectContaining({ foldersTrashed: true }));
      expect(existsSync(join(stand.root, "Trash", "Unfinished OpenClaw setup", "Program"))).toBe(
        true,
      );
      expect(json(stand.place.recordFile)).toMatchObject({ stage: "installed", version: pin });
      expect(json(layout(stand.place, stand.pins).record).version).toBe(pin);
    });

    it("(e) a removal of that attempt stopped part way still proves by its receipt, and Continue puts it back and finishes it", async () => {
      const stand = await make();
      await onboardedUnder(stand, records);
      writeFileSync(join(stand.place.stateDir, "notes.txt"), "keep me");
      const failing = pinnedAs(stand, records, {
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
      const later = pinnedAs(stand, pin);
      // Without the rule: "can't tell what an earlier setup left" in the removal folder.
      expect(await later.recovery()).toEqual({
        id: original?.id,
        action: "staged",
        location: "staging",
        version: records,
      });
      rmdirSync(stand.place.stateDir);
      expect(await later.run(() => {}, "continue", original?.id)).toMatchObject({ ok: true });
      expect(readFileSync(join(stand.place.stateDir, "notes.txt"), "utf8")).toBe("keep me");
      expect(json(stand.place.recordFile)).toMatchObject({ stage: "installed", version: records });
      expect(await later.recovery()).toBeNull();
    });

    it("(i) an install updated since it was set up is still proved, though its gateway reports the newer version", async () => {
      const stand = await make();
      expect((await runAll(pinnedAs(stand, records))).outcome).toMatchObject({ ok: true });
      // OpenClaw updated in place: its gateway reports the newer version and its program changed.
      writeFileSync(join(stand.home, "stand-in-gateway-version"), pin);
      const entry = layout(stand.place, stand.pins).installedEntry;
      writeFileSync(entry, readFileSync(entry, "utf8") + "# updated\n");
      const later = pinnedAs(stand, pin);
      expect(await later.recovery()).toBeNull();
      expect(await later.leftoverProgram()).toBeNull();
      // The records keep the version it was set up with; nothing rewrites them.
      expect(json(stand.place.recordFile)).toMatchObject({ stage: "installed", version: records });
    });
  });

  it.each(["2026.11.9", "2026.10.6"])(
    "(f) records naming %s, which setup never installed, are refused as before",
    async (other) => {
      const stand = await make();
      // A completed install and an onboarded attempt under that version: an earlier setup's.
      expect((await runAll(pinnedAs(stand, other))).outcome).toMatchObject({ ok: true });
      const later = pinnedAs(stand, "2026.11.12");
      expect(await later.recovery()).toEqual({ action: "inspect", location: "profile" });
      const onboarded = await make();
      await onboardedUnder(onboarded, other);
      expect(await pinnedAs(onboarded, "2026.11.12").recovery()).toEqual({
        action: "inspect",
        location: "profile",
      });
      const early = await make();
      earlyLeftover(early, other);
      const look = pinnedAs(early, "2026.11.12");
      expect(await look.site()).toBe("exists");
      expect(await look.leftoverProgram()).toBeNull();
      expect(await look.discard()).toBe(false);
      expect(existsSync(early.place.programDir)).toBe(true);
    },
  );

  it("(g) records that each name a version setup has installed, but not the same one, are refused as before", async () => {
    const stand = await make();
    expect((await runAll(pinnedAs(stand, "2026.11.11"))).outcome).toMatchObject({ ok: true });
    const marker = layout(stand.place, stand.pins).record;
    writeFileSync(marker, JSON.stringify({ ...json(marker), version: "2026.11.10" }));
    expect(await pinnedAs(stand, "2026.11.12").recovery()).toEqual({
      action: "inspect",
      location: "profile",
    });
    const early = await make();
    earlyLeftover(early, "2026.11.10", "2026.11.11");
    const look = pinnedAs(early, "2026.11.12");
    expect(await look.site()).toBe("exists");
    expect(await look.leftoverProgram()).toBeNull();
    expect(await look.discard()).toBe(false);
    expect(existsSync(early.place.programDir)).toBe(true);
  });
});

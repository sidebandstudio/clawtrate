import { spawnSync } from "node:child_process";
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";
import { createPackage } from "@electron/asar";
import { expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import {
  computerDefines,
  requireOrdinaryBuild,
} from "../../../packages/engine/scripts/computer-build.ts";
import { builderConfig } from "../packaging/config.ts";
import { checkDesktopArtifact, trialEntries, trialOutput } from "../packaging/computer-desktop.ts";
import { linkDefinitions } from "../packaging/computer-link.ts";
import { linkTeam } from "../packaging/signing.ts";
import type { Run } from "../packaging/release-beta.ts";
import {
  checkComputerProof,
  checkComputerDesktopFeed,
  MAC_TARGETS,
  trialCommit,
  TRIAL_ZIP_LIMIT,
} from "../packaging/computer-proof.ts";
import { MAX_DOWNLOAD_BYTES, MAX_FEED_BYTES } from "../src/main/update/engine.ts";
import type { FeedDocument } from "../packaging/feed.ts";
import { feedText, makeFeed, type Written } from "../packaging/engine-package.ts";
import { requireUnsignedEnvironment } from "../packaging/unsigned-environment.ts";
import {
  ENGINE_FEED_LIMIT,
  ENGINE_PACKAGE_LIMIT,
  engineDefines,
  enginePackage,
  updateDefines,
} from "../packaging/update-defines.ts";

const version = "0.2.1-beta.20261219.2";
const commit = "a".repeat(40);
const team = "ABCDE12345";
const origin = "https://trial.test";
const engine = {
  kind: "engine-darwin",
  platform: "darwin",
  commit,
  team,
  sessionTeam: team,
} as const;
const desktop = { kind: "desktop", platform: "darwin", commit, team } as const;
const common = {
  CLAWTRATE_MAC_COMPUTER_PROOF: "1",
  CLAWTRATE_MAC_PROOF_ORIGIN: origin,
  CLAWTRATE_ENGINE_FEED_URL: origin + "/engine/feed.json",
  CLAWTRATE_ENGINE_VERSION: version,
  CLAWTRATE_COMMIT: commit,
};
const app = {
  ...common,
  CLAWTRATE_ENGINE_TEAM_ID: team,
  CLAWTRATE_ENGINE_FEED: "/trial/engine-feed.json",
  CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: origin + "/mac/feed.json",
  CSC_NAME: "fixture",
  APPLE_KEYCHAIN_PROFILE: "fixture",
};

function request(kind: string, overrides: Record<string, unknown> = {}) {
  return Buffer.from(
    JSON.stringify({
      format: 1,
      mode: "computer-use-proof",
      kind,
      commit,
      version,
      origin,
      ...overrides,
    }) + "\n",
  );
}
const engineLine = request(engine.kind);
const appLine = request(desktop.kind);
const files: Written[] = MAC_TARGETS.map((target, i) => ({
  target,
  size: 10 + i,
  sha256: String(i).repeat(64),
}));
const now = new Date("2026-12-19T00:00:00Z");

it("#3348: a private build must start and finish on its clean selected commit", () => {
  function checkout(head: string, changes: string, failed?: string): Run {
    return (_, [cmd]) => ({
      status: cmd === failed ? 1 : 0,
      stdout: cmd === "status" ? changes : head,
      stderr: "",
    });
  }
  expect(trialCommit(checkout(commit + "\n", ""), "tree")).toBe(commit);
  for (const run of [
    checkout(commit, "", "status"),
    checkout(commit, "", "rev-parse"),
    checkout(commit, " M changed"),
    checkout("b".repeat(40), ""),
    checkout("", ""),
  ])
    expect(() => trialCommit(run, "tree", commit)).toThrow("does not match");
});

it("#3348: the private desktop never falls back to dist or writes into the checkout", () => {
  const root = tempDir("source-");
  const output = tempDir("private-output-");
  const folder = (path: string) => trialOutput(root, { CLAWTRATE_PACKAGE_OUTPUT: path });
  expect(() => trialOutput(root, {})).toThrow();
  for (const bad of ["", " ", "dist", root, tempDir("under-root-", root), join(output, "missing")])
    expect(() => folder(bad)).toThrow();
  expect(folder(output)).not.toThrow();
  writeFileSync(join(output, "existing"), "");
  expect(() => folder(output)).toThrow();
});

it("#3348: a private desktop build keeps the same empty output across bundling", () => {
  const root = tempDir("app-tree-");
  const parent = tempDir("worker-");
  const output = join(parent, "desktop");
  mkdirSync(output, { mode: 0o700 });
  const env = { CLAWTRATE_PACKAGE_OUTPUT: output };
  const check = trialOutput(root, env);
  env.CLAWTRATE_PACKAGE_OUTPUT = tempDir("different-");
  expect(check).toThrow();
  env.CLAWTRATE_PACKAGE_OUTPUT = output;
  renameSync(output, join(parent, "old"));
  mkdirSync(output, { mode: 0o700 });
  expect(check).toThrow();
  const alias = join(parent, "alias");
  symlinkSync(root, alias, "junction");
  mkdirSync(join(root, "dist"));
  expect(() => trialOutput(root, { CLAWTRATE_PACKAGE_OUTPUT: join(alias, "dist") })).toThrow();
});

it("#3348: the private version and origin appear only in the selected Mac build", async () => {
  const proof = checkComputerProof(desktop, app, appLine);
  const client = checkComputerProof(engine, common, engineLine);
  const feed = feedText(makeFeed(version, now, files, client));
  const [main, preload, renderer] = await trialEntries(
    proof,
    app,
    join(import.meta.dirname, ".."),
    () => feed,
  );
  for (const entry of [main, preload, renderer]) {
    expect(entry).toMatchObject({ mode: "production", configFile: false, envFile: false });
  }
  for (const other of [preload, renderer]) {
    expect(other.define ?? {}).not.toHaveProperty("__CLAWTRATE_MAC_COMPUTER_LINK__");
    expect(JSON.stringify(other.define ?? {})).not.toContain(origin);
  }
  const defs = main.define!;
  expect(defs.__CLAWTRATE_MAC_COMPUTER_LINK__).toBe("true");
  expect(defs.__CLAWTRATE_ENGINE_FEED__).toBe(JSON.stringify(common.CLAWTRATE_ENGINE_FEED_URL));
  expect(defs.__CLAWTRATE_OFFER_UNRELEASED__).toBe("false");
  expect(JSON.stringify(defs)).not.toMatch(/github|clawtrate\.dev|computer-use-proof|fixture/);
  const config = builderConfig(app, "45.7.0", proof);
  expect(config.extraMetadata).toEqual({ version });
  expect(config.mac?.target).toEqual([{ target: "zip", arch: ["arm64", "x64"] }]);
  expect(config.mac?.extendInfo).toMatchObject({ ClawtrateComputerLink: "1" });
  expect(config.mac?.protocols).toBeUndefined();
  expect(config.mac?.notarize).toBe(true);
  expect(builderConfig({}, "45.7.0").mac?.extendInfo).not.toHaveProperty("ClawtrateComputerLink");
  expect(linkDefinitions(team, "desktop", proof)).toContain("-DLINK_ENABLED=1");
  const link = linkDefinitions(team, "engine-darwin", client);
  expect(link).toContain("-DLINK_ENABLED=1");
  expect(link).not.toContain("-larchive.2");
  expect(link.join(" ")).not.toContain("INSTALL_VERSION");
  expect(() => linkDefinitions(null, "desktop", proof)).toThrow();
  expect(() => linkDefinitions(team, "desktop", client)).toThrow();
  expect(() => builderConfig({ ...app, CSC_NAME: "" }, "45.7.0", proof)).toThrow();
});

it("#3348: a signed release connects its engine to the installed app, and an unsigned build doesn't", () => {
  for (const [env, signed] of [
    [{ CLAWTRATE_ENGINE_TEAM_ID: team, CSC_NAME: "fixture" }, true],
    [{ CLAWTRATE_ENGINE_TEAM_ID: team }, false],
    [{ CSC_NAME: "fixture" }, false],
    [{}, false],
  ] as const) {
    const of = linkTeam(env);
    expect(of).toBe(signed ? team : null);
    expect(computerDefines(of).__CLAWTRATE_MAC_COMPUTER_LINK__).toBe(String(signed));
    for (const kind of ["desktop", "engine-darwin"] as const)
      expect(linkDefinitions(of, kind)).toContain(`-DLINK_ENABLED=${signed ? 1 : 0}`);
    expect(builderConfig(env, "45.7.0").mac?.extendInfo?.ClawtrateComputerLink).toBe(
      signed ? "1" : undefined,
    );
  }
});

it("#3348: both Mac packages must agree on the native and Electron versions", async () => {
  const proof = checkComputerProof(desktop, app, appLine);
  const out = tempDir("app-versions-");
  const src = tempDir("app-contents-");
  for (const folder of ["mac", "mac-arm64"] as const) {
    const bundle = join(out, folder, "Clawtrate.app");
    const resources = join(bundle, "Contents", "Resources");
    mkdirSync(resources, { recursive: true });
    const pack = async (value: string) => {
      writeFileSync(join(src, "package.json"), JSON.stringify({ version: value }));
      await createPackage(src, join(resources, "app.asar"));
    };
    const verify = (value: string, protocol = "1") =>
      checkDesktopArtifact(proof, bundle, folder, out, (command, args) => {
        expect(command).toBe("/usr/bin/plutil");
        expect(args.at(-1)).toBe(join(bundle, "Contents", "Info.plist"));
        return {
          status: 0,
          stdout: args[1] === "ClawtrateComputerLink" ? protocol : value,
          stderr: "",
        };
      });
    await pack(version);
    expect(() => verify(version)).toThrow();
    writeFileSync(join(out, basename(proof.desktop[folder === "mac" ? "mac-x64" : folder])), "zip");
    expect(() => verify(version)).not.toThrow();
    expect(() => verify(version, "0")).toThrow();
    expect(() => verify("0.1.0")).toThrow();
    await pack("0.1.0");
    expect(() => verify(version)).toThrow();
  }
});

it("#3348: a trial checks both installer URLs and the updater's size limit before handoff", () => {
  expect(TRIAL_ZIP_LIMIT).toBe(MAX_DOWNLOAD_BYTES);
  const proof = checkComputerProof(desktop, app, appLine);
  const file = { size: MAX_DOWNLOAD_BYTES, sha512: Buffer.alloc(64).toString("base64") };
  const arm = { ...file, url: proof.desktop["mac-arm64"] };
  const intel = { ...file, url: proof.desktop["mac-x64"] };
  const feed: FeedDocument & { buildFeed: string } = {
    format: 1,
    track: "nightly",
    buildFeed: origin + "/mac/feed.json",
    version,
    releaseDate: now.toISOString(),
    files: { "mac-arm64": arm, "mac-x64": intel },
  };
  const text = JSON.stringify(feed);
  expect(() => checkComputerDesktopFeed(proof, text.padEnd(MAX_FEED_BYTES))).not.toThrow();
  for (const invalid of [
    text.padEnd(MAX_FEED_BYTES + 1),
    JSON.stringify({ ...feed, buildFeed: undefined }),
    JSON.stringify({ ...feed, buildFeed: origin + "/other" }),
    JSON.stringify({ ...feed, buildFeed: "https://else.test/mac/feed.json" }),
    "null",
    "{",
  ])
    expect(() => checkComputerDesktopFeed(proof, invalid)).toThrow("does not match");
  for (const arch of ["mac-arm64", "mac-x64"] as const) {
    for (const change of [
      { size: MAX_DOWNLOAD_BYTES + 1 },
      { size: 0 },
      { sha512: "invalid" },
      { sha512: "A".repeat(85) + "B==" },
      { url: proof.desktop[arch] + "?more" },
      { url: proof.desktop[arch].replace(origin, "https://other.test") },
    ]) {
      const files = { ...feed.files, [arch]: { ...feed.files[arch], ...change } };
      expect(() => checkComputerDesktopFeed(proof, JSON.stringify({ ...feed, files }))).toThrow(
        "does not match",
      );
    }
  }
  for (const files of [
    { "mac-arm64": arm },
    { ...feed.files, "mac-x64": arm },
    { ...feed.files, "win-x64": intel },
  ])
    expect(() => checkComputerDesktopFeed(proof, JSON.stringify({ ...feed, files }))).toThrow(
      "does not match",
    );
});

it("#3348: the candidate wrapper refuses trial settings before it creates a staging folder", () => {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../packaging/candidate-build.ts"), "staging", "invalid"],
    {
      env: { CLAWTRATE_MAC_COMPUTER_PROOF: "1" },
      encoding: "utf8",
    },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("cannot inherit");
});

it("#3348: the public desktop command refuses an inherited trial before parsing a target", () => {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../packaging/build.ts"), "invalid"],
    {
      env: { CLAWTRATE_MAC_COMPUTER_PROOF: "1" },
      encoding: "utf8",
    },
  );
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("cannot inherit");
});

it("#3348: ordinary builds refuse even an empty or otherwise complete inherited trial", () => {
  for (const env of [
    { CLAWTRATE_MAC_COMPUTER_PROOF: "" },
    { CLAWTRATE_MAC_PROOF_ORIGIN: origin },
    app,
  ]) {
    expect(() => requireOrdinaryBuild(env)).toThrow("cannot inherit");
    expect(() => requireUnsignedEnvironment(env)).toThrow("cannot inherit");
    expect(() => builderConfig(env, "45.7.0")).toThrow("cannot inherit");
    expect(() => engineDefines(env, () => expect.unreachable())).toThrow("cannot inherit");
    expect(() => updateDefines(env, now)).toThrow("cannot inherit");
  }
  expect(() => requireOrdinaryBuild({})).not.toThrow();
});

it("#3348: the private request matches one signed Mac build and its exact checkout", () => {
  for (const build of [
    { ...engine, platform: "linux" as const },
    { ...engine, commit: "b".repeat(40) },
    { ...engine, team: "short", sessionTeam: "short" },
    { ...engine, sessionTeam: "BBBBB22222" },
  ])
    expect(() => checkComputerProof(build, common, engineLine)).toThrow("does not match");
  for (const value of ["0.2.1", "0.2.1-beta.20261233.1", "0.2.1-beta.20261219.01"]) {
    expect(() =>
      checkComputerProof(
        engine,
        { ...common, CLAWTRATE_ENGINE_VERSION: value },
        request(engine.kind, { version: value }),
      ),
    ).toThrow("does not match");
  }
  for (const line of [
    appLine,
    engineLine.subarray(0, -1),
    request(engine.kind, { version: version + "1" }),
    request(engine.kind, { more: 1 }),
    Buffer.concat([engineLine, engineLine]),
  ])
    expect(() => checkComputerProof(engine, common, line)).toThrow("does not match");
  for (const key of Object.keys(app)) {
    const env: NodeJS.ProcessEnv = { ...app };
    delete env[key];
    expect(() => checkComputerProof(desktop, env, appLine), key).toThrow("does not match");
  }
  for (const overrides of [
    { CLAWTRATE_UPDATE_FEED_URL: "" },
    { CLAWTRATE_ENGINE_FEED: "/trial/../engine-feed.json" },
    { CLAWTRATE_ENGINE_FEED: "engine-feed.json" },
    { CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: origin + "/other" },
    { CLAWTRATE_ENGINE_FEED_URL: origin + "/other" },
    { CLAWTRATE_ENGINE_TEAM_ID: "BBBBB22222" },
    { CLAWTRATE_MAC_COMPUTER_PROOF: "true" },
    { APPLE_API_KEY_ID: "partial" },
  ])
    expect(() => checkComputerProof(desktop, { ...app, ...overrides }, appLine)).toThrow(
      "does not match",
    );
});

it("#3348: the trial cannot name a public release, loopback, credentials or a second origin", () => {
  for (const value of [
    "https://clawtrate.dev",
    "https://www.clawtrate.dev",
    "https://github.com",
    "https://raw.githubusercontent.com",
    "https://trial.github.io",
    "http://trial.test",
    "https://trial.test:8443",
    "https://trial.test/",
    "https://Trial.test",
    "https://trial.test/path",
    "https://trial.test?sub",
    "https://trial.test#hash",
    "https://name@trial.test",
    "https://127.0.0.1",
    "https://localhost",
    "https://one.localhost",
    "https://trial..test",
    "https://trial.test.",
  ]) {
    const env = {
      ...common,
      CLAWTRATE_MAC_PROOF_ORIGIN: value,
      CLAWTRATE_ENGINE_FEED_URL: value + "/engine/feed.json",
    };
    expect(() => checkComputerProof(engine, env, request(engine.kind, { origin: value }))).toThrow(
      "does not match",
    );
  }
  expect(() =>
    checkComputerProof(engine, common, request(engine.kind, { origin: "https://other.test" })),
  ).toThrow("does not match");
});

it.runIf(process.platform !== "win32")(
  "#3348: a real pipe carries one bounded request through EOF, once per process",
  () => {
    const module = pathToFileURL(join(import.meta.dirname, "../packaging/computer-proof.ts")).href;
    const script = `
    const {readComputerProof} = await import(${JSON.stringify(module)});
    const read = () => readComputerProof(${JSON.stringify(engine)}, ${JSON.stringify(common)});
    for (let i = 0; i < 2; i++) {
      try { console.log((await read()).kind); } catch (error) { console.log(error.message); }
    }
  `;
    const run = (line: string, pipe = true) => {
      const result = spawnSync(
        "/bin/sh",
        [
          "-c",
          pipe
            ? 'printf "%s" "$1" | "$2" --input-type=module -e "$3" 3<&0 </dev/null'
            : '"$2" --input-type=module -e "$3" 3</dev/null',
          "sh",
          line,
          process.execPath,
          script,
        ],
        {
          encoding: "utf8",
          timeout: 10000,
        },
      );
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.trim().split("\n");
    };
    const denied = "The private Mac computer use trial does not match this build.";
    expect(run(String(engineLine))).toEqual([engine.kind, denied]);
    expect(run(String(engineLine), false)).toEqual([denied, denied]);
    for (const malformed of [
      "",
      String(engineLine).trim(),
      String(engineLine).repeat(2),
      "x".repeat(1025),
    ])
      expect(run(malformed)).toEqual([denied, denied]);
  },
  30000,
);

it("#3348: both Mac trial archives and their serialized feed fit the engine updater", () => {
  const trial = checkComputerProof(engine, common, engineLine);
  const selection = checkComputerProof(desktop, app, appLine);
  const limit = files.map((entry) => ({ ...entry, size: ENGINE_PACKAGE_LIMIT }));
  const text = feedText(makeFeed(version, now, limit, trial));
  const full = text.padEnd(ENGINE_FEED_LIMIT);
  expect(() => engineDefines(app, () => full, selection)).not.toThrow();
  expect(() => engineDefines(app, () => full + "\n", selection)).toThrow("invalid engine feed");
  for (const target of MAC_TARGETS) {
    const large = limit.map((entry) =>
      entry.target === target ? { ...entry, size: entry.size + 1 } : entry,
    );
    expect(() => makeFeed(version, now, large, trial)).toThrow("invalid engine feed");
  }
});

it("#3348: both private Mac archives and both installers use exactly the approved version and origin", () => {
  const request = checkComputerProof(engine, common, engineLine);
  const selection = checkComputerProof(desktop, app, appLine);
  const feed = makeFeed(version, now, files, request);
  const base = origin + "/artifacts/" + version + "/";
  expect(Object.keys(feed.files)).toEqual(MAC_TARGETS);
  for (const arch of ["arm64", "x64"] as const) {
    expect(feed.files[`darwin-${arch}`]?.url).toBe(
      base + `clawtrate-engine-${version}-darwin-${arch}.tar.gz`,
    );
    expect(selection.desktop[`mac-${arch}`]).toBe(base + `Clawtrate-${version}-mac-${arch}.zip`);
  }
  const defined = engineDefines(app, () => feedText(feed), selection);
  const pkg = JSON.parse(JSON.parse(defined.__CLAWTRATE_ENGINE_PACKAGE__!));
  expect(pkg).toEqual({ version, files: feed.files });
  expect(updateDefines(app, now, selection).__CLAWTRATE_NIGHTLY_UPDATE_FEED__).toBe(
    JSON.stringify(origin + "/mac/feed.json"),
  );
  expect(JSON.stringify(defined)).not.toMatch(
    /github|trial\/engine-feed|fixture|computer-use-proof/i,
  );
  expect(() => enginePackage("engine-feed.json", feedText(feed), version)).toThrow(
    "must list exactly",
  );
  expect(() => makeFeed(version, now, files, selection)).toThrow();
  expect(() => makeFeed(version + "1", now, files, request)).toThrow();
  for (const invalid of [
    files.slice(1),
    [files[0]!, files[0]!],
    [...files, { ...files[0]!, target: "linux-x64" as const }],
    [files[0]!, { ...files[1]!, size: 0 }],
    [files[0]!, { ...files[1]!, sha256: "a" }],
  ])
    expect(() => makeFeed(version, now, invalid, request)).toThrow();
  for (const invalid of [
    makeFeed(version, now, files).files,
    { ...feed.files, "linux-x64": files[0] },
    { "darwin-arm64,darwin-x64": files[0] },
    {
      ...feed.files,
      "darwin-x64": { ...feed.files["darwin-x64"], url: selection.engine["darwin-arm64"] },
    },
    { ...feed.files, "darwin-x64": { ...feed.files["darwin-x64"], size: 0 } },
  ])
    expect(() =>
      engineDefines(app, () => JSON.stringify({ ...feed, files: invalid }), selection),
    ).toThrow();
  for (const overrides of [
    { CSC_NAME: "" },
    { APPLE_KEYCHAIN_PROFILE: "" },
    { APPLE_API_KEY_ID: "partial" },
    { CLAWTRATE_ENGINE_VERSION: version + "1" },
    { CLAWTRATE_ENGINE_FEED: "/other/engine-feed.json" },
    { CLAWTRATE_MAC_PROOF_ORIGIN: "https://other.test" },
    { CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: "https://other.test/mac/feed.json" },
  ]) {
    const env = { ...app, ...overrides };
    expect(() => engineDefines(env, () => feedText(feed), selection)).toThrow();
    expect(() => updateDefines(env, now, selection)).toThrow();
  }
});

// The release side of packaging, without any identity: which signing a build
// does and the line it prints, the constants it writes for the update engine,
// and the feed it writes for its artifacts. Every value here is made up.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { checkPackage, type ReleasePackage } from "@clawtrate/machines";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LINUX_BETA_FEED_URL, WINDOWS_BETA_FEED_URL } from "../packaging/beta-files.ts";
import { artifactName, makeFeed } from "../packaging/feed.ts";
import {
  checkMacSignature,
  macSignatureKind,
  signingPlan,
  signingProblems,
  signingSummary,
} from "../packaging/signing.ts";
import {
  checkoutCommit,
  engineDefines,
  ENGINE_FEED_LIMIT,
  ENGINE_PACKAGE_LIMIT,
  releaseDate,
  updateDefines,
  withCommit,
} from "../packaging/update-defines.ts";
import type { EnginePackage } from "../src/main/engine-package.ts";
import { parseFeed } from "../src/main/update/feed.ts";
import { MAX_FEED_BYTES, MAX_PACKAGE_BYTES } from "../../../packages/engine/src/update.ts";
import { PACKAGE_SIZE_LIMIT } from "../../../packages/machines/src/package.ts";

const APP = join(import.meta.dirname, "..");

describe("signing", () => {
  it("without identities, signs ad hoc, notarizes nothing, leaves Windows unsigned and says so", () => {
    const plan = signingPlan({});
    expect(plan).toEqual({ mac: "ad-hoc", notarize: null, windows: "unsigned" });
    expect(signingProblems({}, "mac")).toEqual([]);
    expect(signingSummary(plan, "mac")).toBe(
      "Signing plan: none. The macOS app will be signed ad hoc and not notarized.",
    );
    expect(signingSummary(plan, "win")).toBe(
      "Signing plan: none. The Windows installer will be unsigned.",
    );
  });

  it("signs and notarizes from the owner's variables, naming the method and never a value", () => {
    const apple = { APPLE_ID: "a", APPLE_APP_SPECIFIC_PASSWORD: "b", APPLE_TEAM_ID: "c" };
    const key = { APPLE_API_KEY: "k.p8", APPLE_API_KEY_ID: "d", APPLE_API_ISSUER: "e" };
    const cert = { CSC_LINK: "x", CSC_KEY_PASSWORD: "y" };
    expect(signingPlan({ CSC_NAME: "x", ...apple }).notarize).toBe("apple-id");
    expect(signingPlan({ ...cert, ...key }).notarize).toBe("api-key");
    expect(signingPlan({ ...cert, APPLE_KEYCHAIN_PROFILE: "p" }).notarize).toBe("keychain-profile");
    expect(signingPlan(cert)).toEqual({
      mac: "developer-id",
      notarize: null,
      windows: "certificate",
    });
    expect(signingProblems(cert, "mac")).toEqual([]);
    expect(signingProblems(cert, "win")).toEqual([]);
    expect(signingPlan({ WIN_CSC_LINK: "x", WIN_CSC_KEY_PASSWORD: "y" }).windows).toBe(
      "certificate",
    );
    const summary = signingSummary(
      signingPlan({ CSC_LINK: "secret-file", CSC_KEY_PASSWORD: "y", ...key }),
      "mac",
    );
    expect(summary).toBe(
      "Signing plan: the macOS app will be signed with a Developer ID and notarized (api-key).",
    );
    expect(summary).not.toMatch(/secret|k\.p8/);
    expect(
      signingSummary(
        signingPlan({ WIN_CSC_LINK: "secret-file", WIN_CSC_KEY_PASSWORD: "y" }),
        "win",
      ),
    ).not.toMatch(/secret/);
    const inputs = {
      CSC_LINK: "data:application/x-pkcs12;base64,Rml4dHVyZQ==",
      CSC_KEY_PASSWORD: "FixturePassWord",
      APPLE_API_KEY: "FixtureNotaryKey",
    };
    for (const target of ["mac", "win"] as const) {
      const planLine = signingSummary(signingPlan(inputs), target);
      const partialErrors = signingProblems(inputs, target);
      if (target === "mac") {
        expect(partialErrors).toEqual([
          "APPLE_API_KEY set without APPLE_API_KEY_ID, APPLE_API_ISSUER",
        ]);
      }
      for (const value of Object.values(inputs)) {
        expect(planLine).not.toContain(value);
        expect(partialErrors.join("\n")).not.toContain(value);
      }
    }
  });

  it("#308: a Windows build to be signed after packaging says so in a setting, and only in its one value", () => {
    const later = { CLAWTRATE_WINDOWS_SIGNING: "after-packaging" };
    expect(signingPlan(later)).toEqual({
      mac: "ad-hoc",
      notarize: null,
      windows: "after-packaging",
    });
    expect(signingProblems(later, "win")).toEqual([]);
    expect(signingSummary(signingPlan(later), "win")).toBe(
      "Signing plan: the Windows files will be signed after packaging, by a later job (CLAWTRATE_WINDOWS_SIGNING).",
    );
    // A blank or unknown value stops the build and names the variable, never its value.
    for (const value of ["", " ", "after packaging", "After-Packaging", "true", "1", "unsigned"]) {
      const env = { CLAWTRATE_WINDOWS_SIGNING: value };
      expect(signingProblems(env, "win")).toEqual([
        "CLAWTRATE_WINDOWS_SIGNING must be after-packaging or unset",
      ]);
      expect(() => signingPlan(env)).toThrow(
        "CLAWTRATE_WINDOWS_SIGNING must be after-packaging or unset.",
      );
      expect(() => updateDefines(env, new Date())).toThrow(
        "CLAWTRATE_WINDOWS_SIGNING must be after-packaging or unset.",
      );
    }
    // Windows reads the name in any letter case, a copy of its environment only as it was set.
    for (const name of ["clawtrate_windows_signing", "Clawtrate_Windows_Signing"]) {
      const env = { [name]: "after-packaging" };
      const problem = `${name} must be written CLAWTRATE_WINDOWS_SIGNING`;
      expect(signingProblems(env, "win")).toEqual([problem]);
      expect(() => signingPlan(env)).toThrow(`${problem}.`);
      expect(() => updateDefines(env, new Date())).toThrow(`${problem}.`);
    }
    // A certificate as well would sign twice; the build stops before it starts.
    expect(
      signingProblems({ ...later, WIN_CSC_LINK: "x", WIN_CSC_KEY_PASSWORD: "y" }, "win"),
    ).toEqual(["CLAWTRATE_WINDOWS_SIGNING set with a certificate in WIN_CSC_LINK or CSC_LINK"]);
    // It changes nothing for the Mac.
    expect(signingProblems(later, "mac")).toEqual([]);
  });

  it("takes a certificate and its password together, read as electron-builder reads them, on each system", () => {
    // A certificate alone, or a password alone, never becomes a silent unsigned or passwordless build.
    expect(signingProblems({ CSC_LINK: "x" }, "mac")).toEqual([
      "CSC_LINK set without CSC_KEY_PASSWORD (set it empty for a certificate without a password)",
    ]);
    expect(signingProblems({ CSC_KEY_PASSWORD: "y" }, "mac")).toEqual([
      "CSC_KEY_PASSWORD set without CSC_LINK",
    ]);
    expect(signingProblems({ CSC_NAME: "n", CSC_KEY_PASSWORD: "y" }, "mac")).toEqual([
      "CSC_KEY_PASSWORD set without CSC_LINK",
    ]);
    expect(signingProblems({ WIN_CSC_LINK: "x" }, "win")).toEqual([
      "WIN_CSC_LINK set without WIN_CSC_KEY_PASSWORD or CSC_KEY_PASSWORD (set it empty for a certificate without a password)",
    ]);
    expect(signingProblems({ CSC_LINK: "x" }, "win")).toEqual([
      "CSC_LINK set without WIN_CSC_KEY_PASSWORD or CSC_KEY_PASSWORD (set it empty for a certificate without a password)",
    ]);
    expect(signingProblems({ WIN_CSC_KEY_PASSWORD: "y" }, "win")).toEqual([
      "WIN_CSC_KEY_PASSWORD set without WIN_CSC_LINK or CSC_LINK",
    ]);
    // Windows falls back to the generic variables, each on its own.
    expect(signingProblems({ WIN_CSC_LINK: "x", CSC_KEY_PASSWORD: "y" }, "win")).toEqual([]);
    expect(signingProblems({ CSC_LINK: "x", WIN_CSC_KEY_PASSWORD: "y" }, "win")).toEqual([]);
    // A certificate without a password, only when the password is set empty on purpose.
    expect(signingProblems({ CSC_LINK: "x", CSC_KEY_PASSWORD: "" }, "mac")).toEqual([]);
    expect(signingProblems({ WIN_CSC_LINK: "x", WIN_CSC_KEY_PASSWORD: "" }, "win")).toEqual([]);
    for (const target of ["mac", "win"] as const) {
      expect(signingProblems({ CSC_LINK: "x", CSC_KEY_PASSWORD: " " }, target)).toEqual([
        "CSC_KEY_PASSWORD contains only whitespace (set it empty for a certificate without a password)",
      ]);
    }
    // A blank variable electron-builder would take instead of a good one after it.
    expect(
      signingProblems({ WIN_CSC_LINK: "", CSC_LINK: "x", CSC_KEY_PASSWORD: "y" }, "win"),
    ).toEqual(["WIN_CSC_LINK is set but blank, and hides CSC_LINK"]);
    expect(signingPlan({ WIN_CSC_LINK: "", CSC_LINK: "x" }).windows).toBe("unsigned");
    expect(
      signingProblems(
        { WIN_CSC_LINK: "x", WIN_CSC_KEY_PASSWORD: " ", CSC_KEY_PASSWORD: "y" },
        "win",
      ),
    ).toEqual(["WIN_CSC_KEY_PASSWORD is set but blank, and hides CSC_KEY_PASSWORD"]);
    expect(signingProblems({ CSC_LINK: " " }, "mac")).toEqual(["CSC_LINK is set but blank"]);
    // A system's build reads only its own variables.
    expect(signingProblems({ WIN_CSC_LINK: "x" }, "mac")).toEqual([]);
    expect(signingProblems({ CSC_NAME: "n" }, "mac")).toEqual([]);
  });

  it("stops on a partial set, or on notarizing without an identity, naming only the variables", () => {
    const cert = { CSC_LINK: "x", CSC_KEY_PASSWORD: "y" };
    expect(signingProblems({ ...cert, APPLE_ID: "someone" }, "mac")).toEqual([
      "APPLE_ID set without APPLE_APP_SPECIFIC_PASSWORD, APPLE_TEAM_ID",
    ]);
    expect(signingProblems({ ...cert, APPLE_API_KEY: "k", APPLE_API_ISSUER: "i" }, "mac")).toEqual([
      "APPLE_API_KEY, APPLE_API_ISSUER set without APPLE_API_KEY_ID",
    ]);
    expect(signingProblems({ ...cert, APPLE_KEYCHAIN: "k" }, "mac")).toEqual([
      "APPLE_KEYCHAIN set without APPLE_KEYCHAIN_PROFILE",
    ]);
    expect(signingProblems({ APPLE_KEYCHAIN_PROFILE: "p" }, "mac")).toEqual([
      "notarizing credentials set without CSC_LINK or CSC_NAME to sign with",
    ]);
    expect(signingProblems({ APPLE_ID: "someone" }, "win")).toEqual([]);
  });

  it("refuses a blank notarizing value, so the build and electron-builder pick the same method", () => {
    const cert = { CSC_LINK: "x", CSC_KEY_PASSWORD: "y" };
    const key = { APPLE_API_KEY: "k.p8", APPLE_API_KEY_ID: "d", APPLE_API_ISSUER: "e" };
    // electron-builder would take this APPLE_ID and stop for its missing password after signing.
    expect(signingProblems({ ...cert, ...key, APPLE_ID: " " }, "mac")).toEqual([
      "APPLE_ID is set but blank",
    ]);
    expect(signingProblems({ ...cert, APPLE_KEYCHAIN_PROFILE: "\t" }, "mac")).toEqual([
      "APPLE_KEYCHAIN_PROFILE is set but blank",
    ]);
    expect(signingProblems({ ...cert, CSC_NAME: " " }, "mac")).toEqual([
      "CSC_NAME is set but blank",
    ]);
    expect(signingProblems({ ...cert, ...key }, "mac")).toEqual([]);
  });

  it("reads what codesign says of a bundle's signature", () => {
    expect(
      macSignatureKind(
        "Executable=/x\nIdentifier=dev.clawtrate.desktop\nSignature=adhoc\nTeamIdentifier=not set\n",
      ),
    ).toBe("ad hoc");
    expect(
      macSignatureKind(
        "Identifier=dev.clawtrate.desktop\nAuthority=Developer ID Application: Example (ABCDE12345)\nAuthority=Apple Root CA\n",
      ),
    ).toBe("certificate");
    expect(macSignatureKind("x: code object is not signed at all\n")).toBe("none");
  });

  it("the build prints the plan before building and checks the signature after", () => {
    const build = readFileSync(join(APP, "packaging/build.ts"), "utf8");
    expect(build).toContain("signingProblems(process.env, target)");
    expect(build).toContain("console.log(signingSummary(plan, target));");
    expect(build).toContain('spawnSync("codesign", ["--display", "--verbose=2", app]');
    expect(build.indexOf("signingSummary(")).toBeLessThan(build.indexOf("await build("));
  });

  it("requires a successful readback of the requested signature on each macOS bundle", () => {
    const adHoc = { status: 0, stderr: "Signature=adhoc\n" };
    const certificate = { status: 0, stderr: "Authority=Example\n" };
    expect(checkMacSignature("ad-hoc", adHoc).matches).toBe(true);
    expect(checkMacSignature("developer-id", certificate).matches).toBe(true);
    expect(checkMacSignature("ad-hoc", certificate).matches).toBe(false);
    expect(checkMacSignature("developer-id", adHoc).matches).toBe(false);
    for (const plan of ["ad-hoc", "developer-id"] as const) {
      for (const result of [
        { status: 1, stderr: "Signature=adhoc\n" },
        { status: 1, stderr: "Authority=Example\n" },
        { status: 0, stderr: "code object is not signed at all" },
        { status: null, stderr: null },
      ]) {
        expect(checkMacSignature(plan, result)).toEqual({ kind: "none", matches: false });
      }
    }
  });
});

describe("the constants the build writes for the update engine", () => {
  const now = new Date("2026-11-19T12:00:00.000Z");

  it("without a feed address the build has none, and its release date is the build's time", () => {
    expect(updateDefines({}, now)).toEqual({
      __CLAWTRATE_SIGNED_MAC__: "false",
      __CLAWTRATE_SIGNED_WINDOWS__: "false",
      __CLAWTRATE_UPDATE_FEED__: "null",
      __CLAWTRATE_NIGHTLY_UPDATE_FEED__: "null",
      __CLAWTRATE_RELEASE_DATE__: JSON.stringify("2026-11-19T12:00:00.000Z"),
      __CLAWTRATE_COMMIT__: "null",
    });
  });

  it("F-561: carries the build's commit for support, and only a full one", () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    expect(updateDefines({ CLAWTRATE_COMMIT: commit }, now).__CLAWTRATE_COMMIT__).toBe(
      JSON.stringify(commit),
    );
    for (const bad of ["", "0123456", "main", `${commit}0`])
      expect(updateDefines({ CLAWTRATE_COMMIT: bad }, now).__CLAWTRATE_COMMIT__).toBe("null");
    // A full commit written in capitals is the same commit.
    expect(
      updateDefines({ CLAWTRATE_COMMIT: commit.toUpperCase() }, now).__CLAWTRATE_COMMIT__,
    ).toBe(JSON.stringify(commit));
  });

  it("F-561: an empty or unusable CLAWTRATE_COMMIT never hides the checkout's commit", () => {
    const head = checkoutCommit(APP)!;
    expect(head).toMatch(/^[0-9a-f]{40}$/);
    for (const unusable of [undefined, "", "  ", "main", "0123456"])
      expect(withCommit({ CLAWTRATE_COMMIT: unusable }, APP).CLAWTRATE_COMMIT).toBe(head);
    const named = "0123456789abcdef0123456789abcdef01234567";
    expect(withCommit({ CLAWTRATE_COMMIT: named.toUpperCase() }, APP).CLAWTRATE_COMMIT).toBe(named);
    // Outside a checkout there is none, and git's complaint stays out of the build's output.
    const outside = mkdtempSync(join(tmpdir(), "clawtrate-no-checkout-"));
    try {
      const run = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { checkoutCommit } from ${JSON.stringify(pathToFileURL(join(APP, "packaging/update-defines.ts")).href)};` +
            `console.log(String(checkoutCommit(${JSON.stringify(outside)})));`,
        ],
        {
          cwd: outside,
          encoding: "utf8",
          env: { ...process.env, GIT_CEILING_DIRECTORIES: tmpdir() },
        },
      );
      expect(run.stdout.trim()).toBe("undefined");
      expect(run.stderr).not.toMatch(/git repository/i);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("records signing requests separately for each platform", () => {
    expect(updateDefines({ WIN_CSC_LINK: "fixture" }, now).__CLAWTRATE_SIGNED_WINDOWS__).toBe(
      "true",
    );
    expect(updateDefines({ CLAWTRATE_WINDOWS_SIGNING: "after-packaging" }, now)).toMatchObject({
      __CLAWTRATE_SIGNED_WINDOWS__: "true",
      __CLAWTRATE_SIGNED_MAC__: "false",
    });
    expect(updateDefines({ CSC_NAME: "fixture" }, now).__CLAWTRATE_SIGNED_MAC__).toBe("true");
  });

  it("fixes the optional nightly address under the same build rules", () => {
    const env = { CLAWTRATE_UPDATE_FEED_URL: "https://updates.example/stable" };
    const url = "https://updates.example/nightly";
    expect(
      updateDefines({ ...env, CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: url }, now)
        .__CLAWTRATE_NIGHTLY_UPDATE_FEED__,
    ).toBe(JSON.stringify(url));
    expect(updateDefines({ CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: url }, now)).toMatchObject({
      __CLAWTRATE_UPDATE_FEED__: "null",
      __CLAWTRATE_NIGHTLY_UPDATE_FEED__: JSON.stringify(url),
    });
    expect(() =>
      updateDefines(
        { ...env, CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: "http://updates.example/nightly" },
        now,
      ),
    ).toThrow(/https/);
  });

  it("#4005: a Windows beta build refuses a Stable feed beside the Windows Beta feed", () => {
    const beta = { CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: WINDOWS_BETA_FEED_URL };
    expect(updateDefines(beta, now)).toMatchObject({
      __CLAWTRATE_UPDATE_FEED__: "null",
      __CLAWTRATE_NIGHTLY_UPDATE_FEED__: JSON.stringify(WINDOWS_BETA_FEED_URL),
    });
    expect(() =>
      updateDefines({ ...beta, CLAWTRATE_UPDATE_FEED_URL: "https://updates.example/stable" }, now),
    ).toThrow(/CLAWTRATE_UPDATE_FEED_URL/);
  });

  it("#6985: a Linux beta build refuses a Stable feed beside the Linux Beta feed", () => {
    expect(LINUX_BETA_FEED_URL).toBe("https://clawtrate.dev/updates/channel/beta/linux/feed.json");
    const beta = { CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: LINUX_BETA_FEED_URL };
    expect(updateDefines(beta, now)).toMatchObject({
      __CLAWTRATE_UPDATE_FEED__: "null",
      __CLAWTRATE_NIGHTLY_UPDATE_FEED__: JSON.stringify(LINUX_BETA_FEED_URL),
    });
    expect(() =>
      updateDefines({ ...beta, CLAWTRATE_UPDATE_FEED_URL: "https://updates.example/stable" }, now),
    ).toThrow(`A Linux beta reads ${LINUX_BETA_FEED_URL} alone.`);
  });

  it("takes the feed address and SOURCE_DATE_EPOCH from the build's environment", () => {
    const defines = updateDefines(
      {
        CLAWTRATE_UPDATE_FEED_URL: "https://updates.example/clawtrate/feed.json",
        SOURCE_DATE_EPOCH: "1762000000",
      },
      now,
    );
    expect(defines.__CLAWTRATE_UPDATE_FEED__).toBe(
      JSON.stringify("https://updates.example/clawtrate/feed.json"),
    );
    expect(defines.__CLAWTRATE_RELEASE_DATE__).toBe(JSON.stringify("2025-11-01T12:26:40.000Z"));
  });

  it("refuses an address that is not https, carries credentials or is loopback, and a bad epoch", () => {
    for (const address of [
      "http://updates.example/feed.json",
      "https://u:p@updates.example/f",
      "https://127.0.0.1/f",
      "nonsense",
    ]) {
      expect(() => updateDefines({ CLAWTRATE_UPDATE_FEED_URL: address }, now), address).toThrow(
        /CLAWTRATE_UPDATE_FEED_URL/,
      );
    }
    expect(() => releaseDate({ SOURCE_DATE_EPOCH: "yesterday" }, now)).toThrow(/SOURCE_DATE_EPOCH/);
  });

  it("electron-vite writes them into the main process's bundle only", () => {
    const config = readFileSync(join(APP, "electron.vite.config.ts"), "utf8");
    const main = config.slice(config.indexOf("main: {"), config.indexOf("preload: {"));
    for (const value of ["...updateDefines(buildEnv, new Date())", "...engineDefines(buildEnv)"]) {
      expect(main).toContain(value);
      expect(config.slice(config.indexOf("preload: {"))).not.toContain(value);
    }
    // F-561: the build's environment, with this checkout's commit unless the build names one.
    expect(config).toContain("const buildEnv = withCommit(process.env, process.cwd());");
    expect(config.indexOf("define:")).toBeLessThan(config.indexOf("preload:"));
  });
});

describe("the feed the release writes", () => {
  let dir: string | undefined;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  });

  it("labels a generated nightly feed from the validated package version", () => {
    dir = mkdtempSync(join(tmpdir(), "clawtrate-feed-"));
    const options = {
      dir,
      folder: "https://updates.example/nightly",
      releaseDate: "2026-11-01T00:00:00Z",
    };
    expect(makeFeed({ ...options, version: "1.0.0-beta.20261101.1" }).track).toBe("nightly");
    expect(() => makeFeed({ ...options, version: "1.0.0-alpha.1" })).toThrow(/version/);
  });

  it.each(["/releases", "/releases/", "/releases?dummy=1", "/releases#fixture"])(
    "keeps the installer in the supplied folder %s",
    (folder) => {
      dir = mkdtempSync(join(tmpdir(), "clawtrate-feed-"));
      writeFileSync(join(dir, artifactName("0.2.0", "win-x64")), "a Windows installer");
      const feed = makeFeed({
        version: "0.2.0",
        releaseDate: "2026-11-01T00:00:00.000Z",
        folder: `https://updates.example${folder}`,
        dir,
      });
      expect(feed.files["win-x64"]?.url).toBe(
        "https://updates.example/releases/Clawtrate-0.2.0-win-x64.exe",
      );
      expect(
        parseFeed(
          JSON.stringify(feed),
          new URL("https://updates.example/releases/feed.json"),
          "win-x64",
        ),
      ).toMatchObject({ ok: true, feed: { file: { size: 19 } } });
    },
  );

  it.each(["empty file", "directory"])(
    "refuses a Windows installer at an invalid path (%s)",
    (kind) => {
      dir = mkdtempSync(join(tmpdir(), "clawtrate-feed-"));
      writeFileSync(join(dir, artifactName("0.2.0", "mac-arm64")), "a macOS zip");
      const path = join(dir, artifactName("0.2.0", "win-x64"));
      if (kind === "directory") mkdirSync(path);
      else writeFileSync(path, "");
      const options = {
        version: "0.2.0",
        releaseDate: "2026-11-01T00:00:00.000Z",
        folder: "https://updates.example/releases",
        dir,
      };
      expect(() => makeFeed(options)).toThrow(new Error("win-x64 must be a non-empty artifact."));
    },
  );

  it("names each artifact with its size and SHA-512, and the engine reads it back", () => {
    dir = mkdtempSync(join(tmpdir(), "clawtrate-feed-"));
    const zip = Buffer.from("a macOS zip");
    const exe = Buffer.from("a Windows installer");
    writeFileSync(join(dir, artifactName("0.2.0", "mac-arm64")), zip);
    writeFileSync(join(dir, artifactName("0.2.0", "win-x64")), exe);
    const feed = makeFeed({
      version: "0.2.0",
      releaseDate: "2026-11-01T00:00:00.000Z",
      folder: "https://updates.example/clawtrate",
      dir,
    });
    expect(feed).toEqual({
      format: 1,
      track: "stable",
      version: "0.2.0",
      releaseDate: "2026-11-01T00:00:00.000Z",
      files: {
        "mac-arm64": {
          url: "https://updates.example/clawtrate/Clawtrate-0.2.0-mac-arm64.zip",
          size: zip.length,
          sha512: createHash("sha512").update(zip).digest("base64"),
        },
        "win-x64": {
          url: "https://updates.example/clawtrate/Clawtrate-0.2.0-win-x64.exe",
          size: exe.length,
          sha512: createHash("sha512").update(exe).digest("base64"),
        },
      },
    });
    const read = parseFeed(
      JSON.stringify(feed),
      new URL("https://updates.example/clawtrate/feed.json"),
      "win-x64",
    );
    expect(read).toMatchObject({
      ok: true,
      feed: { version: [0, 2, 0], file: { size: exe.length } },
    });
  });
});

it("accepts the example release feed in the decision", () => {
  const decisions = readFileSync(join(APP, "../../docs/decisions.md"), "utf8");
  const section = decisions.split("## Updates and release signing")[1]!;
  const example = section.match(/```json\s+([\s\S]*?)```/)![1]!;
  const result = parseFeed(
    example,
    new URL("https://updates.example/clawtrate/feed.json"),
    "mac-arm64",
  );
  expect(result).toMatchObject({ ok: true, feed: { file: { size: expect.any(Number) } } });
});

/** An engine feed, as a test changes it. */
type Feed = {
  version: string;
  files: Record<string, { url: string; size: number; sha256: string }>;
  [field: string]: unknown;
};

describe("the engine the app bundles, and the engine package its release ships", () => {
  const VERSION = "0.1.1-beta.20261210.1";
  const TARGETS = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"] as const;
  const url = (target: string, version = VERSION) =>
    `https://github.com/sidebandstudio/clawtrate/releases/download/v${version}/clawtrate-engine-${version}-${target}.tar.gz`;
  const feed = (change: (feed: Feed) => void = () => undefined) => {
    const made: Feed = {
      format: 1,
      version: VERSION,
      releaseDate: "2026-12-10T00:00:00.000Z",
      files: Object.fromEntries(
        TARGETS.map((target, at) => [
          target,
          { url: url(target), size: 1000 + at, sha256: String(at).repeat(64) },
        ]),
      ),
    };
    change(made);
    return `${JSON.stringify(made, null, 2)}\n`;
  };
  const defines = (text: string, env: Record<string, string> = {}) =>
    engineDefines(
      {
        CLAWTRATE_ENGINE_VERSION: VERSION,
        CLAWTRATE_ENGINE_FEED: "/staged/engine-feed.json",
        ...env,
      },
      (path) => {
        expect(path).toBe("/staged/engine-feed.json");
        return text;
      },
    );

  it("without the variables, leaves the version undefined, the team empty and the package null", () => {
    expect(engineDefines({}, () => expect.unreachable("no file is read"))).toEqual({
      __CLAWTRATE_ENGINE_CHAT_URL__: '""',
      __CLAWTRATE_ENGINE_DISCORD_KEY__: '""',
      __CLAWTRATE_ENGINE_TEAM_ID__: '""',
      __CLAWTRATE_ENGINE_PUSH__: '""',
      __CLAWTRATE_ENGINE_PACKAGE__: "null",
    });
  });

  it("gives the bundled engine the release's version and team", () => {
    expect(
      engineDefines({ CLAWTRATE_ENGINE_VERSION: VERSION, CLAWTRATE_ENGINE_TEAM_ID: "ABCDE12345" }),
    ).toEqual({
      __CLAWTRATE_ENGINE_VERSION__: JSON.stringify(VERSION),
      __CLAWTRATE_ENGINE_CHAT_URL__: '""',
      __CLAWTRATE_ENGINE_DISCORD_KEY__: '""',
      __CLAWTRATE_ENGINE_TEAM_ID__: '"ABCDE12345"',
      __CLAWTRATE_ENGINE_PUSH__: '""',
      __CLAWTRATE_ENGINE_PACKAGE__: "null",
    });
    expect(() => engineDefines({ CLAWTRATE_ENGINE_VERSION: "latest" })).toThrow(
      "CLAWTRATE_ENGINE_VERSION is not a version",
    );
    expect(() => engineDefines({ CLAWTRATE_ENGINE_CHAT_URL: "http://chat.example" })).toThrow(
      "CLAWTRATE_ENGINE_CHAT_URL",
    );
    expect(() => engineDefines({ CLAWTRATE_ENGINE_TEAM_ID: "abc" })).toThrow(
      "CLAWTRATE_ENGINE_TEAM_ID is not a team identifier",
    );
  });

  it("#6292: gives the bundled engine the sender its build names, and only an https address", () => {
    const push = "https://push.example/notify";
    expect(engineDefines({ CLAWTRATE_ENGINE_PUSH_URL: ` ${push} ` })).toMatchObject({
      __CLAWTRATE_ENGINE_PUSH__: JSON.stringify(push),
    });
    for (const wrong of [
      "http://push.example/notify",
      "push.example",
      "https://push.example/#part",
    ])
      expect(() => engineDefines({ CLAWTRATE_ENGINE_PUSH_URL: wrong })).toThrow(
        "CLAWTRATE_ENGINE_PUSH_URL",
      );
  });

  it("carries the staged feed's version and files, and nothing else of it, as JSON text", () => {
    const text = defines(feed()).__CLAWTRATE_ENGINE_PACKAGE__!;
    const pkg = JSON.parse(JSON.parse(text) as string) as EnginePackage;
    expect(Object.keys(pkg)).toEqual(["version", "files"]);
    expect(pkg.version).toBe(VERSION);
    expect(Object.keys(pkg.files)).toEqual([...TARGETS]);
    expect(pkg.files["linux-x64"]).toEqual({
      url: url("linux-x64"),
      size: 1002,
      sha256: "2".repeat(64),
    });
  });

  it.each([
    ["a missing target", (f: Feed) => delete f.files["linux-arm64"], "must list exactly"],
    [
      "an extra target",
      (f: Feed) => (f.files["win32-x64"] = f.files["linux-x64"]!),
      "must list exactly",
    ],
    [
      "a wrong address",
      (f: Feed) => (f.files["darwin-x64"]!.url = url("darwin-arm64")),
      "darwin-x64's address",
    ],
    [
      "another release's address",
      (f: Feed) => (f.files["linux-x64"]!.url = url("linux-x64", "0.1.1-beta.20261209.1")),
      "linux-x64's address",
    ],
    ["a size of 0", (f: Feed) => (f.files["linux-x64"]!.size = 0), "whole number from 1 to"],
    [
      "a size that is not whole",
      (f: Feed) => (f.files["linux-x64"]!.size = 1.5),
      "whole number from 1 to",
    ],
    [
      "a size past what the engine and the app take",
      (f: Feed) => (f.files["linux-x64"]!.size = ENGINE_PACKAGE_LIMIT + 1),
      "whole number from 1 to",
    ],
    ["another format", (f: Feed) => (f.format = 2), "is not format 1"],
    [
      "an upper-case SHA-256",
      (f: Feed) => (f.files["linux-x64"]!.sha256 = "A".repeat(64)),
      "64 lower-case hex",
    ],
    [
      "a short SHA-256",
      (f: Feed) => (f.files["linux-x64"]!.sha256 = "a".repeat(63)),
      "64 lower-case hex",
    ],
    [
      "another version",
      (f: Feed) => (f.version = "0.1.1-beta.20261209.1"),
      `is not for version ${VERSION}`,
    ],
  ])("refuses the build for a feed with %s", (_, change, why) => {
    expect(() => defines(feed(change))).toThrow(why);
  });

  it("holds the same limits as the engine's update and the app's install", () => {
    expect(ENGINE_FEED_LIMIT).toBe(MAX_FEED_BYTES);
    expect(ENGINE_PACKAGE_LIMIT).toBe(MAX_PACKAGE_BYTES);
    expect(ENGINE_PACKAGE_LIMIT).toBe(PACKAGE_SIZE_LIMIT);
  });

  it("refuses a feed without the version it must match, or that is not JSON", () => {
    expect(() =>
      engineDefines({ CLAWTRATE_ENGINE_FEED: "/staged/engine-feed.json" }, () => feed()),
    ).toThrow("needs CLAWTRATE_ENGINE_VERSION");
    expect(() => defines("{")).toThrow("is not JSON");
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("is read through src/main/engine-package.ts: null without the define, the package with it", async () => {
    vi.resetModules();
    expect((await import("../src/main/engine-package.ts")).ENGINE_PACKAGE).toBeNull();
    vi.stubGlobal(
      "__CLAWTRATE_ENGINE_PACKAGE__",
      JSON.parse(defines(feed()).__CLAWTRATE_ENGINE_PACKAGE__!),
    );
    vi.resetModules();
    const { ENGINE_PACKAGE } = await import("../src/main/engine-package.ts");
    expect(ENGINE_PACKAGE?.version).toBe(VERSION);
    expect(ENGINE_PACKAGE?.files["darwin-arm64"].url).toBe(url("darwin-arm64"));
    // The shape the machines package takes as it is.
    const taken: ReleasePackage | null = ENGINE_PACKAGE;
    expect(checkPackage(taken)).toEqual(ENGINE_PACKAGE);
  });

  it("is read from the define in that module alone", () => {
    const readers = spawnSync("grep", ["-rl", "__CLAWTRATE_ENGINE_PACKAGE__", "src"], {
      cwd: APP,
      encoding: "utf8",
    }).stdout.trim();
    expect(readers).toBe("src/main/engine-package.ts");
  });
});

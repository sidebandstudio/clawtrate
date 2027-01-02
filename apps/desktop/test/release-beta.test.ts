// The beta release script without a signing identity: every outside tool
// (the vault, git, gh, security, notarytool, the build, ditto, codesign,
// spctl, stapler, the site) is a stand-in, so these checks show what the
// script does with their answers, which process is given each secret, and
// what reaches the output, the staging folder or a leftover file.

import { createPackage } from "@electron/asar";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, userInfo } from "node:os";
import { spawn, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { RESERVATION_FILE } from "../packaging/reservation.ts";
import { OUTPUT_VARIABLE, packageOutput } from "../packaging/output.ts";
import { builderConfig } from "../packaging/config.ts";
import { basename, dirname, join } from "node:path";
import { inspect } from "node:util";
import type * as ChildProcess from "node:child_process";
import type * as Fs from "node:fs";
import { gunzipSync } from "node:zlib";
import type * as Haptics from "../packaging/haptics.ts";
import { nodeHeaders } from "../packaging/haptics.ts";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";

// Two calls a test can make fail, to show what a setup step that fails
// partway leaves; every other call is the real one.
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof Fs>();
  return {
    ...actual,
    mkdtempSync: vi.fn(actual.mkdtempSync),
    writeFileSync: vi.fn(actual.writeFileSync),
  };
});
// Node's headers are those beside the Node running the tests, but where a test gives others.
vi.mock("../packaging/haptics.ts", async (original) => {
  const actual = await original<typeof Haptics>();
  return { ...actual, nodeHeaders: vi.fn(actual.nodeHeaders) };
});
// Every program is the real one, but in a test that answers them (`answered`).
vi.mock("node:child_process", async (original) =>
  (await import("./fixtures/launches.ts")).watched(await original<typeof ChildProcess>()),
);
const realFs = await vi.importActual<typeof Fs>("node:fs");
const { spawnSync: realSpawnSync } =
  await vi.importActual<typeof ChildProcess>("node:child_process");
import {
  dispatchSite,
  buildEnvironment,
  main,
  nextBeta,
  NOTARY_PROFILE,
  p12Bytes,
  p8Text,
  LOCKS_FOLDER,
  prepare as preparing,
  releaseStateFolder,
  publish,
  takeReleaseLock,
  readSecrets,
  readSignature,
  releaseFiles,
  releaseNotes,
  requireNewest,
  requireAppConnections,
  requireEngineConnections,
  run,
  SECRET_NAMES,
  SECURITY,
  SIGNERS_FILE,
  XCRUN,
  signingKeychain,
  stagedRelease,
  Stop,
  verifyApp,
  withdraw,
  zipCheck,
  type Net,
  type PackEngine,
  type Places,
  type Run,
  type RunResult,
  type Secrets,
  type StartBuild,
} from "../packaging/release-beta.ts";
import {
  compiledEngine,
  connectionsModule,
  enginePackageText,
  engineFeedText,
  standInEngine,
  tarballBytes,
  universalConnections,
  universalModule,
  type Packed,
} from "./fixtures/engine-stand-in.ts";
import { answered, holdsValue, SETTING_NAMES, SETTINGS } from "./fixtures/launches.ts";
import { calls as compilerCalls, xcrun, type Compiler } from "./fixtures/xcrun.ts";
import { tarballName } from "../packaging/engine-package.ts";
import { readTarGz } from "../packaging/engine-tar.ts";
import { signingPlan, signingProblems } from "../packaging/signing.ts";
import {
  buildConnections,
  carriedConnections,
  connectionsProblem,
  fatSlices,
  RELEASE_CONNECTION_VARIABLES,
  releaseConnections,
} from "../packaging/connections.ts";
import { parseFeed } from "../src/main/update/feed.ts";
import {
  BETA_FEED_URL,
  LEGACY_BETA_FEED_URL,
  checkBetaFiles,
  makeLatestMac,
  releaseFolder,
  CHAT_SERVICE,
  PUSH_SENDER_URL,
} from "../packaging/beta-files.ts";
import { makeFeed } from "../packaging/feed.ts";
import { SCHEMA_VERSION } from "../../../packages/engine/src/schema.ts";
import type { ReleaseRow } from "../packaging/site-feed.ts";

// A made-up key; its label is joined here so no line reads like a real one.
const LABEL = ["PRIVATE", "KEY"].join(" ");
const KEY = [
  `-----BEGIN ${LABEL}-----`,
  "MIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQgmadeupmadeupmadeup",
  "madeupmadeupmadeupmadeupmadeupmadeupmadeupmadeupmadeupmadeupmade",
  `-----END ${LABEL}-----`,
].join("\n");
const SECRETS: Secrets = {
  APPLE_CLAWTRATE_DEVELOPER_ID_P12_BASE64: Buffer.from("made-up certificate bytes").toString(
    "base64",
  ),
  APPLE_CLAWTRATE_DEVELOPER_ID_P12_PASSWORD: 'p"w\\d',
  APPLE_CLAWTRATE_NOTARY_API_KEY_P8: KEY,
  APPLE_CLAWTRATE_NOTARY_API_KEY_ID: "KEYID12345",
  APPLE_CLAWTRATE_NOTARY_ISSUER_ID: "00000000-made-up0-issuer-000000000000",
};
/** Each secret as a process could be handed it. */
const SECRET_TEXTS = [
  ...Object.values(SECRETS),
  ...KEY.split("\n").slice(1, 3),
  SECRETS.APPLE_CLAWTRATE_NOTARY_ISSUER_ID,
];
const TEAM = "TEAMID1234";
const IDENTITY = "0123456789ABCDEF0123456789ABCDEF01234567";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const ok = (stdout = "", stderr = ""): RunResult => ({ status: 0, stdout, stderr });
const fail = (stderr = "", stdout = ""): RunResult => ({ status: 1, stdout, stderr });

/** What each engine packaging was given, and the release locks held as it started. */
let packed: Array<Packed & { locks: string[] }> = [];
beforeEach(() => {
  packed = [];
});
/** `prepare`, packaging the engine through the stand-in (fixtures/engine-stand-in.ts). */
const prepare = (runner: Run, now: Date, places?: Places, start?: StartBuild) =>
  preparing(
    runner,
    now,
    places,
    start,
    standInEngine(TEAM, (seen) =>
      packed.push({ ...seen, locks: lockFiles(dirname(seen.session.folder)) }),
    ),
  );

/** The vault answers as `fleet secret get` does: the value and a newline. */
function vault(secrets: Partial<Secrets>): Run {
  return (command, args) =>
    command === "fleet" && secrets[args[2] as keyof Secrets] !== undefined
      ? ok(`${secrets[args[2] as keyof Secrets]}\n`)
      : fail("not found");
}

let output: string[];
beforeEach(() => {
  output = [];
  for (const stream of ["log", "error"] as const)
    // An error as the console prints it: with its cause and what else it carries.
    vi.spyOn(console, stream).mockImplementation(
      (text) =>
        void output.push(text instanceof Error ? inspect(text, { depth: null }) : String(text)),
    );
});
afterEach(() => vi.restoreAllMocks());

/** The message of the Stop a call throws. */
async function stopped(call: () => unknown): Promise<string> {
  try {
    await call();
  } catch (error) {
    expect(error).toBeInstanceOf(Stop);
    return (error as Error).message;
  }
  throw new Error("it did not stop");
}

describe("reading the vault", () => {
  it("reads each name with `fleet secret get <NAME> --scope personal`", () => {
    const calls: string[][] = [];
    const runner: Run = (command, args) => {
      calls.push([command, ...args]);
      return vault(SECRETS)(command, args);
    };
    expect(readSecrets(runner)).toEqual({ ok: true, secrets: SECRETS });
    expect(calls).toEqual(
      SECRET_NAMES.map((name) => ["fleet", "secret", "get", name, "--scope", "personal"]),
    );
  });

  it("names every missing secret, and counts a blank one as missing", () => {
    const partial: Partial<Secrets> = { ...SECRETS };
    delete partial.APPLE_CLAWTRATE_NOTARY_API_KEY_P8;
    partial.APPLE_CLAWTRATE_NOTARY_ISSUER_ID = "  ";
    expect(readSecrets(vault(partial))).toEqual({
      ok: false,
      missing: ["APPLE_CLAWTRATE_NOTARY_API_KEY_P8", "APPLE_CLAWTRATE_NOTARY_ISSUER_ID"],
    });
  });

  it("stops before building anything, naming only the missing secrets", async () => {
    const calls: string[] = [];
    const partial = { ...SECRETS } as Partial<Secrets>;
    delete partial.APPLE_CLAWTRATE_DEVELOPER_ID_P12_BASE64;
    // The test's own folders: main never looks in this machine's temporary folder for it.
    const place = places();
    const dead = join(place.state, "clawtrate-signing-Ghi789");
    mkdirSync(dead);
    writeFileSync(join(dead, "pid"), "99999999");
    let code: number;
    try {
      code = await main(
        [],
        (command, args) => {
          calls.push(command);
          return vault(partial)(command, args);
        },
        "darwin",
        place,
      );
      expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([]);
    } finally {
      rmSync(place.root, { recursive: true, force: true });
    }
    expect(output.join("\n")).toContain(`Removed ${dead}`);
    expect(code).toBe(1);
    expect(calls.every((command) => command === "fleet")).toBe(true);
    expect(output.join("\n")).toContain(
      "The vault has no value for APPLE_CLAWTRATE_DEVELOPER_ID_P12_BASE64.",
    );
    for (const value of Object.values(partial)) expect(output.join("\n")).not.toContain(value);
  });
});

describe("where a beta is built", () => {
  it("prepares only on macOS, refusing elsewhere before reading anything", async () => {
    const calls: string[] = [];
    const code = await main(
      [],
      (command) => {
        calls.push(command);
        return fail();
      },
      "linux",
    );
    expect(code).toBe(1);
    expect(calls).toEqual([]);
    expect(output).toEqual(["A Mac beta is built on macOS."]);
  });
});

describe("the secrets' forms", () => {
  it("reads the certificate as base64 only", () => {
    expect(p12Bytes(SECRETS.APPLE_CLAWTRATE_DEVELOPER_ID_P12_BASE64)?.toString()).toBe(
      "made-up certificate bytes",
    );
    expect(p12Bytes("bWFkZS11cA==\n")?.toString()).toBe("made-up");
    for (const bad of ["", "not base64!", "abc"]) expect(p12Bytes(bad)).toBeNull();
  });

  it("reads the notary key as PEM text or as the base64 of it", () => {
    expect(p8Text(KEY)).toBe(`${KEY}\n`);
    expect(p8Text(Buffer.from(KEY).toString("base64"))).toBe(`${KEY}\n`);
    expect(p8Text("just text")).toBeNull();
    expect(p8Text(Buffer.from("just text").toString("base64"))).toBeNull();
  });
});

interface Call {
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv | undefined;
  input?: string | undefined;
  files?: string[];
}

/**
 * `security` and `notarytool` as they answer for a good certificate and key.
 * Each call is recorded with the files then in `dir`; `security -i` steps are
 * keyed by their command's first word, as in `security -i import`.
 */
/**
 * A stand-in for the user's keychain search list, never this machine's own: a
 * path with spaces shows that nothing splits it.
 */
const SEARCH_LIST = ["/Volumes/Keys/login.keychain-db", "/Volumes/Keys/Work Keys.keychain-db"];

/** `security list-keychains -d user` against `list`, which `-s` replaces. */
function listKeychains(list: string[], args: string[]): RunResult | null {
  if (args[0] !== "list-keychains" || args[1] !== "-d" || args[2] !== "user") return null;
  if (args.length === 3) return ok(list.map((path) => `    "${path}"\n`).join(""));
  if (args[3] !== "-s") return fail("unexpected list-keychains");
  list.splice(0, list.length, ...args.slice(4));
  return ok("");
}

function keychainTools(
  calls: Call[],
  overrides: Partial<Record<string, RunResult>> = {},
  dir?: string,
  searchList: string[] = [...SEARCH_LIST],
): Run {
  return (command, args, options) => {
    const files = dir && existsSync(dir) ? readdirSync(dir).sort() : [];
    calls.push({ command, args, env: options?.env, input: options?.input, files });
    const step = args[0] === "-i" ? `-i ${options?.input?.split(" ")[0]}` : args[0];
    const key = `${command.split("/").at(-1)} ${step}`;
    if (overrides[key]) return overrides[key]!;
    const listed = command === SECURITY ? listKeychains(searchList, args) : null;
    if (listed) return listed;
    if (command === SECURITY && args[0] === "-i") return ok("");
    if (command === SECURITY && args[0] === "show-keychain-info")
      return ok("", `Keychain "${args[1]}" lock-on-sleep timeout=3600s\n`);
    if (command === XCRUN && args[0] === "notarytool") return ok("Credentials saved.\n");
    if (command === SECURITY && args[0] === "find-identity")
      return ok(
        `  1) ${IDENTITY} "Developer ID Application: Example (${TEAM})"\n     1 valid identities found\n`,
      );
    return fail(`unexpected ${command}`);
  };
}

describe("the release keychain", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "clawtrate-release-test-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("hands each secret to security or notarytool on its input, one command at a time, never in arguments or environment", () => {
    const calls: Call[] = [];
    const base = { PATH: "/usr/bin", HOME: "/home-of-the-maintainer", NODE_OPTIONS: "--require x" };
    const signing = signingKeychain(keychainTools(calls, {}, dir), SECRETS, dir, base);
    const keychain = join(dir, "release.keychain-db");
    const key = join(dir, "notary.p8");
    expect(signing).toEqual({ keychain, identity: IDENTITY, teamId: TEAM });
    expect(calls.map(({ command, args }) => [command, ...args])).toEqual([
      ...Array.from({ length: 5 }, () => ["/usr/bin/security", "-i"]),
      ["/usr/bin/security", "show-keychain-info", keychain],
      ["/usr/bin/xcrun", "notarytool", "store-credentials", NOTARY_PROFILE, "--keychain", keychain],
      ["/usr/bin/security", "find-identity", "-v", "-p", "codesigning", keychain],
    ]);
    for (const call of calls) {
      const outside = JSON.stringify([call.args, call.env]);
      for (const secret of SECRET_TEXTS) expect(outside).not.toContain(secret);
      expect(call.env).toEqual({ PATH: "/usr/bin", HOME: "/home-of-the-maintainer" });
    }
    // One command per `security -i`, each a single line; its own quoting escapes the quote and backslash.
    const lines = calls.slice(0, 5).map((call) => call.input!);
    for (const line of lines) expect(line.split("\n")).toEqual([expect.any(String), ""]);
    expect(lines[3]).toBe(
      `import "${join(dir, "developer-id.p12")}" -k "${keychain}" -f pkcs12 -P "p\\"w\\\\d" -T /usr/bin/codesign\n`,
    );
    expect(lines.map((line) => line.split(" ")[0])).toEqual([
      "create-keychain",
      "set-keychain-settings",
      "unlock-keychain",
      "import",
      "set-key-partition-list",
    ]);
    expect(calls[6]!.input).toBe(
      `${key}\nKEYID12345\n${SECRETS.APPLE_CLAWTRATE_NOTARY_ISSUER_ID}\n`,
    );
    // The certificate's file exists only up to its import, the key's only for notarytool.
    expect(calls[3]!.files).toEqual(["developer-id.p12"]);
    expect(calls[4]!.files).toEqual([]);
    expect(calls[6]!.files).toEqual(["notary.p8"]);
    expect(calls[7]!.files).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it.each([
    ["security -i create-keychain", "The release keychain's create-keychain step failed."],
    [
      "security -i set-keychain-settings",
      "The release keychain's set-keychain-settings step failed.",
    ],
    ["security -i import", "The release keychain's import step failed."],
    [
      "security -i set-key-partition-list",
      "The release keychain's set-key-partition-list step failed.",
    ],
    ["security show-keychain-info", "does not lock on sleep and after an hour"],
    ["xcrun notarytool", "Apple did not accept the notary API key"],
    ["security find-identity", "no single valid Developer ID Application identity"],
  ])("stops when %s fails, printing none of its input or output", async (tool, message) => {
    const leaked = fail(`bad password ${SECRETS.APPLE_CLAWTRATE_DEVELOPER_ID_P12_PASSWORD}`, KEY);
    const calls: Call[] = [];
    const text = await stopped(() =>
      signingKeychain(keychainTools(calls, { [tool]: leaked }), SECRETS, dir, {}),
    );
    expect(text).toContain(message);
    for (const secret of [...SECRET_TEXTS, dir]) expect(text).not.toContain(secret);
    // It stops at the failing step: nothing after it runs.
    const at = calls.findIndex(
      (call) =>
        `${call.command.split("/").at(-1)} ${call.args[0] === "-i" ? `-i ${call.input!.split(" ")[0]}` : call.args[0]}` ===
        tool,
    );
    expect(at).toBe(calls.length - 1);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("stops when the keychain would not lock on sleep or after an hour", async () => {
    const unlocked = ok("", 'Keychain "k" no-timeout\n');
    expect(
      await stopped(() =>
        signingKeychain(
          keychainTools([], { "security show-keychain-info": unlocked }),
          SECRETS,
          dir,
          {},
        ),
      ),
    ).toBe("The release keychain does not lock on sleep and after an hour.");
  });

  it("refuses a password with a line break, which would end security's command, before writing anything", async () => {
    const calls: Call[] = [];
    const text = await stopped(() =>
      signingKeychain(
        keychainTools(calls),
        { ...SECRETS, APPLE_CLAWTRATE_DEVELOPER_ID_P12_PASSWORD: "a\nb" },
        dir,
      ),
    );
    expect(text).toBe("APPLE_CLAWTRATE_DEVELOPER_ID_P12_PASSWORD has a line break.");
    expect(calls).toEqual([]);
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses a key id that is not Apple's form, before writing anything", async () => {
    expect(
      await stopped(() =>
        signingKeychain(
          keychainTools([]),
          { ...SECRETS, APPLE_CLAWTRATE_NOTARY_API_KEY_ID: "short" },
          dir,
        ),
      ),
    ).toBe("APPLE_CLAWTRATE_NOTARY_API_KEY_ID is not ten letters or digits.");
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe("the build's environment", () => {
  it("keeps only ordinary variables, and names the keychain, identity and profile", () => {
    const signing = {
      keychain: "/private/k/release.keychain-db",
      identity: IDENTITY,
      teamId: TEAM,
    };
    const env = buildEnvironment(
      {
        PATH: "/usr/bin",
        HOME: "/home-of-the-maintainer",
        TMPDIR: "/var/folders/x/",
        CSC_LINK: "/elsewhere.p12",
        CSC_KEY_PASSWORD: "inherited",
        WIN_CSC_LINK: "/elsewhere.pfx",
        APPLE_ID: "someone",
        APPLE_API_KEY: "/elsewhere.p8",
        CLAWTRATE_UPDATE_FEED_URL: "https://elsewhere.example/feed.json",
        NODE_OPTIONS: "--require /elsewhere.js",
        GH_TOKEN: "made-up",
        SOURCE_DATE_EPOCH: "1",
      },
      signing,
      1_790_000_000,
    );
    expect(env).toEqual({
      PATH: "/usr/bin",
      HOME: "/home-of-the-maintainer",
      TMPDIR: "/var/folders/x/",
      CSC_KEYCHAIN: signing.keychain,
      CSC_NAME: IDENTITY,
      APPLE_KEYCHAIN: signing.keychain,
      APPLE_KEYCHAIN_PROFILE: NOTARY_PROFILE,
      CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: BETA_FEED_URL,
      SOURCE_DATE_EPOCH: "1790000000",
    });
    // F-559: a beta reads the new folder alone; the legacy one is only for earlier betas.
    expect(env.CLAWTRATE_NIGHTLY_UPDATE_FEED_URL).toBe(
      "https://clawtrate.dev/updates/channel/beta/feed.json",
    );
    expect(Object.values(env)).not.toContain(LEGACY_BETA_FEED_URL);
    expect(signingPlan(env)).toEqual({
      mac: "developer-id",
      notarize: "keychain-profile",
      windows: "unsigned",
    });
    expect(signingProblems(env, "mac")).toEqual([]);
  });

  const signing = { keychain: "/private/k/release.keychain-db", identity: IDENTITY, teamId: TEAM };

  it("#3679: without the release's sign-in settings, the app build gets neither and sign-in stays off", () => {
    const env = buildEnvironment({ PATH: "/usr/bin" }, signing, 1_790_000_000);
    expect(env).not.toHaveProperty("CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID");
    expect(env).not.toHaveProperty("CLAWTRATE_RELEASE_GOOGLE_GROUPS");
    expect(JSON.parse(releaseConnections(env))).toEqual({ clientId: "", groups: [] });
  });

  it("#4249: passes the early client's settings to the app build, and its text says them after the build's own", () => {
    const early = {
      CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: "early-client",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET: "made-up-early",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "calendar, drive ,mail,",
    };
    const env = buildEnvironment({ ...early, OTHER: "ignored" }, signing, 1_790_000_000);
    expect(env).toMatchObject(early);
    expect(env).not.toHaveProperty("OTHER");
    expect(releaseConnections(env)).toBe(
      '{"clientId":"","groups":[],"early":{"clientId":"early-client","clientSecret":"made-up-early","groups":["calendar","mail"]}}',
    );
  });

  it("#3679: passes the public sign-in settings to the app build, and nothing else", () => {
    expect(RELEASE_CONNECTION_VARIABLES).toEqual([
      "CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID",
      "CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET",
      "CLAWTRATE_RELEASE_GOOGLE_GROUPS",
      "CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID",
      "CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET",
      "CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS",
    ]);
    const env = buildEnvironment(
      {
        PATH: "/usr/bin",
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
        CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail,calendar,drive",
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_KEY: "made-up-other",
        GOOGLE_APPLICATION_CREDENTIALS: "/elsewhere/credentials.json",
        CLAWTRATE_GOOGLE_CLIENT_ID: "runtime-client",
        UNRELATED: "ignored",
      },
      signing,
      1_790_000_000,
    );
    expect(env).toEqual({
      PATH: "/usr/bin",
      CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
      CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
      CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail,calendar,drive",
      CSC_KEYCHAIN: signing.keychain,
      CSC_NAME: IDENTITY,
      APPLE_KEYCHAIN: signing.keychain,
      APPLE_KEYCHAIN_PROFILE: NOTARY_PROFILE,
      CLAWTRATE_NIGHTLY_UPDATE_FEED_URL: BETA_FEED_URL,
      SOURCE_DATE_EPOCH: "1790000000",
    });
    expect(JSON.stringify(env)).not.toContain("made-up-other");
    expect(JSON.parse(releaseConnections(env))).toEqual({
      clientId: "test-desktop-client",
      clientSecret: "made-up-secret",
      groups: ["mail", "calendar"],
    });
  });
});

describe("#3814: every slice of both Mac modules carries this release's sign-in settings", () => {
  const settings = releaseConnections({
    CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
    CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
    CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail,calendar",
  });
  const off = releaseConnections({});
  const none = Buffer.from("module\0no settings\0");
  /** An app whose helpers hold `module` as connections.node. */
  const appWith = (module: Buffer) => {
    const app = join(tempDir("clawtrate-connections-"), "Clawtrate.app");
    mkdirSync(join(app, "Contents", "Helpers"), { recursive: true });
    writeFileSync(join(app, "Contents", "Helpers", "connections.node"), module);
    return app;
  };
  /** The app's refusal of `module` when the release expects `expected`, or null when it passes. */
  const appRefusal = async (module: Buffer, expected: string) => {
    const app = appWith(module);
    try {
      requireAppConnections(app, expected);
      return null;
    } catch (error) {
      expect(error).toBeInstanceOf(Stop);
      return (error as Error).message.replace(app, "<app>");
    }
  };
  /** The stand-in engine's files, with `module` as each Mac tarball's connections.node. */
  const engineWith = async (module?: Buffer) => {
    const out = tempDir("clawtrate-engine-");
    await standInEngine(TEAM)(vi.fn(), VERSION, out, {} as never, {});
    if (module)
      for (const target of ["darwin-arm64", "darwin-x64"] as const)
        writeFileSync(
          join(out, `clawtrate-engine-${VERSION}-${target}.tar.gz`),
          tarballBytes(VERSION, target, module),
        );
    return out;
  };

  it("passes both slices carrying the configured value, and the off default when nothing is configured", async () => {
    expect(
      await appRefusal(universalConnections(connectionsModule(settings)), settings),
    ).toBeNull();
    expect(await appRefusal(universalConnections(connectionsModule(off)), off)).toBeNull();
    expect(await appRefusal(connectionsModule(settings), settings)).toBeNull();
    const engine = await engineWith(universalConnections(connectionsModule(settings)));
    expect(() => requireEngineConnections(engine, VERSION, settings)).not.toThrow();
    const offEngine = await engineWith();
    expect(() => requireEngineConnections(offEngine, VERSION, off)).not.toThrow();
  });

  it("#4249: passes only modules whose early client is this release's too", async () => {
    const release = (more: NodeJS.ProcessEnv) =>
      releaseConnections({
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
        CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail,calendar",
        ...more,
      });
    const both = release({
      CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: "early-client",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET: "made-up-early",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "mail",
    });
    const module = connectionsModule(both);
    expect(carriedConnections(module)).toEqual([both]);
    expect(connectionsProblem(universalConnections(module), both)).toBeNull();
    const engine = await engineWith(universalConnections(module));
    expect(() => requireEngineConnections(engine, VERSION, both)).not.toThrow();
    const other = release({
      CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: "other-client",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET: "made-up-early",
      CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "mail",
    });
    for (const [carried, expected] of [
      [settings, both],
      [both, settings],
      [other, both],
    ] as const)
      expect(
        await appRefusal(universalConnections(module, connectionsModule(carried)), expected),
      ).toMatch(
        /has other Google sign-in settings than this release's in the (arm64|x86_64) slice/,
      );
    expect(connectionsProblem(Buffer.concat([module, module]), both)).toBe(
      "has more than one set of Google sign-in settings in the only slice",
    );
  });

  it("stops on a universal module with one slice good and the other without settings", async () => {
    const good = connectionsModule(settings);
    expect(await appRefusal(universalConnections(good, none), settings)).toBe(
      "<app>: its connections.node has no Google sign-in settings in the x86_64 slice.",
    );
    expect(await appRefusal(universalConnections(none, good), settings)).toBe(
      "<app>: its connections.node has no Google sign-in settings in the arm64 slice.",
    );
  });

  it("stops when the release asks for settings and a module carries the default", async () => {
    expect(await appRefusal(universalConnections(), settings)).toBe(
      "<app>: its connections.node has other Google sign-in settings than this release's in the arm64 slice.",
    );
    const engine = await engineWith();
    expect(await stopped(() => requireEngineConnections(engine, VERSION, settings))).toBe(
      `clawtrate-engine-${VERSION}-darwin-arm64.tar.gz: its lib/connections.node has other Google sign-in settings than this release's in the arm64 slice.`,
    );
  });

  it("stops on a slice with another value or two, a thin module with the wrong value, and a missing slice", async () => {
    const good = connectionsModule(settings);
    const other = connectionsModule(
      releaseConnections({
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
        CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail",
      }),
    );
    expect(await appRefusal(universalConnections(good, other), settings)).toBe(
      "<app>: its connections.node has other Google sign-in settings than this release's in the x86_64 slice.",
    );
    expect(
      await appRefusal(universalConnections(good, Buffer.concat([good, good])), settings),
    ).toBe(
      "<app>: its connections.node has more than one set of Google sign-in settings in the x86_64 slice.",
    );
    expect(await appRefusal(other, settings)).toBe(
      "<app>: its connections.node has other Google sign-in settings than this release's in the only slice.",
    );
    expect(await appRefusal(universalModule([["arm64", good]]), settings)).toBe(
      "<app>: its connections.node has no x86_64 slice.",
    );
    const cut = universalConnections(good).subarray(0, 4096 + 8);
    expect(await appRefusal(cut, settings)).toBe(
      "<app>: its connections.node is not a readable universal module.",
    );
    const missing = join(tempDir("clawtrate-connections-"), "Clawtrate.app");
    expect(await stopped(() => requireAppConnections(missing, settings))).toBe(
      `${missing}: its connections.node could not be read.`,
    );
    const engine = await engineWith(universalConnections(good, other));
    expect(await stopped(() => requireEngineConnections(engine, VERSION, settings))).toBe(
      `clawtrate-engine-${VERSION}-darwin-arm64.tar.gz: its lib/connections.node has other Google sign-in settings than this release's in the x86_64 slice.`,
    );
    writeFileSync(join(engine, `clawtrate-engine-${VERSION}-darwin-arm64.tar.gz`), "not a tarball");
    expect(await stopped(() => requireEngineConnections(engine, VERSION, settings))).toBe(
      `clawtrate-engine-${VERSION}-darwin-arm64.tar.gz could not be read for its Google sign-in settings.`,
    );
  });

  it.skipIf(process.platform !== "darwin")(
    "finds the settings in both slices of a real build",
    async () => {
      // A release compiles in its state folder, whose path has a space.
      const file = join(tempDir("clawtrate connections "), "connections.node");
      const earlyFile = join(tempDir("clawtrate connections "), "connections.node");
      const early = {
        CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: "early-client",
        CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET: "made-up-early",
        CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS: "calendar",
      };
      const temp = tempDir("clawtrate-connections-tmp-");
      vi.stubEnv("TMPDIR", temp);
      try {
        await buildConnections(file, {
          CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client",
          CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
          CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail,calendar",
        });
        await buildConnections(earlyFile, early);
      } finally {
        vi.unstubAllEnvs();
      }
      expect(realFs.readdirSync(temp)).toEqual([]);
      const withEarly = realFs.readFileSync(earlyFile);
      expect(connectionsProblem(withEarly, releaseConnections(early))).toBeNull();
      expect(connectionsProblem(withEarly, off)).not.toBeNull();
      const built = realFs.readFileSync(file);
      const slices = fatSlices(built)!;
      expect(slices.map((slice) => slice.arch).sort()).toEqual(["arm64", "x86_64"]);
      for (const slice of slices) expect(carriedConnections(slice.bytes)).toEqual([settings]);
      expect(connectionsProblem(built, settings)).toBeNull();
      expect(connectionsProblem(built, off)).toMatch(
        /^has other Google sign-in settings than this release's in the (arm64|x86_64) slice$/,
      );
    },
  );
});

it.skipIf(process.platform !== "darwin")(
  "#4249: a failed compile names neither the settings nor the compiler's arguments",
  async () => {
    const temp = tempDir("clawtrate-connections-tmp-");
    const out = tempDir("clawtrate-connections-");
    vi.stubEnv("TMPDIR", temp);
    let failure: unknown;
    try {
      // A trigraph: the compiler refuses the line that holds it, and quotes that line.
      await buildConnections(join(out, "connections.node"), {
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID: "test-desktop-client??/",
        CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET: "made-up-secret",
        CLAWTRATE_RELEASE_GOOGLE_GROUPS: "mail",
      });
    } catch (error) {
      failure = error;
    } finally {
      vi.unstubAllEnvs();
    }
    expect(failure).toBeInstanceOf(Error);
    // As Node prints an error nobody caught: its message, stack and every property.
    const printed = inspect(failure, { depth: null });
    expect(printed).toContain("connections.node could not be compiled (exit 1).");
    expect(printed).not.toMatch(/made-up-secret|test-desktop-client|CLAWTRATE_CONNECTIONS/);
    expect([...realFs.readdirSync(temp), ...realFs.readdirSync(out)]).toEqual([]);
  },
);

describe("versions", () => {
  const DATED = ["v0.1.1-beta.20261211.5", "v0.1.1-beta.20261211.4", "v0.1.0"];

  it("starts X.Y at X.Y.0 when no tag of it exists, whatever the checked-in last number", () => {
    expect(nextBeta("0.2.0", [])).toBe("0.2.0");
    expect(nextBeta("0.2.0", DATED)).toBe("0.2.0");
    expect(nextBeta("0.2.7", DATED)).toBe("0.2.0");
    expect(nextBeta("0.3.0", [...DATED, "v0.2.4"])).toBe("0.3.0");
  });

  it("takes one more than the highest last number of X.Y, compared as numbers", () => {
    expect(nextBeta("0.2.0", [...DATED, "v0.2.0"])).toBe("0.2.1");
    expect(nextBeta("0.2.0", ["v0.2.9", "v0.2.0", "v0.2.1"])).toBe("0.2.10");
    expect(nextBeta("0.2.0", ["v0.2.10", "v0.2.9"])).toBe("0.2.11");
    // A dated tag of X.Y counts too, so the next is newer than it.
    expect(nextBeta("0.2.0", ["v0.2.3-beta.20261201.1"])).toBe("0.2.4");
  });

  it("counts only whole version tags", () => {
    expect(nextBeta("0.2.0", ["v0.2.1e12", "0.2.5", "v0.2.01", "v0.2.3x", "plugins-v0.2.4"])).toBe(
      "0.2.0",
    );
  });

  it("refuses a checked-in version that is not three numbers", () => {
    expect(() => nextBeta("0.2.0-beta.20261211.1", [])).toThrow(Stop);
    expect(() => nextBeta("0.2", [])).toThrow(Stop);
  });

  it("refuses a dated version once a three-numbered tag exists, and an older or equal one", () => {
    expect(() => requireNewest("0.1.1-beta.20261212.1", DATED)).not.toThrow();
    expect(() => requireNewest("0.2.1-beta.20261212.1", [...DATED, "v0.2.0"])).toThrow(
      "0.2.1-beta.20261212.1 is dated, but v0.2.0 exists: betas have three numbers from then on.",
    );
    expect(() => requireNewest("0.1.1-beta.20261212.1", [...DATED, "v0.2.0"])).toThrow(Stop);
    expect(() => requireNewest("0.2.0", DATED)).not.toThrow();
    expect(() => requireNewest("0.2.1", [...DATED, "v0.2.0"])).not.toThrow();
    expect(() => requireNewest("0.2.0", [...DATED, "v0.2.0"])).toThrow(
      "0.2.0 is not newer than v0.2.0.",
    );
  });
});

/** codesign, spctl and stapler as they answer for a notarized, stapled Developer ID app. */
function macTools(version: () => string, overrides: Record<string, RunResult> = {}): Run {
  return (command, args) => {
    const key = `${command} ${args[0]}`;
    if (overrides[key]) return overrides[key]!;
    const app = args.at(-1)!;
    if (command === "plutil")
      return ok(args[1] === "CFBundleIdentifier" ? "dev.clawtrate.desktop\n" : `${version()}\n`);
    if (command === "lipo") return ok(app.includes("mac-x64") ? "x86_64\n" : "arm64\n");
    if (command === "codesign" && args[0] === "--verify") return ok();
    if (command === "codesign")
      return ok(
        "",
        `Executable=${app}/Contents/MacOS/Clawtrate\nIdentifier=dev.clawtrate.desktop\nAuthority=Developer ID Application: Example (${TEAM})\nAuthority=Developer ID Certification Authority\nTeamIdentifier=${TEAM}\n`,
      );
    if (command === "spctl") return ok("", `${app}: accepted\nsource=Notarized Developer ID\n`);
    if (command === "xcrun") return ok("The validate action worked!\n");
    return fail(`unexpected ${command}`);
  };
}

describe("checking an app as it ships", () => {
  const root = mkdtempSync(join(tmpdir(), "clawtrate-verify-"));
  const app = join(root, "verify-mac-arm64", "Clawtrate.app");
  beforeAll(() => placeAsar(app));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const expected = { version: "0.1.1-beta.20261120.1", arch: "arm64" as const };
  const tools = (overrides: Record<string, RunResult> = {}) =>
    macTools(() => expected.version, overrides);

  it("reads the team from the signature", () => {
    expect(verifyApp(tools(), app, expected)).toEqual({ teamId: TEAM });
    expect(readSignature("Identifier=a\nTeamIdentifier=not set\n")).toEqual({
      identifier: "a",
      teamId: "not set",
      authority: null,
    });
  });

  it.each([
    [
      "codesign --verify",
      fail("a sealed resource is missing"),
      "codesign --verify --deep --strict",
    ],
    ["spctl --assess", fail("rejected"), "spctl --assess --type execute"],
    ["spctl --assess", ok("", "accepted\nsource=Developer ID\n"), "notarized Developer ID"],
    ["xcrun stapler", fail("does not have a ticket stapled"), "xcrun stapler validate"],
    ["lipo -archs", ok("x86_64\n"), "architecture arm64"],
    [
      "codesign --display",
      ok(
        "",
        "Identifier=dev.clawtrate.desktop\nAuthority=Apple Development: x\nTeamIdentifier=TEAMID1234\n",
      ),
      "Developer ID Application signature",
    ],
    [
      "codesign --display",
      ok("", "Identifier=dev.clawtrate.desktop\nSignature=adhoc\n"),
      "Developer ID Application signature",
    ],
  ])("refuses when %s answers otherwise", (tool, answer, check) => {
    expect(() => verifyApp(tools({ [tool]: answer }), app, expected)).toThrow(check);
  });

  it.each([
    ["plutil -extract", fail("", "dev.clawtrate.desktop\n"), "plutil CFBundleIdentifier"],
    ["lipo -archs", fail("", "arm64\n"), "lipo -archs"],
    [
      "codesign --display",
      fail(
        `Identifier=dev.clawtrate.desktop\nAuthority=Developer ID Application: Example (${TEAM})\nTeamIdentifier=${TEAM}\n`,
      ),
      "codesign --display",
    ],
    ["spctl --assess", fail("source=Notarized Developer ID\n"), "spctl --assess --type execute"],
  ])("refuses when %s fails even with the expected output", (tool, answer, check) => {
    expect(() => verifyApp(tools({ [tool]: answer }), app, expected)).toThrow(`${check} failed.`);
  });

  it("refuses another bundle id or version", () => {
    expect(() =>
      verifyApp(
        macTools(() => "0.1.0"),
        app,
        expected,
      ),
    ).toThrow(`version ${expected.version}`);
  });
});

/**
 * An app.asar whose main bundle holds each of `feeds` as its own string literal, as a build does, and
 * whose engine, a script beside it, holds `sender` and `chat`.
 */
async function compiledAsar(
  feeds: string[],
  sender = PUSH_SENDER_URL,
  chat: readonly string[] = [],
): Promise<string> {
  const dir = tempDir("clawtrate-asar-");
  mkdirSync(join(dir, "app", "out", "main"), { recursive: true });
  writeFileSync(
    join(dir, "app", "out", "main", "index.js"),
    feeds.map((feed, index) => `const FEED_${index} = ${JSON.stringify(feed)};\n`).join(""),
  );
  mkdirSync(join(dir, "app", "out", "main", "chunks"));
  writeFileSync(
    join(dir, "app", "out", "main", "chunks", "engine.js"),
    `const SENDER = ${JSON.stringify(sender)};\nconst CHAT = ${JSON.stringify(chat)};\n`,
  );
  await createPackage(join(dir, "app"), join(dir, "app.asar"));
  return join(dir, "app.asar");
}
const BUILT_ASAR = await compiledAsar([BETA_FEED_URL, enginePackageText("0.2.0")]);

/** Puts `asar` into `app`'s resources, and `connections` into its helpers. */
function placeAsar(app: string, asar = BUILT_ASAR, connections = universalConnections()) {
  const resources = join(app, "Contents", "Resources");
  mkdirSync(resources, { recursive: true });
  copyFileSync(asar, join(resources, "app.asar"));
  const helpers = join(app, "Contents", "Helpers");
  mkdirSync(helpers, { recursive: true });
  writeFileSync(join(helpers, "connections.node"), connections);
}

/** The beta these tests prepare: the first of 0.2, after the dated betas the remote has. */
const VERSION = "0.2.0";
const TAG = `v${VERSION}`;
const NOW = new Date("2026-11-20T18:00:00Z");
const ZIPS = [`Clawtrate-${VERSION}-mac-arm64.zip`, `Clawtrate-${VERSION}-mac-x64.zip`];
/** The engine's files the release carries, as engine-package.ts names them. */
const ENGINE_FILES = [
  ...["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"].map(
    (target) => `clawtrate-engine-${VERSION}-${target}.tar.gz`,
  ),
  "engine-feed.json",
  "engine-feed.json.sig",
  "engine-SHA256SUMS",
];
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/** A run's own folders: the staging folder, the app and the temporary folder. */
function places(): Places & { root: string } {
  const root = mkdtempSync(join(tmpdir(), "clawtrate-release-test-"));
  const appDir = join(root, "app");
  mkdirSync(appDir, { recursive: true });
  mkdirSync(join(root, "state"), { mode: 0o700 });
  writeFileSync(join(appDir, "package.json"), JSON.stringify({ version: "0.2.0" }));
  return { root, appDir, staging: join(root, "staging"), state: join(root, "state") };
}

/** git, gh, the vault, the keychain tools, candidate-build.ts and the Mac tools. */
function tools(
  build: (out: string, version: string, env: NodeJS.ProcessEnv) => RunResult,
  overrides: Record<string, RunResult> = {},
  /** The app.asar each unpacked app holds. */
  asar = BUILT_ASAR,
  /** The connections.node each unpacked app holds. */
  connections = universalConnections(),
) {
  const calls: Call[] = [];
  let current = "";
  const searchList = [...SEARCH_LIST];
  const keychain = keychainTools(calls, {}, undefined, searchList);
  const mac = macTools(() => current, overrides);
  const seen: { env?: NodeJS.ProcessEnv; signingFiles?: string[]; searchList?: string[] } = {};
  const runner: Run = (command, args, options) => {
    if (command === "fleet") return vault(SECRETS)(command, args);
    if (command === SECURITY || command === XCRUN) return keychain(command, args, options);
    calls.push({ command, args, env: options?.env, input: options?.input });
    if (command === "git" && args[0] === "status") return ok("");
    if (command === "git" && args[0] === "rev-parse") return ok(`${COMMIT}\n`);
    if (command === "git" && args[0] === "ls-remote")
      return ok(`${COMMIT}\trefs/tags/v0.1.1-beta.20261120.1\n`);
    if (command === "gh")
      return ok(
        `${JSON.stringify({ tag_name: "v0.1.0-beta.20261101.1", draft: false, prerelease: true, assets: [] })}\n`,
      );
    if (command === process.execPath) {
      current = args[2]!;
      seen.env = options!.env!;
      // What the build could open in the signing folder.
      seen.signingFiles = readdirSync(dirname(options!.env!.CSC_KEYCHAIN!)).sort();
      seen.searchList = [...searchList];
      return build(args[1]!, args[2]!, options!.env!);
    }
    // The update helper's ZIP check that zipCheck builds: it passes every zip.
    if (basename(command) === "check-zip") return overrides["check-zip"] ?? ok("ok\n");
    if (command === "ditto" && overrides[`ditto ${args[0]}`]) return overrides[`ditto ${args[0]}`]!;
    if (command === "ditto") {
      if (args[0] === "-x") placeAsar(join(args.at(-1)!, "Clawtrate.app"), asar, connections);
      return ok();
    }
    return mac(command, args, options);
  };
  return { runner, calls, seen, searchList };
}

/** Where the stand-in build writes, as config.ts tells electron-builder: the run's own folder, or dist. */
const builtInto = (appDir: string, env: NodeJS.ProcessEnv = {}) =>
  env[OUTPUT_VARIABLE] ?? join(appDir, "dist");

const builds =
  (appDir: string, signed = "certificate") =>
  (out: string, version: string, env: NodeJS.ProcessEnv = {}): RunResult => {
    // As candidate-build.ts: electron-builder writes its output, and the zips
    // go into the reserved version folder.
    mkdirSync(join(builtInto(appDir, env), "mac-arm64"), { recursive: true });
    mkdirSync(out, { recursive: true });
    for (const key of ["mac-arm64", "mac-x64"]) {
      writeFileSync(join(out, `Clawtrate-${version}-${key}.zip`), `zip of ${key}`);
      writeFileSync(
        join(out, `${key}.json`),
        JSON.stringify({
          commit: COMMIT,
          packagerReadback: signed,
          sha512: createHash("sha512").update(`zip of ${key}`).digest("base64"),
        }),
      );
    }
    return ok();
  };

describe("preparing a beta from start to finish, with stand-ins for every tool", () => {
  let place: ReturnType<typeof places>;
  beforeEach(() => {
    place = places();
  });
  afterEach(() => rmSync(place.root, { recursive: true, force: true }));

  it("stages the zips, the Beta feed and latest-mac.json, and gives the build no secret", async () => {
    const { runner, calls, seen } = tools(builds(place.appDir));
    await prepare(runner, NOW, place);
    const out = join(place.staging, VERSION);
    expect(readdirSync(out).sort()).toEqual(
      [...ZIPS, "feed.json", "latest-mac.json", ...ENGINE_FILES, "notes.md", "release.json"].sort(),
    );
    // The signing folder is gone, and so is dist.
    expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([]);
    expect(existsSync(join(place.appDir, "dist"))).toBe(false);
    const keychain = seen.env!.CSC_KEYCHAIN!;
    const signingDir = dirname(keychain);
    expect(dirname(signingDir)).toBe(place.state);
    expect(basename(signingDir)).toMatch(/^clawtrate-signing-[A-Za-z0-9]{6}$/);
    expect(basename(keychain)).toBe("release.keychain-db");
    expect(seen.env!.CSC_NAME).toBe(IDENTITY);
    // Neither raw credential file exists when the build starts.
    // No credential: the run's pid, the search list it put back afterwards, and the engine.
    expect(seen.signingFiles).toEqual(["engine", "pid", "search-list.json"]);
    // No process saw a secret in its arguments or environment.
    for (const call of calls) {
      const outside = JSON.stringify([call.args, call.env ?? {}]);
      for (const secret of SECRET_TEXTS) expect(outside).not.toContain(secret);
    }

    const download = `https://github.com/sidebandstudio/clawtrate/releases/download/${TAG}/`;
    const feedText = readFileSync(join(out, "feed.json"), "utf8");
    const latestText = readFileSync(join(out, "latest-mac.json"), "utf8");
    expect(checkBetaFiles(TAG, feedText, latestText)).toEqual({
      feed: feedText,
      latest: latestText,
    });
    expect(
      parseFeed(feedText, new URL(BETA_FEED_URL), "mac-x64", undefined, "nightly"),
    ).toMatchObject({ ok: true });
    expect(JSON.parse(latestText)).toEqual({
      teamIdentifier: TEAM,
      arm64: { version: VERSION, url: `${download}${ZIPS[0]}`, sha256: sha256("zip of mac-arm64") },
      x86_64: { version: VERSION, url: `${download}${ZIPS[1]}`, sha256: sha256("zip of mac-x64") },
    });
    expect(JSON.parse(feedText)).toMatchObject({
      track: "nightly",
      version: VERSION,
      releaseDate: "2026-11-20T18:00:00.000Z",
      // F-559: the address both apps were checked to read.
      buildFeed: BETA_FEED_URL,
    });
    const record = sha256(readFileSync(join(out, "release.json")));
    expect(stagedRelease(place.staging, VERSION, record).plan).toMatchObject({
      version: VERSION,
      tag: TAG,
      commit: COMMIT,
      teamId: TEAM,
    });
    expect(output).toContain(`  release.json  sha256 ${record}`);
    expect(output.join("\n")).toContain(`pnpm release:beta --publish ${VERSION} ${record}`);
    const everything = [
      output.join("\n"),
      ...readdirSync(out).map((name) => readFileSync(join(out, name), "utf8")),
    ].join("\n");
    for (const secret of SECRET_TEXTS) expect(everything).not.toContain(secret);
  });

  it("#8386: the feed ends with the record schema this version keeps, and nothing else in it changes", async () => {
    await prepare(tools(builds(place.appDir)).runner, NOW, place);
    const text = readFileSync(join(place.staging, VERSION, "feed.json"), "utf8");
    const added = `,\n  "record": ${SCHEMA_VERSION}\n}\n`;
    expect(text.endsWith(added)).toBe(true);
    const before = JSON.parse(`${text.slice(0, -added.length)}\n}\n`);
    expect(Object.keys(before)).toEqual([
      "format",
      "track",
      "version",
      "releaseDate",
      "files",
      "buildFeed",
    ]);
  });

  it("packages the engine once, with the run's own lock and keychain, and builds the app to carry it", async () => {
    const { runner, calls, seen } = tools(builds(place.appDir));
    await prepare(runner, NOW, place);
    expect(packed).toHaveLength(1);
    const [engine] = packed;
    const keychain = seen.env!.CSC_KEYCHAIN!;
    // Under the run's one lock, with the keychain the app is signed with, made once.
    expect(engine!.locks).toHaveLength(1);
    expect(engine!.locks[0]).toMatch(new RegExp(`^release-${process.pid}-`));
    expect(engine!.session.signing).toEqual({ keychain, identity: IDENTITY, teamId: TEAM });
    expect(engine!.session.folder).toBe(dirname(keychain));
    expect(engine!.runner).toBe(runner);
    expect(engine!.version).toBe(VERSION);
    const made = calls.filter(
      (call) => call.command === SECURITY && call.input?.startsWith("create-keychain"),
    );
    expect(made).toHaveLength(1);
    // In the private signing folder, so the build starts from an empty version folder.
    expect(dirname(engine!.out)).toBe(dirname(keychain));
    expect(seen.env).toMatchObject({
      CLAWTRATE_ENGINE_VERSION: VERSION,
      CLAWTRATE_ENGINE_TEAM_ID: TEAM,
      CLAWTRATE_ENGINE_FEED: join(engine!.out, "engine-feed.json"),
      CLAWTRATE_ENGINE_PUSH_URL: PUSH_SENDER_URL,
    });
  });

  it("#4187: the app's build is given neither chat value, also when the shell has them", async () => {
    for (const [name, value] of Object.entries(CHAT_SERVICE)) vi.stubEnv(name, value);
    onTestFinished(() => void vi.unstubAllEnvs());
    const { runner, seen } = tools(builds(place.appDir));
    await prepare(runner, NOW, place);
    expect(seen.env).toMatchObject({ CLAWTRATE_ENGINE_PUSH_URL: PUSH_SENDER_URL });
    for (const name of Object.keys(CHAT_SERVICE)) expect(seen.env).not.toHaveProperty(name);
  });

  it("stages the engine's files and lists them in release.json beside the Mac files", async () => {
    await prepare(tools(builds(place.appDir)).runner, NOW, place);
    const out = join(place.staging, VERSION);
    const plan = JSON.parse(readFileSync(join(out, "release.json"), "utf8")) as {
      files: Array<{ name: string; size: number; sha512: string; sha256: string }>;
    };
    expect(plan.files.map((file) => file.name)).toEqual([
      ...ZIPS,
      "feed.json",
      "latest-mac.json",
      ...ENGINE_FILES,
    ]);
    expect(readFileSync(join(out, "engine-feed.json"), "utf8")).toBe(engineFeedText(VERSION));
    for (const file of plan.files.slice(4)) {
      const bytes = readFileSync(join(out, file.name));
      expect(file).toEqual({
        name: file.name,
        size: bytes.length,
        sha512: createHash("sha512").update(bytes).digest("base64"),
        sha256: sha256(bytes),
      });
    }
    const linux = plan.files.find((file) => file.name === ENGINE_FILES[2])!;
    expect(linux.sha256).toBe(sha256(tarballBytes(VERSION, "linux-x64")));
    // The Mac files are as they were: the notes name the zips alone.
    expect(readFileSync(join(out, "notes.md"), "utf8")).not.toContain("clawtrate-engine");
  });

  it("stages nothing from an app built without this release's engine package", async () => {
    for (const asar of [
      await compiledAsar([BETA_FEED_URL]),
      await compiledAsar([BETA_FEED_URL, enginePackageText("0.1.1-beta.20261120.1")]),
    ]) {
      const { runner } = tools(builds(place.appDir), {}, asar);
      const text = await stopped(() => prepare(runner, NOW, place));
      expect(text).toMatch(/Clawtrate\.app is not built with this release's engine package\.$/);
      expect(existsSync(join(place.staging, VERSION))).toBe(false);
    }
  });

  it("#6292: stages nothing from an app whose own engine isn't built with the sender", async () => {
    for (const sender of ["", "https://push.example/notify"]) {
      const asar = await compiledAsar([BETA_FEED_URL, enginePackageText("0.2.0")], sender);
      const { runner } = tools(builds(place.appDir), {}, asar);
      const text = await stopped(() => prepare(runner, NOW, place));
      expect(text).toMatch(/Clawtrate\.app: its own engine is not built with https:\/\/\S+\.$/);
      expect(existsSync(join(place.staging, VERSION))).toBe(false);
    }
  });

  it.each(Object.keys(CHAT_SERVICE) as (keyof typeof CHAT_SERVICE)[])(
    "#4187: stages nothing from an app whose own engine is built with %s",
    async (name) => {
      const feeds = [BETA_FEED_URL, enginePackageText("0.2.0")];
      const asar = await compiledAsar(feeds, PUSH_SENDER_URL, [CHAT_SERVICE[name]]);
      const text = await stopped(() =>
        prepare(tools(builds(place.appDir), {}, asar).runner, NOW, place),
      );
      expect(text).toMatch(new RegExp(`its own engine is built with ${name}\\.$`));
      expect(existsSync(join(place.staging, VERSION))).toBe(false);
    },
  );

  it("stages nothing from an app that has apps when CLAWTRATE_APPS=off asked for none", async () => {
    vi.stubEnv("CLAWTRATE_APPS", "off");
    onTestFinished(() => void vi.unstubAllEnvs());
    const { runner, seen } = tools(builds(place.appDir));
    const text = await stopped(() => prepare(runner, NOW, place));
    expect(text).toMatch(/its own engine was built with apps on, and CLAWTRATE_APPS asks for them/);
    // The build was given the setting: only what it made is wrong.
    expect(seen.env).toMatchObject({ CLAWTRATE_APPS: "off" });
    expect(existsSync(join(place.staging, VERSION))).toBe(false);
  });

  it("#3814: stages nothing from a universal app whose x86_64 slice carries no sign-in settings", async () => {
    const app = universalConnections(connectionsModule(), Buffer.from("module\0no settings\0"));
    const { runner } = tools(builds(place.appDir), {}, BUILT_ASAR, app);
    const text = await stopped(() => prepare(runner, NOW, place));
    expect(text).toMatch(
      /Clawtrate\.app: its connections\.node has no Google sign-in settings in the x86_64 slice\.$/,
    );
    expect(existsSync(join(place.staging, VERSION))).toBe(false);
  });

  it("#3814: builds nothing when the release asks for sign-in settings and the engine carries the default", async () => {
    vi.stubEnv("CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID", "test-desktop-client");
    vi.stubEnv("CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET", "made-up-secret");
    vi.stubEnv("CLAWTRATE_RELEASE_GOOGLE_GROUPS", "mail,calendar");
    try {
      // The app and the engine both carry the default.
      const { runner, calls } = tools(builds(place.appDir));
      const text = await stopped(() => prepare(runner, NOW, place));
      expect(text).toBe(
        `clawtrate-engine-${VERSION}-darwin-arm64.tar.gz: its lib/connections.node has other Google sign-in settings than this release's in the arm64 slice.`,
      );
      expect(calls.some((call) => call.command === process.execPath)).toBe(false);
      expect(existsSync(join(place.staging, VERSION))).toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("#4249: builds nothing with a client id or its client secret alone, naming the missing variable and no value", async () => {
    const pairs = [
      ["CLAWTRATE_RELEASE_GOOGLE_CLIENT_ID", "CLAWTRATE_RELEASE_GOOGLE_CLIENT_SECRET"],
      ["CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID", "CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET"],
    ] as const;
    for (const [id, secret] of pairs)
      for (const [given, missing] of [
        [id, secret],
        [secret, id],
      ] as const) {
        vi.stubEnv(given, "made-up-value");
        try {
          const { runner, calls } = tools(builds(place.appDir));
          expect(await stopped(() => prepare(runner, NOW, place))).toBe(
            `${missing} is missing: ${given} is set, and Google sign-in needs both. Nothing was built.`,
          );
          expect(calls.some((call) => call.command === process.execPath)).toBe(false);
        } finally {
          vi.unstubAllEnvs();
        }
      }
  });

  it("#4249: builds nothing for a client with no group it knows, naming the variable and no value", async () => {
    for (const early of ["", "EARLY_"])
      for (const groups of [undefined, "gmail"]) {
        const name = `CLAWTRATE_RELEASE_GOOGLE_${early}`;
        vi.stubEnv(`${name}CLIENT_ID`, "made-up-value");
        vi.stubEnv(`${name}CLIENT_SECRET`, "made-up-value");
        vi.stubEnv(`${name}GROUPS`, groups);
        try {
          const { runner, calls } = tools(builds(place.appDir));
          expect(await stopped(() => prepare(runner, NOW, place))).toBe(
            `${name}GROUPS names no group: ${name}CLIENT_ID is set, and Google sign-in needs mail, calendar or both. Nothing was built.`,
          );
          expect(calls.some((call) => call.command === process.execPath)).toBe(false);
        } finally {
          vi.unstubAllEnvs();
        }
      }
  });

  it.each([
    ["is prepared", 0],
    ["fails in the app's build", 1],
  ])(
    "#4249: of every program a release starts, only the app's packaging sees the sign-in settings, when it %s",
    async (_, code) => {
      for (const [name, value] of Object.entries(SETTINGS)) vi.stubEnv(name, value);
      onTestFinished(() => void vi.unstubAllEnvs());
      const module = universalConnections(connectionsModule(releaseConnections(SETTINGS)));
      const build = code === 0 ? builds(place.appDir) : () => fail("no");
      const { runner } = tools(build, {}, BUILT_ASAR, module);
      // The run reads its own start time, for the lock.
      const seen = answered((command, args, options) =>
        command === "ps" ? undefined : runner(command, args, options),
      );
      const pack: PackEngine = async (run, version, out, session, given) => {
        // The module holds what the engine's step is handed, and notarizing it sees none of it.
        const own = universalConnections(connectionsModule(releaseConnections(given)));
        const made = await standInEngine(TEAM)(run, version, out, session, given);
        for (const target of ["darwin-arm64", "darwin-x64"] as const)
          writeFileSync(
            join(out, tarballName(version, target)),
            tarballBytes(version, target, own),
          );
        await session.submit(["notarytool", "submit"], 10_000);
        return made;
      };
      // Prepared, both modules read back as carrying the settings the release was given.
      const ended = await main([], run, "darwin", place, pack);
      expect(ended, output.join("\n")).toBe(code);
      expect(seen.filter(({ sees }) => sees.length > 0)).toEqual([
        { tool: `${basename(process.execPath)} candidate-build.ts`, sees: SETTING_NAMES },
      ]);
      expect(seen.map(({ tool }) => tool)).toEqual(
        expect.arrayContaining(["ps -o", "git status", "xcrun clang", "xcrun notarytool"]),
      );
      expect(holdsValue(output.join("\n"))).toBe(false);
    },
  );

  it("builds nothing when the engine's feed is not this release's", async () => {
    const { runner, calls } = tools(builds(place.appDir));
    const other = standInEngine(TEAM);
    const wrong: typeof other = async (run, version, out, session, given) => {
      const made = await other(run, version, out, session, given);
      writeFileSync(join(out, "engine-feed.json"), engineFeedText("0.1.1-beta.20261120.1"));
      return made;
    };
    const text = await stopped(() => preparing(runner, NOW, place, undefined, wrong));
    expect(text).toContain("The engine's feed is not this release's");
    expect(calls.some((call) => call.command === process.execPath)).toBe(false);
    expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([]);
  });

  const unread = `is not built to read ${BETA_FEED_URL} alone.`;
  it.each<[string, () => Promise<string>, string]>([
    ["the legacy feed address", () => compiledAsar([LEGACY_BETA_FEED_URL]), unread],
    [
      "both feed addresses",
      // The new address as a whole literal, so only the legacy one can refuse it.
      () => compiledAsar([BETA_FEED_URL, LEGACY_BETA_FEED_URL]),
      unread,
    ],
    [
      "no main bundle",
      async () => {
        const dir = tempDir("clawtrate-asar-");
        mkdirSync(join(dir, "app"), { recursive: true });
        writeFileSync(join(dir, "app", "package.json"), "{}");
        await createPackage(join(dir, "app"), join(dir, "app.asar"));
        return join(dir, "app.asar");
      },
      ": its main bundle could not be read from app.asar.",
    ],
  ])("F-559: stages nothing from an app built with %s", async (_case, asar, ending) => {
    const { runner } = tools(builds(place.appDir), {}, await asar());
    const text = await stopped(() => prepare(runner, NOW, place));
    expect(text.endsWith(`Clawtrate.app${ending.startsWith(":") ? "" : " "}${ending}`), text).toBe(
      true,
    );
    expect(existsSync(join(place.staging, VERSION, "release.json"))).toBe(false);
  });

  it("prepares with the stand-ins whatever system the tests run on", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { value: "linux" });
    try {
      await prepare(tools(builds(place.appDir)).runner, NOW, place);
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
    expect(existsSync(join(place.staging, VERSION, "release.json"))).toBe(true);
  });

  it("names a failed build's log without printing it, and removes the signing folder", async () => {
    // A temporary folder's name can hold spaces; the whole path is named.
    mkdirSync(join(place.root, "Release Builds"));
    const log = join(place.root, "Release Builds", "pack.log");
    const { runner } = tools(() => {
      writeFileSync(log, "Signing with Developer ID Application: Example (TEAMID1234)\n");
      // As Node prints an uncaught error: the throwing source line comes first.
      return fail(
        [
          "file:///repo/apps/desktop/packaging/candidate-build.ts:68",
          "      throw new Error(`Packaging failed (${reason}). Build log: ${log}`);",
          "            ^",
          "",
          `Error: Packaging failed (exit 1). Build log: ${log}`,
          "    at build (file:///repo/apps/desktop/packaging/candidate-build.ts:68:13)",
        ].join("\n"),
      );
    });
    const text = await stopped(() => prepare(runner, NOW, place));
    expect(text).toBe(`The build failed. Its log is ${log}; keep it private.`);
    expect(output.join("\n")).not.toContain("Signing with");
    expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([]);
  });

  it("puts the release keychain first on the search list for the build only, then restores the list exactly", async () => {
    const { runner, calls, seen, searchList } = tools(builds(place.appDir));
    await prepare(runner, NOW, place);
    const keychain = seen.env!.CSC_KEYCHAIN!;
    expect(seen.searchList).toEqual([keychain, ...SEARCH_LIST]);
    expect(searchList).toEqual(SEARCH_LIST);
    // The list is set whole, each path one argument, and the default keychain is never touched.
    const sets = calls.filter((call) => call.args[0] === "list-keychains" && call.args[3] === "-s");
    expect(sets.map((call) => call.args.slice(4))).toEqual([
      [keychain, ...SEARCH_LIST],
      SEARCH_LIST,
    ]);
    expect(calls.some((call) => call.args.includes("default-keychain"))).toBe(false);
    expect(output.join("\n")).toContain("Restored the keychain search list.");
  });

  it("restores the search list and removes its build output and partial folder when the build fails, keeping an earlier staged release", async () => {
    const earlier = join(place.staging, "0.1.1-beta.20261119.1");
    mkdirSync(earlier, { recursive: true });
    writeFileSync(join(earlier, "release.json"), "{}");
    let built = "";
    const { runner, seen, searchList } = tools((out, _version, env) => {
      // As the real failure left them: the arm64 app, and an empty version folder.
      built = builtInto(place.appDir, env);
      mkdirSync(join(built, "mac-arm64"), { recursive: true });
      mkdirSync(out, { recursive: true });
      return fail("Error: Packaging failed (exit 1).");
    });
    expect(await stopped(() => prepare(runner, NOW, place))).toContain("The build failed");
    expect(seen.searchList![0]).toBe(seen.env!.CSC_KEYCHAIN);
    expect(searchList).toEqual(SEARCH_LIST);
    expect(existsSync(built)).toBe(false);
    expect(existsSync(join(place.staging, VERSION))).toBe(false);
    expect(readFileSync(join(earlier, "release.json"), "utf8")).toBe("{}");
  });

  it("restores the search list when a step after the keychain fails before the build", async () => {
    const { runner, searchList, calls } = tools(builds(place.appDir));
    // The build cannot start: the list it was given is put back.
    const refusing: Run = (command, args, options) =>
      command === process.execPath
        ? (() => {
            throw new Error("spawn failed");
          })()
        : runner(command, args, options);
    await expect(prepare(refusing, NOW, place)).rejects.toThrow("spawn failed");
    expect(calls.filter((call) => call.args[3] === "-s")).toHaveLength(2);
    expect(searchList).toEqual(SEARCH_LIST);
  });

  it("restores the search list a killed run changed, before anything else, and writes nothing when it cannot tell what to put back", async () => {
    const dead = join(place.state, "clawtrate-signing-Abc123");
    mkdirSync(dead);
    writeFileSync(join(dead, "pid"), "99999999");
    writeFileSync(join(dead, "search-list.json"), JSON.stringify(SEARCH_LIST));
    const { runner, searchList } = tools(builds(place.appDir));
    searchList.unshift(join(dead, "release.keychain-db"));
    // A run the vault refuses still restores it first.
    const refused: Run = (command, args, options) =>
      command === "fleet" ? vault({})(command, args) : runner(command, args, options);
    expect(await stopped(() => prepare(refused, NOW, place))).toContain("The vault has no value");
    expect(searchList).toEqual(SEARCH_LIST);
    expect(output.join("\n")).toContain(
      "Restored the keychain search list that an interrupted release (pid 99999999) changed.",
    );
    expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([]);

    // Its keychain is gone from the list, which is not its record either:
    // this run cannot tell what to put back, so it writes nothing and keeps the folder.
    mkdirSync(dead);
    writeFileSync(join(dead, "pid"), "99999999");
    writeFileSync(join(dead, "search-list.json"), JSON.stringify(["/elsewhere.keychain-db"]));
    expect(await stopped(() => prepare(refused, NOW, place))).toContain("wrote nothing");
    expect(searchList).toEqual(SEARCH_LIST);
    expect(readdirSync(dead)).toContain("search-list.json");
  });

  it("removes a signing folder a killed run left, before anything else, and refuses while another run signs", async () => {
    const dead = join(place.state, "clawtrate-signing-Abc123");
    mkdirSync(dead);
    writeFileSync(join(dead, "notary.p8"), "left behind");
    // A pid no process has: well above the system's limit.
    writeFileSync(join(dead, "pid"), "99999999");
    const unrelated = join(place.state, "clawtrate-signing-test");
    mkdirSync(unrelated);
    // Even a run the vault refuses clears it first.
    const empty = vault({});
    expect(await stopped(() => prepare(empty, NOW, place))).toContain("The vault has no value");
    expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([
      "clawtrate-signing-test",
    ]);
    expect(output.join("\n")).toContain(
      `Removed ${dead}, which an interrupted release (pid 99999999) left.`,
    );

    const live = join(place.state, "clawtrate-signing-Def456");
    mkdirSync(live);
    writeFileSync(join(live, "pid"), String(process.ppid));
    expect(await stopped(() => prepare(tools(builds(place.appDir)).runner, NOW, place))).toBe(
      `Another release (pid ${process.ppid}) is signing from ${live}. Let it finish first.`,
    );
    expect(existsSync(live)).toBe(true);
  });

  it("builds nothing while a raw credential file is still in the signing folder", async () => {
    const { runner, calls } = tools(builds(place.appDir));
    // A tool that leaves the key behind: the identity lookup writes it back.
    const leaving: Run = (command, args, options) => {
      if (command === SECURITY && args[0] === "find-identity")
        writeFileSync(join(dirname(args.at(-1)!), "notary.p8"), "left by a tool");
      return runner(command, args, options);
    };
    expect(await stopped(() => prepare(leaving, NOW, place))).toBe(
      "notary.p8 still exists. Nothing was built.",
    );
    expect(calls.some((call) => call.command === process.execPath)).toBe(false);
    expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([]);
  });

  it("leaves a signing folder with no pid for the maintainer to inspect", async () => {
    const starting = join(place.state, "clawtrate-signing-Ghi789");
    mkdirSync(starting);
    writeFileSync(join(starting, "notary.p8"), "maybe a run that is starting");
    await prepare(tools(builds(place.appDir)).runner, NOW, place);
    expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([
      "clawtrate-signing-Ghi789",
    ]);
    expect(output.join("\n")).toContain(
      `Left ${starting} alone: it records no pid. If no release is running, remove it yourself.`,
    );
  });

  it("stages and records the copy it verified, not the file the build left", async () => {
    const { runner } = tools(builds(place.appDir));
    const out = join(place.staging, VERSION);
    // Something rewrites the build's zip while the copy is being checked.
    const swapping: Run = (command, args, options) => {
      if (command === "spctl" && existsSync(join(out, ZIPS[0]!)))
        writeFileSync(join(out, ZIPS[0]!), "a different zip");
      return runner(command, args, options);
    };
    await prepare(swapping, NOW, place);
    expect(readFileSync(join(out, ZIPS[0]!), "utf8")).toBe("zip of mac-arm64");
    const record = sha256(readFileSync(join(out, "release.json")));
    expect(stagedRelease(place.staging, VERSION, record).plan.files[0]!.sha256).toBe(
      sha256("zip of mac-arm64"),
    );
  });

  it("checks the zip again after stapling it, and stops when it does not unpack", async () => {
    let stapled = false;
    const { runner } = tools(builds(place.appDir));
    const stapling: Run = (command, args, options) => {
      if (command === "xcrun" && args.join(" ").startsWith("stapler validate") && !stapled)
        return fail("does not have a ticket stapled");
      if (command === "xcrun" && args[0] === "stapler" && args[1] === "staple") {
        stapled = true;
        return ok();
      }
      if (command === "ditto" && args[0] === "-x" && stapled) return fail("damaged archive");
      return runner(command, args, options);
    };
    expect(await stopped(() => prepare(stapling, NOW, place))).toContain("does not unpack.");
  });

  it("refuses a zip that is not the one its build receipt names, before checking the app", async () => {
    const { runner, calls } = tools((out, version) => {
      const result = builds(place.appDir)(out, version);
      // Another build's zip in place of the one the receipt describes.
      writeFileSync(join(out, `Clawtrate-${version}-mac-arm64.zip`), "another zip");
      return result;
    });
    expect(await stopped(() => prepare(runner, NOW, place))).toBe(
      `Clawtrate-${VERSION}-mac-arm64.zip is not the zip its build receipt names.`,
    );
    expect(calls.some((call) => call.command === "ditto")).toBe(false);
  });

  it("refuses an app the packager did not sign with the certificate", async () => {
    const { runner } = tools(builds(place.appDir, "ad hoc"));
    expect(await stopped(() => prepare(runner, NOW, place))).toBe(
      "mac-arm64 was not signed with a certificate by this commit's build.",
    );
  });

  it("builds only from a clean checkout", async () => {
    const { runner } = tools(builds(place.appDir));
    const dirty: Run = (command, args, options) =>
      command === "git" && args[0] === "status" ? ok(" M file\n") : runner(command, args, options);
    expect(await stopped(() => prepare(dirty, NOW, place))).toContain("clean checkout");
  });

  it("checks both zips with the update helper's ZIP check, built from its source", async () => {
    const { runner, calls } = tools(builds(place.appDir));
    await prepare(runner, NOW, place);
    const build = calls.find((call) => call.command === "xcrun" && call.args[0] === "clang")!;
    expect(build.args).toContain(join(import.meta.dirname, "../packaging/mac/check-zip.m"));
    const checker = build.args.at(-1)!;
    expect(dirname(dirname(checker))).toBe(place.state);
    const checked = calls.filter((call) => call.command === checker);
    expect(checked.map((call) => basename(call.args[0]!))).toEqual(ZIPS);
    // The private copies that were verified and then staged.
    for (const call of checked) expect(dirname(call.args[0]!)).toBe(dirname(checker));
  });

  it.each(["mac-arm64", "mac-x64"])(
    "stops before staging anything when the %s zip fails the ZIP check, and exits 1",
    async (key) => {
      // As the release job runs it: the next beta, whose engine package its apps carry.
      const { runner, calls } = tools(builds(place.appDir));
      const checking: Run = (command, args, options) =>
        basename(command) === "check-zip" && args[0]!.endsWith(`-${key}.zip`)
          ? (calls.push({ command, args }), fail("", "an archive comment\n"))
          : runner(command, args, options);
      expect(await main([], checking, "darwin", place, standInEngine(TEAM))).toBe(1);
      expect(output.at(-1)).toMatch(
        new RegExp(
          `^Clawtrate-${VERSION.replaceAll(".", "\\.")}-${key}\\.zip would be refused by the Mac updater's ZIP check: an archive comment\\. Nothing was published\\.$`,
        ),
      );
      // Nothing staged for publishing to take.
      expect(readdirSync(place.staging)).toEqual([]);
      // Its one GitHub call is the read of the releases, before the build.
      expect(
        calls.filter((call) => call.command === "gh").map((call) => call.args.slice(0, 2)),
      ).toEqual([["api", "repos/sidebandstudio/clawtrate/releases"]]);
    },
  );

  it("checks the zip it made again after stapling, not the one the build left", async () => {
    let stapled = false;
    const { runner, calls } = tools(builds(place.appDir));
    const stapling: Run = (command, args, options) => {
      if (command === "xcrun" && args.join(" ").startsWith("stapler validate") && !stapled)
        return fail("does not have a ticket stapled");
      if (command === "xcrun" && args[0] === "stapler" && args[1] === "staple") {
        stapled = true;
        return ok();
      }
      if (command === "ditto" && args[0] === "-c") {
        calls.push({ command, args });
        writeFileSync(args.at(-1)!, "stapled zip");
        return ok();
      }
      if (basename(command) === "check-zip") {
        calls.push({ command, args });
        return readFileSync(args[0]!, "utf8") === "stapled zip"
          ? fail("", "a ZIP64 locator\n")
          : ok("ok\n");
      }
      return runner(command, args, options);
    };
    expect(await stopped(() => prepare(stapling, NOW, place))).toBe(
      `${ZIPS[0]} would be refused by the Mac updater's ZIP check: a ZIP64 locator. Nothing was published.`,
    );
    const zipped = calls.findIndex((call) => call.command === "ditto" && call.args[0] === "-c");
    const checked = calls.findIndex((call) => basename(call.command) === "check-zip");
    expect(zipped).toBeGreaterThan(-1);
    expect(checked).toBeGreaterThan(zipped);
  });

  it("takes only the check's own ok as a pass, not a silent exit 0", async () => {
    const { runner } = tools(builds(place.appDir));
    const silent: Run = (command, args, options) =>
      basename(command) === "check-zip" ? ok() : runner(command, args, options);
    expect(await stopped(() => prepare(silent, NOW, place))).toBe(
      `${ZIPS[0]} would be refused by the Mac updater's ZIP check: the check exited 0. Nothing was published.`,
    );
  });

  it.each<[string, RunResult, string]>([
    [
      "times out",
      { status: null, stdout: "", stderr: "", signal: "SIGTERM", error: "ETIMEDOUT" },
      "timed out",
    ],
    [
      "crashes",
      { status: null, stdout: "", stderr: "", signal: "SIGSEGV" },
      "crashed (signal SIGSEGV)",
    ],
  ])("stops, saying so, when the check %s, and gives it a deadline", async (_, answer, said) => {
    const { runner } = tools(builds(place.appDir));
    const deadlines: Record<string, number | undefined> = {};
    const ending: Run = (command, args, options) => {
      if (command === "xcrun" && args[0] === "clang") deadlines.clang = options?.timeout;
      if (basename(command) !== "check-zip") return runner(command, args, options);
      deadlines.check = options?.timeout;
      return answer;
    };
    expect(await stopped(() => prepare(ending, NOW, place))).toBe(
      `${ZIPS[0]} would be refused by the Mac updater's ZIP check: the check ${said}. Nothing was published.`,
    );
    expect(deadlines).toEqual({ clang: 120_000, check: 60_000 });
  });

  it("stops when the ZIP check does not build, before the build, the keychain or notarization", async () => {
    const { runner, calls } = tools(builds(place.appDir));
    const failing: Run = (command, args, options) =>
      command === "xcrun" && args[0] === "clang"
        ? fail("check-zip.m: error: no such file")
        : runner(command, args, options);
    expect(await stopped(() => prepare(failing, NOW, place))).toBe(
      "Could not build the update helper's ZIP check: check-zip.m: error: no such file. Nothing was published.",
    );
    expect(calls.some((call) => [process.execPath, SECURITY, XCRUN].includes(call.command))).toBe(
      false,
    );
  });

  it("names what failed when xcrun cannot start", async () => {
    const { runner } = tools(builds(place.appDir));
    const missing: Run = (command, args, options) =>
      command === "xcrun" && args[0] === "clang"
        ? { status: null, stdout: "", stderr: "", error: "ENOENT" }
        : runner(command, args, options);
    expect(await stopped(() => prepare(missing, NOW, place))).toBe(
      "Could not build the update helper's ZIP check: xcrun clang could not start (ENOENT). Nothing was published.",
    );
  });
});

describe("how a run ends", () => {
  it("reports a timeout and a command that cannot start, which the ZIP check's messages name", () => {
    expect(run("/bin/sleep", ["5"], { timeout: 200 })).toMatchObject({
      status: null,
      signal: "SIGTERM",
      error: "ETIMEDOUT",
    });
    expect(run(join(tmpdir(), "clawtrate-no-such-tool"), [])).toMatchObject({
      status: null,
      error: "ENOENT",
    });
  });
});

// The ZIP check as the release builds and runs it, on zips made by macOS's own tools.
describe.skipIf(process.platform !== "darwin")("the update helper's ZIP check, for real", () => {
  let dir: string, check: (zip: string) => void;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "clawtrate-zip-check-"));
    check = zipCheck(run, dir);
    mkdirSync(join(dir, "Clawtrate.app", "Contents"), { recursive: true });
    writeFileSync(join(dir, "Clawtrate.app", "Contents", "a.txt"), "hello hello hello\n");
  }, 60000);
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const make = (name: string, command: string) => {
    expect(spawnSync("/bin/sh", ["-c", command], { cwd: dir }).status).toBe(0);
    return join(dir, name);
  };
  const ditto = (name: string) => make(name, `ditto -c -k --keepParent Clawtrate.app ${name}`);

  it.each([
    ["a ditto zip", () => ditto("plain.zip")],
    [
      "the re-stapled zip, extended attributes in __MACOSX",
      () =>
        make(
          "sequester.zip",
          "xattr -w dev.clawtrate.test 1 Clawtrate.app/Contents/a.txt && ditto -c -k --sequesterRsrc --keepParent Clawtrate.app sequester.zip",
        ),
    ],
  ])("passes %s", (_, zip) => {
    expect(() => check(zip())).not.toThrow();
  });

  it.each([
    [
      "a zip -z comment",
      () => make("comment.zip", "printf 'note\\n' | /usr/bin/zip -qrz comment.zip Clawtrate.app"),
      "the last 22 bytes aren't an end record (a comment or trailing bytes, or not a ZIP)",
    ],
    [
      "a comment length in the end record",
      () => {
        const zip = ditto("length.zip");
        const bytes = readFileSync(zip);
        bytes.writeUInt16LE(1, bytes.length - 2);
        writeFileSync(zip, bytes);
        return zip;
      },
      "an archive comment",
    ],
  ])("refuses %s, naming the zip and the check", async (_, zip, reason) => {
    const file = zip();
    expect(await stopped(() => check(file))).toBe(
      `${basename(file)} would be refused by the Mac updater's ZIP check: ${reason}. Nothing was published.`,
    );
  });
});

/** Prepares the beta with the stand-ins and returns its places. */
async function staged() {
  const place = places();
  await prepare(tools(builds(place.appDir)).runner, NOW, place);
  output.length = 0;
  return place;
}

/** Rewrites a staged file and its record in release.json, as anyone editing the folder could. */
function edit(dir: string, name: string, change: (text: string) => string) {
  writeFileSync(join(dir, name), change(readFileSync(join(dir, name), "utf8")));
  const plan = JSON.parse(readFileSync(join(dir, "release.json"), "utf8"));
  for (const file of plan.files) {
    if (file.name !== name) continue;
    const bytes = readFileSync(join(dir, name));
    file.size = bytes.length;
    file.sha256 = sha256(bytes);
    file.sha512 = createHash("sha512").update(bytes).digest("base64");
  }
  writeFileSync(join(dir, "release.json"), JSON.stringify(plan));
}

describe("what publishing accepts as the prepared release", () => {
  let place: ReturnType<typeof places>;
  let dir: string;
  beforeEach(async () => {
    place = await staged();
    dir = join(place.staging, VERSION);
  });
  afterEach(() => rmSync(place.root, { recursive: true, force: true }));

  it.each<[string, () => void, string]>([
    [
      "the Intel zip is missing",
      () => rmSync(join(dir, ZIPS[1]!)),
      `must hold exactly ${[...ZIPS, "feed.json", "latest-mac.json", ...ENGINE_FILES, "notes.md", "release.json"].sort().join(", ")}`,
    ],
    [
      "the folder holds another file",
      () => writeFileSync(join(dir, "extra.zip"), "x"),
      "must hold exactly",
    ],
    [
      "release.json drops the Intel zip",
      () => {
        const plan = JSON.parse(readFileSync(join(dir, "release.json"), "utf8"));
        plan.files.splice(1, 1);
        writeFileSync(join(dir, "release.json"), JSON.stringify(plan));
      },
      "release.json must list exactly",
    ],
    [
      "release.json is another version's",
      () => edit(dir, "release.json", (text) => text.replaceAll(VERSION, "0.1.1-beta.20261120.3")),
      `release.json is for 0.1.1-beta.20261120.3 (v0.1.1-beta.20261120.3), not ${VERSION}.`,
    ],
    [
      "a zip changed",
      () => writeFileSync(join(dir, ZIPS[1]!), "zip of something else"),
      `${ZIPS[1]} changed since it was prepared.`,
    ],
    [
      "an engine tarball changed",
      () => writeFileSync(join(dir, ENGINE_FILES[2]!), "another engine"),
      `${ENGINE_FILES[2]} changed since it was prepared.`,
    ],
    [
      "an engine tarball was replaced, its record with it",
      () => edit(dir, ENGINE_FILES[2]!, () => "another engine"),
      `The engine's feed does not name ${ENGINE_FILES[2]} as prepared.`,
    ],
    [
      "latest-mac.json names another team, recorded again",
      () => edit(dir, "latest-mac.json", (text) => text.replace(TEAM, "OTHERTEAM1")),
      `latest-mac.json names team OTHERTEAM1, release.json ${TEAM}.`,
    ],
    [
      "the feed names other Intel bytes, recorded again",
      () =>
        edit(dir, "feed.json", (text) => {
          const feed = JSON.parse(text);
          feed.files["mac-x64"].sha512 = feed.files["mac-arm64"].sha512;
          return JSON.stringify(feed);
        }),
      `The feed's mac-x64 file is not ${ZIPS[1]} as prepared.`,
    ],
    [
      "latest-mac.json names other Intel bytes, recorded again",
      () =>
        edit(dir, "latest-mac.json", (text) => {
          const latest = JSON.parse(text);
          latest.x86_64.sha256 = latest.arm64.sha256;
          return JSON.stringify(latest);
        }),
      `latest-mac.json's x86_64 file is not ${ZIPS[1]} as prepared.`,
    ],
    [
      "both architectures name the same zip, recorded again",
      () => edit(dir, "feed.json", (text) => text.replace(ZIPS[1]!, ZIPS[0]!)),
      `The feed of ${TAG} does not name ${ZIPS[1]} for mac-x64.`,
    ],
    [
      "the notes were edited",
      () => writeFileSync(join(dir, "notes.md"), "Clawtrate, now with something else.\n"),
      "notes.md is not the notes this release's record makes.",
    ],
  ])(
    "refuses it when %s, even given the edited record's own digest",
    async (_name, change, message) => {
      change();
      const record = existsSync(join(dir, "release.json"))
        ? sha256(readFileSync(join(dir, "release.json")))
        : "0".repeat(64);
      expect(await stopped(() => stagedRelease(place.staging, VERSION, record))).toContain(message);
    },
  );

  it("#8386: refuses a feed that doesn't say its record schema, even given the edited record's own digest", async () => {
    for (const said of [undefined, 0, "134", 1.5]) {
      edit(dir, "feed.json", (text) => JSON.stringify({ ...JSON.parse(text), record: said }));
      const record = sha256(readFileSync(join(dir, "release.json")));
      expect(await stopped(() => stagedRelease(place.staging, VERSION, record))).toBe(
        "The feed does not say which record schema this build keeps. Prepare it again.",
      );
    }
  });

  it("refuses a folder staged as another version", async () => {
    const record = sha256(readFileSync(join(dir, "release.json")));
    renameSync(dir, join(place.staging, "0.1.1-beta.20261120.3"));
    expect(
      await stopped(() => stagedRelease(place.staging, "0.1.1-beta.20261120.3", record)),
    ).toContain("must hold exactly");
  });

  it("refuses a whole consistent replacement against the digest preparation printed", async () => {
    const printed = sha256(readFileSync(join(dir, "release.json")));
    // Another arm64 zip, and the feed, latest-mac.json, notes and record all made to agree with it.
    writeFileSync(join(dir, ZIPS[0]!), "plain text, not an app");
    const plan = JSON.parse(readFileSync(join(dir, "release.json"), "utf8"));
    const feed = {
      ...makeFeed({
        version: VERSION,
        track: "nightly",
        releaseDate: plan.releaseDate,
        folder: releaseFolder(TAG),
        dir,
      }),
      buildFeed: BETA_FEED_URL,
      record: SCHEMA_VERSION,
    };
    const feedText = `${JSON.stringify(feed, null, 2)}\n`;
    const zips = ZIPS.map((name) => {
      const bytes = readFileSync(join(dir, name));
      return {
        name,
        size: bytes.length,
        sha256: sha256(bytes),
        sha512: createHash("sha512").update(bytes).digest("base64"),
      };
    });
    const latestText = `${JSON.stringify(
      makeLatestMac(VERSION, TEAM, {
        "mac-arm64": { url: feed.files["mac-arm64"]!.url, sha256: zips[0]!.sha256 },
        "mac-x64": { url: feed.files["mac-x64"]!.url, sha256: zips[1]!.sha256 },
        "win-x64": undefined,
      }),
      null,
      2,
    )}\n`;
    writeFileSync(join(dir, "feed.json"), feedText);
    writeFileSync(join(dir, "latest-mac.json"), latestText);
    writeFileSync(join(dir, "notes.md"), releaseNotes(VERSION, COMMIT, plan.releaseDate, zips));
    const file = (name: string, text: string) => ({
      name,
      size: Buffer.byteLength(text),
      sha256: sha256(text),
      sha512: createHash("sha512").update(text).digest("base64"),
    });
    plan.files = [
      ...zips,
      file("feed.json", feedText),
      file("latest-mac.json", latestText),
      ...plan.files.slice(4),
    ];
    writeFileSync(join(dir, "release.json"), `${JSON.stringify(plan, null, 2)}\n`);
    // Consistent with itself: only the printed digest tells it apart.
    const forged = sha256(readFileSync(join(dir, "release.json")));
    expect(stagedRelease(place.staging, VERSION, forged).plan.files[0]!.sha256).toBe(
      sha256("plain text, not an app"),
    );
    expect(await stopped(() => stagedRelease(place.staging, VERSION, printed))).toBe(
      `${dir}/release.json is not the record preparation printed (sha256 ${printed}). Nothing was published.`,
    );
  });
});

const siteRuns = "repos/sidebandstudio/clawtrate/actions/workflows/site.yml/runs?per_page=100";

/** GitHub and the site as the publishing and withdrawing steps see them. */
function github(
  dir: string,
  options: { earlier?: ReleaseRow[]; teams?: Record<number, string> } = {},
) {
  const calls: string[][] = [];
  const releases: ReleaseRow[] = [...(options.earlier ?? [])];
  const answers: Record<string, RunResult> = {};
  const digests: Record<string, string> = {};
  const runner: Run = (command, args) => {
    calls.push([command, ...args]);
    const line = [command, ...args].join(" ");
    for (const [start, answer] of Object.entries(answers))
      if (line.startsWith(start)) return answer;
    // The ZIP check publishing builds and runs on the staged zips: it passes them.
    if (command === "xcrun" && args[0] === "clang") return ok();
    if (basename(command) === "check-zip") return ok("ok\n");
    if (command === "gh" && args.includes(siteRuns)) return ok();
    if (line === "gh auth status") return ok();
    if (line.startsWith(`gh api repos/sidebandstudio/clawtrate/compare/${COMMIT}...main`))
      return ok("ahead\n");
    if (line.startsWith("git ls-remote")) return ok("");
    if (line.startsWith("gh api -H Accept: application/octet-stream")) {
      const id = Number(args.at(-1)!.split("/").at(-1));
      const team = options.teams?.[id];
      return team ? ok(JSON.stringify({ teamIdentifier: team })) : fail("Not Found");
    }
    if (line.startsWith("gh api repos/sidebandstudio/clawtrate/releases"))
      return ok(releases.map((row) => `${JSON.stringify(row)}\n`).join(""));
    if (line.startsWith("gh release create")) {
      const files = args.filter((arg) => arg.startsWith(dir));
      releases.push({
        tag_name: args[2]!,
        draft: true,
        prerelease: true,
        target_commitish: args[args.indexOf("--target") + 1]!,
        body: args.includes("--notes") ? args[args.indexOf("--notes") + 1]! : null,
        assets: files.map((path, id) => {
          const name = basename(path);
          const bytes = readFileSync(path);
          return {
            id: 100 + id,
            name,
            size: bytes.length,
            digest: digests[name] ?? `sha256:${sha256(bytes)}`,
            state: "uploaded",
            browser_download_url: `${releaseFolder(args[2]!)}${name}`,
          };
        }),
      });
      return ok();
    }
    if (line.startsWith("gh release edit")) {
      const row = releases.find((each) => each.tag_name === args[2]);
      if (row) row.draft = args.includes("--draft=true");
      return ok();
    }
    if (line === "gh workflow run site.yml --repo sidebandstudio/clawtrate --ref main") return ok();
    return fail(`unexpected ${line}`);
  };
  return { runner, calls, releases, answers, digests };
}

/**
 * The site and public downloads: each exact address answers from `pages`, or
 * 404. The legacy feed address answers as the new one does unless `pages`
 * names it, as the Site workflow serves it while the legacy feed is not pinned.
 */
function site(
  pages: Record<string, () => Promise<Response> | Response>,
  asked: Array<[string, boolean]> = [],
): Net {
  return {
    get: async (url, _signal, follow) => {
      asked.push([url, follow]);
      const page = pages[url] ?? (url === LEGACY_BETA_FEED_URL ? pages[BETA_FEED_URL] : undefined);
      return page ? page() : new Response("", { status: 404 });
    },
    requestMs: 1_000,
    waitMs: 1_000,
    pollMs: 2_000,
    rereadMs: 1,
  };
}

describe("publishing", () => {
  let place: ReturnType<typeof places>;
  let dir: string;
  let net: Net;
  let record: string;
  beforeEach(async () => {
    place = await staged();
    dir = join(place.staging, VERSION);
    record = sha256(readFileSync(join(dir, "release.json")));
    const files = Object.fromEntries(
      releaseFiles(VERSION).map((name) => [
        `${releaseFolder(TAG)}${name}`,
        () => new Response(readFileSync(join(dir, name))),
      ]),
    );
    net = site({
      ...files,
      [BETA_FEED_URL]: () => new Response(readFileSync(join(dir, "feed.json"))),
    });
  });
  afterEach(() => rmSync(place.root, { recursive: true, force: true }));

  const published = (calls: string[][]) =>
    calls.some((call) => call.join(" ").includes("--draft=false"));

  it("publishes a draft whose every file GitHub reports by the prepared digest", async () => {
    const hub = github(dir);
    await publish(hub.runner, VERSION, record, net, place, null);
    expect(published(hub.calls)).toBe(true);
    expect(output).toContain(
      "GitHub has no earlier beta: this is the first, so there is no signer to match.",
    );
    expect(output).toContain(
      `The draft ${TAG} holds the 11 prepared files, by digest, and the checked notes.`,
    );
    expect(output).toContain(`The Beta feed offers ${VERSION}.`);
    // The notes go as the checked text, not as a file read again later.
    const create = hub.calls.find((call) => call[1] === "release" && call[2] === "create")!;
    expect(create).not.toContain("--notes-file");
    expect(create[create.indexOf("--notes") + 1]).toBe(readFileSync(join(dir, "notes.md"), "utf8"));
    // Beta is the channel, beside the number: a prerelease titled with the short form.
    expect(create[create.indexOf("--title") + 1]).toBe("Clawtrate 0.2.0 Beta");
    expect(create).toContain("--prerelease");
  });

  it("checks both staged zips with the update helper's ZIP check before anything reaches GitHub", async () => {
    const hub = github(dir);
    await publish(hub.runner, VERSION, record, net, place, null);
    const checks = hub.calls.flatMap((call, index) =>
      basename(call[0]!) === "check-zip" ? [index] : [],
    );
    expect(checks.map((index) => hub.calls[index]![1])).toEqual(ZIPS.map((zip) => join(dir, zip)));
    expect(hub.calls.findIndex((call) => call[0] === "gh")).toBeGreaterThan(checks.at(-1)!);
  });

  it("refuses a staged zip the ZIP check refuses, before any GitHub call, and removes the check", async () => {
    const hub = github(dir);
    let checker = "";
    const refusing: Run = (command, args, options) => {
      if (command === "xcrun" && args[0] === "clang") checker = args.at(-1)!;
      if (basename(command) === "check-zip" && args[0]!.endsWith(ZIPS[1]!)) {
        hub.calls.push([command, ...args]);
        return fail("", "an archive comment\n");
      }
      return hub.runner(command, args, options);
    };
    expect(await stopped(() => publish(refusing, VERSION, record, net, place, null))).toBe(
      `${ZIPS[1]} would be refused by the Mac updater's ZIP check: an archive comment. Nothing was published.`,
    );
    expect(hub.calls.some((call) => call[0] === "gh")).toBe(false);
    expect(checker).not.toBe("");
    expect(existsSync(dirname(checker))).toBe(false);
  });

  it("checks the site against the feed it published, not the staging file read again", async () => {
    const hub = github(dir);
    const published = readFileSync(join(dir, "feed.json"));
    let reads = 0;
    // The site serves the published feed, while someone edits the staging copy.
    const editing: Net = {
      ...net,
      get: async (url, signal, follow) => {
        if (url !== BETA_FEED_URL && url !== LEGACY_BETA_FEED_URL)
          return net.get(url, signal, follow);
        // Edited once the release is public: after the two reads before publishing.
        if (++reads > 2) writeFileSync(join(dir, "feed.json"), "edited afterwards");
        return new Response(published);
      },
    };
    await publish(hub.runner, VERSION, record, editing, place, null);
    expect(output).toContain(`The Beta feed offers ${VERSION}.`);
    expect(output).toContain(`The legacy Beta feed offers ${VERSION}.`);
  });

  /** The release's public files, and each feed address as `pages` says. */
  const serving = (pages: Record<string, () => Promise<Response> | Response>) =>
    site({
      ...Object.fromEntries(
        releaseFiles(VERSION).map((name) => [
          `${releaseFolder(TAG)}${name}`,
          () => new Response(readFileSync(join(dir, name))),
        ]),
      ),
      ...pages,
    });
  const older = "0.1.1-beta.20261119.1";
  const olderFeed = () =>
    new Response(readFileSync(join(dir, "feed.json"), "utf8").replaceAll(VERSION, older));
  const missing = () => new Response("", { status: 404 });
  const fix = `Run the Site workflow on main (gh workflow run site.yml --repo sidebandstudio/clawtrate --ref main), wait for it to finish, and publish again. Nothing was published.`;

  it.each<[string, Record<string, () => Response>, string]>([
    [
      "the new address serves nothing",
      { [BETA_FEED_URL]: missing, [LEGACY_BETA_FEED_URL]: olderFeed },
      `${BETA_FEED_URL} does not serve a Beta feed (it answers 404). ${fix}`,
    ],
    [
      "the legacy address serves nothing",
      { [BETA_FEED_URL]: olderFeed, [LEGACY_BETA_FEED_URL]: missing },
      `${LEGACY_BETA_FEED_URL} does not serve the feed of ${older} (it answers 404). ${fix}`,
    ],
    [
      "the legacy address serves another beta",
      {
        [BETA_FEED_URL]: olderFeed,
        [LEGACY_BETA_FEED_URL]: () => new Response(readFileSync(join(dir, "feed.json"))),
      },
      `${LEGACY_BETA_FEED_URL} does not serve the feed of ${older} (it offers ${VERSION}). ${fix}`,
    ],
  ])("F-559: publishes nothing while %s", async (_case, pages, message) => {
    // An earlier beta with its four files, so this one is not the first.
    const previous: ReleaseRow = {
      tag_name: `v${older}`,
      draft: false,
      prerelease: true,
      assets: [
        ...["feed.json", ...ZIPS.map((zip) => zip.replaceAll(VERSION, older))].map((name) => ({
          name,
          browser_download_url: `${releaseFolder(`v${older}`)}${name}`,
        })),
        { id: 7, name: "latest-mac.json", state: "uploaded", browser_download_url: "unused" },
      ],
    };
    const hub = github(dir, { earlier: [previous], teams: { 7: TEAM } });
    expect(
      await stopped(() => publish(hub.runner, VERSION, record, serving(pages), place, null)),
    ).toBe(message);
    expect(hub.calls.some((call) => call[1] === "release")).toBe(false);
  });

  it("F-559: before the first beta, neither address need serve a feed", async () => {
    await publish(
      github(dir).runner,
      VERSION,
      record,
      // Nothing at either address until this beta's own Site run deploys it.
      (() => {
        let reads = 0;
        const later = () =>
          ++reads > 2 ? new Response(readFileSync(join(dir, "feed.json"))) : missing();
        return serving({ [BETA_FEED_URL]: later, [LEGACY_BETA_FEED_URL]: later });
      })(),
      place,
      null,
    );
    expect(output.slice(-2)).toEqual([
      `The Beta feed offers ${VERSION}.`,
      `The legacy Beta feed offers ${VERSION}.`,
    ]);
  });

  it("F-559: after publishing, stops when the legacy address falls behind the new one", async () => {
    let legacyReads = 0;
    const net = serving({
      [BETA_FEED_URL]: () => new Response(readFileSync(join(dir, "feed.json"))),
      // Right before publishing; then still the earlier beta after it.
      [LEGACY_BETA_FEED_URL]: () =>
        ++legacyReads === 1 ? new Response(readFileSync(join(dir, "feed.json"))) : olderFeed(),
    });
    expect(
      await stopped(() => publish(github(dir).runner, VERSION, record, net, place, null)),
    ).toBe(
      `The site does not serve what ${BETA_FEED_URL} serves at ${LEGACY_BETA_FEED_URL} yet (it offers ${older}). Look at the Site workflow's run on main, then check it.`,
    );
    expect(output).toContain(`The Beta feed offers ${VERSION}.`);
  });

  it("F-559: pinned, the legacy address must serve the pinned beta's own feed, by GitHub's digest", async () => {
    const pin = "0.1.1-beta.20261119.1";
    const pinnedFeed = readFileSync(join(dir, "feed.json"), "utf8").replaceAll(VERSION, pin);
    const pinnedRow: ReleaseRow = {
      tag_name: `v${pin}`,
      draft: false,
      prerelease: true,
      assets: [
        {
          name: "feed.json",
          digest: `sha256:${sha256(pinnedFeed)}`,
          browser_download_url: `${releaseFolder(`v${pin}`)}feed.json`,
        },
        // Signed by the same team, as publishing requires of every earlier beta.
        { id: 7, name: "latest-mac.json", state: "uploaded", browser_download_url: "unused" },
        // Both zips: the site takes a pin only with its four files (#535).
        ...ZIPS.map((zip) => ({
          name: zip.replaceAll(VERSION, pin),
          browser_download_url: `${releaseFolder(`v${pin}`)}${zip.replaceAll(VERSION, pin)}`,
        })),
      ],
    };
    const serve = (legacy: string) =>
      site({
        ...Object.fromEntries(
          releaseFiles(VERSION).map((name) => [
            `${releaseFolder(TAG)}${name}`,
            () => new Response(readFileSync(join(dir, name))),
          ]),
        ),
        [BETA_FEED_URL]: () => new Response(readFileSync(join(dir, "feed.json"))),
        [LEGACY_BETA_FEED_URL]: () => new Response(legacy),
      });
    const hub = () => github(dir, { earlier: [pinnedRow], teams: { 7: TEAM } }).runner;
    // Serving the new beta at the legacy address is wrong once it is pinned:
    // refused before publishing.
    const refused = github(dir, { earlier: [pinnedRow], teams: { 7: TEAM } });
    expect(
      await stopped(() =>
        publish(
          refused.runner,
          VERSION,
          record,
          serve(readFileSync(join(dir, "feed.json"), "utf8")),
          place,
          pin,
        ),
      ),
    ).toBe(
      `${LEGACY_BETA_FEED_URL} does not serve the feed of ${pin} (it offers ${VERSION}). ${fix}`,
    );
    expect(refused.calls.some((call) => call[1] === "release")).toBe(false);
    // The pinned beta's files are checked before anything is created on GitHub: a feed
    // of the right version is not enough without GitHub's digest of the pinned one.
    const unusable = `The legacy Beta feed is pinned to ${pin}, which GitHub doesn't list as a published beta with its four files and a digest of its feed.json, as the site requires. Nothing was published.`;
    for (const [row, legacy, message] of [
      [
        {
          ...pinnedRow,
          assets: pinnedRow.assets.map(({ digest: _digest, ...asset }) => asset),
        },
        pinnedFeed,
        unusable,
      ],
      [{ ...pinnedRow, draft: true }, pinnedFeed, unusable],
      // #535: the site's rule, so the preflight never passes a pin the deploy then refuses:
      // a pin changed to a full release, and one missing a file.
      [{ ...pinnedRow, prerelease: false }, pinnedFeed, unusable],
      [{ ...pinnedRow, assets: pinnedRow.assets.slice(0, -1) }, pinnedFeed, unusable],
      [
        pinnedRow,
        // The pinned version, but not the pinned release's bytes: a stale or edited copy.
        pinnedFeed.replace('"releaseDate"', '"edited": true, "releaseDate"'),
        `${LEGACY_BETA_FEED_URL} does not serve the feed of ${pin} (it offers ${pin}). ${fix}`,
      ],
    ] as const) {
      const before = github(dir, { earlier: [row], teams: { 7: TEAM } });
      expect(
        await stopped(() => publish(before.runner, VERSION, record, serve(legacy), place, pin)),
      ).toBe(message);
      expect(before.calls.some((call) => call[1] === "release")).toBe(false);
    }
    await publish(hub(), VERSION, record, serve(pinnedFeed), place, pin);
    expect(output.slice(-2)).toEqual([
      `The Beta feed offers ${VERSION}.`,
      `The legacy Beta feed offers ${pin}.`,
    ]);
  });

  it("leaves the draft unpublished when its notes are not the checked notes", async () => {
    const hub = github(dir);
    const changing: Run = (command, args, options) => {
      const result = hub.runner(command, args, options);
      if (args[0] === "release" && args[1] === "create")
        hub.releases.at(-1)!.body = "Clawtrate, with other instructions.";
      return result;
    };
    expect(await stopped(() => publish(changing, VERSION, record, net, place, null))).toBe(
      "The draft's notes are not the checked notes. It was left a draft: delete it and publish again.",
    );
    expect(published(hub.calls)).toBe(false);
  });

  const DISPATCH = "gh workflow run site.yml --repo sidebandstudio/clawtrate --ref main";
  const dispatched = (calls: string[][]) => calls.filter((call) => call.join(" ") === DISPATCH);

  it("#4738: only the failed public download repeats before the feed updates", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const hub = github(dir);
    const name = ZIPS[1]!;
    const bytes = readFileSync(join(dir, name));
    const reads: string[] = [];
    const get = net.get;
    net.get = async (url, signal, follow) => {
      if (follow) reads.push(url);
      if (url === releaseFolder(TAG) + name) {
        switch (reads.filter((read) => read === url).length) {
          case 1:
            return new Response(bytes, { status: 503 });
          case 2:
            return new Response(bytes.subarray(0, 2));
          case 3:
            return new Response(
              new ReadableStream({
                start: (stream) => stream.enqueue(bytes.subarray(0, 3)),
                pull() {
                  throw new Error("private redirect");
                },
              }),
            );
        }
      }
      return get(url, signal, follow);
    };
    const started = publish(hub.runner, VERSION, record, net, place, null);
    await vi.advanceTimersByTimeAsync(105_000 - 1);
    expect(dispatched(hub.calls)).toEqual([]);
    expect(reads.filter((url) => url.endsWith(name))).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(1);
    await started;
    expect(reads).toEqual(
      releaseFiles(VERSION).flatMap((file) => {
        const url = releaseFolder(TAG) + file;
        return file === name ? [url, url, url, url] : [url];
      }),
    );
    expect(output).toContain(
      `  ${name}: HTTP 503, ${bytes.length} of ${bytes.length} bytes, request failed.`,
    );
    expect(output).toContain(`  ${name}: HTTP 200, 2 of ${bytes.length} bytes, size differs.`);
    expect(output).toContain(
      `  ${name}: HTTP 200, 3 of ${bytes.length} bytes, download interrupted.`,
    );
    expect(output.join("\n")).not.toContain("private redirect");
    expect(hub.releases).toHaveLength(1);
    expect(hub.calls.filter((call) => call.includes("--draft=false"))).toHaveLength(1);
    expect(dispatched(hub.calls)).toHaveLength(1);
  });

  it("#4738: a public file of the right length with the wrong digest never reaches the feed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const hub = github(dir);
    const name = ZIPS[0]!;
    const size = readFileSync(join(dir, name)).length;
    const broken = serving({ [releaseFolder(TAG) + name]: () => new Response(Buffer.alloc(size)) });
    const result = stopped(() => publish(hub.runner, VERSION, record, broken, place, null));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(await result).toBe(
      `The public ${name} is not the prepared file. Withdraw ${VERSION} and investigate.`,
    );
    expect(
      output.filter(
        (line) => line === `  ${name}: HTTP 200, ${size} of ${size} bytes, SHA-512 differs.`,
      ),
    ).toHaveLength(4);
    expect(hub.releases).toHaveLength(1);
    expect(hub.calls.filter((call) => call.includes("--draft=false"))).toHaveLength(1);
    expect(dispatched(hub.calls)).toEqual([]);
  });

  it("#4738: time spent on a failed download counts against the two minutes for retries", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const hub = github(dir);
    const name = ZIPS[0]!;
    const read = vi.fn(async () => {
      await new Promise((resolve) => setTimeout(resolve, 90_000));
      throw new Error("private redirect");
    });
    const broken = serving({ [releaseFolder(TAG) + name]: read });
    const result = stopped(() => publish(hub.runner, VERSION, record, broken, place, null));
    await vi.advanceTimersByTimeAsync(90_000 + 120_000);
    expect(await result).toContain(`The public ${name} is not the prepared file.`);
    expect(read).toHaveBeenCalledTimes(2);
    expect(output.filter((line) => line.includes("no HTTP response, 0 of"))).toHaveLength(2);
    expect(output.join("\n")).not.toContain("private redirect");
    expect(dispatched(hub.calls)).toEqual([]);
  });

  it("starts the Site workflow on main once GitHub lists the release public, never before", async () => {
    const hub = github(dir);
    await publish(hub.runner, VERSION, record, net, place, null);
    const lines = hub.calls.map((call) => call.join(" "));
    const flip = lines.findIndex((line) => line.includes("--draft=false"));
    const readBack = lines.findIndex(
      (line, index) =>
        index > flip && line.startsWith("gh api repos/sidebandstudio/clawtrate/releases"),
    );
    expect(dispatched(hub.calls)).toHaveLength(1);
    expect(flip).toBeGreaterThan(-1);
    expect(readBack).toBeGreaterThan(flip);
    expect(lines.indexOf(DISPATCH)).toBeGreaterThan(readBack);
    expect(output).toContain("Started the Site workflow on main.");

    // GitHub still lists it as a draft: nothing is dispatched.
    const ignored = github(dir);
    const stays: Run = (command, args, options) =>
      args.includes("--draft=false") ? ok() : ignored.runner(command, args, options);
    await stopped(() => publish(stays, VERSION, record, net, place, null));
    expect(dispatched(ignored.calls)).toEqual([]);

    // A draft left unpublished, by a digest that does not match: nothing is dispatched.
    const mismatch = github(dir);
    mismatch.digests[ZIPS[0]!] = `sha256:${sha256("other bytes")}`;
    await stopped(() => publish(mismatch.runner, VERSION, record, net, place, null));
    expect(dispatched(mismatch.calls)).toEqual([]);
  });

  it("stops, naming the command to run by hand, when the Site workflow cannot be started", async () => {
    const hub = github(dir);
    hub.answers[DISPATCH] = fail("HTTP 403");
    expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toBe(
      `Could not start the Site workflow. Start it on main (gh workflow run site.yml --repo sidebandstudio/clawtrate --ref main) signed in with Actions write access, which starting a workflow needs, then check ${BETA_FEED_URL}.`,
    );
  });

  /** GitHub's answer once the account's requests are used up, until `reset`, in seconds. */
  const LIMITED = fail(
    "HTTP 403: API rate limit exceeded for user ID 1. (https://api.github.com/)",
  );
  const limited = (reset: number | null) =>
    fail(
      "gh: API rate limit exceeded for user ID 1. (HTTP 403)",
      `HTTP/2.0 403 Forbidden\r\nContent-Type: application/json\r\nX-Ratelimit-Remaining: 0\r\n${
        reset === null ? "" : `X-Ratelimit-Reset: ${reset}\r\n`
      }\r\n{"message":"API rate limit exceeded for user ID 1."}`,
    );
  const LIMIT = "gh api -i repos/sidebandstudio/clawtrate/actions/workflows/site.yml";
  /** Refuses to start the site `times` times, for the request limit. */
  const refusing = (runner: Run, times: number, reset: () => number | null): Run => {
    let left = times;
    return (command, args, options) => {
      const line = [command, ...args].join(" ");
      if (line === LIMIT) return limited(reset());
      const answer = runner(command, args, options);
      return line === DISPATCH && left-- > 0 ? LIMITED : answer;
    };
  };
  const seconds = () => Math.floor(Date.now() / 1000);

  it("#4502: starts the site once GitHub takes requests again after its request limit, and repeats nothing else", async () => {
    const hub = github(dir);
    await publish(refusing(hub.runner, 1, seconds), VERSION, record, net, place, null);
    expect(dispatched(hub.calls)).toHaveLength(2);
    const lines = hub.calls.map((call) => call.join(" "));
    expect(lines.filter((line) => line.startsWith("gh release create"))).toHaveLength(1);
    expect(lines.filter((line) => line.includes("--draft=false"))).toHaveLength(1);
    expect(output.join("\n")).toContain("GitHub takes no more requests from this account until ");
    expect(output).toContain("Started the Site workflow on main.");
  });

  it("#4502: waits for the time GitHub gives for its request limit, not less", async () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 14, 43), toFake: ["setTimeout", "Date"] });
    onTestFinished(() => void vi.useRealTimers());
    const hub = github(dir);
    const reset = seconds() + 18 * 60;
    const started = dispatchSite(
      refusing(hub.runner, 1, () => reset),
      net,
    );
    await vi.advanceTimersByTimeAsync(18 * 60_000 - 1);
    expect(dispatched(hub.calls)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(net.rereadMs + 1);
    await started;
    expect(dispatched(hub.calls)).toHaveLength(2);
    expect(output.join("\n")).toContain("until 2026-12-22T15:01:00.000Z");
  });

  it("#4502: stops as before when GitHub's request limit gives no time within the hour, or doesn't end", async () => {
    for (const [times, reset, tries] of [
      [1, () => null, 1],
      [1, () => seconds() + 2 * 60 * 60, 1],
      [9, seconds, 4],
    ] as const) {
      const hub = github(dir);
      expect(await stopped(() => dispatchSite(refusing(hub.runner, times, reset), net))).toMatch(
        /^Could not start the Site workflow\./,
      );
      expect(dispatched(hub.calls)).toHaveLength(tries);
    }
  });

  it("reads the release back after making it public, whatever the command answered", async () => {
    // The command fails, but GitHub did publish it: carry on, and say so.
    const refused = github(dir);
    const publishing: Run = (command, args, options) => {
      if (args.includes("--draft=false")) {
        refused.runner(command, args, options);
        return fail("HTTP 502");
      }
      return refused.runner(command, args, options);
    };
    await publish(publishing, VERSION, record, net, place, null);
    expect(output).toContain(`Publishing reported a failure, but GitHub lists ${TAG} as public.`);

    // The command succeeds, but the release is still a draft.
    const ignored = github(dir);
    const stays: Run = (command, args, options) =>
      args.includes("--draft=false") ? ok() : ignored.runner(command, args, options);
    expect(await stopped(() => publish(stays, VERSION, record, net, place, null))).toBe(
      `GitHub lists ${TAG} as a draft although it accepted publishing it. It was not published.`,
    );

    // The release cannot be read back.
    const unread = github(dir);
    let flipped = false;
    const blind: Run = (command, args, options) => {
      if (args.includes("--draft=false")) flipped = true;
      if (flipped && args[0] === "api" && args[1]!.endsWith("/releases")) return fail("HTTP 503");
      return unread.runner(command, args, options);
    };
    expect(await stopped(() => publish(blind, VERSION, record, net, place, null))).toBe(
      `GitHub accepted publishing ${TAG}, and the release could not be read back: whether it is public is unconfirmed. Check it on GitHub.`,
    );
  });

  it("refuses when GitHub cannot compare the commit with main, before creating anything", async () => {
    const hub = github(dir);
    hub.answers["gh api repos/sidebandstudio/clawtrate/compare/"] = fail("Not Found");
    expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toBe(
      `Could not compare ${COMMIT} with sidebandstudio/clawtrate's main on GitHub. Nothing was published.`,
    );
    expect(hub.calls.some((call) => call[1] === "release")).toBe(false);
  });

  it.each(["diverged", "behind"])(
    "refuses a commit that is %s from the repository's main, whatever this checkout's origin says",
    async (status) => {
      const hub = github(dir);
      // A fork or a stale origin/main would call it merged.
      hub.answers["git"] = ok();
      hub.answers["gh api repos/sidebandstudio/clawtrate/compare/"] = ok(`${status}\n`);
      expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toBe(
        `${COMMIT} is not on sidebandstudio/clawtrate's main (${status}). Publish only a commit that has merged.`,
      );
      expect(hub.calls.some((call) => call[0] === "git")).toBe(false);
      expect(hub.calls.some((call) => call[1] === "release")).toBe(false);
    },
  );

  it("accepts the commit main points at", async () => {
    const hub = github(dir);
    hub.answers["gh api repos/sidebandstudio/clawtrate/compare/"] = ok("identical\n");
    hub.answers["gh release create"] = fail("stop here");
    expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toContain(
      "Creating the draft release failed.",
    );
  });

  /** GitHub, where the first `failing` reads of its releases after the upload fail. */
  const unread = (hub: ReturnType<typeof github>, failing: number) => {
    const after: string[] = [];
    const runner: Run = (command, args, options) => {
      const line = [command, ...args].join(" ");
      const uploaded = hub.releases.some((row) => row.tag_name === TAG);
      if (uploaded) after.push(line);
      const reads = after.filter((each) => each.startsWith("gh api repos/")).length;
      if (uploaded && line.startsWith("gh api repos/") && reads <= failing) return fail("HTTP 502");
      return hub.runner(command, args, options);
    };
    const count = (start: string) =>
      hub.calls.filter((call) => call.join(" ").startsWith(start)).length;
    return { runner, after, count };
  };
  const READ = "gh api repos/sidebandstudio/clawtrate/releases";

  it("#4359: reads a new draft again when the first read of it fails, and creates and publishes it once", async () => {
    const hub = github(dir);
    const { runner, after, count } = unread(hub, 1);
    await publish(runner, VERSION, record, net, place, null);
    const flip = after.findIndex((line) => line.startsWith("gh release edit"));
    expect(after.slice(0, flip).map((line) => line.startsWith(READ))).toEqual([true, true]);
    expect(count("gh release create")).toBe(1);
    expect(count("gh release edit")).toBe(1);
    expect(hub.releases.at(-1)!.draft).toBe(false);
  });

  it("#4359: stops after four failed reads of a new draft, and leaves it a draft", async () => {
    const hub = github(dir);
    const { runner, after, count } = unread(hub, Infinity);
    expect(await stopped(() => publish(runner, VERSION, record, net, place, null))).toBe(
      `Could not read the draft ${TAG} back from GitHub. It was left a draft: delete it and publish again.`,
    );
    expect(after.map((line) => line.startsWith(READ))).toEqual([true, true, true, true]);
    expect(count("gh release create")).toBe(1);
    expect(hub.releases.at(-1)!.draft).toBe(true);
  });

  it.each([
    [
      "another file",
      (row: ReleaseRow) => void (row.assets[0]!.digest = `sha256:${sha256("other")}`),
    ],
    ["another commit", (row: ReleaseRow) => void (row.target_commitish = "f".repeat(40))],
    ["other notes", (row: ReleaseRow) => void (row.body = "Other notes.")],
    ["its release already public", (row: ReleaseRow) => void (row.draft = false)],
  ])(
    "#4359: a new draft with %s is refused by the first read that works, and never read again",
    async (_what, change) => {
      const hub = github(dir);
      const { runner, after, count } = unread(hub, 1);
      const changing: Run = (command, args, options) => {
        const result = runner(command, args, options);
        if (args[0] === "release" && args[1] === "create") change(hub.releases.at(-1)!);
        return result;
      };
      await stopped(() => publish(changing, VERSION, record, net, place, null));
      expect(after.map((line) => line.startsWith(READ))).toEqual([true, true]);
      expect(count("gh release create")).toBe(1);
      expect(count("gh release edit")).toBe(0);
    },
  );

  it("leaves the draft unpublished when GitHub's digest of a file is not the prepared one", async () => {
    const hub = github(dir);
    hub.digests[ZIPS[1]!] = `sha256:${sha256("same size, other bytes")}`;
    expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toBe(
      `GitHub's digest of the draft's ${ZIPS[1]} is not the prepared file's. It was left a draft: delete it and publish again.`,
    );
    expect(published(hub.calls)).toBe(false);
  });

  it("leaves the draft unpublished when GitHub reports no digest", async () => {
    const hub = github(dir);
    hub.digests[ZIPS[0]!] = "";
    expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toContain(
      `GitHub reports no digest for the draft's ${ZIPS[0]}.`,
    );
    expect(published(hub.calls)).toBe(false);
  });

  it("leaves the draft unpublished when it holds other files than the prepared ones", async () => {
    const hub = github(dir);
    const create = hub.runner;
    const dropping: Run = (command, args, options) => {
      const result = create(command, args, options);
      if (args[0] === "release" && args[1] === "create") hub.releases.at(-1)!.assets.pop();
      return result;
    };
    expect(await stopped(() => publish(dropping, VERSION, record, net, place, null))).toContain(
      `The draft holds ${releaseFiles(VERSION).slice(0, -1).sort().join(", ")}, not`,
    );
    expect(published(hub.calls)).toBe(false);
  });

  const earlier = (tag: string, draft = false): ReleaseRow => ({
    tag_name: tag,
    draft,
    prerelease: true,
    assets: [{ id: 7, name: "latest-mac.json", state: "uploaded", browser_download_url: "unused" }],
  });

  it.each<[string, ReleaseRow["assets"]]>([
    ["no latest-mac.json", []],
    [
      "two latest-mac.json",
      [
        { id: 7, name: "latest-mac.json", state: "uploaded", browser_download_url: "unused" },
        { id: 8, name: "latest-mac.json", state: "uploaded", browser_download_url: "unused" },
      ],
    ],
    [
      "a latest-mac.json not fully uploaded",
      [{ id: 7, name: "latest-mac.json", state: "starter", browser_download_url: "unused" }],
    ],
  ])(
    "refuses when an earlier beta has %s, rather than treat it as the first",
    async (_name, assets) => {
      const hub = github(dir, {
        earlier: [{ ...earlier("v0.1.1-beta.20261119.1"), assets }],
        teams: { 7: TEAM, 8: TEAM },
      });
      expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toBe(
        "v0.1.1-beta.20261119.1 has no single uploaded latest-mac.json, so its signer is unknown. Nothing was published.",
      );
      expect(hub.calls.some((call) => call[1] === "release")).toBe(false);
    },
  );

  it("refuses another signer than an earlier beta's, published or withdrawn", async () => {
    for (const draft of [false, true]) {
      const hub = github(dir, {
        earlier: [earlier("v0.1.1-beta.20261119.1", draft)],
        teams: { 7: "OTHERTEAM1" },
      });
      expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toBe(
        `v0.1.1-beta.20261119.1 is signed by team OTHERTEAM1, this beta by ${TEAM}. Nothing was published.`,
      );
      expect(hub.calls.some((call) => call[1] === "release")).toBe(false);
    }
  });

  it("refuses when an earlier beta's team cannot be read, rather than treat it as the first", async () => {
    const hub = github(dir, { earlier: [earlier("v0.1.1-beta.20261119.1")], teams: {} });
    expect(await stopped(() => publish(hub.runner, VERSION, record, net, place, null))).toBe(
      "Could not read the team of v0.1.1-beta.20261119.1 from GitHub. Nothing was published.",
    );
    const offline = github(dir);
    offline.answers["gh api repos/sidebandstudio/clawtrate/releases"] = fail("HTTP 503");
    expect(await stopped(() => publish(offline.runner, VERSION, record, net, place, null))).toBe(
      "Could not read the repository's releases from GitHub.",
    );
  });

  it("takes a Stable release, neither a prerelease nor a draft, for no earlier beta", async () => {
    const stable = { ...earlier("v0.1.9"), prerelease: false, assets: [] };
    const hub = github(dir, { earlier: [stable] });
    await publish(hub.runner, VERSION, record, net, place, null);
    expect(output).toContain(
      "GitHub has no earlier beta: this is the first, so there is no signer to match.",
    );
  });

  it("takes a Stable release saved as a draft for no earlier beta", async () => {
    const stable = { ...earlier("v0.1.9", true), prerelease: false, assets: [] };
    const hub = github(dir, { earlier: [stable] });
    await publish(hub.runner, VERSION, record, net, place, null);
    expect(output).toContain(
      "GitHub has no earlier beta: this is the first, so there is no signer to match.",
    );
  });

  it("accepts the signer of every earlier beta when it is this one", async () => {
    const hub = github(dir, { earlier: [earlier("v0.1.1-beta.20261119.1")], teams: { 7: TEAM } });
    await publish(hub.runner, VERSION, record, net, place, null);
    expect(output).toContain(`Signed by team ${TEAM}, as every earlier beta (1).`);
  });

  /** The latest-mac.json GitHub serves for an earlier beta signed by `team`. */
  const latestMac = (team = TEAM) => JSON.stringify({ teamIdentifier: team });
  const digestOf = (text: string) => `sha256:${sha256(text)}`;
  const download = "gh api -H Accept: application/octet-stream";
  /** Earlier betas `v0.1.<first>` on, each with one latest-mac.json listed by id and digest. */
  const listed = (count: number, first = 1): ReleaseRow[] =>
    Array.from({ length: count }, (_, index) => ({
      ...earlier(`v0.1.${first + index}`),
      assets: [
        {
          id: 1000 + first + index,
          name: "latest-mac.json",
          state: "uploaded",
          digest: digestOf(latestMac()),
          browser_download_url: "unused",
        },
      ],
    }));
  const teams = (rows: readonly ReleaseRow[], team = TEAM) =>
    Object.fromEntries(rows.flatMap((row) => row.assets.map((asset) => [asset.id!, team])));
  /** The ids of the files the last publish read, in order. */
  let reads: number[] = [];
  /** Publishes with `rows` as GitHub's earlier betas, and gives the ids of the files it read. */
  async function signersRead(rows: ReleaseRow[], answers: Record<number, RunResult> = {}) {
    const hub = github(dir, { earlier: rows, teams: teams(rows) });
    for (const [id, answer] of Object.entries(answers))
      hub.answers[`${download} repos/sidebandstudio/clawtrate/releases/assets/${id}`] = answer;
    try {
      await publish(hub.runner, VERSION, record, net, place, null);
    } finally {
      reads = hub.calls
        .filter((call) => call.join(" ").startsWith(download))
        .map((call) => Number(call.at(-1)!.split("/").at(-1)));
    }
    return reads;
  }
  const memory = () => join(place.state, SIGNERS_FILE);
  /** The memory and any temporary file beside it. */
  const memoryFiles = () =>
    readdirSync(place.state).filter((name) => name.startsWith(SIGNERS_FILE));

  it("#4772: publishing takes its state folder from the caller, never the real one by default", () => {
    // Publishing reads and writes the signers it remembers in the state folder it is given:
    // with no default, no test can reach this Mac's own release state.
    expect(publish.length).toBe(5);
    // @ts-expect-error The state folder must be passed.
    const unused = () => publish(github(dir).runner, VERSION, record, net);
    expect(unused).toBeTypeOf("function");
  });

  it("#4772: of 462 earlier betas, reads all once, then none, then only a new one", async () => {
    const rows = listed(462);
    expect(await signersRead(rows)).toHaveLength(462);
    expect(output).toContain(
      `Reading every earlier beta's latest-mac.json from GitHub: no signer remembered in ${memory()} can be used (there are none yet).`,
    );
    expect(output.join("\n")).toContain(
      `Read latest-mac.json from GitHub this time for 462 of the 462 earlier betas.\nSigned by team ${TEAM}, as every earlier beta (462).`,
    );
    // In the state folder it was given, readable by this user only, with no temporary file left.
    expect(statSync(memory()).mode & 0o777).toBe(0o600);
    expect(memoryFiles()).toEqual([SIGNERS_FILE]);
    output.length = 0;
    expect(await signersRead(rows)).toEqual([]);
    expect(output.join("\n")).not.toContain("Reading every earlier beta's");
    expect(output.join("\n")).toContain(
      `Read latest-mac.json from GitHub this time for 0 of the 462 earlier betas.\nSigned by team ${TEAM}, as every earlier beta (462).`,
    );
    expect(await signersRead([...rows, ...listed(1, 463)])).toEqual([1463]);
    expect(output.join("\n")).toContain(
      `Read latest-mac.json from GitHub this time for 1 of the 463 earlier betas.\nSigned by team ${TEAM}, as every earlier beta (463).`,
    );
  });

  it("#4772: reads a file again under another digest or id, and one without a digest every time", async () => {
    const [a, b, c] = listed(3);
    const bare = { ...c!, assets: [{ ...c!.assets[0]!, digest: null }] };
    expect(await signersRead([a!, b!, bare])).toEqual([1001, 1002, 1003]);
    expect(await signersRead([a!, b!, bare])).toEqual([1003]);
    // The same team in other bytes, so GitHub's digest differs; and another upload's id.
    const changed = `${latestMac()}\n`;
    const redigested = { ...a!, assets: [{ ...a!.assets[0]!, digest: digestOf(changed) }] };
    const reuploaded = { ...b!, assets: [{ ...b!.assets[0]!, id: 2002 }] };
    const now = [redigested, reuploaded, bare];
    expect(await signersRead(now, { 1001: ok(changed) })).toEqual([1001, 2002, 1003]);
    expect(await signersRead(now, { 1001: ok(changed) })).toEqual([1003]);
  });

  it("#4772: stops on a file whose bytes are not the ones GitHub's digest names, and remembers none of it", async () => {
    const rows = listed(2);
    expect(await signersRead(rows.slice(0, 1))).toEqual([1001]);
    const before = readFileSync(memory(), "utf8");
    // The right team, but not the file GitHub lists.
    expect(await stopped(() => signersRead(rows, { 1002: ok(`${latestMac()} `) }))).toBe(
      "Could not read the team of v0.1.2 from GitHub. Nothing was published.",
    );
    expect(reads).toEqual([1002]);
    expect(readFileSync(memory(), "utf8")).toBe(before);
    expect(await signersRead(rows)).toEqual([1002]);
  });

  const good = (id: number) => ({ id, digest: digestOf(latestMac()), team: TEAM });
  const remember = (...signers: unknown[]) =>
    writeFileSync(memory(), JSON.stringify({ signers }), { mode: 0o600 });

  it("#4772: a remembered team that isn't this beta's is read again, and stops the release only when the file names it too", async () => {
    remember({ ...good(1001), team: "OTHERTEAM1" });
    expect(await signersRead(listed(1))).toEqual([1001]);
    expect(JSON.parse(readFileSync(memory(), "utf8"))).toEqual({ signers: [good(1001)] });

    const other = latestMac("OTHERTEAM1");
    const [row] = listed(1);
    const rows = [{ ...row!, assets: [{ ...row!.assets[0]!, digest: digestOf(other) }] }];
    remember({ id: 1001, digest: digestOf(other), team: "OTHERTEAM1" });
    expect(await stopped(() => signersRead(rows, { 1001: ok(other) }))).toBe(
      `v0.1.1 is signed by team OTHERTEAM1, this beta by ${TEAM}. Nothing was published.`,
    );
    expect(reads).toEqual([1001]);
  });

  it("#4772: a read that failed stops the release, whatever it printed", async () => {
    const failed = { ...ok(latestMac()), status: 1 };
    expect(await stopped(() => signersRead(listed(1), { 1001: failed }))).toBe(
      "Could not read the team of v0.1.1 from GitHub. Nothing was published.",
    );
  });

  it("#4772: makes the state folder when it is missing, and forgets a file GitHub no longer lists", async () => {
    rmSync(place.state, { recursive: true });
    const rows = listed(2);
    expect(await signersRead(rows)).toEqual([1001, 1002]);
    expect(statSync(place.state).mode & 0o777).toBe(0o700);
    expect(await signersRead(rows.slice(0, 1))).toEqual([]);
    expect(JSON.parse(readFileSync(memory(), "utf8"))).toEqual({ signers: [good(1001)] });
  });
  it.each<[string, () => void, string]>([
    ["missing", () => {}, "there are none yet"],
    ["not JSON", () => writeFileSync(memory(), "{", { mode: 0o600 }), "it is not JSON"],
    [
      "another shape",
      () => writeFileSync(memory(), JSON.stringify([good(1001)]), { mode: 0o600 }),
      "it holds no list of signers",
    ],
    ...(
      [
        ["holding a bad digest", { ...good(1002), digest: "sha256:00" }],
        ["holding a bad id", { ...good(1002), id: 0 }],
        ["holding a bad team", { ...good(1002), team: "team" }],
        ["holding one id twice", good(1001)],
        ["holding an empty entry", null],
      ] as const
    ).map(([name, bad]): [string, () => void, string] => [
      name,
      () => remember(good(1001), bad),
      "one of its entries is not an asset id, a digest and a team",
    ]),
    [
      "readable by others",
      () => {
        writeFileSync(memory(), JSON.stringify({ signers: [good(1001)] }));
        chmodSync(memory(), 0o644);
      },
      "it is not a plain file of yours that only you can read",
    ],
    [
      "a link",
      () => {
        const target = join(place.root, "elsewhere.json");
        writeFileSync(target, JSON.stringify({ signers: [good(1001), good(1002)] }), {
          mode: 0o600,
        });
        symlinkSync(target, memory());
      },
      "it could not be opened",
    ],
  ])(
    "#4772: with the memory %s, reads every earlier beta, passes and writes it anew",
    async (_case, damage, reason) => {
      damage();
      const rows = listed(2);
      expect(await signersRead(rows)).toEqual([1001, 1002]);
      expect(output).toContain(
        `Reading every earlier beta's latest-mac.json from GitHub: no signer remembered in ${memory()} can be used (${reason}).`,
      );
      expect(output.join("\n")).toContain(
        `Read latest-mac.json from GitHub this time for 2 of the 2 earlier betas.\nSigned by team ${TEAM}, as every earlier beta (2).`,
      );
      expect(JSON.parse(readFileSync(memory(), "utf8"))).toEqual({
        signers: [good(1001), good(1002)],
      });
      expect(await signersRead(rows)).toEqual([]);
    },
  );

  it("#4772: a memory that cannot be written is said once, and the release goes on", async () => {
    mkdirSync(memory());
    const rows = listed(2);
    expect(await signersRead(rows)).toEqual([1001, 1002]);
    const said = output.filter((line) => line.startsWith("Could not remember"));
    expect(said).toHaveLength(1);
    expect(
      said[0]!.startsWith(`Could not remember the earlier betas' signers in ${memory()} (`),
    ).toBe(true);
    expect(said[0]!.endsWith("): the next release reads them all again.")).toBe(true);
    expect(memoryFiles()).toEqual([SIGNERS_FILE]);
    expect(await signersRead(rows)).toEqual([1001, 1002]);
  });

  it.each<[string, () => void]>([
    ["is a file", () => writeFileSync(place.state, "")],
    ["is a link to itself", () => symlinkSync(place.state, place.state)],
  ])("#4772: a state folder that %s is said once, and the release goes on", async (_case, make) => {
    rmSync(place.state, { recursive: true });
    make();
    expect(await signersRead(listed(2))).toEqual([1001, 1002]);
    expect(output.filter((line) => line.startsWith("Could not remember"))).toHaveLength(1);
    expect(output).toContain(`Signed by team ${TEAM}, as every earlier beta (2).`);
  });

  it.each<[string, (asset: ReleaseRow["assets"][number]) => ReleaseRow["assets"]]>([
    ["lost its latest-mac.json", () => []],
    ["two latest-mac.json", (asset) => [asset, { ...asset, id: 1999 }]],
    ["a latest-mac.json not fully uploaded", (asset) => [{ ...asset, state: "starter" }]],
  ])(
    "#4772: a remembered beta that has since %s still stops the release",
    async (_case, change) => {
      const rows = listed(2);
      expect(await signersRead(rows)).toEqual([1001, 1002]);
      const [first, second] = rows;
      expect(
        await stopped(() =>
          signersRead([first!, { ...second!, assets: change(second!.assets[0]!) }]),
        ),
      ).toBe(
        "v0.1.2 has no single uploaded latest-mac.json, so its signer is unknown. Nothing was published.",
      );
    },
  );
});

describe("withdrawing", () => {
  const older = "0.1.1-beta.20261119.1";
  /** A release's feed, naming both Macs' zips, or only `keys`. */
  const feed = (version: string, keys = ["mac-arm64", "mac-x64"]) =>
    JSON.stringify({
      format: 1,
      track: "nightly",
      version,
      releaseDate: "2026-11-20T18:00:00.000Z",
      files: Object.fromEntries(
        keys.map((key) => [
          key,
          {
            url: `${releaseFolder(`v${version}`)}Clawtrate-${version}-${key}.zip`,
            size: 10,
            sha512: Buffer.alloc(64, 1).toString("base64"),
          },
        ]),
      ),
    });
  const row = (version: string, draft: boolean): ReleaseRow => ({
    tag_name: `v${version}`,
    draft,
    prerelease: true,
    assets: [
      "feed.json",
      "latest-mac.json",
      `Clawtrate-${version}-mac-arm64.zip`,
      `Clawtrate-${version}-mac-x64.zip`,
    ].map((name) => ({
      name,
      browser_download_url: `${releaseFolder(`v${version}`)}${name}`,
      ...(name === "feed.json" ? { digest: `sha256:${sha256(feed(version))}` } : {}),
    })),
  });
  const hub = (withOlder: boolean) => {
    const made = github("/nowhere", {
      earlier: [...(withOlder ? [row(older, false)] : []), row(VERSION, false)],
    });
    return made;
  };
  const serving = (answer: () => Promise<Response> | Response) => site({ [BETA_FEED_URL]: answer });

  it("F-559: never withdraws the beta the legacy feed is pinned to", async () => {
    const made = hub(true);
    expect(
      await stopped(() =>
        withdraw(
          made.runner,
          older,
          serving(() => new Response("")),
          older,
        ),
      ),
    ).toBe(
      `${older} is the beta the legacy Beta feed is pinned to, so it is never withdrawn: copies from before ${BETA_FEED_URL} update through it. Nothing was changed.`,
    );
    expect(made.calls).toEqual([]);
  });

  it("never turns a Stable release, one that isn't a prerelease, into a draft", async () => {
    const made = github("/nowhere", { earlier: [{ ...row(VERSION, false), prerelease: false }] });
    expect(
      await stopped(() =>
        withdraw(
          made.runner,
          VERSION,
          serving(() => new Response("")),
          null,
        ),
      ),
    ).toBe(`v${VERSION} is not a prerelease, so it is not a beta. Nothing was changed.`);
    expect(made.calls.some((call) => call.includes("edit"))).toBe(false);
  });

  it("stops before any change for a version GitHub doesn't list", async () => {
    const made = github("/nowhere", { earlier: [row(older, false)] });
    expect(
      await stopped(() =>
        withdraw(
          made.runner,
          VERSION,
          serving(() => new Response("")),
          null,
        ),
      ),
    ).toBe(`GitHub doesn't list v${VERSION}. Nothing was changed.`);
    expect(made.calls.some((call) => call.includes("edit"))).toBe(false);
  });

  it("F-559: after a withdrawal, the pinned legacy feed must still be the pinned beta's", async () => {
    const pinnedFeed = () => new Response(feed(older));
    await withdraw(
      hub(true).runner,
      VERSION,
      site({ [BETA_FEED_URL]: pinnedFeed, [LEGACY_BETA_FEED_URL]: pinnedFeed }),
      older,
    );
    expect(output.at(-1)).toBe(`The legacy Beta feed offers ${older}.`);
    // The withdrawn beta still served at the legacy address is caught.
    expect(
      await stopped(() =>
        withdraw(
          hub(true).runner,
          VERSION,
          site({
            [BETA_FEED_URL]: pinnedFeed,
            [LEGACY_BETA_FEED_URL]: () => new Response(feed(VERSION)),
          }),
          older,
        ),
      ),
    ).toBe(
      `The site does not serve the feed of ${older} at ${LEGACY_BETA_FEED_URL} yet (it offers ${VERSION}). Look at the Site workflow's run on main, then check it.`,
    );
  });

  it("waits for Site runs on main before accepting the public feed", async () => {
    const made = hub(false);
    const events: string[] = [];
    const runner: Run = (command, args, options) => {
      if (args.includes(siteRuns)) {
        events.push("list");
        return ok(events.length === 1 ? "123" : "");
      }
      return made.runner(command, args, options);
    };
    const net = serving(() => {
      events.push("read");
      return new Response("", { status: 404 });
    });
    await withdraw(runner, VERSION, { ...net, pollMs: 1 }, null);
    // One read of each feed address.
    expect(events).toEqual(["list", "list", "read", "read"]);
  });

  it("stops before reading the feed if the final Site run list arrives late", async () => {
    const made = hub(false);
    const read = vi.fn(() => new Response("", { status: 404 }));
    let now = 100;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const budgets: Array<number | undefined> = [];
    const runner: Run = (command, args, options) => {
      if (!args.includes(siteRuns)) return made.runner(command, args, options);
      expect(args).toContain("--paginate");
      budgets.push(options?.timeout);
      now += budgets.length === 1 ? 400 : 601;
      return ok(budgets.length === 1 ? "123" : "");
    };
    expect(
      await stopped(() => withdraw(runner, VERSION, { ...serving(read), pollMs: 1 }, null)),
    ).toContain("Could not confirm in time whether the Site workflow's runs on main finished");
    expect(budgets).toEqual([1_000, 600]);
    expect(read).not.toHaveBeenCalled();
  });

  it("expects the beta GitHub lists once the Site runs have finished", async () => {
    const newer = "0.1.1-beta.20261121.1";
    const made = hub(true);
    let lists = 0;
    const runner: Run = (command, args, options) => {
      if (!args.includes(siteRuns)) return made.runner(command, args, options);
      // A newer beta is published while a Site run is still going.
      if (lists++ > 0) return ok("");
      made.releases.push(row(newer, false));
      return ok("123");
    };
    const net = serving(() => new Response(feed(newer)));
    await withdraw(runner, VERSION, { ...net, pollMs: 1 }, null);
    expect(output.slice(-2)).toEqual([
      `The Beta feed offers ${newer}.`,
      `The legacy Beta feed offers ${newer}.`,
    ]);
  });

  it("stops without judging the feed while a Site run on main stays unfinished", async () => {
    const made = hub(false);
    const runner: Run = (command, args, options) =>
      args.includes(siteRuns) ? ok("123") : made.runner(command, args, options);
    const read = vi.fn(() => new Response("", { status: 404 }));
    expect(await stopped(() => withdraw(runner, VERSION, serving(read), null))).toContain(
      "have not finished",
    );
    expect(read).not.toHaveBeenCalled();
  });

  it("rejects a matching response completed after the deadline", async () => {
    let now = 100;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const net = serving(() => {
      now += 1_001;
      return new Response("", { status: 404 });
    });
    expect(await stopped(() => withdraw(hub(false).runner, VERSION, net, null))).toContain(
      "no answer in time",
    );
  });

  it("reports the draft GitHub lists and the older beta the site now offers", async () => {
    await withdraw(
      hub(true).runner,
      VERSION,
      serving(() => new Response(feed(older))),
      null,
    );
    expect(output).toEqual([
      `GitHub lists ${TAG} as a draft. Its download addresses can still answer from caches for a while.`,
      "Started the Site workflow on main.",
      `Waiting for ${BETA_FEED_URL} to offer ${older}…`,
      `The Beta feed offers ${older}.`,
      `The legacy Beta feed offers ${older}.`,
    ]);
  });

  it("starts the Site workflow on main only once GitHub lists the release as a draft", async () => {
    const made = hub(true);
    await withdraw(
      made.runner,
      VERSION,
      serving(() => new Response(feed(older))),
      null,
    );
    const lines = made.calls.map((call) => call.join(" "));
    const edit = lines.findIndex((line) => line.startsWith("gh release edit"));
    const readBack = lines.findIndex(
      (line, index) =>
        index > edit && line.startsWith("gh api repos/sidebandstudio/clawtrate/releases"),
    );
    const dispatch = lines.indexOf(
      "gh workflow run site.yml --repo sidebandstudio/clawtrate --ref main",
    );
    expect(readBack).toBeGreaterThan(edit);
    expect(dispatch).toBeGreaterThan(readBack);

    // Still public after the edit: nothing is dispatched.
    const stays = hub(true);
    stays.answers["gh release edit"] = ok();
    await stopped(() =>
      withdraw(
        stays.runner,
        VERSION,
        serving(() => new Response(feed(older))),
        null,
      ),
    );
    expect(stays.calls.some((call) => call[1] === "workflow")).toBe(false);
  });

  it("reports no beta only when the site has no feed and GitHub lists no published beta", async () => {
    await withdraw(
      hub(false).runner,
      VERSION,
      serving(() => new Response("", { status: 404 })),
      null,
    );
    expect(output.slice(-2)).toEqual([
      "The site serves no Beta feed, and GitHub lists no published beta.",
      "The legacy Beta feed serves no feed either.",
    ]);
    expect(
      await stopped(() =>
        withdraw(
          hub(true).runner,
          VERSION,
          serving(() => new Response("", { status: 404 })),
          null,
        ),
      ),
    ).toBe(
      `The site serves no Beta feed, though GitHub lists v${older} as published. Run the Site workflow on main.`,
    );
  });

  it.each<[string, () => Promise<Response> | Response, string]>([
    ["a 503", () => new Response("busy", { status: 503 }), "HTTP 503"],
    ["no connection", () => Promise.reject(new TypeError("fetch failed")), "no connection"],
    ["a body that is not a feed", () => new Response("<html>"), "not a Beta feed"],
  ])("reports %s as inconclusive, never as no beta", async (_name, answer, reason) => {
    const text = await stopped(() => withdraw(hub(false).runner, VERSION, serving(answer), null));
    expect(text).toContain(`Could not tell what the site serves (${reason}`);
    expect(output.join("\n")).not.toContain("no published beta");
  });

  it("gives each request its own deadline", async () => {
    const hanging: Net = {
      get: (_url, signal) =>
        new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        ),
      requestMs: 20,
      waitMs: 1_000,
      pollMs: 2_000,
      rereadMs: 1,
    };
    expect(await stopped(() => withdraw(hub(false).runner, VERSION, hanging, null))).toBe(
      `Could not tell what the site serves (no answer in time). Check ${BETA_FEED_URL} yourself.`,
    );
  });

  it("ends a read that would outlast the wait at the wait's end", async () => {
    let reads = 0;
    const slowAfterFirst: Net = {
      // The first read answers at once with the withdrawn feed; later ones never answer.
      get: (_url, signal) => {
        reads += 1;
        if (reads === 1) return Promise.resolve(new Response(feed(VERSION)));
        return new Promise((_resolve, reject) =>
          signal.addEventListener("abort", () => reject(signal.reason)),
        );
      },
      requestMs: 60_000,
      waitMs: 300,
      pollMs: 50,
      rereadMs: 1,
    };
    const started = Date.now();
    expect(await stopped(() => withdraw(hub(false).runner, VERSION, slowAfterFirst, null))).toBe(
      `Could not tell what the site serves (no answer in time). Check ${BETA_FEED_URL} yourself.`,
    );
    expect(reads).toBe(2);
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("refuses when the site still offers the version", async () => {
    expect(
      await stopped(() =>
        withdraw(
          hub(true).runner,
          VERSION,
          serving(() => new Response(feed(VERSION))),
          null,
        ),
      ),
    ).toBe(`The site still offers ${VERSION}. Run the Site workflow on main and run this again.`);
  });

  it("refuses a feed of another version than the beta GitHub still lists", async () => {
    expect(
      await stopped(() =>
        withdraw(
          hub(true).runner,
          VERSION,
          serving(() => new Response(feed("0.1.1-beta.20261118.1"))),
          null,
        ),
      ),
    ).toBe(
      `The site offers 0.1.1-beta.20261118.1, not ${older}. Run the Site workflow on main and run this again.`,
    );
    expect(
      await stopped(() =>
        withdraw(
          hub(false).runner,
          VERSION,
          serving(() => new Response(feed(older))),
          null,
        ),
      ),
    ).toBe(
      `The site still offers ${older}, and GitHub lists no published beta, so the Site workflow deploys nothing and the site keeps that feed. Cut a fixed beta, or unpublish the Pages site in the repository's settings until there is one (docs/development/releases.md, "Withdraw a beta").`,
    );
  });

  it("refuses a feed with the remaining beta's version that is not its release's feed.json", async () => {
    // Intel Macs could not update from it.
    expect(
      await stopped(() =>
        withdraw(
          hub(true).runner,
          VERSION,
          serving(() => new Response(feed(older, ["mac-arm64"]))),
          null,
        ),
      ),
    ).toBe(
      `The site offers ${older}, but not the feed.json of its release. Run the Site workflow on main and run this again.`,
    );
  });

  it("refuses to judge the site when GitHub reports no digest of the remaining beta's feed", async () => {
    const made = github("/nowhere", { earlier: [row(older, false), row(VERSION, false)] });
    delete made.releases[0]!.assets.find((asset) => asset.name === "feed.json")!.digest;
    expect(
      await stopped(() =>
        withdraw(
          made.runner,
          VERSION,
          serving(() => new Response(feed(older))),
          null,
        ),
      ),
    ).toBe(
      `GitHub reports no digest for v${older}'s feed.json, so the site's feed cannot be checked against it. Check ${BETA_FEED_URL} yourself.`,
    );
  });

  it("gives the way out when the only beta is withdrawn and the site still offers it", async () => {
    expect(
      await stopped(() =>
        withdraw(
          hub(false).runner,
          VERSION,
          serving(() => new Response(feed(VERSION))),
          null,
        ),
      ),
    ).toBe(
      `The site still offers ${VERSION}, and GitHub lists no published beta, so the Site workflow deploys nothing and the site keeps that feed. Cut a fixed beta, or unpublish the Pages site in the repository's settings until there is one (docs/development/releases.md, "Withdraw a beta").`,
    );
  });

  it("reads the feed's own address and follows no redirect, so a 404 elsewhere proves nothing", async () => {
    const asked: Array<[string, boolean]> = [];
    const moved = site(
      {
        [BETA_FEED_URL]: () =>
          new Response("", { status: 302, headers: { location: "https://example.com/gone" } }),
      },
      asked,
    );
    expect(await stopped(() => withdraw(hub(false).runner, VERSION, moved, null))).toBe(
      `Could not tell what the site serves (a redirect (HTTP 302)). Check ${BETA_FEED_URL} yourself.`,
    );
    expect(asked.length).toBeGreaterThan(0);
    for (const request of asked) expect(request).toEqual([BETA_FEED_URL, false]);
  });

  it("reports the state as unconfirmed when the release cannot be read back", async () => {
    const made = hub(true);
    let edited = false;
    const blind: Run = (command, args, options) => {
      if (args[0] === "release" && args[1] === "edit") edited = true;
      if (edited && args[0] === "api") return fail("HTTP 503");
      return made.runner(command, args, options);
    };
    expect(
      await stopped(() =>
        withdraw(
          blind,
          VERSION,
          serving(() => new Response(feed(older))),
          null,
        ),
      ),
    ).toBe(
      `GitHub accepted turning ${TAG} into a draft, and the release could not be read back: whether it is still public is unconfirmed. Check it on GitHub.`,
    );
  });

  it("refuses when GitHub still lists the release as published", async () => {
    const made = hub(true);
    made.answers["gh release edit"] = ok();
    expect(
      await stopped(() =>
        withdraw(
          made.runner,
          VERSION,
          serving(() => new Response(feed(older))),
          null,
        ),
      ),
    ).toBe(`GitHub still lists ${TAG} as published although it accepted the change.`);
  });
});

/** A process's presence, by pid. */
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/**
 * `runner` for a release run as its own program, in lines: every tool answers for a good release.
 * The vault's values are in the file `secrets`, and the keychain search list in the file `list`.
 */
const toolsProgram = (secrets: string, list: string): string[] => [
  `const secrets = JSON.parse(readFileSync(${JSON.stringify(secrets)}, "utf8"));`,
  `const ok = (stdout = "", stderr = "") => ({ status: 0, stdout, stderr });`,
  `const list = ${JSON.stringify(list)};`,
  `const runner = (command, args) => {`,
  `  if (command === "fleet") return ok(secrets[args[2]] + "\\n");`,
  `  if (command === SECURITY && args[0] === "list-keychains" && args.length === 3) return ok(JSON.parse(readFileSync(list, "utf8")).map((path) => '"' + path + '"\\n').join(""));`,
  `  if (command === SECURITY && args[0] === "list-keychains" && args[3] === "-s") { writeFileSync(list, JSON.stringify(args.slice(4))); return ok(); }`,
  `  if (command === SECURITY && args[0] === "show-keychain-info") return ok("", "lock-on-sleep timeout=3600s");`,
  `  if (command === SECURITY && args[0] === "find-identity") return ok('  1) ${IDENTITY} "Developer ID Application: Example (${TEAM})"\\n');`,
  `  if (command === "git" && args[0] === "rev-parse") return ok("${COMMIT}\\n");`,
  `  return ok();`,
  `};`,
];

describe("stopping a release while it builds", () => {
  it.each(["desktop build", "engine notarization"])(
    "stops the %s and cleans up on SIGTERM",
    async (stage) => {
      const notarizing = stage === "engine notarization";
      const place = places();
      const script = join(place.root, "release.ts");
      const secrets = join(place.root, "secrets.json");
      const pids = join(place.root, "pids");
      const stopped = join(place.root, "stopped");
      // The stand-in search list, kept in a file the script's `security` reads and replaces.
      const list = join(place.root, "search-list");
      writeFileSync(list, JSON.stringify(SEARCH_LIST));
      writeFileSync(secrets, JSON.stringify(SECRETS));
      const sleeper = [
        "const { spawn } = require('node:child_process');",
        "const fs = require('node:fs');",
        "for (const dir of process.argv.slice(3)) fs.mkdirSync(dir, { recursive: true });",
        "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
        "process.on('SIGTERM', () => { fs.writeFileSync(process.argv[2], 'SIGTERM'); process.exit(0); });",
        "fs.writeFileSync(process.argv[1] + '.tmp', process.pid + ' ' + child.pid);",
        "fs.renameSync(process.argv[1] + '.tmp', process.argv[1]);",
        "setInterval(() => {}, 1000);",
      ].join(" ");
      writeFileSync(
        script,
        [
          `import { readFileSync, writeFileSync } from "node:fs";`,
          `import { prepare, startBuild, SECURITY } from ${JSON.stringify(join(import.meta.dirname, "../packaging/release-beta.ts"))};`,
          `import { macProgram, notarizePrograms } from ${JSON.stringify(join(import.meta.dirname, "../packaging/engine-sign.ts"))};`,
          `import { standInEngine } from ${JSON.stringify(join(import.meta.dirname, "fixtures/engine-stand-in.ts"))};`,
          ...toolsProgram(secrets, list),
          `const build = (command, args, options) => {`,
          `  const notary = args[0] === "notarytool" && args[1] === "submit" && args.includes("--wait");`,
          `  if (notary !== ${notarizing}) throw new Error("wrong build stage");`,
          `  const dirs = notary ? [] : [options.env.CLAWTRATE_PACKAGE_OUTPUT, args[1]];`,
          `  return startBuild(process.execPath, ["-e", ${JSON.stringify(sleeper)}, ${JSON.stringify(pids)}, ${JSON.stringify(stopped)}, ...dirs], options);`,
          `};`,
          `const pack = async (runner, version, out, session) => {`,
          `  const stopping = session.stopping;`,
          `  const uninstall = stopping.install();`,
          `  stopping.onStop(() => writeFileSync(${JSON.stringify(stopped + ".engine")}, stopping.signal));`,
          `  try {`,
          `    const programs = ["node", "ClawtrateLink"].map(name => {`,
          `      const file = session.folder + "/" + name;`,
          `      writeFileSync(file, name, { mode: 0o755 });`,
          `      return macProgram("darwin-arm64", name, file);`,
          `    });`,
          `    await notarizePrograms(runner, session.signing, session.folder, programs, "${TEAM}", stopping, session.submit);`,
          `  } finally { uninstall(); }`,
          `};`,
          `await prepare(runner, new Date(${JSON.stringify(NOW.toISOString())}), ${JSON.stringify({ staging: place.staging, appDir: place.appDir, state: place.state })}, build, ${notarizing ? "pack" : `standInEngine(${JSON.stringify(TEAM)})`});`,
        ].join("\n"),
      );
      const release = spawn(process.execPath, [script], { stdio: "ignore" });
      const exited = new Promise<number | null>((resolve) => release.once("exit", resolve));
      let started: number[] = [];
      try {
        for (let waited = 0; !existsSync(pids); waited += 100) {
          if (release.exitCode !== null || waited > 20_000)
            throw new Error(`the ${stage} stand-in did not start`);
          await sleep(100);
        }
        started = readFileSync(pids, "utf8").split(" ").map(Number);
        // The run's lock and its signing folder.
        const held = readdirSync(place.state).sort();
        expect(held).toHaveLength(2);
        expect(held[1]).toBe(LOCKS_FOLDER);
        expect(lockFiles(place.state)).toHaveLength(1);
        const signing = join(place.state, held[0]!);
        // While it builds, the release keychain is first on the list.
        expect(JSON.parse(readFileSync(list, "utf8"))).toEqual([
          join(signing, "release.keychain-db"),
          ...SEARCH_LIST,
        ]);
        expect(JSON.parse(readFileSync(join(signing, "search-list.json"), "utf8"))).toEqual(
          SEARCH_LIST,
        );
        release.kill("SIGTERM");
        const code = await Promise.race([exited, sleep(20_000).then(() => "running")]);
        expect(code, "the release script exits once interrupted").toBe(130);
        expect(readFileSync(stopped, "utf8")).toBe("SIGTERM");
        if (notarizing) expect(readFileSync(stopped + ".engine", "utf8")).toBe("SIGTERM");
        for (const pid of started) expect(alive(pid), `pid ${pid}`).toBe(false);
        expect(lockFiles(place.state)).toEqual([]);
        expect(readdirSync(place.state).filter((name) => name !== LOCKS_FOLDER)).toEqual([]);
        expect(JSON.parse(readFileSync(list, "utf8"))).toEqual(SEARCH_LIST);
        expect(existsSync(join(place.appDir, "dist"))).toBe(false);
        expect(existsSync(join(place.staging, VERSION))).toBe(false);
      } finally {
        release.kill("SIGKILL");
        for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
        rmSync(place.root, { recursive: true, force: true });
      }
    },
    60_000,
  );
});

describe("a release given the early groups without a client", () => {
  const GROUPS = "CLAWTRATE_RELEASE_GOOGLE_EARLY_GROUPS";
  const CLIENT = {
    CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID: SETTINGS.CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID,
    CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET:
      SETTINGS.CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET,
  };
  const [ID, SECRET] = Object.keys(CLIENT) as [string, string];
  /** The same client, as the vault holds it. */
  const PAIR = {
    GOOGLE_CLAWTRATE_EARLY_CLIENT_ID: CLIENT.CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_ID,
    GOOGLE_CLAWTRATE_EARLY_CLIENT_SECRET: CLIENT.CLAWTRATE_RELEASE_GOOGLE_EARLY_CLIENT_SECRET,
  };
  const ASKED = [...SECRET_NAMES, ...Object.keys(PAIR)];
  /** The two programs the client is for, with what each sees. */
  const COMPILER = {
    tool: expect.stringMatching(/^xcrun-\w+\.cjs clang$/),
    sees: [ID, SECRET],
  };
  const APP_BUILD = {
    tool: `${basename(process.execPath)} candidate-build.ts`,
    sees: [ID, SECRET, GROUPS],
  };
  const OFF = '{"clientId":"","groups":[]}';
  const EARLY =
    '{"clientId":"","groups":[],"early":{"clientId":"early-client","clientSecret":"made-up-early","groups":["calendar"]}}';

  let place: ReturnType<typeof places>;
  /** Every temporary folder of the builds, and what the test keeps for itself. */
  let temp: string;
  let kept: string;
  beforeEach(() => {
    place = places();
    temp = tempDir("clawtrate-early-tmp-");
    kept = tempDir("clawtrate-early-kept-");
    vi.stubEnv("TMPDIR", temp);
    for (const name of SETTING_NAMES) vi.stubEnv(name, undefined);
    vi.mocked(nodeHeaders).mockReturnValue("/headers");
    // Node's headers for a program of its own, as beside a real Node.
    mkdirSync(join(kept, "include/node"), { recursive: true });
    writeFileSync(join(kept, "include/node/node_api.h"), "");
  });
  afterEach(() => {
    vi.mocked(nodeHeaders).mockReset();
    vi.unstubAllEnvs();
    rmSync(place.root, { recursive: true, force: true });
  });

  /**
   * In place of candidate-build.ts: a program that compiles the app's module from its environment, in
   * the build's output as electron-builder does. A copy of it is kept as `module`.
   */
  function appBuild(compiler: Compiler): { script: string; module: string } {
    const script = join(kept, "app.mts");
    const module = join(kept, "app-connections.node");
    writeFileSync(
      script,
      `import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildConnections, takeConnections } from ${JSON.stringify(join(import.meta.dirname, "../packaging/connections.ts"))};
process.execPath = ${JSON.stringify(join(kept, "bin/node"))};
writeFileSync(${JSON.stringify(join(kept, "app-pid"))}, String(process.pid));
const helpers = join(process.env.${OUTPUT_VARIABLE}, "Helpers");
mkdirSync(helpers, { recursive: true });
const file = join(helpers, "connections.node");
await buildConnections(file, takeConnections(process.env), ${JSON.stringify(xcrun(kept, compiler))});
copyFileSync(file, ${JSON.stringify(module)});
`,
    );
    return { script, module };
  }

  /**
   * `pnpm release:beta` from its entry to its end, given `env`, with a vault that holds `held`. Both
   * modules are compiled by buildConnections from what their step is handed, the compiler alone a
   * stand-in. Every other program is answered.
   */
  async function release(
    env: Record<string, string>,
    held: Record<string, string> = { ...SECRETS, ...PAIR },
    engine: Compiler = "ends",
    app: Compiler = "ends",
  ) {
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const { runner } = tools(builds(place.appDir));
    const { script, module } = appBuild(app);
    const asked: string[] = [];
    const seen = answered((command, args, options) => {
      // The run reads its own start time, for the lock.
      if (command === "ps" || command.startsWith(kept)) return undefined;
      if (command === "fleet") {
        asked.push(args[2]!);
        return vault(held)(command, args);
      }
      const answer = runner(command, args, options);
      if (args[0]?.endsWith("candidate-build.ts")) {
        const ran = realSpawnSync(process.execPath, [script], {
          env: options!.env!,
          encoding: "utf8",
        });
        output.push(ran.stdout + ran.stderr);
        return ran.status === 0 ? answer : fail(ran.stderr);
      }
      if (command === "ditto" && args[0] === "-x")
        copyFileSync(module, join(args.at(-1)!, "Clawtrate.app/Contents/Helpers/connections.node"));
      return answer;
    });
    const packing = compiledEngine(TEAM, xcrun(kept, engine));
    const ended = await main([], run, "darwin", place, packing);
    return { ended, asked, seen, module };
  }

  /** What each slice carries of the two Mac engines' modules, as staged, and of the app's. */
  const carried = (app: string) =>
    [
      ...(["darwin-arm64", "darwin-x64"] as const).map((target) => {
        const files = readTarGz(
          readFileSync(join(place.staging, VERSION, tarballName(VERSION, target))),
        );
        return files.find((file) => file.path.endsWith("/lib/connections.node"))!.data;
      }),
      readFileSync(app),
    ].map((module) =>
      fatSlices(module)!.map(({ arch, bytes }) => [arch, ...carriedConnections(bytes)]),
    );
  const everySlice = (settings: string) =>
    Array.from({ length: 3 }, () => [
      ["arm64", settings],
      ["x86_64", settings],
    ]);

  /** Every file in the release's own folders that holds a value, a packed one read unpacked. */
  const holders = () =>
    [place.root, temp]
      .flatMap((folder) =>
        readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) =>
          join(folder, name),
        ),
      )
      .filter((file) => {
        if (!statSync(file).isFile()) return false;
        const bytes = readFileSync(file);
        const packed = bytes.length > 2 && bytes.readUInt16BE(0) === 0x1f8b;
        return holdsValue((packed ? gunzipSync(bytes) : bytes).toString("latin1"));
      });

  it("#4941: the vault's early client and those groups are in both Mac modules, and nothing else it starts, prints or leaves holds the client", async () => {
    const { ended, asked, seen, module } = await release({ [GROUPS]: "calendar" });
    expect(ended, output.join("\n")).toBe(0);
    expect(asked).toEqual(ASKED);
    expect(carried(module)).toEqual(everySlice(EARLY));
    // In its environment, arguments or input. The engine's compiler reads it, once for each slice.
    expect(seen.filter(({ sees }) => sees.length > 0)).toEqual([COMPILER, COMPILER, APP_BUILD]);
    expect(seen.map(({ tool }) => tool)).toEqual(
      expect.arrayContaining([
        ...["git status", "gh api", "security -i", "xcrun clang", "check-zip"].map((tool) =>
          expect.stringContaining(tool),
        ),
        ...["xcrun notarytool", "ditto -x", "codesign --verify"],
      ]),
    );
    const compiled = compilerCalls(kept);
    expect(compiled.map(({ args }) => args[0])).toEqual([
      ...["clang", "clang", "lipo"],
      ...["clang", "clang", "lipo"],
    ]);
    for (const { args, named } of compiled) {
      expect(holdsValue(args.join(" "))).toBe(false);
      expect(named).toEqual([]);
    }
    for (const name of SETTING_NAMES) expect(process.env).not.toHaveProperty(name);
    expect(holdsValue(output.join("\n"))).toBe(false);
    // Only a module may carry it. The engines' are in their tarballs. The app's would be in both
    // zips, which are stand-ins here, so what the app's build compiled was read above.
    expect(holders().sort()).toEqual(
      [ENGINE_FILES[0]!, ENGINE_FILES[1]!].map((name) => join(place.staging, VERSION, name)).sort(),
    );
    expect(readdirSync(temp)).toEqual([]);
  });

  it.each<[string, Compiler, Compiler]>([
    ["engine", "fails", "ends"],
    ["app", "ends", "fails"],
  ])(
    "#4941: when the %s's module doesn't compile, no file and no printed word holds the vault's early client",
    async (_, engine, app) => {
      const { ended, seen } = await release({ [GROUPS]: "calendar" }, undefined, engine, app);
      expect(ended).toBe(1);
      expect(output.join("\n")).toContain("connections.node could not be compiled (exit 1).");
      expect(seen.filter(({ sees }) => sees.length > 0)).toEqual(
        app === "fails" ? [COMPILER, COMPILER, APP_BUILD] : [COMPILER],
      );
      expect(holdsValue(output.join("\n"))).toBe(false);
      expect(holders()).toEqual([]);
      expect(readdirSync(temp)).toEqual([]);
    },
  );

  it.each<[string, Record<string, string>, string]>([
    ["no early groups, and carries the default", {}, OFF],
    ["blank early groups, and carries the default", { [GROUPS]: " " }, OFF],
    ["an early client of its own, and carries that", { [GROUPS]: "calendar", ...CLIENT }, EARLY],
  ])(
    "#4941: the vault isn't asked for the early client by a release given %s",
    async (_, env, settings) => {
      const other = Object.fromEntries(Object.keys(PAIR).map((name) => [name, "from-the-vault"]));
      const { ended, asked, module } = await release(env, { ...SECRETS, ...other });
      expect(ended, output.join("\n")).toBe(0);
      expect(asked).toEqual(SECRET_NAMES);
      expect(carried(module)).toEqual(everySlice(settings));
    },
  );

  it.each(["calender", " , ", "gmail,drive", "mail,calender", "Calendar"])(
    "#4941: early groups that aren't mail, calendar or both (%j) stop the release before the vault is asked",
    async (groups) => {
      const { ended, asked, seen } = await release({ [GROUPS]: groups });
      expect(ended).toBe(1);
      expect(output).toEqual([
        `${GROUPS} has to name mail, calendar or both, and nothing else. Nothing was built.`,
      ]);
      expect(asked).toEqual([]);
      expect(seen.map(({ tool }) => tool)).toEqual(["ps -o"]);
    },
  );

  it.each<[string, Record<string, string>, string[]]>([
    ["the early client", { ...SECRETS }, Object.keys(PAIR)],
    [
      "a blank early id",
      { ...SECRETS, ...PAIR, GOOGLE_CLAWTRATE_EARLY_CLIENT_ID: " " },
      ["GOOGLE_CLAWTRATE_EARLY_CLIENT_ID"],
    ],
    [
      "a signing value and the early client secret",
      {
        ...SECRETS,
        ...PAIR,
        APPLE_CLAWTRATE_NOTARY_ISSUER_ID: "",
        GOOGLE_CLAWTRATE_EARLY_CLIENT_SECRET: "",
      },
      ["APPLE_CLAWTRATE_NOTARY_ISSUER_ID", "GOOGLE_CLAWTRATE_EARLY_CLIENT_SECRET"],
    ],
  ])(
    "#4941: a vault that lacks %s stops the release before it builds, naming all it lacks at once and no value",
    async (_, held, missing) => {
      const { ended, asked, seen } = await release({ [GROUPS]: "calendar" }, held);
      expect(ended).toBe(1);
      expect(asked).toEqual(ASKED);
      expect(output).toEqual([
        `The vault has no value for ${missing.join(", ")}. Add ${missing.length > 1 ? "them" : "it"} and run again. Nothing was built.`,
      ]);
      expect([...new Set(seen.map(({ tool }) => tool))]).toEqual(["ps -o", "fleet secret"]);
    },
  );

  it.each([
    ["GOOGLE_CLAWTRATE_EARLY_CLIENT_ID", "early-client\nmade-up-early"],
    ["GOOGLE_CLAWTRATE_EARLY_CLIENT_SECRET", "made-up early"],
    ["GOOGLE_CLAWTRATE_EARLY_CLIENT_SECRET", "made-up\0early"],
  ])(
    "#4941: %s with a space or line break in the vault stops the release before it builds, naming no value (%j)",
    async (name, value) => {
      const held = { ...SECRETS, ...PAIR, [name]: value };
      const { ended, seen } = await release({ [GROUPS]: "calendar" }, held);
      expect(ended).toBe(1);
      expect(output).toEqual([`${name} has a space or line break. Nothing was built.`]);
      expect([...new Set(seen.map(({ tool }) => tool))]).toEqual(["ps -o", "fleet secret"]);
    },
  );

  it("#4941: beside the groups, an early id or its client secret alone is refused as before, and the vault isn't asked", async () => {
    for (const [given, missing] of [
      [ID, SECRET],
      [SECRET, ID],
    ] as const) {
      output = [];
      const { ended, asked } = await release({
        [GROUPS]: "calendar",
        [missing]: "",
        [given]: "made-up-value",
      });
      expect(ended).toBe(1);
      expect(output).toEqual([
        `${missing} is missing: ${given} is set, and Google sign-in needs both. Nothing was built.`,
      ]);
      expect(asked).toEqual([]);
    }
  });

  it("#4941: what the caller handed over stays as it was once the vault is read", async () => {
    const given = { PATH: "/usr/bin", [GROUPS]: "calendar" };
    const asked: string[] = [];
    const runner: Run = (command, args) => {
      if (command === "fleet") asked.push(args[2]!);
      return command === "fleet"
        ? vault({ ...SECRETS, ...PAIR })(command, args)
        : ok(" M README.md\n");
    };
    expect(
      await stopped(() => preparing(runner, NOW, place, undefined, standInEngine(TEAM), given)),
    ).toContain("Commit or remove local changes first");
    expect(asked).toEqual(ASKED);
    expect(given).toEqual({ PATH: "/usr/bin", [GROUPS]: "calendar" });
  });

  it("#4941: publishing and withdrawing never ask the vault, also with the early groups set", async () => {
    const { runner } = tools(builds(place.appDir));
    await prepare(runner, NOW, place);
    const record = sha256(readFileSync(join(place.staging, VERSION, "release.json")));
    for (const argv of [
      ["--publish", VERSION, record],
      ["--withdraw", "0.1.0-beta.20261101.1"],
    ]) {
      const started: string[] = [];
      const noted: Run = (command, args, options) => {
        started.push(command);
        return runner(command, args, options);
      };
      vi.stubEnv(GROUPS, "calendar");
      // Both reach GitHub, where the stand-in's answer ends them.
      expect(await main(argv, noted, "darwin", place)).toBe(1);
      expect(started).toContain("gh");
      expect(started).not.toContain("fleet");
    }
  });

  /** A release as a program of its own, once the compiler of `step`'s module has read the client. */
  async function compiling(step: "engine" | "app") {
    const list = join(place.root, "search-list");
    const secrets = join(kept, "secrets.json");
    writeFileSync(list, JSON.stringify(SEARCH_LIST));
    writeFileSync(secrets, JSON.stringify({ ...SECRETS, ...PAIR }));
    const compiler = xcrun(kept, step === "engine" ? "hangs" : "ends");
    const { script: app } = appBuild("hangs");
    const script = join(kept, "release.mts");
    const { staging, appDir, state } = place;
    writeFileSync(
      script,
      [
        `import { readFileSync, writeFileSync } from "node:fs";`,
        `import { main, prepare, startBuild, SECURITY } from ${JSON.stringify(join(import.meta.dirname, "../packaging/release-beta.ts"))};`,
        `import { compiledEngine } from ${JSON.stringify(join(import.meta.dirname, "fixtures/engine-stand-in.ts"))};`,
        ...toolsProgram(secrets, list),
        `const node = process.execPath;`,
        `process.execPath = ${JSON.stringify(join(kept, "bin/node"))};`,
        `const places = ${JSON.stringify({ staging, appDir, state })};`,
        `const pack = compiledEngine(${JSON.stringify(TEAM)}, ${JSON.stringify(compiler)});`,
        // The entry runs a stand-in for the app's build to its end, so a build to stop is given here.
        `const build = (command, args, options) => args[0] === "notarytool" ? { done: Promise.resolve(ok()), stop: async () => {} } : startBuild(node, [${JSON.stringify(app)}], options);`,
        step === "engine"
          ? `await main([], runner, "darwin", places, pack);`
          : `await prepare(runner, new Date(), places, build, pack);`,
      ].join("\n"),
    );
    const program = spawn(process.execPath, [script], {
      env: { ...process.env, [GROUPS]: "calendar" },
    });
    let said = "";
    for (const stream of [program.stdout, program.stderr])
      stream.setEncoding("utf8").on("data", (text: string) => (said += text));
    const ended = new Promise<unknown[]>((resolve) =>
      program.once("close", (...how) => resolve(how)),
    );
    /** The app's build where it is the one that compiles, then the compiler and its child. */
    let started: number[] = [];
    onTestFinished(() => {
      program.kill("SIGKILL");
      for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
    });
    await vi.waitFor(() => expect(existsSync(join(kept, "pids")), said).toBe(true), 20_000);
    started = [...(step === "app" ? ["app-pid"] : []), "pids"].flatMap((name) =>
      readFileSync(join(kept, name), "utf8").split(" ").map(Number),
    );
    // Its pieces hold the client, in the release's signing folder and nowhere else.
    await vi.waitFor(() => expect(holders()).not.toEqual([]), 10_000);
    const signing = join(place.state, "clawtrate-signing-");
    expect(holders().filter((file) => !file.startsWith(signing))).toEqual([]);
    expect(readdirSync(temp)).toEqual([]);
    return { program, ended, started, said: () => said };
  }

  it.each<["engine" | "app", "SIGTERM" | "SIGINT"]>([
    ["engine", "SIGTERM"],
    ["engine", "SIGINT"],
    ["app", "SIGINT"],
  ])(
    "#4941: stopped while the %s's module compiles, by %s, no file and no printed word holds the vault's early client",
    async (step, signal) => {
      const { program, ended, started, said } = await compiling(step);
      program.kill(signal);
      expect(await ended, said()).toEqual([130, null]);
      expect(holders()).toEqual([]);
      expect(readdirSync(temp)).toEqual([]);
      expect(holdsValue(said())).toBe(false);
      await vi.waitFor(() => expect(started.filter(alive)).toEqual([]));
      expect(lockFiles(place.state)).toEqual([]);
    },
    60_000,
  );

  it.each(["engine", "app"] as const)(
    "#4941: killed outright while the %s's module compiles, a release leaves the vault's early client only in its signing folder, and the next one removes that",
    async (step) => {
      const { program, ended, started } = await compiling(step);
      // All at once, as when the power goes: nothing gets to clean up.
      program.kill("SIGKILL");
      for (const pid of started) process.kill(pid, "SIGKILL");
      expect(await ended).toEqual([null, "SIGKILL"]);
      await vi.waitFor(() => expect(started.filter(alive)).toEqual([]));
      expect(holders()).not.toEqual([]);
      // It clears first, so also one that the vault then refuses does.
      const next = await release({}, {});
      expect(next.ended).toBe(1);
      expect(output.join("\n")).toContain("which an interrupted release");
      expect(holders()).toEqual([]);
      expect(readdirSync(place.state)).toEqual([LOCKS_FOLDER]);
    },
    60_000,
  );
});

describe("the beta's release notes", () => {
  it("say where to install it, then the digests, and nothing about setting up or connecting to a gateway", () => {
    const notes = releaseNotes("0.2.0", "0123456789abcdef", "2026-12-11T13:20:25.000Z", [
      { name: "Clawtrate-0.2.0-mac-arm64.zip", sha256: "a".repeat(64) },
    ]);
    // The build's date and commit stay for support, now that the version carries no date.
    expect(notes.split("\n")[0]).toBe(
      "Clawtrate 0.2.0, a beta for macOS, built from 0123456789abcdef on 2026-12-11 13:20 UTC.",
    );
    const lines = notes.split("\n");
    const start = lines.indexOf("SHA-256:") - 3;
    expect(lines.slice(start, start + 4)).toEqual([
      "Install it from https://clawtrate.dev, or choose Check for Updates in a beta already installed.",
      "Apple silicon takes the arm64 zip and Intel Macs the x64 zip. Both are signed with a Developer ID and notarized by Apple.",
      "",
      "SHA-256:",
    ]);
    expect(lines[start - 1]).toBe("");
    for (const gone of [
      "Set up OpenClaw here",
      "Connect an account",
      "gateway",
      "doesn't connect to it by itself",
    ])
      expect(notes).not.toContain(gone);
  });
});

describe("the search list is put back before anything is forgotten", () => {
  let place: ReturnType<typeof places>;
  beforeEach(() => {
    place = places();
  });
  afterEach(() => {
    if (existsSync(place.staging)) chmodSync(place.staging, 0o755);
    rmSync(place.root, { recursive: true, force: true });
  });

  /** The run's signing folder, if it kept one. */
  const signingFolders = () =>
    readdirSync(place.state).filter((name) => name.startsWith("clawtrate-signing-"));

  it.each(["the restore", "the readback"])(
    "keeps the signing folder, its record and the lock, and prints the command, when %s fails",
    async (failing) => {
      const { runner } = tools(builds(place.appDir));
      // Once the release keychain is first, putting the list back fails, or
      // seems to succeed but reads back as another list.
      let changed = false;
      let restoring = false;
      const breaking: Run = (command, args, options) => {
        if (command === SECURITY && args[0] === "list-keychains") {
          const setting = args[3] === "-s";
          if (setting && args[4] !== SEARCH_LIST[0]) changed = true;
          else if (changed && setting) {
            restoring = true;
            if (failing === "the restore") return fail("no write");
          } else if (restoring && !setting && failing === "the readback")
            return ok('    "/Volumes/Keys/other.keychain-db"\n');
        }
        return runner(command, args, options);
      };
      const text = await stopped(() => prepare(breaking, NOW, place));
      expect(text).toContain(
        "The keychain search list could not be restored. Set it back with: /usr/bin/security list-keychains -d user -s '/Volumes/Keys/login.keychain-db' '/Volumes/Keys/Work Keys.keychain-db'",
      );
      const [kept] = signingFolders();
      expect(kept).toBeDefined();
      expect(
        JSON.parse(readFileSync(join(place.state, kept!, "search-list.json"), "utf8")),
      ).toEqual(SEARCH_LIST);
      expect(lockFiles(place.state)).toHaveLength(1);
      expect(output.join("\n")).toContain(
        "search-list.json: the next pnpm release:beta restores the search list from it.",
      );
      expect(existsSync(join(place.staging, VERSION, "release.json"))).toBe(false);
    },
  );

  it("keeps the folder and the record when the first change fails and so does putting the list back", async () => {
    const { runner, calls } = tools(builds(place.appDir));
    // The first change lands but reports failure; putting the list back then fails.
    const refusing: Run = (command, args, options) => {
      if (command === SECURITY && args[0] === "list-keychains" && args[3] === "-s") {
        runner(command, args, options);
        return fail("no write");
      }
      return runner(command, args, options);
    };
    const text = await stopped(() => prepare(refusing, NOW, place));
    expect(text).toBe(
      "Could not put the release keychain on the keychain search list. Nothing was built.",
    );
    // The restore was tried, failed, and named its command; the record stays.
    expect(output.join("\n")).toContain("The keychain search list could not be restored.");
    expect(calls.some((call) => call.command === process.execPath)).toBe(false);
    const [kept] = signingFolders();
    expect(readdirSync(join(place.state, kept!))).toContain("search-list.json");
    expect(lockFiles(place.state)).toHaveLength(1);
  });

  it("restores the list first when removing the run's output fails", async () => {
    const { runner, searchList } = tools((out) => {
      mkdirSync(join(place.appDir, "dist"), { recursive: true });
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "partial"), "x");
      // Removing the folder now fails: its parent cannot be written.
      chmodSync(place.staging, 0o555);
      return fail("Error: Packaging failed (exit 1).");
    });
    expect(await stopped(() => prepare(runner, NOW, place))).toContain("The build failed");
    expect(searchList).toEqual(SEARCH_LIST);
    expect(output.join("\n")).toContain("Could not remove this run's output:");
    expect(signingFolders()).toEqual([]);
    expect(lockFiles(place.state)).toEqual([]);
  });
});

/** The release lock files in a state folder. */
function lockFiles(state: string): string[] {
  const dir = join(state, LOCKS_FOLDER);
  return existsSync(dir) ? readdirSync(dir).filter((name) => name.startsWith("release-")) : [];
}

/** This process's start time as `ps` reports it, as a live lock records it. */
const myStart = () =>
  spawnSync("ps", ["-o", "lstart=", "-p", String(process.pid)], { encoding: "utf8" }).stdout.trim();

describe("one release at a time, whatever the environment", () => {
  let place: ReturnType<typeof places>;
  beforeEach(() => {
    place = places();
  });
  afterEach(() => rmSync(place.root, { recursive: true, force: true }));

  it("keeps the lock in one folder per user, whatever TMPDIR and HOME say", () => {
    const saved = { TMPDIR: process.env.TMPDIR, HOME: process.env.HOME };
    try {
      process.env.TMPDIR = "/private/tmp/one/";
      process.env.HOME = "/Volumes/Elsewhere/home";
      const first = releaseStateFolder();
      process.env.TMPDIR = "/private/tmp/two/";
      process.env.HOME = "/Volumes/Other/home";
      expect(releaseStateFolder()).toBe(first);
      expect(first).toBe(
        join(userInfo().homedir, "Library", "Application Support", "clawtrate-release"),
      );
      expect(first.startsWith("/private/tmp")).toBe(false);
    } finally {
      for (const [name, value] of Object.entries(saved))
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
    }
  });

  it("lets one admission hold the lock and refuses a second, which removes only its own file", () => {
    const release = takeReleaseLock(place.state);
    try {
      const [held] = lockFiles(place.state);
      expect(() => takeReleaseLock(place.state)).toThrow(
        `Another release (pid ${process.pid}) holds the release lock (${join(place.state, LOCKS_FOLDER, held!)}). Let it finish first.`,
      );
      expect(lockFiles(place.state)).toEqual([held]);
    } finally {
      release();
    }
    expect(lockFiles(place.state)).toEqual([]);
  });

  it("takes over the lock of a run whose pid no longer exists", () => {
    const token = "ab".repeat(16);
    const dead = join(place.state, LOCKS_FOLDER, `release-99999999-${token}.lock`);
    mkdirSync(join(place.state, LOCKS_FOLDER), { mode: 0o700 });
    writeFileSync(
      dead,
      JSON.stringify({ pid: 99999999, start: "Thu Jan  1 00:00:00 1970", token }),
    );
    const release = takeReleaseLock(place.state);
    expect(existsSync(dead)).toBe(false);
    expect(output.join("\n")).toContain(
      "Took over the release lock from a release (pid 99999999) that has ended.",
    );
    release();
  });

  it("never moves or removes a live holder's lock", () => {
    const token = "cd".repeat(16);
    const live = join(place.state, LOCKS_FOLDER, `release-${process.pid}-${token}.lock`);
    mkdirSync(join(place.state, LOCKS_FOLDER), { mode: 0o700 });
    const text = JSON.stringify({ pid: process.pid, start: myStart(), token });
    writeFileSync(live, text);
    const before = statSync(live).ino;
    expect(() => takeReleaseLock(place.state)).toThrow(`Another release (pid ${process.pid})`);
    expect(readFileSync(live, "utf8")).toBe(text);
    expect(statSync(live).ino).toBe(before);
    expect(lockFiles(place.state)).toEqual([basename(live)]);
  });

  it.each<[string, (token: string) => [string, string]]>([
    ["cannot be read", (token) => [`release-${process.pid}-${token}.lock`, "not json"]],
    [
      "names a running pid that started at another time",
      (token) => [
        `release-${process.pid}-${token}.lock`,
        JSON.stringify({ pid: process.pid, start: "Thu Jan  1 00:00:00 1970", token }),
      ],
    ],
    ["is not a lock this tool writes", () => ["release.lock", "{}"]],
  ])("refuses, touching nothing, when a lock %s", (_name, make) => {
    const [name, text] = make("ef".repeat(16));
    const path = join(place.state, LOCKS_FOLDER, name);
    mkdirSync(join(place.state, LOCKS_FOLDER), { mode: 0o700 });
    writeFileSync(path, text);
    expect(() => takeReleaseLock(place.state)).toThrow(
      "If no other release is running, check the pid with `ps -p <pid>`, then remove that file yourself",
    );
    expect(readFileSync(path, "utf8")).toBe(text);
    expect(readdirSync(join(place.state, LOCKS_FOLDER))).toEqual([name]);
  });

  it("refuses to prepare while another release holds the lock, before touching anything", async () => {
    const release = takeReleaseLock(place.state);
    try {
      const { runner, calls } = tools(builds(place.appDir));
      expect(await stopped(() => prepare(runner, NOW, place))).toContain("Another release");
      expect(calls).toEqual([]);
    } finally {
      release();
    }
  });
});

describe("the list is compared before it is put back", () => {
  let place: ReturnType<typeof places>;
  beforeEach(() => {
    place = places();
  });
  afterEach(() => rmSync(place.root, { recursive: true, force: true }));

  const signingFolders = () =>
    readdirSync(place.state).filter((name) => name.startsWith("clawtrate-signing-"));

  /** The stand-in tools, with a build that does `during` to the search list. */
  function changing(during: (list: string[], keychain: string) => void) {
    let list: string[] = [];
    const made = tools((out, version, env) => {
      during(list, env.CSC_KEYCHAIN!);
      return builds(place.appDir)(out, version, env);
    });
    list = made.searchList;
    return made;
  }

  it("keeps a change made during the build and takes off only this run's keychain", async () => {
    const extra = "/Volumes/Keys/Added Later.keychain-db";
    const { runner, searchList } = changing((list) => list.push(extra));
    await prepare(runner, NOW, place);
    expect(searchList).toEqual([...SEARCH_LIST, extra]);
    expect(output.join("\n")).toContain(
      "Took the release keychain off the keychain search list, keeping the other changes made to it during the build.",
    );
  });

  it.each<[string, (list: string[], keychain: string) => void, string]>([
    [
      "no longer holds this run's keychain",
      (list) => list.splice(0, list.length, "/Volumes/Keys/Other.keychain-db"),
      "no longer holds",
    ],
  ])("writes nothing and keeps the record when the list %s", async (_name, during, message) => {
    const { runner, calls } = changing(during);
    const text = await stopped(() => prepare(runner, NOW, place));
    expect(text).toContain(message);
    expect(text).toContain("wrote nothing");
    const writes = calls.filter(
      (call) => call.args[0] === "list-keychains" && call.args[3] === "-s",
    );
    expect(writes).toHaveLength(1);
    const [kept] = signingFolders();
    expect(readdirSync(join(place.state, kept!))).toContain("search-list.json");
    expect(lockFiles(place.state)).toHaveLength(1);
  });

  it("writes nothing and keeps the record when the list cannot be read", async () => {
    const { runner, calls } = tools(builds(place.appDir));
    let built = false;
    const unreadable: Run = (command, args, options) => {
      if (command === process.execPath) built = true;
      if (built && command === SECURITY && args[0] === "list-keychains" && args.length === 3)
        return ok("not a list\n");
      return runner(command, args, options);
    };
    const text = await stopped(() => prepare(unreadable, NOW, place));
    expect(text).toContain("could not be read, so nothing was written");
    expect(
      calls.filter((call) => call.args[0] === "list-keychains" && call.args[3] === "-s"),
    ).toHaveLength(1);
    const [kept] = signingFolders();
    expect(readdirSync(join(place.state, kept!))).toContain("search-list.json");
  });

  it("recovers a killed run's keychain the same way, keeping what changed since", async () => {
    const dead = join(place.state, "clawtrate-signing-Abc123");
    mkdirSync(dead);
    writeFileSync(join(dead, "pid"), "99999999");
    writeFileSync(join(dead, "search-list.json"), JSON.stringify(SEARCH_LIST));
    const extra = "/Volumes/Keys/Added Later.keychain-db";
    const { runner, searchList } = tools(builds(place.appDir));
    searchList.splice(
      0,
      searchList.length,
      join(dead, "release.keychain-db"),
      ...SEARCH_LIST,
      extra,
    );
    const refused: Run = (command, args, options) =>
      command === "fleet" ? vault({})(command, args) : runner(command, args, options);
    expect(await stopped(() => prepare(refused, NOW, place))).toContain("The vault has no value");
    expect(searchList).toEqual([...SEARCH_LIST, extra]);
    expect(existsSync(dead)).toBe(false);
  });

  it("keeps a killed run's folder when the list no longer holds its keychain and is not its record", async () => {
    const dead = join(place.state, "clawtrate-signing-Abc123");
    mkdirSync(dead);
    writeFileSync(join(dead, "pid"), "99999999");
    writeFileSync(
      join(dead, "search-list.json"),
      JSON.stringify(["/Volumes/Keys/Gone.keychain-db"]),
    );
    const { runner, searchList } = tools(builds(place.appDir));
    expect(await stopped(() => prepare(runner, NOW, place))).toContain("wrote nothing");
    expect(searchList).toEqual(SEARCH_LIST);
    expect(readdirSync(dead)).toContain("search-list.json");
  });
});

describe("only this run's output", () => {
  let place: ReturnType<typeof places>;
  beforeEach(() => {
    place = places();
  });
  afterEach(() => {
    vi.mocked(mkdtempSync).mockImplementation(realFs.mkdtempSync);
    vi.mocked(writeFileSync).mockImplementation(realFs.writeFileSync);
    rmSync(place.root, { recursive: true, force: true });
  });

  it("builds into its own folder, never apps/desktop/dist, which ordinary packaging writes", async () => {
    // Ordinary packaging (pnpm package:mac, build.ts) writes to apps/desktop/dist.
    expect(builderConfig({}, "45.3.2").directories?.output).toBe("dist");
    expect(packageOutput({}, place.appDir).path).toBe(join(place.appDir, "dist"));
    const dist = join(place.appDir, "dist");
    let beta = "";
    const { runner } = tools((out, version, env) => {
      // An ordinary packaging run writes while the beta builds.
      mkdirSync(join(dist, "mac-arm64"), { recursive: true });
      writeFileSync(join(dist, "ordinary.zip"), "ordinary");
      beta = builtInto(place.appDir, env);
      expect(builderConfig(env, "45.3.2").directories?.output).toBe(beta);
      return builds(place.appDir)(out, version, env);
    });
    await prepare(runner, NOW, place);
    expect(beta.startsWith(join(place.state, "clawtrate-signing-"))).toBe(true);
    expect(readFileSync(join(dist, "ordinary.zip"), "utf8")).toBe("ordinary");
    expect(readdirSync(dist).sort()).toEqual(["mac-arm64", "ordinary.zip"]);
  });

  it("leaves output another run made after the preflight", async () => {
    const { runner } = tools(builds(place.appDir));
    const racing: Run = (command, args, options) => {
      if (command === "git" && args[0] === "ls-remote") {
        mkdirSync(join(place.staging, VERSION), { recursive: true });
        writeFileSync(join(place.staging, VERSION, "theirs"), "another build");
      }
      return runner(command, args, options);
    };
    expect(await stopped(() => prepare(racing, NOW, place))).toBe(
      `${join(place.staging, VERSION)} appeared before this run could reserve it. It was left as it is.`,
    );
    expect(readFileSync(join(place.staging, VERSION, "theirs"), "utf8")).toBe("another build");
  });

  it("names and leaves a version folder that no longer carries this run's marker", async () => {
    const { runner } = tools((out) => {
      rmSync(join(out, RESERVATION_FILE));
      writeFileSync(join(out, "someone-else"), "x");
      return fail("Error: Packaging failed (exit 1).");
    });
    expect(await stopped(() => prepare(runner, NOW, place))).toContain("The build failed");
    expect(existsSync(join(place.staging, VERSION, "someone-else"))).toBe(true);
    expect(output.join("\n")).toContain(
      `Left ${join(place.staging, VERSION)} in place: this run cannot tell it made it.`,
    );
  });

  it("reserves the version's folder with its marker before the build, and stages without it", async () => {
    let seen: string[] = [];
    const { runner } = tools((out, version, env) => {
      seen = readdirSync(out);
      return builds(place.appDir)(out, version, env);
    });
    await prepare(runner, NOW, place);
    expect(seen).toEqual([RESERVATION_FILE]);
    expect(readdirSync(join(place.staging, VERSION))).not.toContain(RESERVATION_FILE);
  });

  /** After a setup failure: no version folder, no signing folder, no lock. */
  const nothingLeft = () => {
    expect(existsSync(join(place.staging, VERSION))).toBe(false);
    expect(
      readdirSync(place.state).filter((name) => name.startsWith("clawtrate-signing-")),
    ).toEqual([]);
    expect(lockFiles(place.state)).toEqual([]);
  };
  const noSpace = () => Object.assign(new Error("no space left"), { code: "ENOSPC" });

  it("releases everything when its marker cannot be written", async () => {
    vi.mocked(writeFileSync).mockImplementation((path, ...rest) => {
      if (String(path).endsWith(RESERVATION_FILE)) throw noSpace();
      return realFs.writeFileSync(path, ...rest);
    });
    const { runner } = tools(builds(place.appDir));
    await expect(prepare(runner, NOW, place)).rejects.toThrow("no space left");
    nothingLeft();
  });

  it("preserves another writer's marker and files if they appear while reserving staging", async () => {
    const folder = join(place.staging, VERSION);
    const marker = join(folder, RESERVATION_FILE);
    vi.mocked(writeFileSync).mockImplementation((path, ...rest) => {
      if (path === marker) {
        realFs.writeFileSync(marker, "other owner");
        realFs.writeFileSync(join(folder, "other.zip"), "other build");
      }
      return realFs.writeFileSync(path, ...rest);
    });
    const { runner } = tools(builds(place.appDir));
    expect(await stopped(() => prepare(runner, NOW, place))).toContain("left as it is");
    expect(readFileSync(marker, "utf8")).toBe("other owner");
    expect(readFileSync(join(folder, "other.zip"), "utf8")).toBe("other build");
  });

  it("releases everything when the signing folder cannot be made", async () => {
    vi.mocked(mkdtempSync).mockImplementation((prefix, ...rest) => {
      if (String(prefix).includes("clawtrate-signing-")) throw noSpace();
      return realFs.mkdtempSync(prefix, ...rest);
    });
    const { runner } = tools(builds(place.appDir));
    await expect(prepare(runner, NOW, place)).rejects.toThrow("no space left");
    nothingLeft();
  });

  it("releases everything when the run's pid cannot be written", async () => {
    vi.mocked(writeFileSync).mockImplementation((path, ...rest) => {
      if (/clawtrate-signing-[^/]+\/pid$/.test(String(path))) throw noSpace();
      return realFs.writeFileSync(path, ...rest);
    });
    const { runner } = tools(builds(place.appDir));
    await expect(prepare(runner, NOW, place)).rejects.toThrow("no space left");
    nothingLeft();
  });
});

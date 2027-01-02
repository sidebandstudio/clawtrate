// The Linux beta workflow: which published beta it builds, what it takes the packages to be, the
// installed app's check, the result record it leaves, and the workflow's own guards. GitHub's
// answers and the packages are stand-ins, and the keys are made here.

import { createPackage } from "@electron/asar";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  confinementIn,
  desktopArguments,
  desktopExec,
  desktopProblems,
  INSTALLED_APP,
  installedProblems,
  LISTED_FORMAT,
  parentIn,
  parseListed,
  processTree,
  runnerRefusal,
  sandboxProblems,
  type Confined,
  type Proc,
  type Said,
} from "../../../e2e-packaged/linux-beta/installed.ts";
import {
  BETA_FEED_URL,
  makeLatestMac,
  PUSH_SENDER_URL,
  releaseFolder,
} from "../packaging/beta-files.ts";
import { DEB_CHECK, runDebCheck } from "../packaging/linux-beta-deb-check.ts";
import {
  APP_ARCHIVE,
  JOBS,
  LINUX_BETA_FEED_URL,
  main,
  packageFacts,
  packageName,
  parseFields,
  PACKAGING_SCRIPT,
  requireLinuxPackaging,
  resultRecord,
  selectLinuxRelease,
  type DebContents,
  type ResultRecord,
} from "../packaging/linux-beta.ts";
import { WINDOWS_BETA_FEED_URL } from "../packaging/windows-feed.ts";

const VERSION = "0.2.160";
const TAG = `v${VERSION}`;
const COMMIT = "a".repeat(40);
const keys = generateKeyPairSync("ed25519");
const KEY = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
const MANIFEST = JSON.stringify({
  name: "@clawtrate/desktop",
  scripts: { [PACKAGING_SCRIPT]: "node packaging/bundle.ts && node packaging/build.ts linux" },
});

function betaFiles() {
  const url = (key: string) => `${releaseFolder(TAG)}Clawtrate-${VERSION}-${key}.zip`;
  const sha = "b".repeat(64);
  const feed = JSON.stringify({
    format: 1,
    track: "nightly",
    version: VERSION,
    releaseDate: "2026-12-21T06:20:20.000Z",
    files: {
      "mac-arm64": { url: url("mac-arm64"), size: 100, sha512: "c".repeat(86) + "==" },
      "mac-x64": { url: url("mac-x64"), size: 100, sha512: "c".repeat(86) + "==" },
    },
    buildFeed: BETA_FEED_URL,
  });
  const latest = JSON.stringify(
    makeLatestMac(VERSION, "TEAMID1234", {
      "mac-arm64": { url: url("mac-arm64"), sha256: sha },
      "mac-x64": { url: url("mac-x64"), sha256: sha },
      "win-x64": undefined,
    }),
  );
  const engine = Buffer.from(JSON.stringify({ format: 1, version: VERSION, files: {} }));
  return {
    "feed.json": Buffer.from(feed),
    "latest-mac.json": Buffer.from(latest),
    "engine-feed.json": engine,
    "engine-feed.json.sig": Buffer.from(
      sign(null, engine, keys.privateKey).toString("base64") + "\n",
    ),
  };
}

function releaseRow(files: Record<string, Buffer>, extra: Record<string, unknown> = {}) {
  return {
    tag_name: TAG,
    draft: false,
    prerelease: true,
    target_commitish: COMMIT,
    assets: Object.entries(files).map(([name, body]) => ({
      name,
      state: "uploaded",
      digest: `sha256:${createHash("sha256").update(body).digest("hex")}`,
    })),
    ...extra,
  };
}

describe("which beta the Linux build takes", () => {
  const files = betaFiles();
  const select = (change: Partial<Parameters<typeof selectLinuxRelease>[0]> = {}) =>
    selectLinuxRelease({
      tag: TAG,
      commit: COMMIT,
      release: releaseRow(files),
      files,
      keys: [KEY],
      manifest: MANIFEST,
      ...change,
    });

  it("#6985: builds from a published three-number beta whose commit has the Linux packaging", () => {
    expect(select()).toEqual({
      version: VERSION,
      commit: COMMIT,
      epoch: String(Date.parse("2026-12-21T06:20:20.000Z") / 1000),
      team: "TEAMID1234",
      push: PUSH_SENDER_URL,
    });
  });

  it("#6985: refuses a beta whose commit has no package:linux script, and says which to build", () => {
    const refused =
      `${TAG} was made from a commit with no package:linux script in apps/desktop/package.json, ` +
      "so no Linux beta is built from it. Choose a beta made from a commit that has one.";
    for (const manifest of [
      JSON.stringify({ name: "@clawtrate/desktop", scripts: { "package:win": "x" } }),
      JSON.stringify({ scripts: { [PACKAGING_SCRIPT]: " " } }),
      JSON.stringify({ scripts: { [PACKAGING_SCRIPT]: true } }),
      JSON.stringify({ scripts: [PACKAGING_SCRIPT] }),
      JSON.stringify({}),
      "null",
    ]) {
      expect(() => select({ manifest }), manifest).toThrow(refused);
      expect(() => requireLinuxPackaging(TAG, manifest), manifest).toThrow(refused);
    }
    expect(() => select({ manifest: "{" })).toThrow(
      `${TAG} has an apps/desktop/package.json that is not JSON, so no Linux beta is built from it.`,
    );
  });

  it.each([
    ["a draft", { release: releaseRow(files, { draft: true }) }, "is not a published prerelease"],
    ["another commit", { commit: "b".repeat(40) }, `was released from ${COMMIT}`],
    ["a dated tag", { tag: "v0.1.1-beta.20261211.6" }, "is not a three-number beta tag"],
  ])("#6985: refuses %s, naming Linux", (_name, change, message) => {
    expect(() => select(change)).toThrow(message);
    expect(() => select(change)).toThrow("so no Linux beta is built from it.");
  });

  it("#6985: checks the tag before any request, and takes its commit from the tag ref alone", () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-beta-tag-"));
    try {
      const out = join(dir, "output");
      writeFileSync(out, "");
      expect(main(["tag", TAG], { GITHUB_OUTPUT: out })).toBe(0);
      expect(() => main(["tag", "main"], {})).toThrow(
        "main is not a three-number beta tag, so no Linux beta is built from it.",
      );
      const ref = join(dir, "ref.json");
      writeFileSync(
        ref,
        JSON.stringify({ ref: `refs/tags/${TAG}`, object: { type: "commit", sha: COMMIT } }),
      );
      expect(main(["commit", TAG, ref], { GITHUB_OUTPUT: out })).toBe(0);
      expect(readFileSync(out, "utf8")).toBe(`version=${VERSION}\ncommit=${COMMIT}\n`);
      writeFileSync(
        ref,
        JSON.stringify({ ref: `refs/heads/${TAG}`, object: { type: "commit", sha: COMMIT } }),
      );
      expect(() => main(["commit", TAG, ref], {})).toThrow(
        `${TAG} is not a tag ref (refs/heads/${TAG}), so no Linux beta is built from it.`,
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the built packages", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-packages-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  /**
   * An app.asar as the packager writes it: the main bundle with the feed's address, and the
   * engine's notification setting, cut from a real bundle, falling back to `fallback`, or no
   * engine at all for `null`.
   */
  async function appArchive(fallback: string | null): Promise<Buffer> {
    const root = mkdtempSync(join(tmpdir(), "clawtrate-linux-app-"));
    try {
      const files: Record<string, string> = {
        "out/main/index.js": `var feed="${LINUX_BETA_FEED_URL}";`,
      };
      if (fallback !== null)
        files["out/main/engine.js"] =
          `function KQe(e){let t=e.CLAWTRATE_ENGINE_PUSH_URL?.trim()||void 0,n=t??${fallback};` +
          "return n===void 0?{}:VQe(n)===void 0?{url:n}:t===void 0?{}:{unusable:!0}}KQe(process.env);";
      for (const [path, text] of Object.entries(files)) {
        mkdirSync(join(root, "app", path, ".."), { recursive: true });
        writeFileSync(join(root, "app", path), text);
      }
      await createPackage(join(root, "app"), join(root, "app.asar"));
      return readFileSync(join(root, "app.asar"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  let archive: Buffer;
  let silent: Buffer;
  beforeAll(async () => {
    archive = await appArchive(`\`${PUSH_SENDER_URL}\``);
    silent = await appArchive("void 0");
  });
  const name = (arch: string) => `clawtrate_${VERSION}_${arch}.deb`;
  /** Writes each package and answers for it as dpkg-deb would, with `change` for its arch. */
  function build(change: Record<string, Partial<DebContents> & { name?: string }> = {}) {
    const read = new Map<string, DebContents>();
    for (const arch of ["amd64", "arm64"]) {
      const each = change[arch] ?? {};
      const file = each.name ?? name(arch);
      writeFileSync(join(dir, file), `package for ${arch}`);
      read.set(join(dir, file), {
        fields: { Package: "clawtrate", Version: VERSION, Architecture: arch, ...each.fields },
        archive: each.archive === undefined ? archive : each.archive,
      });
    }
    return (path: string) => read.get(path)!;
  }

  it("#6985: are one clawtrate package for each of amd64 and arm64, built to read the Linux Beta feed alone and to notify an iPhone", () => {
    const read = build();
    writeFileSync(join(dir, "builder-debug.yml"), "electron-builder's own notes");
    mkdirSync(join(dir, "linux-unpacked"));
    const bytes = (arch: string) => `package for ${arch}`;
    expect(packageFacts(dir, VERSION, read)).toEqual(
      ["amd64", "arm64"].map((arch) => ({
        arch,
        name: name(arch),
        size: bytes(arch).length,
        sha256: createHash("sha256").update(bytes(arch)).digest("hex"),
        sha512: createHash("sha512").update(bytes(arch)).digest("base64"),
      })),
    );
    expect(LINUX_BETA_FEED_URL).toBe("https://clawtrate.dev/updates/channel/beta/linux/feed.json");
    expect(APP_ARCHIVE).toBe("opt/Clawtrate/resources/app.asar");
  });

  it.each([
    ["another package", { amd64: { fields: { Package: "clawtrate-beta" } } }, "is clawtrate-beta"],
    ["another version", { arm64: { fields: { Version: "0.2.159" } } }, "at version 0.2.159"],
    ["another architecture", { arm64: { fields: { Architecture: "armhf" } } }, "for armhf"],
    [
      "an arm64 name on an amd64 package",
      { arm64: { fields: { Architecture: "amd64" } } },
      `clawtrate_${VERSION}_arm64.deb, for amd64`,
    ],
    ["no app archive", { amd64: { archive: null } }, `has no /${APP_ARCHIVE}`],
    [
      "an app built for the Mac Beta feed",
      { amd64: { archive: Buffer.from(BETA_FEED_URL) } },
      `whose app was not built to read ${LINUX_BETA_FEED_URL}`,
    ],
    [
      "an app built for the Windows Beta feed",
      { arm64: { archive: Buffer.from(WINDOWS_BETA_FEED_URL) } },
      "whose app was not built to read",
    ],
    [
      "a file not named for the version",
      { arm64: { name: "clawtrate_0.2.159_arm64.deb" } },
      `which is not named clawtrate_${VERSION}_<architecture>.deb`,
    ],
    [
      "a file named another way",
      { amd64: { name: `Clawtrate-${VERSION}-linux-amd64.deb` } },
      `Clawtrate-${VERSION}-linux-amd64.deb, which is not named clawtrate_${VERSION}_<architecture>.deb`,
    ],
  ] as const)("#6985: are refused with %s", (_name, change, message) => {
    const read = build(change as never);
    expect(() => packageFacts(dir, VERSION, read)).toThrow(message);
  });

  it("#6985: are refused when a package's engine has no address to notify an iPhone through", async () => {
    for (const [engine, why] of [
      [silent, "has an engine built to notify through no address"],
      [
        await appArchive("`https://push.example`"),
        "has an engine built to notify through https://push.example, not",
      ],
      [await appArchive(null), "has no out/main/engine.js"],
    ] as const) {
      const read = build({ arm64: { archive: engine } });
      expect(() => packageFacts(dir, VERSION, read)).toThrow(`The Linux app of ${VERSION} ${why}`);
      expect(() => packageFacts(dir, VERSION, read)).toThrow("so it may not notify an iPhone");
    }
  });

  it("#6985: are refused when one is missing, or one is not a file", () => {
    const read = build();
    rmSync(join(dir, name("arm64")));
    expect(() => packageFacts(dir, VERSION, read)).toThrow("have none for arm64");
    mkdirSync(join(dir, name("arm64")));
    expect(() => packageFacts(dir, VERSION, read)).toThrow("which is not a file");
    expect(() => packageFacts(dir, "0.2", read)).toThrow("not a three-number beta");
  });

  it("#6985: takes a package only by the name the packaging and the trial give it", () => {
    expect(packageName(VERSION, "amd64")).toBe(`clawtrate_${VERSION}_amd64.deb`);
    expect(packageName(VERSION, "arm64")).toBe(`clawtrate_${VERSION}_arm64.deb`);
    for (const other of [
      `clawtrate_${VERSION}0_amd64.deb`,
      `clawtrate_1${VERSION}_amd64.deb`,
      `clawtrate-${VERSION}-amd64.deb`,
      `Clawtrate_${VERSION}_amd64.deb`,
      `clawtrate_${VERSION}_amd64.deb.deb`,
      `clawtrate_${VERSION}_x86_64.deb`,
    ]) {
      const read = build({ amd64: { name: other } });
      expect(() => packageFacts(dir, VERSION, read), other).toThrow(
        `include ${other}, which is not named`,
      );
      rmSync(join(dir, other));
    }
  });

  it("#6985: reads dpkg-deb's fields", () => {
    expect(parseFields("Package: clawtrate\nVersion: 0.2.160\nArchitecture: amd64\n")).toEqual({
      Package: "clawtrate",
      Version: "0.2.160",
      Architecture: "amd64",
    });
    expect(parseFields("Description: Clawtrate\n more of it\n")).toEqual({
      Description: "Clawtrate",
    });
  });
});

describe("the beta's own deb-check", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-deb-check-"));
    for (const arch of ["amd64", "arm64"])
      writeFileSync(join(dir, `clawtrate_${VERSION}_${arch}.deb`), `package for ${arch}`);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const packages = (["amd64", "arm64"] as const).map((arch) => ({
    arch,
    name: `clawtrate_${VERSION}_${arch}.deb`,
  }));
  /** The beta's deb-check as a file in its checkout, and a stand-in for what loading it gives. */
  function beta(exports: Record<string, unknown>) {
    const module = join(dir, "deb-check.ts");
    writeFileSync(module, "// the beta's own check\n");
    const loaded: string[] = [];
    const load = async (path: string) => {
      loaded.push(path);
      return exports;
    };
    return { module, loaded, load };
  }

  it("#6985: says the beta's commit has none, and loads nothing", async () => {
    const load = async (): Promise<unknown> => {
      throw new Error("nothing is loaded");
    };
    await expect(runDebCheck(join(dir, "deb-check.ts"), dir, packages, load)).resolves.toBe(
      "absent",
    );
    expect(DEB_CHECK).toBe("apps/desktop/packaging/deb-check.ts");
  });

  it("#6985: runs the beta's checkDeb on each package with its architecture, and passes when it finds nothing wrong", async () => {
    const seen: [string, string][] = [];
    const checkDeb = (bytes: Uint8Array, arch: string) => {
      seen.push([Buffer.from(bytes).toString(), arch]);
      return [];
    };
    const { module, loaded, load } = beta({ checkDeb });
    await expect(runDebCheck(module, dir, packages, load)).resolves.toBe("passed");
    expect(loaded).toEqual([resolve(module)]);
    expect(seen).toEqual([
      ["package for amd64", "amd64"],
      ["package for arm64", "arm64"],
    ]);
  });

  it("#6985: loads the beta's deb-check as Node loads a module", async () => {
    const module = join(dir, "deb-check.mjs");
    writeFileSync(
      module,
      "export function checkDeb(bytes, arch) {\n" +
        "  return String(Buffer.from(bytes)) === `package for ${arch}` ? [] : [`not the ${arch} package`];\n" +
        "}\n",
    );
    await expect(runDebCheck(module, dir, packages)).resolves.toBe("passed");
    await expect(runDebCheck(module, dir, [{ ...packages[0]!, arch: "arm64" }])).rejects.toThrow(
      `clawtrate_${VERSION}_amd64.deb: not the arm64 package`,
    );
  });

  it("#6985: stops the build when the beta's deb-check finds a problem", async () => {
    const { module, load } = beta({
      checkDeb: async (_bytes: Uint8Array, arch: string) =>
        arch === "arm64" ? ["Depends names no libgbm1"] : [],
    });
    await expect(runDebCheck(module, dir, packages, load)).rejects.toThrow(
      `The beta's deb-check refuses its packages:\nclawtrate_${VERSION}_arm64.deb: Depends names no libgbm1`,
    );
  });

  it.each([
    ["no checkDeb", {}, "has no checkDeb to check its packages with"],
    ["a checkDeb that is not a function", { checkDeb: [] }, "has no checkDeb"],
    ["an answer that is not a list", { checkDeb: () => "fine" }, "did not answer with a list"],
    ["a list of other things", { checkDeb: () => [{ problem: 1 }] }, "did not answer with a list"],
  ])("#6985: stops the build when the beta's deb-check has %s", async (_name, exports, message) => {
    const { module, load } = beta(exports);
    await expect(runDebCheck(module, dir, packages, load)).rejects.toThrow(message);
  });

  it("#6985: stops the build when the beta's deb-check is not a file", async () => {
    const module = join(dir, "deb-check.ts");
    mkdirSync(module);
    await expect(runDebCheck(module, dir, packages, async () => ({}))).rejects.toThrow(
      `The beta's ${module} is not a file.`,
    );
  });
});

describe("the installed app's check", () => {
  const said: Said = {
    version: VERSION,
    engineVersion: VERSION,
    track: "nightly",
    feedHost: "clawtrate.dev",
    commit: COMMIT,
  };
  const listed = {
    package: "clawtrate",
    version: VERSION,
    arch: "amd64",
    status: "install ok installed",
  };
  const expected = { version: VERSION, arch: "amd64", commit: COMMIT } as const;

  it("#6985: installs and starts the app only on a disposable GitHub-hosted Linux runner", () => {
    const runner = {
      GITHUB_ACTIONS: "true",
      RUNNER_ENVIRONMENT: "github-hosted",
      RUNNER_OS: "Linux",
    };
    expect(runnerRefusal("linux", runner)).toBeNull();
    expect(runnerRefusal("darwin", runner)).toBe("not Linux");
    expect(runnerRefusal("linux", { ...runner, GITHUB_ACTIONS: undefined })).toBe(
      "not GitHub Actions",
    );
    expect(runnerRefusal("linux", { ...runner, RUNNER_ENVIRONMENT: "self-hosted" })).toBe(
      "not a GitHub-hosted runner",
    );
    expect(runnerRefusal("linux", { ...runner, RUNNER_OS: "Windows" })).toBe("not a Linux runner");
  });

  it("#6985: starts the app as its menu entry does, and refuses an entry that turns the sandbox off", () => {
    const entry = [
      "[Desktop Entry]",
      "Name=Clawtrate",
      `Exec=${INSTALLED_APP} -- %u`,
      "MimeType=x-scheme-handler/clawtrate;",
      "",
      "[Desktop Action New]",
      "Exec=/bin/false",
    ].join("\n");
    const exec = desktopExec(entry);
    expect(exec).toEqual([INSTALLED_APP, "--", "%u"]);
    expect(desktopProblems(exec)).toEqual([]);
    expect(desktopArguments(exec!)).toEqual(["--"]);
    expect(desktopExec("[Desktop Action New]\nExec=/bin/true\n")).toBeNull();
    expect(desktopProblems(null)).toEqual(["its menu entry has no Exec line"]);
    expect(desktopProblems([INSTALLED_APP, "--no-sandbox", "--", "%u"])).toEqual([
      "its menu entry starts the app with --no-sandbox",
    ]);
    expect(desktopProblems([INSTALLED_APP, "--disable-setuid-sandbox", "%U"])).toEqual([
      "its menu entry starts the app with --disable-setuid-sandbox",
      "its menu entry passes a link before --",
    ]);
    expect(desktopProblems(["/usr/bin/env", INSTALLED_APP])).toEqual([
      "its menu entry starts /usr/bin/env",
    ]);
  });

  it("#6985: reads dpkg's line for the installed package", () => {
    expect(LISTED_FORMAT).toBe("${Package}\\t${Version}\\t${Architecture}\\t${Status}\\n");
    expect(parseListed(`clawtrate\t${VERSION}\tamd64\tinstall ok installed\n`)).toEqual(listed);
    for (const text of ["", "clawtrate\t0.2.160\tamd64\n", "a\tb\tc\td\te\n", "a\t\tc\td\n"])
      expect(parseListed(text), text).toBeNull();
  });

  it("#6985: takes the installed app only as that Beta version from that commit, its engine alike, reading the Linux Beta feed alone", () => {
    expect(installedProblems(expected, listed, said)).toEqual([]);
    expect(installedProblems(expected, null, said)).toEqual(["dpkg lists no clawtrate"]);
    expect(installedProblems(expected, { ...listed, arch: "arm64" }, said)).toEqual([
      `dpkg lists clawtrate ${VERSION} for arm64 as "install ok installed"`,
    ]);
    expect(
      installedProblems(expected, { ...listed, status: "install ok half-configured" }, said),
    ).toHaveLength(1);
    expect(installedProblems(expected, listed, { ...said, version: "0.2.159" })).toEqual([
      "it runs 0.2.159",
    ]);
    expect(installedProblems(expected, listed, { ...said, engineVersion: "source" })).toEqual([
      "its engine runs source",
    ]);
    expect(installedProblems(expected, listed, { ...said, track: null })).toEqual([
      "it reads clawtrate.dev on no one track, not Beta at clawtrate.dev alone",
    ]);
    expect(
      installedProblems(expected, listed, { ...said, feedHost: "clawtrate.dev,clawtrate.dev" }),
    ).toHaveLength(1);
    expect(installedProblems(expected, listed, { ...said, track: "stable" })).toHaveLength(1);
    expect(installedProblems(expected, listed, { ...said, commit: null })).toEqual([
      "it was built from no commit it names",
    ]);
  });
});

describe("the installed app's sandbox", () => {
  /** A stand-in /proc: each process's parent, command line, seccomp mode and PIDs by namespace. */
  function proc(
    rows: Record<
      number,
      { parent: number; name?: string; args: string[]; seccomp: number; nspid: number[] }
    >,
  ): Proc {
    return {
      pids: () => Object.keys(rows).map(Number),
      read: (pid, file) => {
        const row = rows[pid];
        if (!row) return null;
        if (file === "stat")
          return `${pid} (${row.name ?? "clawtrate"}) S ${row.parent} ${pid} ${pid} 0 -1`;
        if (file === "cmdline") return row.args.join("\0") + "\0";
        return `Name:\t${row.name ?? "clawtrate"}\nSeccomp:\t${row.seccomp}\nNSpid:\t${row.nspid.join("\t")}\n`;
      },
    };
  }
  const APP = 4100;
  const app = [
    "/opt/Clawtrate/clawtrate",
    "--user-data-dir=/tmp/data",
    "--remote-debugging-port=0",
  ];
  const renderer = (extra: string[] = []) => [
    "/opt/Clawtrate/clawtrate",
    "--type=renderer",
    ...extra,
    "--lang=en-US",
  ];
  // The app, a zygote under it, a renderer under the zygote, and a process of someone else's.
  const sandboxed = {
    [APP]: { parent: 1, args: app, seccomp: 0, nspid: [APP] },
    4101: {
      parent: APP,
      args: ["/opt/Clawtrate/clawtrate", "--type=zygote"],
      seccomp: 0,
      nspid: [4101, 1],
    },
    4102: { parent: 4101, name: "clawtrate (x) y", args: renderer(), seccomp: 2, nspid: [4102, 2] },
    4103: {
      parent: APP,
      args: ["/opt/Clawtrate/clawtrate", "--type=utility"],
      seccomp: 0,
      nspid: [4103],
    },
    5000: { parent: 1, args: ["/usr/bin/other", "--type=renderer"], seccomp: 0, nspid: [5000] },
  };

  it("#6985: reads a process's parent, seccomp mode and namespaces as the kernel gives them", () => {
    expect(parentIn("4102 (clawtrate (x) y) S 4101 4102 4102 0 -1")).toBe(4101);
    expect(parentIn("garbled")).toBeNull();
    expect(
      confinementIn("Name:\tclawtrate\nSeccomp:\t2\nSeccomp_filters:\t1\nNSpid:\t4102\t2\n"),
    ).toEqual({
      seccomp: 2,
      nspid: [4102, 2],
    });
    expect(confinementIn("Name:\tclawtrate\n")).toEqual({ seccomp: null, nspid: [] });
  });

  it("#6985: finds every process under the app, its renderers under the zygote too, and none of anyone else's", () => {
    expect(processTree(APP, proc(sandboxed)).map(({ pid }) => pid)).toEqual([
      APP,
      4101,
      4103,
      4102,
    ]);
    expect(processTree(APP, proc(sandboxed))[3]).toEqual({
      pid: 4102,
      command: renderer().join(" "),
      seccomp: 2,
      nspid: [4102, 2],
    });
    expect(processTree(9999, proc(sandboxed))).toEqual([]);
  });

  it("#6985: takes the installed app's renderers only in the sandbox, as the kernel shows them", () => {
    const tree = (change: Record<number, object> = {}) =>
      processTree(
        APP,
        proc(
          Object.fromEntries(
            Object.entries(sandboxed).map(([pid, row]) => [
              pid,
              { ...row, ...change[Number(pid)] },
            ]),
          ),
        ),
      );
    expect(sandboxProblems(tree(), APP)).toEqual([]);
    expect(sandboxProblems(tree({ 4102: { seccomp: 0 } }), APP)).toEqual([
      "its renderer 4102 is not in the sandbox (seccomp 0, 2 PID namespaces)",
    ]);
    expect(sandboxProblems(tree({ 4102: { nspid: [4102] } }), APP)).toEqual([
      "its renderer 4102 is not in the sandbox (seccomp 2, 1 PID namespaces)",
    ]);
    expect(sandboxProblems(tree({ [APP]: { args: [...app, "--no-sandbox"] } }), APP)).toEqual([
      `its process ${APP} runs with --no-sandbox`,
    ]);
    expect(
      sandboxProblems(
        tree({ 4102: { args: renderer(["--no-sandbox"]), seccomp: 0, nspid: [4102] } }),
        APP,
      ),
    ).toHaveLength(2);
    expect(sandboxProblems(tree({ 4102: { args: renderer().slice(0, 1) } }), APP)).toEqual([
      "it has no renderer process",
    ]);
    expect(sandboxProblems(tree({ [APP]: { seccomp: 2 } }), APP)).toEqual([
      "its main process does not read as unconfined, so the reading can't tell a sandboxed renderer apart",
    ]);
    const none: Confined[] = [];
    expect(sandboxProblems(none, APP)).toHaveLength(2);
  });
});

describe("the result record", () => {
  const packages = (["amd64", "arm64"] as const).map((arch) => ({
    arch,
    name: `clawtrate_${VERSION}_${arch}.deb`,
    size: 1234,
    sha256: "e".repeat(64),
    sha512: "f".repeat(86) + "==",
  }));
  const installed = {
    version: VERSION,
    engineVersion: VERSION,
    track: "nightly",
    feedHost: "clawtrate.dev",
    commit: COMMIT,
  };
  const base: Parameters<typeof resultRecord>[0] = {
    repository: "sidebandstudio/clawtrate",
    tag: TAG,
    commit: COMMIT,
    candidate: VERSION,
    run: {
      id: 101,
      attempt: 2,
      url: "https://github.com/sidebandstudio/clawtrate/actions/runs/101",
    },
    jobs: Object.values(JOBS).map((name, index) => ({
      name,
      id: index + 1,
      attempt: 2,
      url: `https://github.com/x/job/${index + 1}`,
      conclusion: "success",
    })),
    artifacts: [
      {
        name: `linux-packages-${VERSION}-2`,
        id: 77,
        digest: "sha256:" + "1".repeat(64),
        job: JOBS.build,
        attempt: 2,
      },
    ],
    packages,
    debCheck: "passed",
    installed: { amd64: installed, arm64: installed },
    attestation: { id: "9", url: "https://github.com/sidebandstudio/clawtrate/attestations/9" },
  };

  it("#6985: names the tag, commit, run, jobs, artifact, packages, deb-check, installed apps and attestation, and passes", () => {
    expect(resultRecord(base)).toEqual({
      format: 1,
      workflow: ".github/workflows/linux-beta.yml",
      ...base,
      verdict: "passed",
    });
    expect(resultRecord({ ...base, debCheck: "absent" }).verdict).toBe("passed");
    expect(Object.values(JOBS)).toEqual([
      "Check the published beta",
      "Build the packages",
      "Check the installed app (amd64)",
      "Check the installed app (arm64)",
      "Attest the packages",
    ]);
  });

  it("#6985: fails when a job failed or an installed app was never checked", () => {
    expect(resultRecord({ ...base, installed: { ...base.installed, arm64: null } }).verdict).toBe(
      "failed",
    );
    expect(
      resultRecord({
        ...base,
        jobs: base.jobs.map((job, index) => (index ? job : { ...job, conclusion: "failure" })),
      }).verdict,
    ).toBe("failed");
  });

  it("#6985: records a failed build even when no package was uploaded or attested", () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-failed-build-"));
    const path = join(dir, "record.json");
    try {
      const jobs = base.jobs.map((job, index) => ({
        ...job,
        html_url: job.url,
        conclusion: ["success", "failure", "skipped", "skipped", "skipped"][index],
      }));
      expect(
        main(["record", path], {
          GITHUB_REPOSITORY: base.repository,
          GITHUB_SERVER_URL: "https://github.com",
          GITHUB_RUN_ID: "101",
          GITHUB_RUN_ATTEMPT: "2",
          TAG,
          COMMIT,
          VERSION,
          ARTIFACTS: "[]",
          ARTIFACT_ROWS: "[]",
          JOBS_BY_ATTEMPT: JSON.stringify({ 2: jobs }),
          PRODUCED: "{}",
        }),
      ).toBe(0);
      const record = JSON.parse(readFileSync(path, "utf8"));
      expect(record).toMatchObject({
        verdict: "failed",
        candidate: VERSION,
        packages: null,
        debCheck: null,
        installed: { amd64: null, arm64: null },
        attestation: null,
        artifacts: [],
      });
      expect(record.jobs[1]).toMatchObject({ name: JOBS.build, conclusion: "failure" });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("#6985: writes a passing record from the run's environment, each result from the attempt that produced it", () => {
    const dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-record-"));
    const path = join(dir, "record.json");
    const job = (name: string, id: number, attempt: number, conclusion = "success") => ({
      name,
      id,
      html_url: `https://github.com/x/actions/runs/101/job/${id}`,
      conclusion,
      attempt,
    });
    // Attempt 1 built, checked and attested; its record job failed. Attempt 2 reran the record alone.
    const attempts = {
      "1": [
        ...Object.values(JOBS).map((name, index) => job(name, 11 + index, 1)),
        job("Write the result record", 16, 1, "failure"),
      ],
      "2": [job("Write the result record", 26, 2)],
    };
    const produced = Object.fromEntries(Object.values(JOBS).map((name) => [name, 1]));
    const artifact = { ...base.artifacts[0]!, name: `linux-packages-${VERSION}-1`, attempt: 1 };
    try {
      expect(
        main(["record", path], {
          GITHUB_REPOSITORY: base.repository,
          GITHUB_SERVER_URL: "https://github.com",
          GITHUB_RUN_ID: "101",
          GITHUB_RUN_ATTEMPT: "2",
          TAG,
          COMMIT,
          VERSION,
          PACKAGES: JSON.stringify(packages),
          DEB_CHECK: "absent",
          INSTALLED_AMD64: JSON.stringify(installed),
          INSTALLED_ARM64: JSON.stringify(installed),
          ATTESTATION_ID: base.attestation.id,
          ATTESTATION_URL: base.attestation.url,
          ARTIFACTS: JSON.stringify([artifact]),
          ARTIFACT_ROWS: JSON.stringify([
            { id: artifact.id, name: artifact.name, digest: artifact.digest, run: 101 },
          ]),
          JOBS_BY_ATTEMPT: JSON.stringify(attempts),
          PRODUCED: JSON.stringify(produced),
        }),
      ).toBe(0);
      const record = JSON.parse(readFileSync(path, "utf8")) as ResultRecord;
      expect(record.verdict).toBe("passed");
      expect(record.debCheck).toBe("absent");
      expect(record.jobs.map(({ name, id, attempt }) => [name, id, attempt])).toEqual(
        Object.values(JOBS).map((name, index) => [name, 11 + index, 1]),
      );
      // An artifact GitHub holds under another run is refused before anything is written.
      expect(() =>
        main(["record", path], {
          GITHUB_RUN_ID: "101",
          ARTIFACTS: JSON.stringify([artifact]),
          ARTIFACT_ROWS: JSON.stringify([
            { id: artifact.id, name: artifact.name, digest: artifact.digest, run: 100 },
          ]),
        }),
      ).toThrow(`GitHub does not hold ${artifact.name} as ${artifact.id}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("#6985: is refused when an installed app is not that Beta version, engine, feed or commit", () => {
    for (const change of [
      { version: "0.2.159" },
      { engineVersion: "source" },
      { track: "stable" },
      { feedHost: "clawtrate.dev,clawtrate.dev" },
      { commit: "b".repeat(40) },
    ])
      expect(() =>
        resultRecord({
          ...base,
          installed: { ...base.installed, amd64: { ...installed, ...change } },
        }),
      ).toThrow("says the app installed for amd64 is not this Beta version with the same engine");
  });

  it.each([
    ["another version than its tag", { candidate: "0.2.159" }, "another version than its tag"],
    ["no artifact", { artifacts: [] }, "no artifact IDs"],
    ["no jobs", { jobs: [] }, "no job IDs"],
    ["one package", { packages: packages.slice(0, 1) }, "one package for each of amd64 and arm64"],
    [
      "its packages in another order",
      { packages: [...packages].reverse() },
      "one package for each of amd64 and arm64",
    ],
    [
      "another version's package",
      { packages: [packages[0]!, { ...packages[1]!, name: "clawtrate_0.2.159_arm64.deb" }] },
      "which is not a package of 0.2.160",
    ],
    [
      "a package with no digest",
      { packages: [packages[0]!, { ...packages[1]!, sha512: "" }] },
      "has no size and digests",
    ],
    [
      "the amd64 package given as arm64's",
      { packages: [packages[0]!, { ...packages[0]!, arch: "arm64" as const }] },
      `names clawtrate_${VERSION}_amd64.deb, which is not a package of ${VERSION}`,
    ],
    ["no deb-check result", { debCheck: "" as never }, "says neither that the beta's deb-check"],
    ["no attestation", { attestation: { id: "", url: "" } }, "no attestation"],
    [
      "an artifact from another attempt",
      { artifacts: [{ ...base.artifacts[0]!, attempt: 1 }] },
      "from a job or attempt it does not list",
    ],
  ] as const)("#6985: is refused with %s", (_name, change, message) => {
    expect(() => resultRecord({ ...base, ...(change as object) })).toThrow(message);
  });
});

describe("the workflow", () => {
  const raw = readFileSync(
    new URL("../../../.github/workflows/linux-beta.yml", import.meta.url),
    "utf8",
  );
  interface Step {
    id?: string;
    if?: string;
    name?: string;
    uses?: string;
    run?: string;
    env?: Record<string, string>;
    with?: Record<string, unknown>;
  }
  interface Job {
    name: string;
    "runs-on": string;
    needs?: string[];
    if?: string;
    env: Record<string, string>;
    outputs?: Record<string, string>;
    permissions?: Record<string, string>;
    steps: Step[];
  }
  const yaml = createRequire(import.meta.url)("js-yaml") as {
    load: (text: string) => {
      on: object;
      permissions: object;
      defaults: { run: { shell: string } };
      jobs: Record<string, Job>;
    };
  };
  const flow = yaml.load(raw);
  const { select, build, attest, record } = flow.jobs as Record<string, Job>;
  const installed = { amd64: flow.jobs["installed-amd64"]!, arm64: flow.jobs["installed-arm64"]! };
  const index = (job: Job, test: (step: Step) => boolean) => job.steps.findIndex(test);

  it("#6985: runs only by hand, reads the repository, publishes nothing, and runs each step with pipefail", () => {
    expect(Object.keys(flow.on)).toEqual(["workflow_dispatch"]);
    expect(flow.permissions).toEqual({ contents: "read" });
    expect(flow.defaults.run.shell).toBe("bash");
    for (const job of Object.values(flow.jobs))
      expect(job.permissions?.contents ?? "read").toBe("read");
    expect(raw).not.toMatch(
      /gh release (create|upload|edit|delete)|--method (POST|PATCH|PUT|DELETE)|secrets\./,
    );
    expect(raw).not.toMatch(/self-hosted|--no-sandbox|apparmor_restrict|sysctl/);
    for (const job of Object.values(flow.jobs))
      expect(["ubuntu-latest", "ubuntu-24.04", "ubuntu-24.04-arm"]).toContain(job["runs-on"]);
    expect(
      [select, build, installed.amd64, installed.arm64, attest].map((job) => job!.name),
    ).toEqual(Object.values(JOBS));
  });

  it("#6985: checks the tag before any request names it, reads its commit from the tag ref alone, and refuses a commit with no package:linux script", () => {
    const steps = select!.steps;
    const tag = index(select!, (step) => step.name === "Check the tag");
    const asked = index(select!, (step) => /\bgh (api|release)\b/.test(step.run ?? ""));
    expect(steps[tag]?.run).toBe('node apps/desktop/packaging/linux-beta.ts tag "$TAG"');
    expect(tag).toBeGreaterThanOrEqual(0);
    expect(tag).toBeLessThan(asked);
    expect(raw).toContain('gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$TAG"');
    expect(raw).not.toMatch(/commits\/\$TAG|git\/refs\//);
    // The manifest at the tag's commit, by that commit alone, goes to the selection.
    expect(steps[asked]!.run).toContain(
      '"repos/$GITHUB_REPOSITORY/contents/apps/desktop/package.json?ref=$(cat "$RUNNER_TEMP/commit")"',
    );
    const chosen = steps.find((step) => step.id === "select");
    expect(chosen?.run).toMatch(
      /^node apps\/desktop\/packaging\/linux-beta\.ts select .* "\$RUNNER_TEMP\/package\.json"\n$/s,
    );
  });

  it("#6985: builds at the beta's commit with the Linux Beta feed alone, the engine's version and the beta's own packaging", () => {
    const job = build!;
    expect(job["runs-on"]).toBe("ubuntu-24.04");
    expect(job.env.CLAWTRATE_NIGHTLY_UPDATE_FEED_URL).toBe(LINUX_BETA_FEED_URL);
    expect(raw).not.toMatch(/^ *CLAWTRATE_UPDATE_FEED_URL:/m);
    expect(raw).toContain('test -z "${CLAWTRATE_UPDATE_FEED_URL:-}"');
    expect(job.env.CLAWTRATE_ENGINE_VERSION).toBe("${{ needs.select.outputs.version }}");
    expect(job.env.SOURCE_DATE_EPOCH).toBe("${{ needs.select.outputs.epoch }}");
    const checkouts = job.steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkouts[0]!.with?.ref).toBe("${{ needs.select.outputs.commit }}");
    // The workflow's own checks run from its own commit, beside the build, never instead of it.
    expect(checkouts[1]!.with).toEqual({ path: ".workflow", "persist-credentials": false });
    const built = index(job, (step) => step.name === "Build the packages");
    expect(job.steps[built]!.run).toContain("pnpm --filter @clawtrate/desktop " + PACKAGING_SCRIPT);
    expect(job.steps[built]!.run).toContain(`jq --arg version "$VERSION" '.version = $version'`);
    const debCheck = index(job, (step) => step.id === "deb-check");
    const own = job.steps.indexOf(checkouts[1]!);
    const packages = index(job, (step) => step.id === "packages");
    const upload = index(job, (step) => step.id === "upload");
    expect(job.steps[packages]!.run).toBe(
      'node .workflow/apps/desktop/packaging/linux-beta.ts packages apps/desktop/dist "$VERSION"',
    );
    // The beta's own check runs on packages this workflow's checks have already taken.
    expect([built, own, packages, debCheck, upload]).toEqual(
      [built, own, packages, debCheck, upload].toSorted((a, b) => a - b),
    );
    expect(new Set([built, own, packages, debCheck, upload]).size).toBe(5);
    expect(job.steps[upload]!.with?.path).toBe("apps/desktop/dist/*.deb");
  });

  it("#6985: gives the build the release's notification address and checks each package's engine for it before upload", () => {
    // The address is the workflow's own commit's: `select` never checks out the beta's.
    const checkouts = select!.steps.filter((step) => step.uses?.startsWith("actions/checkout@"));
    expect(checkouts.map((step) => step.with)).toEqual([{ "persist-credentials": false }]);
    expect(select!.outputs).toMatchObject({ push: "${{ steps.select.outputs.push }}" });
    expect(build!.env.CLAWTRATE_ENGINE_PUSH_URL).toBe("${{ needs.select.outputs.push }}");
    const packages = index(build!, (step) => step.id === "packages");
    expect(build!.steps[packages]!.name).toBe(
      "Check the packages and their engines' notification address",
    );
    expect(packages).toBeGreaterThan(index(build!, (step) => step.name === "Build the packages"));
    expect(packages).toBeLessThan(index(build!, (step) => step.id === "upload"));
  });

  it("#6985: runs the beta's own deb-check on each package, from the workflow's own commit, and records what it found", () => {
    const step = build!.steps.find((each) => each.id === "deb-check")!;
    expect(step.run?.replace(/\\\n\s*/g, "")).toBe(
      `node .workflow/apps/desktop/packaging/linux-beta-deb-check.ts ${DEB_CHECK} apps/desktop/dist "$VERSION"\n`,
    );
    expect(build!.outputs?.["deb-check"]).toBe("${{ steps.deb-check.outputs.result }}");
    expect(record!.steps.find((each) => each.name === "Write the record")?.env?.DEB_CHECK).toBe(
      "${{ needs.build.outputs.deb-check }}",
    );
  });

  it("#6985: installs each exact package on a runner of its own architecture and checks the installed app under Xvfb before anything attests them", () => {
    expect(build!.permissions).toEqual({ contents: "read" });
    expect(raw.match(/id-token: write/g)).toHaveLength(1);
    expect(installed.amd64["runs-on"]).toBe("ubuntu-24.04");
    expect(installed.arm64["runs-on"]).toBe("ubuntu-24.04-arm");
    for (const [arch, job] of Object.entries(installed)) {
      expect(job.env.ARCH).toBe(arch);
      expect(job.needs).toEqual(["select", "build"]);
      expect(job.permissions).toEqual({ contents: "read" });
      const download = job.steps.find((step) =>
        step.uses?.startsWith("actions/download-artifact@"),
      );
      expect(download?.with?.["artifact-ids"]).toBe("${{ needs.build.outputs.artifact-id }}");
      const check = job.steps.find(
        (step) => step.name === "Check the package is the one the build made",
      );
      expect(check?.run).toContain(
        'test "$(sha256sum < "$file" | cut -d\' \' -f1)" = "$(jq -r .sha256 <<< "$row")"',
      );
      expect(job.steps.find((step) => step.id === "check")?.run).toMatch(
        /^xvfb-run -a node e2e-packaged\/linux-beta\/installed\.ts --package "\$PACKAGE" --arch "\$ARCH" /,
      );
      const kept = job.steps.at(-1);
      expect(kept?.if).toBe("always()");
      expect(kept?.with?.path).toBe("${{ runner.temp }}/installed.json");
      expect(job.outputs).toEqual({
        facts: "${{ steps.check.outputs.facts }}",
        attempt: "${{ steps.check.outputs.facts && github.run_attempt }}",
      });
    }
    // One list of steps for both, so neither checks less than the other.
    expect(installed.arm64.steps).toEqual(installed.amd64.steps);
    expect(attest!.needs).toEqual(["build", "installed-amd64", "installed-arm64"]);
    expect(attest!.permissions).toEqual({
      contents: "read",
      "id-token": "write",
      attestations: "write",
    });
    // No build code where the token can attest: no checkout, no package manager, no Node.
    expect(attest!.steps.map((step) => step.uses?.replace(/@.*/, "") ?? "run")).toEqual([
      "actions/download-artifact",
      "run",
      "actions/attest-build-provenance",
    ]);
    expect(attest!.steps[0]!.with?.["artifact-ids"]).toBe("${{ needs.build.outputs.artifact-id }}");
    expect(attest!.steps[1]!.run).toContain(
      'test "$(find "$RUNNER_TEMP/packages" -type f | wc -l)" -eq 2',
    );
    expect(attest!.steps[1]!.run).toContain("unique | length");
    expect(attest!.steps[1]!.run).toContain(
      'test "$(sha256sum "$file" | cut -d\' \' -f1)" = "$sha256"',
    );
    expect(attest!.steps[2]!.with).toEqual({
      "subject-path": "${{ runner.temp }}/packages/**/*.deb",
    });
  });

  it("#6985: leaves one result record for each attempt, naming its artifacts by attempt", () => {
    expect(record!.needs).toEqual([
      "select",
      "build",
      "installed-amd64",
      "installed-arm64",
      "attest",
    ]);
    expect(record!.if).toBe("always() && needs.select.result == 'success'");
    const upload = record!.steps.at(-1);
    expect(upload?.with).toMatchObject({
      name: "linux-beta-result-${{ github.run_attempt }}",
      path: "linux-beta-result.json",
    });
    for (const name of raw.matchAll(/^ +name: (linux-[\w-]+-\$\{\{.*)$/gm))
      expect(name[1]).toMatch(/\$\{\{ (github\.run_attempt|needs\.\w+\.outputs\.attempt) \}\}$/);
    expect(raw).toContain("/attempts/$attempt/jobs");
    expect(raw).toContain('if $id == "" then []');
    const write = record!.steps.find((step) => step.name === "Write the record")!;
    for (const [name, job] of Object.entries({
      PRODUCED_SELECT: "select",
      PRODUCED_AMD64: "installed-amd64",
      PRODUCED_ARM64: "installed-arm64",
      PRODUCED_ATTEST: "attest",
      BUILD_ATTEMPT: "build",
    }))
      expect(write.env?.[name]).toBe(`\${{ needs.${job}.outputs.attempt }}`);
    for (const name of Object.values(JOBS)) expect(write.run).toContain(`"${name}"`);
  });
});

// The Linux feed's tooling: writing a beta's feed for its two packages, signing it, checking it as a
// Linux build does, and the site serving the newest beta whose Linux files all check out and whose
// upgrade trial passed. Keys are made here; GitHub's downloads and its proofs are stand-ins.

import { createHash, generateKeyPairSync } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeLatestMac, releaseFolder } from "../packaging/beta-files.ts";
import {
  checkLinuxFeed,
  LINUX_BETA_FEED_URL,
  LINUX_FEED_NAME,
  LINUX_SIGNATURE_NAME,
  linuxPackageAddress,
  main,
  makeLinuxFeed,
  signLinuxFeed,
} from "../packaging/linux-feed.ts";
import {
  assembleSite,
  fillLinuxPage,
  LINUX_PUBLISHED,
  writeLinuxFeed,
  type Get,
  type ReleaseRow,
} from "../packaging/site-feed.ts";
import { NotReachable, TRIALS, type Prove } from "../packaging/trial-record.ts";
import { fileKeyFor, parseFeed } from "../src/main/update/feed.ts";
import { readSignedFeed, splitSignedFeed } from "../src/main/update/windows-feed.ts";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
const release = keyPair();
const other = keyPair();
const VERSION = "0.3.0";
const BODY = { amd64: "amd64 package ".repeat(64), arm64: "arm64 package ".repeat(64) };
const sha512 = (text: string) => createHash("sha512").update(text).digest("base64");
const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const RELEASE_DATE = "2026-12-20T12:00:00.000Z";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-linux-feed-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function packages(version = VERSION, body = BODY) {
  return (["amd64", "arm64"] as const).map((arch) => {
    const path = join(dir, `clawtrate_${version}_${arch}.deb`);
    writeFileSync(path, body[arch]);
    return path;
  });
}

/** What a Linux build of each processor makes of a signed feed: the app's own two steps. */
function appReads(feed: Buffer, signature: Buffer, keys: string[]) {
  return (["x64", "arm64"] as const).map((arch) => {
    const key = fileKeyFor("linux", arch)!;
    const read = readSignedFeed(feed, signature, keys, key);
    if (!read.ok) return read.cause;
    const parsed = parseFeed(read.text, new URL(LINUX_BETA_FEED_URL), key, undefined, "nightly");
    return parsed.ok ? "taken" : parsed.cause;
  });
}

describe("writing and checking the Linux feed", () => {
  it("#6985: names the product, the linux platform, the track, the version and each package's release address, size and SHA-512", () => {
    const text = makeLinuxFeed({
      packages: packages(),
      version: VERSION,
      releaseDate: RELEASE_DATE,
    });
    expect(JSON.parse(text)).toEqual({
      format: 1,
      product: "dev.clawtrate.desktop",
      platform: "linux",
      track: "nightly",
      version: VERSION,
      releaseDate: RELEASE_DATE,
      files: {
        "linux-x64": {
          url: `${releaseFolder("v0.3.0")}clawtrate_0.3.0_amd64.deb`,
          size: BODY.amd64.length,
          sha512: sha512(BODY.amd64),
        },
        "linux-arm64": {
          url: `${releaseFolder("v0.3.0")}clawtrate_0.3.0_arm64.deb`,
          size: BODY.arm64.length,
          sha512: sha512(BODY.arm64),
        },
      },
    });
    const signature = Buffer.from(signLinuxFeed(Buffer.from(text), release.privatePem));
    expect(appReads(Buffer.from(text), signature, [release.publicPem])).toEqual(["taken", "taken"]);
  });

  it("#6985: a feed written, signed and checked with a throwaway key is taken by a Linux build, and refused once a byte is changed", () => {
    const [amd64, arm64] = packages();
    const out: string[] = [];
    const print = (text: string) => out.push(text);
    const key = join(dir, "release.pem");
    const publicKey = join(dir, "release.pub.pem");
    writeFileSync(key, release.privatePem);
    writeFileSync(publicKey, release.publicPem);
    // The order of the two packages doesn't matter: each is known by its name.
    expect(main(["write", arm64!, amd64!, VERSION, "--release-date", RELEASE_DATE], print)).toBe(0);
    const feedFile = join(dir, "linux-feed.json");
    writeFileSync(feedFile, out.pop()!);
    expect(main(["sign", feedFile, "--key", key], print)).toBe(0);
    const signatureFile = join(dir, "linux-feed.json.sig");
    writeFileSync(signatureFile, out.pop()!);
    expect(
      main(
        [
          "check",
          feedFile,
          signatureFile,
          "--key",
          publicKey,
          "--version",
          VERSION,
          "--package",
          amd64!,
          "--package",
          arm64!,
        ],
        print,
      ),
    ).toBe(0);
    expect(out.pop()).toBe(
      `The Linux feed for 0.3.0 is signed and names ${linuxPackageAddress(VERSION, "amd64")} and ${linuxPackageAddress(VERSION, "arm64")}.\n`,
    );
    const feed = readFileSync(feedFile);
    const signature = readFileSync(signatureFile);
    expect(appReads(feed, signature, [release.publicPem])).toEqual(["taken", "taken"]);
    // One byte changed: the signature no longer covers it, for the app and the check alike.
    const changed = Buffer.from(feed);
    changed[changed.indexOf("0.3.0")] = "1".charCodeAt(0);
    expect(appReads(changed, signature, [release.publicPem])).toEqual([
      "feed-signature-refused",
      "feed-signature-refused",
    ]);
    writeFileSync(feedFile, changed);
    expect(() => main(["check", feedFile, signatureFile, "--key", publicKey], print)).toThrow(
      "not signed by a key the app takes",
    );
    // The release keys did not sign it.
    writeFileSync(feedFile, feed);
    expect(() => main(["check", feedFile, signatureFile], print)).toThrow("not signed");
    expect(main(["publish", feedFile], print)).toBe(2);
  });

  it("#6985: writes only for a three-number beta's two non-empty packages, named as the Linux packaging names them", () => {
    const write =
      (paths: string[], version = VERSION, releaseDate = RELEASE_DATE) =>
      () =>
        makeLinuxFeed({ packages: paths, version, releaseDate });
    const [amd64, arm64] = packages();
    expect(write([amd64!])).toThrow("a package for each of amd64 and arm64");
    expect(write([amd64!, amd64!])).toThrow("Two packages are for amd64");
    expect(write([amd64!, arm64!], "0.3.1")).toThrow("is not named clawtrate_0.3.1_amd64.deb");
    expect(write([amd64!, arm64!], "0.1.1-beta.20261211.6")).toThrow("not a three-number beta");
    expect(write([amd64!, arm64!], VERSION, "yesterday")).toThrow("not an ISO time");
    writeFileSync(arm64!, "");
    expect(write([amd64!, arm64!])).toThrow("must be a non-empty file");
    const misnamed = join(dir, "Clawtrate-0.3.0-linux-x64.deb");
    writeFileSync(misnamed, BODY.amd64);
    expect(write([misnamed, arm64!])).toThrow("is not named");
  });

  it("#6985: --folder names the packages in another place, which a check must be told", () => {
    const text = makeLinuxFeed({
      packages: packages(),
      version: VERSION,
      releaseDate: RELEASE_DATE,
      folder: "https://clawtrate.dev/linux-trial/candidate",
    });
    const feed = Buffer.from(text);
    const signature = Buffer.from(signLinuxFeed(feed, release.privatePem));
    expect(() => checkLinuxFeed({ feed, signature, keys: [release.publicPem] })).toThrow(
      "names https://clawtrate.dev/linux-trial/candidate/clawtrate_0.3.0_amd64.deb, not",
    );
    expect(
      checkLinuxFeed({ feed, signature, keys: [release.publicPem], feedUrl: LINUX_BETA_FEED_URL })
        .version,
    ).toBe(VERSION);
  });

  it.each([
    ["another key's signature", { key: other.privatePem }, "not signed by a key the app takes"],
    ["another version", { version: "0.2.9" }, "is for 0.3.0, not 0.2.9"],
    [
      "another package",
      { packages: { arm64: { size: 1, sha512: sha512("x") } } },
      "does not name the arm64 package's size and SHA-512",
    ],
  ])("#6985: a check refuses %s", (_name, change, why) => {
    const feed = Buffer.from(
      makeLinuxFeed({ packages: packages(), version: VERSION, releaseDate: RELEASE_DATE }),
    );
    const { key, ...rest } = change as { key?: string };
    const signature = Buffer.from(signLinuxFeed(feed, key ?? release.privatePem));
    expect(() => checkLinuxFeed({ feed, signature, keys: [release.publicPem], ...rest })).toThrow(
      why,
    );
  });

  it("#6985: a check refuses a feed signed for Windows, or one naming a package for one processor alone", () => {
    const text = JSON.parse(
      makeLinuxFeed({ packages: packages(), version: VERSION, releaseDate: RELEASE_DATE }),
    ) as { platform: string; files: Record<string, unknown> };
    const signed = (value: object) => {
      const feed = Buffer.from(JSON.stringify(value));
      return { feed, signature: Buffer.from(signLinuxFeed(feed, release.privatePem)) };
    };
    expect(() =>
      checkLinuxFeed({ ...signed({ ...text, platform: "win-x64" }), keys: [release.publicPem] }),
    ).toThrow("must name dev.clawtrate.desktop, linux and its packages alone");
    const { "linux-arm64": _arm64, ...amd64 } = text.files;
    expect(() =>
      checkLinuxFeed({ ...signed({ ...text, files: amd64 }), keys: [release.publicPem] }),
    ).toThrow("names no package for arm64");
  });
});

describe("the site's Linux feed", () => {
  type Files = {
    feed?: Buffer | undefined;
    signature?: Buffer | undefined;
    amd64?: string | undefined;
    arm64?: string | undefined;
    record?: Buffer | undefined;
  };
  const debName = (version: string, arch: string) => `clawtrate_${version}_${arch}.deb`;
  /** A published beta's row carrying the Linux files given, with GitHub's digest of each. */
  function linuxRow(version: string, files: Files): ReleaseRow {
    const tag = `v${version}`;
    const asset = (name: string, body: Buffer | string) => ({
      name,
      size: Buffer.byteLength(body),
      digest: `sha256:${createHash("sha256").update(body).digest("hex")}`,
      state: "uploaded",
      browser_download_url: `${releaseFolder(tag)}${name}`,
    });
    return {
      tag_name: tag,
      draft: false,
      prerelease: true,
      assets: [
        ...(files.feed ? [asset(LINUX_FEED_NAME, files.feed)] : []),
        ...(files.signature ? [asset(LINUX_SIGNATURE_NAME, files.signature)] : []),
        ...(files.amd64 !== undefined ? [asset(debName(version, "amd64"), files.amd64)] : []),
        ...(files.arm64 !== undefined ? [asset(debName(version, "arm64"), files.arm64)] : []),
        ...(files.record ? [asset(TRIALS.linux.record, files.record)] : []),
      ],
    };
  }
  /** The record a passed Linux trial of that beta leaves, or one with `change` in it. */
  function trialOf(version: string, change: object = {}) {
    return Buffer.from(
      JSON.stringify({
        format: 1,
        workflow: TRIALS.linux.workflow,
        platform: "linux",
        repository: "sidebandstudio/clawtrate",
        candidate: {
          tag: `v${version}`,
          version,
          packages: (["amd64", "arm64"] as const).map((arch) => ({
            arch,
            name: debName(version, arch),
            size: BODY[arch].length,
            sha256: sha256(BODY[arch]),
            sha512: sha512(BODY[arch]),
          })),
        },
        verdict: "passed",
        ...change,
      }),
    );
  }
  const TRIAL = {
    run: "https://github.com/sidebandstudio/clawtrate/actions/runs/303/attempts/1",
    commit: "d".repeat(40),
  };
  const asked: Array<{ installer: string; platform: string | undefined }> = [];
  const proven: Prove = async (_record, installer, platform) => {
    asked.push({ installer, platform });
    return { proven: true, ...TRIAL };
  };
  function beta(version: string, key = release.privatePem): Files & { feed: Buffer } {
    const feed = Buffer.from(
      makeLinuxFeed({ packages: packages(version), version, releaseDate: RELEASE_DATE }),
    );
    return {
      feed,
      signature: Buffer.from(signLinuxFeed(feed, key)),
      amd64: BODY.amd64,
      arm64: BODY.arm64,
      record: trialOf(version),
    };
  }
  function bodiesOf(version: string, files: Files) {
    const tag = `v${version}`;
    const bodies: Record<string, Buffer | string> = {};
    if (files.feed) bodies[`${releaseFolder(tag)}${LINUX_FEED_NAME}`] = files.feed;
    if (files.signature) bodies[`${releaseFolder(tag)}${LINUX_SIGNATURE_NAME}`] = files.signature;
    if (files.amd64 !== undefined) bodies[linuxPackageAddress(version, "amd64")] = files.amd64;
    if (files.arm64 !== undefined) bodies[linuxPackageAddress(version, "arm64")] = files.arm64;
    if (files.record) bodies[`${releaseFolder(tag)}${TRIALS.linux.record}`] = files.record;
    return bodies;
  }
  const serving =
    (bodies: Record<string, Buffer | string>): Get =>
    async (url) => {
      const body = bodies[url];
      return body === undefined ? new Response("", { status: 404 }) : new Response(body);
    };
  let site: string;
  beforeEach(() => {
    site = mkdtempSync(join(tmpdir(), "clawtrate-site-"));
    asked.length = 0;
  });
  afterEach(() => rmSync(site, { recursive: true, force: true }));

  it("#6985: serves the newest beta's Linux feed and signature byte for byte, once its Linux trial passed and GitHub proves the record", async () => {
    const older = beta("0.2.9");
    const newer = beta(VERSION);
    const rows = [linuxRow("0.2.9", older), linuxRow(VERSION, newer), linuxRow("0.3.1", {})];
    const warnings: string[] = [];
    const served = await writeLinuxFeed(
      site,
      serving({ ...bodiesOf("0.2.9", older), ...bodiesOf(VERSION, newer) }),
      rows,
      [release.publicPem],
      (line) => warnings.push(line),
      proven,
    );
    expect(served).toEqual({
      tag: `v${VERSION}`,
      packages: {
        amd64: {
          name: debName(VERSION, "amd64"),
          url: linuxPackageAddress(VERSION, "amd64"),
          size: BODY.amd64.length,
          sha256: sha256(BODY.amd64),
        },
        arm64: {
          name: debName(VERSION, "arm64"),
          url: linuxPackageAddress(VERSION, "arm64"),
          size: BODY.arm64.length,
          sha256: sha256(BODY.arm64),
        },
      },
      trial: TRIAL,
    });
    // The Linux trial's proof is asked for, with a package its build attested.
    expect(asked).toEqual([{ installer: sha256(BODY.amd64), platform: "linux" }]);
    const folder = join(site, "updates/channel/beta/linux");
    expect(readFileSync(join(folder, "feed.json")).equals(newer.feed)).toBe(true);
    expect(readFileSync(join(folder, "feed.json.sig")).equals(newer.signature!)).toBe(true);
    const one = splitSignedFeed(readFileSync(join(folder, "feed.signed")));
    expect(appReads(one.feed, one.signature, [release.publicPem])).toEqual(["taken", "taken"]);
    expect(readdirSync(folder).sort()).toEqual(["feed.json", "feed.json.sig", "feed.signed"]);
    expect(warnings).toEqual([]);
  });

  it.each([
    [
      "no trial record",
      (files: Files) => ({ ...files, record: undefined }),
      "carries no trial record",
    ],
    [
      "a trial that did not pass",
      (files: Files) => ({ ...files, record: trialOf(VERSION, { verdict: "failed" }) }),
      "did not pass",
    ],
    [
      "a Windows trial's record",
      (files: Files) => ({
        ...files,
        record: trialOf(VERSION, { workflow: TRIALS.windows.workflow, platform: "windows" }),
      }),
      "not one the Linux upgrade trial writes",
    ],
    [
      "a record that names no platform",
      (files: Files) => ({ ...files, record: trialOf(VERSION, { platform: undefined }) }),
      "not one the Linux upgrade trial writes",
    ],
    ["no arm64 package", (files: Files) => ({ ...files, arm64: undefined }), "does not carry"],
    [
      "another key's signature",
      (files: Files) => ({
        ...files,
        signature: Buffer.from(signLinuxFeed(files.feed!, other.privatePem)),
      }),
      "not signed",
    ],
    [
      "a package served with other bytes than the feed names",
      (files: Files) => ({ ...files, arm64: BODY.arm64.toUpperCase() }),
      "",
    ],
  ])(
    "#6985: a beta whose Linux files have %s is passed over for the one before it",
    async (_name, spoil, why) => {
      const older = beta("0.2.9");
      const newer = spoil(beta(VERSION));
      const rows = [linuxRow("0.2.9", older), linuxRow(VERSION, newer)];
      const warnings: string[] = [];
      const served = await writeLinuxFeed(
        site,
        serving({ ...bodiesOf("0.2.9", older), ...bodiesOf(VERSION, newer) }),
        rows,
        [release.publicPem],
        (line) => warnings.push(line),
        proven,
      );
      expect(served?.tag).toBe("v0.2.9");
      expect(
        readFileSync(join(site, "updates/channel/beta/linux/feed.json")).equals(older.feed),
      ).toBe(true);
      expect(warnings).toEqual([
        expect.stringMatching(
          new RegExp(`^The Linux files of v${VERSION} are passed over: .*${why}`),
        ),
      ]);
    },
  );

  it("#6985: a record GitHub can't prove the Linux trial made is passed over, and GitHub's silence stops the site", async () => {
    const files = beta(VERSION);
    const rows = [linuxRow(VERSION, files)];
    const warnings: string[] = [];
    expect(
      await writeLinuxFeed(
        site,
        serving(bodiesOf(VERSION, files)),
        rows,
        [release.publicPem],
        (line) => warnings.push(line),
        async () => ({
          proven: false,
          why: "GitHub holds no proof that the trial made its record",
        }),
      ),
    ).toBeNull();
    expect(warnings).toEqual([expect.stringContaining("GitHub holds no proof")]);
    expect(existsSync(join(site, "updates"))).toBe(false);
    await expect(
      writeLinuxFeed(
        site,
        serving(bodiesOf(VERSION, files)),
        rows,
        [release.publicPem],
        () => {},
        async () => {
          throw new NotReachable("no answer");
        },
        async () => {},
      ),
    ).rejects.toThrow(NotReachable);
    expect(existsSync(join(site, "updates"))).toBe(false);
  });

  it("#6985: with no Linux files on any beta, no Linux feed is written", async () => {
    const rows = [linuxRow(VERSION, {})];
    expect(
      await writeLinuxFeed(site, serving({}), rows, [release.publicPem], () => {}, proven),
    ).toBeNull();
    expect(existsSync(join(site, "updates"))).toBe(false);
  });

  it("#6985: the Linux page names the served beta's packages, and says there is none without one", () => {
    const html = [
      "<!-- linux-package -->",
      '<a href="__CLAWTRATE_LINUX_AMD64_DEB__">__CLAWTRATE_LINUX_AMD64_FILE__</a> __CLAWTRATE_LINUX_AMD64_SIZE__ MB __CLAWTRATE_LINUX_AMD64_SHA256__',
      '<a href="__CLAWTRATE_LINUX_ARM64_DEB__">__CLAWTRATE_LINUX_ARM64_FILE__</a> __CLAWTRATE_LINUX_VERSION__ __CLAWTRATE_LINUX_RELEASE_PAGE__',
      "<!-- /linux-package -->",
      "<!-- linux-none -->",
      "<p>There's no Linux app yet.</p>",
      "<!-- /linux-none -->",
      "",
    ].join("\n");
    const linux = {
      tag: "v0.3.0",
      packages: {
        amd64: {
          name: "clawtrate_0.3.0_amd64.deb",
          url: linuxPackageAddress(VERSION, "amd64"),
          size: 101e6,
          sha256: "a".repeat(64),
        },
        arm64: {
          name: "clawtrate_0.3.0_arm64.deb",
          url: linuxPackageAddress(VERSION, "arm64"),
          size: 99e6,
          sha256: "b".repeat(64),
        },
      },
    };
    const filled = fillLinuxPage(html, linux);
    expect(filled).not.toMatch(/__CLAWTRATE_|linux-none|There's no Linux app/);
    expect(filled).toContain(
      `<a href="${linuxPackageAddress(VERSION, "amd64")}">clawtrate_0.3.0_amd64.deb</a> 101 MB ${"a".repeat(64)}`,
    );
    expect(filled).toContain(
      "0.3.0 https://github.com/sidebandstudio/clawtrate/releases/tag/v0.3.0",
    );
    expect(fillLinuxPage(html, null)).toBe("<p>There's no Linux app yet.</p>\n");
  });

  /** A source site and one published beta carrying the Mac files and trialled Linux files. */
  const assembleWithLinuxBeta = async (linuxPublished?: boolean) => {
    const source = join(site, "source");
    const output = join(site, "output");
    mkdirSync(join(source, "download/mac"), { recursive: true });
    mkdirSync(join(source, "download/linux"), { recursive: true });
    writeFileSync(join(source, "index.html"), "Home");
    writeFileSync(join(source, "download/mac/index.html"), "Mac __CLAWTRATE_BETA_VERSION__");
    writeFileSync(
      join(source, "download/linux/index.html"),
      "<!-- linux-package -->__CLAWTRATE_LINUX_VERSION__ __CLAWTRATE_LINUX_AMD64_FILE__<!-- /linux-package -->\n<!-- linux-none -->none<!-- /linux-none -->\n",
    );
    writeFileSync(join(source, "install.sh"), 'CLAWTRATE_TEAM_ID="ABCDE12345"\n');
    // The Mac beta the site needs, with the same release carrying the Linux files.
    const files = beta(VERSION);
    const tag = `v${VERSION}`;
    const zip = "z".repeat(100);
    const macFeed = Buffer.from(
      JSON.stringify({
        format: 1,
        version: VERSION,
        track: "nightly",
        releaseDate: RELEASE_DATE,
        files: Object.fromEntries(
          ["mac-arm64", "mac-x64"].map((key) => [
            key,
            {
              url: `${releaseFolder(tag)}Clawtrate-${VERSION}-${key}.zip`,
              size: zip.length,
              sha512: sha512(zip),
            },
          ]),
        ),
      }),
    );
    const latest = Buffer.from(
      JSON.stringify(
        makeLatestMac(VERSION, "ABCDE12345", {
          "mac-arm64": {
            url: `${releaseFolder(tag)}Clawtrate-${VERSION}-mac-arm64.zip`,
            sha256: sha256(zip),
          },
          "mac-x64": {
            url: `${releaseFolder(tag)}Clawtrate-${VERSION}-mac-x64.zip`,
            sha256: sha256(zip),
          },
          "win-x64": undefined,
        }),
      ),
    );
    const row = linuxRow(VERSION, files);
    const add = (name: string, body: Buffer | string) =>
      row.assets.push({
        name,
        size: Buffer.byteLength(body),
        digest: `sha256:${createHash("sha256").update(body).digest("hex")}`,
        state: "uploaded",
        browser_download_url: `${releaseFolder(tag)}${name}`,
      });
    add("feed.json", macFeed);
    add("latest-mac.json", latest);
    add(`Clawtrate-${VERSION}-mac-arm64.zip`, zip);
    add(`Clawtrate-${VERSION}-mac-x64.zip`, zip);
    row.body = "What's new:\n- Linux packages\n";
    const bodies: Record<string, Buffer | string> = {
      ...bodiesOf(VERSION, files),
      [`${releaseFolder(tag)}feed.json`]: macFeed,
      [`${releaseFolder(tag)}latest-mac.json`]: latest,
      [`${releaseFolder(tag)}Clawtrate-${VERSION}-mac-arm64.zip`]: zip,
      [`${releaseFolder(tag)}Clawtrate-${VERSION}-mac-x64.zip`]: zip,
    };
    const get: Get = async (url) => {
      if (url.startsWith("https://api.github.com/")) return Response.json([row]);
      const body = bodies[url];
      return body === undefined ? new Response("", { status: 404 }) : new Response(body);
    };
    return {
      tag,
      files,
      output,
      assembled: await assembleSite(
        source,
        output,
        get,
        undefined,
        null,
        [release.publicPem],
        new Date(RELEASE_DATE),
        proven,
        async () => {},
        linuxPublished,
      ),
    };
  };

  it("#6985: the assembled site serves the Linux feed and fills the Linux page from the trialled beta, and passes its tag on, once Linux is published", async () => {
    const { tag, files, output, assembled } = await assembleWithLinuxBeta(true);
    expect(assembled.linux?.tag).toBe(tag);
    expect(readFileSync(join(output, "download/linux/index.html"), "utf8")).toBe(
      "0.3.0 clawtrate_0.3.0_amd64.deb",
    );
    expect(
      readFileSync(join(output, "updates/channel/beta/linux/feed.json")).equals(files.feed),
    ).toBe(true);
  });

  it("#6985: the Linux beta publishing switch is off by default, so a trialled Linux beta gets no feed and the Linux page says there is none", async () => {
    expect(LINUX_PUBLISHED).toBe(false);
    const { output, assembled } = await assembleWithLinuxBeta();
    expect(assembled.linux).toBeNull();
    expect(assembled.tag).toBe(`v${VERSION}`);
    expect(readFileSync(join(output, "download/linux/index.html"), "utf8")).toBe("none");
    expect(existsSync(join(output, "updates/channel/beta/linux"))).toBe(false);
  });
});

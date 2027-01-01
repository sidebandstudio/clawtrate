// The Windows feed's tooling: writing a beta's feed for its installer, signing it, checking it as
// the app does, and the site serving the newest beta whose Windows files all check out and whose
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
import { MAX_DOWNLOAD_BYTES } from "../../../packages/engine/src/desktop-transfer.ts";
import { makeLatestMac, releaseFolder } from "../packaging/beta-files.ts";
import {
  assembleSite,
  writeWindowsFeed,
  type Get,
  type ReleaseRow,
} from "../packaging/site-feed.ts";
import {
  NotReachable,
  TRIAL_RECORD_NAME,
  TRIAL_WORKFLOW,
  type Prove,
} from "../packaging/trial-record.ts";
import {
  checkWindowsFeed,
  main,
  makeWindowsFeed,
  signWindowsFeed,
  WINDOWS_BETA_FEED_URL,
  WINDOWS_FEED_NAME,
  WINDOWS_SIGNATURE_NAME,
} from "../packaging/windows-feed.ts";
import { parseFeed } from "../src/main/update/feed.ts";
import { readWindowsFeed, splitSignedFeed } from "../src/main/update/windows-feed.ts";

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
const INSTALLER = "installer bytes ".repeat(64);
const SHA512 = createHash("sha512").update(INSTALLER).digest("base64");
const SHA256 = createHash("sha256").update(INSTALLER).digest("hex");
const RELEASE_DATE = "2026-12-20T12:00:00.000Z";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-windows-feed-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function installer(version = VERSION, body = INSTALLER) {
  const path = join(dir, `Clawtrate-${version}-win-x64.exe`);
  writeFileSync(path, body);
  return path;
}
const address = (version: string) =>
  `${releaseFolder(`v${version}`)}Clawtrate-${version}-win-x64.exe`;

describe("writing and checking the Windows feed", () => {
  it("#4005: names the product, platform, track, version, release address, length and SHA-512", () => {
    const text = makeWindowsFeed({
      installer: installer(),
      version: VERSION,
      releaseDate: RELEASE_DATE,
    });
    expect(JSON.parse(text)).toEqual({
      format: 1,
      product: "dev.clawtrate.desktop",
      platform: "win-x64",
      track: "nightly",
      version: VERSION,
      releaseDate: RELEASE_DATE,
      files: {
        "win-x64": { url: address(VERSION), size: INSTALLER.length, sha512: SHA512 },
      },
    });
    // What the app takes from the Windows feed's address.
    const signed = Buffer.from(signWindowsFeed(Buffer.from(text), release.privatePem));
    expect(readWindowsFeed(Buffer.from(text), signed, [release.publicPem])).toEqual({
      ok: true,
      text,
    });
    expect(
      parseFeed(text, new URL(WINDOWS_BETA_FEED_URL), "win-x64", undefined, "nightly"),
    ).toEqual(expect.objectContaining({ ok: true }));
  });

  it("#8386: a Windows feed never carries the record schema, which its readers would refuse", () => {
    const text = makeWindowsFeed({
      installer: installer(),
      version: VERSION,
      releaseDate: RELEASE_DATE,
    });
    expect(JSON.parse(text)).not.toHaveProperty("record");
    const carrying = Buffer.from(JSON.stringify({ ...JSON.parse(text), record: 134 }));
    const signature = Buffer.from(signWindowsFeed(carrying, release.privatePem));
    expect(readWindowsFeed(carrying, signature, [release.publicPem])).toEqual({
      ok: false,
      cause: "malformed-feed",
    });
  });

  it("#4005: writes only for a non-empty installer of a three-number beta, named as the build names it", () => {
    const write =
      (version: string, path: string, releaseDate = RELEASE_DATE) =>
      () =>
        makeWindowsFeed({ installer: path, version, releaseDate });
    expect(write("0.1.1-beta.20261211.6", installer("0.1.1-beta.20261211.6"))).toThrow(
      "not a three-number beta",
    );
    expect(write(VERSION, installer(VERSION, ""))).toThrow("non-empty file");
    expect(write("0.3.1", installer(VERSION))).toThrow("must be named Clawtrate-0.3.1-win-x64.exe");
    expect(write(VERSION, installer(), "yesterday")).toThrow("not an ISO time");
  });

  it("#4005: a feed signed by a release key checks out against its version and installer", () => {
    const feed = Buffer.from(
      makeWindowsFeed({ installer: installer(), version: VERSION, releaseDate: RELEASE_DATE }),
    );
    const signature = Buffer.from(signWindowsFeed(feed, release.privatePem));
    expect(signature.toString()).toMatch(/^[A-Za-z0-9+/]{86}==\n$/);
    const checked = checkWindowsFeed({
      feed,
      signature,
      keys: [other.publicPem, release.publicPem],
      version: VERSION,
      installer: { size: INSTALLER.length, sha512: SHA512 },
    });
    expect(checked.files["win-x64"].url).toBe(address(VERSION));
  });

  it("#4005: the site accepts an installer at the app's download limit and refuses one byte more", () => {
    const data = JSON.parse(
      makeWindowsFeed({ installer: installer(), version: VERSION, releaseDate: RELEASE_DATE }),
    );
    function check(size: number) {
      data.files["win-x64"].size = size;
      const feed = Buffer.from(JSON.stringify(data));
      return checkWindowsFeed({
        feed,
        signature: Buffer.from(signWindowsFeed(feed, release.privatePem)),
        keys: [release.publicPem],
      });
    }
    expect(check(MAX_DOWNLOAD_BYTES).files["win-x64"].size).toBe(MAX_DOWNLOAD_BYTES);
    expect(() => check(MAX_DOWNLOAD_BYTES + 1)).toThrow("download limit");
  });

  it("#4005: the check refuses another key, changed bytes, another version and another installer", () => {
    const text = makeWindowsFeed({
      installer: installer(),
      version: VERSION,
      releaseDate: RELEASE_DATE,
    });
    const feed = Buffer.from(text);
    const signature = Buffer.from(signWindowsFeed(feed, release.privatePem));
    const keys = [release.publicPem];
    const check = (options: Partial<Parameters<typeof checkWindowsFeed>[0]>) => () =>
      checkWindowsFeed({ feed, signature, keys, ...options });
    expect(check({ keys: [other.publicPem] })).toThrow("not signed by a key the app takes");
    expect(check({ feed: Buffer.from(text.replace(VERSION, "0.3.1")) })).toThrow("not signed");
    expect(check({ version: "0.2.9" })).toThrow("is for 0.3.0, not 0.2.9");
    expect(check({ installer: { size: INSTALLER.length + 1, sha512: SHA512 } })).toThrow(
      "does not name this installer",
    );
    // Signed, but with a Mac file beside the Windows one, or at another address.
    const resigned = (changed: string) => ({
      feed: Buffer.from(changed),
      signature: Buffer.from(signWindowsFeed(Buffer.from(changed), release.privatePem)),
    });
    const parsed = JSON.parse(text);
    const withMac = JSON.stringify({
      ...parsed,
      files: { ...parsed.files, "mac-arm64": parsed.files["win-x64"] },
    });
    expect(check(resigned(withMac))).toThrow("that file alone");
    const elsewhere = text.replace(address(VERSION), `${releaseFolder("v0.2.9")}other.exe`);
    expect(check(resigned(elsewhere))).toThrow(`not ${address(VERSION)}`);
  });

  it("#4005: a staging feed names the installer in its own folder and checks against that address", () => {
    const folder = "http://127.0.0.1:8123/staging/";
    const feed = Buffer.from(
      makeWindowsFeed({
        installer: installer(),
        version: VERSION,
        releaseDate: RELEASE_DATE,
        folder,
      }),
    );
    const signature = Buffer.from(signWindowsFeed(feed, other.privatePem));
    const checked = checkWindowsFeed({
      feed,
      signature,
      keys: [other.publicPem],
      feedUrl: `${folder}feed.json`,
    });
    expect(checked.files["win-x64"].url).toBe(`${folder}Clawtrate-${VERSION}-win-x64.exe`);
    // From the Windows feed's own address the app would refuse a file in that folder.
    expect(() => checkWindowsFeed({ feed, signature, keys: [other.publicPem] })).toThrow(
      "address-refused",
    );
  });

  it("#4005: the command writes, signs and checks a feed, and exits 1 on a refusal", () => {
    const keyFile = join(dir, "private.pem");
    const publicFile = join(dir, "public.pem");
    writeFileSync(keyFile, release.privatePem);
    writeFileSync(publicFile, release.publicPem);
    const path = installer();
    const out: string[] = [];
    const print = (text: string) => out.push(text);
    expect(main(["write", path, VERSION, "--release-date", RELEASE_DATE], print)).toBe(0);
    const feedFile = join(dir, WINDOWS_FEED_NAME);
    writeFileSync(feedFile, out.pop()!);
    expect(main(["sign", feedFile, "--key", keyFile], print)).toBe(0);
    const signatureFile = join(dir, WINDOWS_SIGNATURE_NAME);
    writeFileSync(signatureFile, out.pop()!);
    const args = ["check", feedFile, signatureFile, "--key", publicFile, "--version", VERSION];
    expect(main([...args, "--installer", path], print)).toBe(0);
    expect(out.pop()).toContain(`for ${VERSION} is signed`);
    writeFileSync(path, INSTALLER + "!");
    expect(() => main([...args, "--installer", path], print)).toThrow(
      "does not name this installer",
    );
    // The release keys did not sign it.
    expect(() => main(["check", feedFile, signatureFile], print)).toThrow("not signed");
    expect(main(["publish", feedFile], print)).toBe(2);
  });
});

describe("the site's Windows feed", () => {
  /** A published beta's row carrying the Windows files given, with GitHub's digest of each. */
  function windowsRow(
    version: string,
    files: {
      feed?: Buffer | undefined;
      signature?: Buffer | undefined;
      installer?: string | undefined;
      record?: Buffer | undefined;
    },
    extra: Partial<ReleaseRow> = {},
  ): ReleaseRow {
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
        ...(files.feed ? [asset(WINDOWS_FEED_NAME, files.feed)] : []),
        ...(files.signature ? [asset(WINDOWS_SIGNATURE_NAME, files.signature)] : []),
        ...(files.installer !== undefined
          ? [asset(`Clawtrate-${version}-win-x64.exe`, files.installer)]
          : []),
        ...(files.record ? [asset(TRIAL_RECORD_NAME, files.record)] : []),
      ],
      ...extra,
    };
  }
  /** The record a passed trial of that beta leaves, or one with `change` in it. */
  function trialOf(version: string, change: object = {}, candidate: object = {}) {
    return Buffer.from(
      JSON.stringify({
        format: 1,
        workflow: TRIAL_WORKFLOW,
        repository: "sidebandstudio/clawtrate",
        candidate: {
          tag: `v${version}`,
          version,
          installer: {
            name: `Clawtrate-${version}-win-x64.exe`,
            size: INSTALLER.length,
            sha256: SHA256,
          },
          ...candidate,
        },
        verdict: "passed",
        oneFeedFile: { proven: true, cases: {} },
        ...change,
      }),
    );
  }
  const TRIAL = {
    run: "https://github.com/sidebandstudio/clawtrate/actions/runs/202/attempts/1",
    commit: "c".repeat(40),
  };
  const proven: Prove = async () => ({ proven: true, ...TRIAL });
  function beta(version: string, key = release.privatePem) {
    const feed = Buffer.from(
      makeWindowsFeed({ installer: installer(version), version, releaseDate: RELEASE_DATE }),
    );
    return {
      feed,
      signature: Buffer.from(signWindowsFeed(feed, key)),
      installer: INSTALLER,
      record: trialOf(version),
    };
  }
  /** GitHub serving each file at its release address. */
  function serving(rows: ReleaseRow[], bodies: Record<string, Buffer | string>): Get {
    return async (url) => {
      const body = bodies[url];
      return body === undefined ? new Response("", { status: 404 }) : new Response(body);
    };
  }
  function bodiesOf(version: string, files: ReturnType<typeof beta>) {
    const tag = `v${version}`;
    return {
      [`${releaseFolder(tag)}${WINDOWS_FEED_NAME}`]: files.feed,
      [`${releaseFolder(tag)}${WINDOWS_SIGNATURE_NAME}`]: files.signature,
      [address(version)]: files.installer,
      [`${releaseFolder(tag)}${TRIAL_RECORD_NAME}`]: files.record,
    };
  }
  let site: string;
  beforeEach(() => {
    site = mkdtempSync(join(tmpdir(), "clawtrate-site-"));
  });
  afterEach(() => rmSync(site, { recursive: true, force: true }));

  it("#4005: serves the newest beta's Windows feed and signature byte for byte", async () => {
    const older = beta("0.2.9");
    const newer = beta(VERSION);
    const rows = [
      windowsRow("0.2.9", older),
      windowsRow(VERSION, newer),
      // A newer beta that shipped for the Mac alone.
      windowsRow("0.3.1", {}),
    ];
    const get = serving(rows, { ...bodiesOf("0.2.9", older), ...bodiesOf(VERSION, newer) });
    const warnings: string[] = [];
    const served = await writeWindowsFeed(
      site,
      get,
      rows,
      [release.publicPem],
      (line) => warnings.push(line),
      proven,
    );
    expect(served).toEqual({
      tag: `v${VERSION}`,
      url: address(VERSION),
      size: INSTALLER.length,
      sha256: SHA256,
      trial: TRIAL,
    });
    const folder = join(site, "updates/channel/beta/windows");
    expect(readFileSync(join(folder, "feed.json")).equals(newer.feed)).toBe(true);
    expect(readFileSync(join(folder, "feed.json.sig")).equals(newer.signature)).toBe(true);
    // Both in one file: the app takes the feed and its signature from it.
    const one = splitSignedFeed(readFileSync(join(folder, "feed.signed")));
    expect(one.feed.equals(newer.feed)).toBe(true);
    expect(readWindowsFeed(one.feed, one.signature, [release.publicPem])).toMatchObject({
      ok: true,
    });
    expect(readdirSync(folder).sort()).toEqual(["feed.json", "feed.json.sig", "feed.signed"]);
    expect(warnings).toEqual([]);
  });

  it.each([
    ["no signature", (files: ReturnType<typeof beta>) => ({ ...files, signature: undefined })],
    ["no installer", (files: ReturnType<typeof beta>) => ({ ...files, installer: undefined })],
    [
      "another key's signature",
      (files: ReturnType<typeof beta>) => ({
        ...files,
        signature: Buffer.from(signWindowsFeed(files.feed, other.privatePem)),
      }),
    ],
  ])(
    "#4005: a beta whose Windows files have %s is passed over for the one before it",
    async (_name, spoil) => {
      const older = beta("0.2.9");
      const newer = spoil(beta(VERSION));
      const rows = [windowsRow("0.2.9", older), windowsRow(VERSION, newer)];
      const bodies = { ...bodiesOf("0.2.9", older) } as Record<string, Buffer | string>;
      if (newer.feed) bodies[`${releaseFolder(`v${VERSION}`)}${WINDOWS_FEED_NAME}`] = newer.feed;
      if (newer.signature)
        bodies[`${releaseFolder(`v${VERSION}`)}${WINDOWS_SIGNATURE_NAME}`] = newer.signature;
      if (newer.installer) bodies[address(VERSION)] = newer.installer;
      const warnings: string[] = [];
      const served = await writeWindowsFeed(
        site,
        serving(rows, bodies),
        rows,
        [release.publicPem],
        (line) => warnings.push(line),
        proven,
      );
      expect(served?.tag).toBe("v0.2.9");
      expect(
        readFileSync(join(site, "updates/channel/beta/windows/feed.json")).equals(older.feed),
      ).toBe(true);
      expect(warnings).toEqual([expect.stringContaining(`The Windows files of v${VERSION}`)]);
    },
  );

  it("#4005: an installer served with other bytes than the feed names is passed over", async () => {
    const files = beta(VERSION);
    const rows = [windowsRow(VERSION, files)];
    const bodies = { ...bodiesOf(VERSION, files), [address(VERSION)]: INSTALLER.toUpperCase() };
    const warnings: string[] = [];
    expect(
      await writeWindowsFeed(site, serving(rows, bodies), rows, [release.publicPem], (line) =>
        warnings.push(line),
      ),
    ).toBeNull();
    expect(warnings).toHaveLength(1);
    expect(existsSync(join(site, "updates"))).toBe(false);
  });

  it("#4005: with no Windows files, or only on a draft or a release, no Windows feed is written", async () => {
    const files = beta(VERSION);
    const rows = [
      windowsRow("0.2.9", {}),
      windowsRow(VERSION, files, { draft: true }),
      windowsRow("0.3.1", beta("0.3.1"), { prerelease: false }),
    ];
    const get = serving(rows, { ...bodiesOf(VERSION, files), ...bodiesOf("0.3.1", beta("0.3.1")) });
    const warnings: string[] = [];
    expect(
      await writeWindowsFeed(site, get, rows, [release.publicPem], (line) => warnings.push(line)),
    ).toBeNull();
    expect(warnings).toEqual([]);
    expect(existsSync(join(site, "updates"))).toBe(false);
  });

  it("#4005: the release keys are the ones the app checks the feed with", async () => {
    const files = beta(VERSION);
    const rows = [windowsRow(VERSION, files)];
    const warnings: string[] = [];
    // Signed with a key update-keys.ts does not list.
    expect(
      await writeWindowsFeed(
        site,
        serving(rows, bodiesOf(VERSION, files)),
        rows,
        undefined,
        (line) => warnings.push(line),
      ),
    ).toBeNull();
    expect(warnings).toEqual([expect.stringContaining("not signed by a key the app takes")]);
    // The signature format is the engine feed's: one base64 Ed25519 signature and a newline.
    expect(files.signature.toString()).toMatch(/^[A-Za-z0-9+/]{86}==\n$/);
  });

  /** The site's answer with an older good beta and `newer`, and every wait it made. */
  async function decide(
    newer: Omit<Partial<ReturnType<typeof beta>>, "record"> & { record?: Buffer | undefined },
    prove: Prove = proven,
    change: (get: Get) => Get = (get) => get,
    before = true,
  ) {
    const older = beta("0.2.9");
    const files = { ...beta(VERSION), ...newer };
    const rows = [...(before ? [windowsRow("0.2.9", older)] : []), windowsRow(VERSION, files)];
    const bodies = { ...bodiesOf("0.2.9", older), ...bodiesOf(VERSION, files as never) };
    const warnings: string[] = [];
    const waits: number[] = [];
    const served = writeWindowsFeed(
      site,
      change(serving(rows, bodies)),
      rows,
      [release.publicPem],
      (line) => warnings.push(line),
      prove,
      async (ms) => void waits.push(ms),
    );
    return { served, warnings, waits, older };
  }

  const PASSED_OVER: Array<[string, { record?: Buffer | undefined }, Prove, string]> = [
    ["has no trial record", { record: undefined }, proven, "it carries no trial record"],
    [
      "failed its trial",
      { record: trialOf(VERSION, { verdict: "failed" }) },
      proven,
      "its upgrade trial did not pass",
    ],
    [
      "has another version's trial",
      { record: trialOf("0.2.9") },
      proven,
      "its trial record is of another version",
    ],
    [
      "has the trial of an installer of another size",
      {
        record: trialOf(
          VERSION,
          {},
          {
            installer: {
              name: `Clawtrate-${VERSION}-win-x64.exe`,
              size: INSTALLER.length + 1,
              sha256: SHA256,
            },
          },
        ),
      },
      proven,
      "its trial record is of another installer",
    ],
    [
      "has the trial of an installer with other bytes",
      {
        record: trialOf(
          VERSION,
          {},
          {
            installer: {
              name: `Clawtrate-${VERSION}-win-x64.exe`,
              size: INSTALLER.length,
              sha256: "0".repeat(64),
            },
          },
        ),
      },
      proven,
      "its trial record is of another installer",
    ],
    [
      "has a trial that did not prove the one feed file",
      { record: trialOf(VERSION, { oneFeedFile: { proven: false, cases: {} } }) },
      proven,
      "did not prove that the app reads the one feed file",
    ],
    [
      "has a record from before the one feed file was asked about",
      { record: trialOf(VERSION, { oneFeedFile: undefined }) },
      proven,
      "did not prove that the app reads the one feed file",
    ],
    [
      "has a record GitHub's proof is not for",
      {},
      async (record) =>
        record.includes(`"v${VERSION}"`)
          ? { proven: false, why: "GitHub holds no proof that the trial made its record" }
          : { proven: true, ...TRIAL },
      "GitHub holds no proof that the trial made its record",
    ],
  ];

  it.each(PASSED_OVER)(
    "#5499: a beta that %s is passed over for the one before it, by name and reason",
    async (_name, newer, prove, why) => {
      const { served, warnings, waits, older } = await decide(newer, prove);
      expect((await served)?.tag).toBe("v0.2.9");
      expect(
        readFileSync(join(site, "updates/channel/beta/windows/feed.json")).equals(older.feed),
      ).toBe(true);
      expect(warnings).toEqual([
        expect.stringContaining(`The Windows files of v${VERSION} are passed over: `),
      ]);
      expect(warnings[0]).toContain(why);
      // A certain no is not asked again.
      expect(waits).toEqual([]);
    },
  );

  it.each(PASSED_OVER)(
    "#5499: with no beta before it, one that %s leaves no Windows feed",
    async (_name, newer, prove, why) => {
      const { served, warnings } = await decide(newer, prove, undefined, false);
      expect(await served).toBeNull();
      expect(warnings).toEqual([expect.stringContaining(why)]);
      expect(existsSync(join(site, "updates"))).toBe(false);
    },
  );

  it("#5499: when GitHub's check of a record gives no answer three times, nothing is served, not even the beta before it", async () => {
    let asked = 0;
    const { served, warnings, waits } = await decide({}, async () => {
      asked += 1;
      throw new NotReachable("GitHub's proofs could not be read: HTTP 503");
    });
    await expect(served).rejects.toThrow(NotReachable);
    await expect(served).rejects.toThrow(
      new RegExp(
        `trial record of v${VERSION}: .*nothing deploys.*Run the Site workflow again.*503`,
      ),
    );
    expect(asked).toBe(3);
    expect(waits).toHaveLength(2);
    expect(warnings).toEqual([]);
    expect(existsSync(join(site, "updates"))).toBe(false);
  });

  it("#5499: a check that answers on the third try serves the beta", async () => {
    let asked = 0;
    const { served, warnings } = await decide({}, async () => {
      if ((asked += 1) < 3) throw new NotReachable("HTTP 503");
      return { proven: true, ...TRIAL };
    });
    expect((await served)?.tag).toBe(`v${VERSION}`);
    expect(warnings).toEqual([]);
  });

  const FILES = [
    WINDOWS_FEED_NAME,
    WINDOWS_SIGNATURE_NAME,
    `Clawtrate-${VERSION}-win-x64.exe`,
    TRIAL_RECORD_NAME,
  ];
  /** GitHub, where one file of the newer beta gives `answers` in turn, and then the file itself. */
  const answering = (name: string, answers: Array<() => Response>) => (get: Get) => {
    let asked = 0;
    return (async (url, headers) =>
      url === `${releaseFolder(`v${VERSION}`)}${name}`
        ? (answers[asked++]?.() ?? get(url, headers))
        : get(url, headers)) as Get;
  };
  const down = () => new Response("", { status: 503 });
  const missing = () => new Response("", { status: 404 });
  const cutOff = () =>
    new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new Uint8Array(4));
          controller.error(new Error("terminated"));
        },
      }),
    );

  it.each(FILES)(
    "#5499: no answer about %s in three tries serves nothing, not even the beta before it",
    async (name) => {
      for (const answers of [
        [down, down, down],
        [cutOff, cutOff, cutOff],
        [missing, down, missing],
      ]) {
        const { served, warnings, waits } = await decide({}, proven, answering(name, answers));
        await expect(served).rejects.toThrow(NotReachable);
        await expect(served).rejects.toThrow(`${name} on v${VERSION}: GitHub gave no clear answer`);
        expect(waits).toHaveLength(2);
        expect(warnings).toEqual([]);
        expect(existsSync(join(site, "updates"))).toBe(false);
      }
    },
  );

  it.each(FILES)("#5499: %s that arrives on the third try serves the beta", async (name) => {
    const { served, warnings } = await decide({}, proven, answering(name, [down, missing]));
    expect((await served)?.tag).toBe(`v${VERSION}`);
    expect(warnings).toEqual([]);
  });

  it.each(FILES)(
    "#5499: a beta whose %s the release says is not there is passed over, by name and reason",
    async (name) => {
      const { served, warnings } = await decide(
        {},
        proven,
        answering(name, [missing, missing, missing]),
      );
      expect((await served)?.tag).toBe("v0.2.9");
      expect(warnings).toEqual([
        `The Windows files of v${VERSION} are passed over: ${name} on v${VERSION} is not there, though GitHub lists it (404 three times).`,
      ]);
    },
  );

  it.each(FILES)(
    "#5499: a beta whose %s arrives with other bytes is passed over, not asked for again",
    async (name) => {
      const { served, warnings, waits } = await decide(
        {},
        proven,
        answering(name, [() => new Response("other bytes")]),
      );
      expect((await served)?.tag).toBe("v0.2.9");
      expect(warnings).toEqual([expect.stringContaining(`The Windows files of v${VERSION}`)]);
      expect(waits).toEqual([]);
    },
  );

  it("#5499: the proof is asked for with the digest of the installer that was served", async () => {
    const asked: string[] = [];
    const { served } = await decide({}, async (_record, sha256) => {
      asked.push(sha256);
      return { proven: true, ...TRIAL };
    });
    await served;
    expect(asked).toEqual([SHA256]);
  });

  describe("the whole site", () => {
    const MAC = "0.3.1";
    const ZIP = "zip bytes";
    const digest = (body: string | Buffer, as: "sha256" | "sha512") =>
      createHash(as)
        .update(body)
        .digest(as === "sha256" ? "hex" : "base64");
    /** A Mac beta, newer than the Windows ones, that the site can be assembled from. */
    function mac() {
      const url = (key: string) => `${releaseFolder(`v${MAC}`)}Clawtrate-${MAC}-${key}.zip`;
      const file = (key: string) => ({
        url: url(key),
        size: ZIP.length,
        sha512: digest(ZIP, "sha512"),
      });
      const zip = (key: string) => ({ url: url(key), sha256: digest(ZIP, "sha256") });
      const bodies: Record<string, string> = {
        "feed.json": JSON.stringify({
          format: 1,
          track: "nightly",
          version: MAC,
          releaseDate: RELEASE_DATE,
          files: { "mac-arm64": file("mac-arm64"), "mac-x64": file("mac-x64") },
        }),
        "latest-mac.json": JSON.stringify(
          makeLatestMac(MAC, "TEAMID1234", {
            "mac-arm64": zip("mac-arm64"),
            "mac-x64": zip("mac-x64"),
            "win-x64": undefined,
          }),
        ),
        [`Clawtrate-${MAC}-mac-arm64.zip`]: ZIP,
        [`Clawtrate-${MAC}-mac-x64.zip`]: ZIP,
      };
      const at = (name: string) => `${releaseFolder(`v${MAC}`)}${name}`;
      const row: ReleaseRow = {
        tag_name: `v${MAC}`,
        draft: false,
        prerelease: true,
        assets: Object.entries(bodies).map(([name, body]) => ({
          name,
          size: body.length,
          digest: `sha256:${digest(body, "sha256")}`,
          state: "uploaded",
          browser_download_url: at(name),
        })),
      };
      return {
        row,
        bodies: Object.fromEntries(Object.entries(bodies).map(([name, body]) => [at(name), body])),
      };
    }
    /** Assembles the site from GitHub's releases as they stand, and what it says of Windows. */
    let deploys = 0;
    async function deploy(
      rows: ReleaseRow[],
      bodies: Record<string, Buffer | string>,
      prove: Prove,
    ) {
      const source = join(site, "source");
      mkdirSync(join(source, "download/mac"), { recursive: true });
      mkdirSync(join(source, "download/windows"), { recursive: true });
      writeFileSync(join(source, "index.html"), "home");
      writeFileSync(join(source, "download/mac/index.html"), "Mac __CLAWTRATE_BETA_VERSION__");
      writeFileSync(
        join(source, "download/windows/index.html"),
        "<!-- windows-installer -->Beta __CLAWTRATE_WINDOWS_VERSION__<!-- /windows-installer -->" +
          "<!-- windows-none -->None yet<!-- /windows-none -->",
      );
      writeFileSync(join(source, "install.sh"), 'CLAWTRATE_TEAM_ID="TEAMID1234"\n');
      const beside = mac();
      const all = [beside.row, ...rows];
      const files = serving(all, { ...beside.bodies, ...bodies });
      const output = join(site, `output-${(deploys += 1)}`);
      const get: Get = async (url, headers) =>
        url.startsWith("https://api.github.com/")
          ? new Response(JSON.stringify(all))
          : files(url, headers);
      const done = assembleSite(
        source,
        output,
        get,
        undefined,
        null,
        [release.publicPem],
        undefined,
        prove,
        async () => {},
      );
      const read = (path: string) =>
        existsSync(join(output, path)) ? readFileSync(join(output, path), "utf8") : null;
      return {
        done,
        output,
        after: () => ({
          mac: read("download/mac/index.html"),
          page: read("download/windows/index.html"),
          feed: (
            JSON.parse(read("updates/channel/beta/windows/feed.json") ?? "{}") as object & {
              version?: string;
            }
          ).version,
        }),
      };
    }

    it("#5499: a withdrawn beta, or one whose record is taken away, leaves the feed and the download page together", async () => {
      const older = beta("0.2.9");
      const newer = beta(VERSION);
      const bodies = { ...bodiesOf("0.2.9", older), ...bodiesOf(VERSION, newer) };
      const good = windowsRow("0.2.9", older);
      const look = async (rows: ReleaseRow[]) => {
        const { done, after } = await deploy(rows, bodies, proven);
        await done;
        return after();
      };
      const before = `Mac ${MAC}`;
      expect(await look([good, windowsRow(VERSION, newer)])).toEqual({
        mac: before,
        page: `Beta ${VERSION}`,
        feed: VERSION,
      });
      const earlier = { mac: before, page: "Beta 0.2.9", feed: "0.2.9" };
      expect(await look([good, windowsRow(VERSION, newer, { draft: true })])).toEqual(earlier);
      expect(await look([good, windowsRow(VERSION, { ...newer, record: undefined })])).toEqual(
        earlier,
      );
      // With nothing good left, there is no Windows feed at all and the page says so.
      const none = { mac: before, page: "None yet", feed: undefined };
      expect(await look([windowsRow(VERSION, newer, { draft: true })])).toEqual(none);
      expect(await look([windowsRow(VERSION, { ...newer, record: undefined })])).toEqual(none);
    });

    it("#5499: when GitHub's check can't be reached the site assembles nothing, for the Mac or Windows", async () => {
      const files = beta(VERSION);
      const { done, output } = await deploy(
        [windowsRow(VERSION, files)],
        bodiesOf(VERSION, files),
        async () => {
          throw new NotReachable("HTTP 503");
        },
      );
      await expect(done).rejects.toThrow("nothing deploys and the site stays as it is");
      expect(existsSync(output)).toBe(false);
    });
  });
});

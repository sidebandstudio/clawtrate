// The Windows upgrade trial's staging feeds: written from the exact installers, signed away from
// the trial (here with keys made for the test), carried as one input and checked as the app reads
// them. No real key and no network.

import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sha512Base64 } from "../packaging/feed.ts";
import { signWindowsFeed, WINDOWS_BETA_FEED_URL } from "../packaging/windows-feed.ts";
import {
  bundle,
  checkStagingFeeds,
  main,
  STAGING_FOLDER,
  STAGING_NAMES,
  stagingAddress,
  stagingFeeds,
  unbundle,
  type Signed,
  type TrialBuilds,
} from "../packaging/windows-trial.ts";

function keyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
    privatePem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
  };
}
const release = keyPair();
const other = keyPair();
const DATE = "2026-12-20T12:00:00.000Z";

let dir: string;
let builds: TrialBuilds;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "clawtrate-windows-trial-"));
  const installer = (version: string, body: string) => {
    const path = join(dir, `Clawtrate-${version}-win-x64.exe`);
    writeFileSync(path, body.repeat(64));
    return path;
  };
  builds = {
    candidate: { installer: installer("0.3.1", "candidate "), version: "0.3.1" },
    predecessor: { installer: installer("0.3.0", "predecessor "), version: "0.3.0" },
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const signAll = (feeds: Record<string, string>, key = release.privatePem): Signed =>
  Object.fromEntries(
    STAGING_NAMES.map((name) => {
      const feed = Buffer.from(feeds[name]!);
      return [name, { feed, signature: Buffer.from(signWindowsFeed(feed, key)) }];
    }),
  ) as Signed;

describe("the trial's staging feeds", () => {
  it("#4005: writes the candidate, changed-installer and older-version feeds, each naming its own staging folder", () => {
    const feeds = stagingFeeds(builds, DATE);
    expect(Object.keys(feeds)).toEqual(["candidate", "changed-installer", "older-version"]);
    const read = (name: string) =>
      JSON.parse(feeds[name as keyof typeof feeds]) as Record<string, any>;
    const file = (path: string) => ({
      size: readFileSync(path).length,
      sha512: sha512Base64(path),
    });
    expect(read("candidate")).toMatchObject({
      product: "dev.clawtrate.desktop",
      platform: "win-x64",
      track: "nightly",
      version: "0.3.1",
      releaseDate: DATE,
      files: {
        "win-x64": {
          url: "https://clawtrate.dev/windows-trial/candidate/Clawtrate-0.3.1-win-x64.exe",
          ...file(builds.candidate.installer),
        },
      },
    });
    // The candidate's own size and digest, in a folder where the trial serves other bytes.
    expect(read("changed-installer").files["win-x64"]).toEqual({
      url: "https://clawtrate.dev/windows-trial/changed-installer/Clawtrate-0.3.1-win-x64.exe",
      ...file(builds.candidate.installer),
    });
    // An older genuine build: the predecessor, offered to the candidate.
    expect(read("older-version")).toMatchObject({
      version: "0.3.0",
      files: {
        "win-x64": {
          url: "https://clawtrate.dev/windows-trial/older-version/Clawtrate-0.3.0-win-x64.exe",
          ...file(builds.predecessor.installer),
        },
      },
    });
    // On the feed's own host, where the app takes a file from, in a folder the live site never serves.
    expect(new URL(STAGING_FOLDER).origin).toBe(new URL(WINDOWS_BETA_FEED_URL).origin);
    expect(stagingAddress("candidate", "0.3.1").startsWith(STAGING_FOLDER)).toBe(true);
  });

  it("#4005: refuses a candidate that is not newer than its predecessor", () => {
    const swapped = { candidate: builds.predecessor, predecessor: builds.candidate };
    expect(() => stagingFeeds(swapped, DATE)).toThrow("is not newer than the predecessor");
    const same = { ...builds, predecessor: { ...builds.candidate } };
    expect(() => stagingFeeds(same, DATE)).toThrow("is not newer than the predecessor");
    const dated = { ...builds, candidate: { ...builds.candidate, version: "0.3.1-beta.1" } };
    expect(() => stagingFeeds(dated, DATE)).toThrow("three-number betas");
  });

  it("#4005: carries the three signed feeds as one input and back, byte for byte", () => {
    const signed = signAll(stagingFeeds(builds, DATE));
    const back = unbundle(bundle(signed));
    for (const name of STAGING_NAMES) {
      expect(back[name].feed.equals(signed[name].feed)).toBe(true);
      expect(back[name].signature.equals(signed[name].signature)).toBe(true);
    }
    const two = Buffer.from(
      JSON.stringify({ format: 1, feeds: { candidate: { feed: "", signature: "" } } }),
    ).toString("base64");
    expect(() => unbundle(two)).toThrow(
      "must be exactly candidate, changed-installer, older-version",
    );
    expect(() => unbundle("not a bundle")).toThrow("not a bundle this tool wrote");
  });

  it("#4005: takes only feeds a release key signed for those exact installers in their staging folders", () => {
    const feeds = stagingFeeds(builds, DATE);
    expect(() => checkStagingFeeds(signAll(feeds), builds, [release.publicPem])).not.toThrow();
    // Signed with another key: the production keys are the default, and a key made here is not one.
    expect(() => checkStagingFeeds(signAll(feeds), builds)).toThrow(
      "The candidate staging feed: The Windows feed is not signed by a key the app takes.",
    );
    expect(() =>
      checkStagingFeeds(signAll(feeds, other.privatePem), builds, [release.publicPem]),
    ).toThrow("not signed by a key the app takes");
    // A feed for an installer the trial did not get.
    writeFileSync(builds.candidate.installer, "another build ".repeat(64));
    expect(() => checkStagingFeeds(signAll(feeds), builds, [release.publicPem])).toThrow(
      "does not name this installer's size and SHA-512",
    );
  });

  it("#4005: refuses a feed that names the release's address or another folder", () => {
    const feeds = stagingFeeds(builds, DATE);
    const moved = {
      ...feeds,
      "changed-installer": feeds["changed-installer"].replace("/changed-installer/", "/candidate/"),
    };
    expect(() => checkStagingFeeds(signAll(moved), builds, [release.publicPem])).toThrow(
      "The changed-installer staging feed: The Windows feed names https://clawtrate.dev/windows-trial/candidate/",
    );
  });

  it("#4005: writes, bundles, unbundles and checks from the command line", () => {
    const out = join(dir, "feeds");
    const printed: string[] = [];
    const args = [
      "--candidate",
      builds.candidate.installer,
      "--candidate-version",
      "0.3.1",
      "--predecessor",
      builds.predecessor.installer,
      "--predecessor-version",
      "0.3.0",
    ];
    expect(main(["feeds", out, ...args, "--release-date", DATE], {}, (t) => printed.push(t))).toBe(
      0,
    );
    for (const name of STAGING_NAMES) {
      const feed = readFileSync(join(out, `${name}.json`));
      writeFileSync(join(out, `${name}.json.sig`), signWindowsFeed(feed, release.privatePem));
    }
    expect(main(["bundle", out], {}, (t) => printed.push(t))).toBe(0);
    const input = printed.at(-1)!;
    const back = join(dir, "back");
    expect(main(["unbundle", back], { FEEDS: input }, () => {})).toBe(0);
    const key = join(dir, "release.pem");
    writeFileSync(key, release.publicPem);
    expect(main(["check", back, ...args, "--key", key], {}, (t) => printed.push(t))).toBe(0);
    expect(printed.at(-1)).toBe(
      "The candidate, changed-installer, older-version staging feeds are signed and name their installers.\n",
    );
  });
});

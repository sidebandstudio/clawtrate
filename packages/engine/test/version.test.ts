import { describe, expect, it } from "vitest";
import { buildEngine, FEED_URL_LIMIT, feedUrlProblem } from "../scripts/build.ts";
import { versionText } from "../src/bin.ts";
import { compareVersions, DEFAULT_FEED, ENGINE_FEED, VERSION_PATTERN } from "../src/version.ts";

describe("the version order", () => {
  it("puts betas before their release, and their numbers by value", () => {
    const ordered = [
      "0.9.9",
      "1.4.0-alpha",
      "1.4.0-alpha.1",
      "1.4.0-beta",
      "1.4.0-beta.2",
      "1.4.0-beta.10",
      "1.4.0-beta.10.1",
      "1.4.0-beta.x",
      "1.4.0-rc.1",
      "1.4.0",
      "1.4.1",
      "1.10.0",
      "2.0.0",
      "10.0.0",
    ];
    for (const [i, a] of ordered.entries()) {
      expect(VERSION_PATTERN.test(a), a).toBe(true);
      for (const [j, b] of ordered.entries()) {
        expect(Math.sign(compareVersions(a, b)), `${a} against ${b}`).toBe(Math.sign(i - j));
      }
    }
  });

  it("#438: puts every dated beta of the app before 0.2.0, and the three numbers by value", () => {
    const ordered = [
      "0.1.1-beta.20261122.1",
      "0.1.1-beta.20261211.5",
      "0.1.1-beta.99991231.9",
      "0.2.0",
      "0.2.1",
      "0.2.9",
      "0.2.10",
      "0.3.0",
    ];
    for (const [i, a] of ordered.entries()) {
      expect(VERSION_PATTERN.test(a), a).toBe(true);
      for (const [j, b] of ordered.entries())
        expect(Math.sign(compareVersions(a, b)), `${a} against ${b}`).toBe(Math.sign(i - j));
    }
  });

  it("does not compare a + part", () => {
    expect(compareVersions("1.4.0+build.1", "1.4.0+build.2")).toBe(0);
    expect(compareVersions("1.4.0-beta.1+one", "1.4.0-beta.1")).toBe(0);
    expect(compareVersions("1.4.0+build.9", "1.4.1")).toBeLessThan(0);
  });
});

const OTHER_FEED = "https://updates.example/engine/feed.json";

describe("the feed's address", () => {
  it("is the release feed when no build set it", () => {
    expect(ENGINE_FEED).toBe(DEFAULT_FEED);
    expect(DEFAULT_FEED).toBe("https://clawtrate.dev/updates/engine/feed.json");
  });

  it("is taken by the build as an https address of ordinary characters, with no user or fragment", async () => {
    for (const good of [
      DEFAULT_FEED,
      OTHER_FEED,
      "https://updates.example:8443/a/feed.json?channel=beta",
    ]) {
      expect(feedUrlProblem(good), good).toBeUndefined();
    }
    const bad: [string, string][] = [
      ["http://updates.example/feed.json", "is not an https:// address"],
      [
        `https://${["someone", "updates.example"].join("@")}/feed.json`,
        "names a user or a password",
      ],
      [
        `https://${["someone:secret", "updates.example"].join("@")}/feed.json`,
        "names a user or a password",
      ],
      ["https://updates.example/feed.json#here", "holds a character an address does not"],
      ["https://updates.example/a feed.json", "holds a character an address does not"],
      ['https://updates.example/"feed".json', "holds a character an address does not"],
      [
        `https://updates.example/${"a".repeat(FEED_URL_LIMIT)}`,
        `is longer than ${FEED_URL_LIMIT} characters`,
      ],
    ];
    for (const [feed, problem] of bad) {
      expect(feedUrlProblem(feed), feed).toBe(problem);
      // The build fails before anything is built, with a clear message.
      await expect(buildEngine("/nowhere", "1.0.0", undefined, feed)).rejects.toThrow(
        `CLAWTRATE_ENGINE_FEED_URL ${problem}`,
      );
    }
  });

  it("is said by --version only when it is not the release feed", () => {
    const plain = JSON.parse(versionText(true, DEFAULT_FEED)) as Record<string, unknown>;
    expect("feed" in plain).toBe(false);
    expect(JSON.parse(versionText(true, OTHER_FEED))).toMatchObject({ feed: OTHER_FEED });
    expect(versionText(false, DEFAULT_FEED)).not.toContain("updates from");
    expect(versionText(false, OTHER_FEED)).toMatch(
      new RegExp(`, updates from ${OTHER_FEED.replaceAll(".", "\\.")}\n$`),
    );
    expect(versionText(false, OTHER_FEED).split("\n")).toHaveLength(2);
  });
});

describe("the build", () => {
  it("refuses a notifications' sender that is not an https address, before anything is built", async () => {
    for (const push of ["http://push.example/notify", "https://push.example/notify#here", "nope"]) {
      await expect(buildEngine("/nowhere", "1.0.0", undefined, undefined, push)).rejects.toThrow(
        "CLAWTRATE_ENGINE_PUSH_URL ",
      );
    }
  });

  it("#4187: refuses a service for Slack and Discord that is not an https origin, and a Discord key that is not one", async () => {
    const built = (origin?: string, discordKey?: string) =>
      buildEngine("/nowhere", "1.0.0", undefined, undefined, undefined, undefined, {
        origin,
        discordKey,
      });
    for (const origin of ["http://chat.example", "https://chat.example/here", "nope"])
      await expect(built(origin)).rejects.toThrow("CLAWTRATE_ENGINE_CHAT_URL ");
    for (const key of ["abc", "A".repeat(64), "0".repeat(63)])
      await expect(built("https://chat.example", key)).rejects.toThrow(
        "CLAWTRATE_ENGINE_DISCORD_KEY ",
      );
    await expect(built(undefined, "0".repeat(64))).rejects.toThrow("CLAWTRATE_ENGINE_CHAT_URL");
  });

  it("refuses a team identifier that is not ten capital letters and digits", async () => {
    for (const team of ["abcde12345", "ABCDE1234", "ABCDE12345X", 'ABCDE"1234']) {
      await expect(buildEngine("/nowhere", "1.0.0", team)).rejects.toThrow(
        "CLAWTRATE_ENGINE_TEAM_ID is not a team identifier",
      );
    }
  });
});

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../site/", import.meta.url);
const html = readFileSync(new URL("index.html", root), "utf8");
const values = (text: string, attr: string) =>
  Array.from(text.matchAll(new RegExp("\\s" + attr + '="([^"]+)"', "g")), (m) => m[1]!);

describe("the studio and the Cloud waitlist", () => {
  it("connects each tour button, navigation link and media file to its destination", () => {
    const ids = values(html, "id");
    expect(ids).toEqual([...new Set(ids)]);
    for (const id of [...values(html, "aria-controls"), ...values(html, "aria-labelledby")])
      expect(ids).toContain(id);
    for (const id of values(html, "data-show")) expect(html).toContain(`id="${id}" aria-controls=`);
    for (const ref of [
      ...values(html, "href"),
      ...values(html, "src"),
      ...values(html, "srcset"),
      ...values(html, "data-video"),
    ]) {
      if (/^https:/.test(ref)) continue;
      const url = new URL(ref, root);
      if (url.pathname.endsWith("/")) url.pathname += "index.html";
      expect(existsSync(url), ref).toBe(true);
      if (url.hash)
        expect(values(readFileSync(url, "utf8"), "id"), ref).toContain(url.hash.slice(1));
    }
  });

  it("identifies each employer by its local logo and accessible name", () => {
    const team = html.match(/<aside id="team"[\s\S]*?<\/aside>/)![0];
    expect(values(team, "alt")).toEqual([
      "Klaviyo",
      "AWS",
      "MIT Lincoln Laboratory",
      "Summit Partners",
      "Microsoft",
      "Amazon",
      "Sonos",
      "Philips",
      "Zipline",
    ]);
    const logos = values(team, "src");
    expect(new Set(logos).size).toBe(9);
    for (const path of logos) {
      expect(path).toMatch(/^assets\/logos\/[\w-]+\.svg$/);
      expect(readFileSync(new URL(path, root), "utf8")).not.toMatch(
        /<script|<image|href=|@import/i,
      );
    }
  });

  it("shows a complete handoff with a setup link even before the player loads", () => {
    const example = html.match(/<figure id="show-t3-code"[\s\S]*?<\/figure>/)![0];
    expect(example).toContain("Handoff preview");
    expect(example).toContain("Messaged T3 Code");
    expect(example).toContain("12 tests passed");
    expect(example).toContain('href="use-cases/#coding"');
    expect(values(example, "data-chapter")).toEqual(["1", "2", "3"]);
    expect(html).not.toMatch(/the new engine|approvals/i);
  });

  it("leaves both Mac download choices and release notes to the release feed", () => {
    const template = readFileSync(new URL("download/mac/index.html", root), "utf8");
    const builds = template.match(/<a\b[^>]*data-arch="[^"]+"[^>]*>/g)!;
    expect(builds).toHaveLength(2);
    for (const [i, arch, file] of [
      [0, "arm", "ARM64"],
      [1, "x86", "X64"],
    ] as const) {
      expect(values(builds[i]!, "data-arch")).toEqual([arch]);
      expect(values(builds[i]!, "href")).toEqual([`__CLAWTRATE_${file}_ZIP__`]);
    }
    expect(template).toContain("__CLAWTRATE_WHATS_NEW__");
    expect(template).toContain('href="__CLAWTRATE_RELEASE_PAGE__"');
    expect(
      values(template, "src")
        .filter((path) => !path.startsWith("https:"))
        .every((path) => existsSync(new URL("download/mac/" + path, root))),
    ).toBe(true);
  });

  it("has a matching form choice for each Cloud plan, including the enterprise pilot", () => {
    const tiers = ["enterprise", "personal", "team"];
    expect([...new Set(values(html, "data-tier"))].sort()).toEqual(tiers);
    const form = html.match(/<form\b[\s\S]*?<\/form>/)![0];
    expect(values(form, "action")).toEqual(["https://clawtrate-waitlist.vercel.app/api/join"]);
    expect(values(form, "method")).toEqual(["post"]);
    expect(values(form, "value").sort()).toEqual(tiers);
    expect(values(form, "name")).toEqual(["tier", "email", "message", "website"]);
  });
});

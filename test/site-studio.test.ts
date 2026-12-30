import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { readBotFile } from "../packages/core/src/bot-file.ts";

const root = new URL("../site/", import.meta.url);
const html = readFileSync(new URL("index.html", root), "utf8");
const pricing = readFileSync(new URL("pricing/index.html", root), "utf8");
const values = (text: string, attr: string) =>
  Array.from(text.matchAll(new RegExp("\\s" + attr + '="([^"]+)"', "g")), (m) => m[1]!);

describe("the studio and the Cloud waitlist", () => {
  it("connects each tour button to its destination", () => {
    const ids = values(html, "id");
    expect(ids).toEqual([...new Set(ids)]);
    for (const id of [...values(html, "aria-controls"), ...values(html, "aria-labelledby")])
      expect(ids).toContain(id);
    expect(values(html, "data-switch")).toEqual(
      expect.arrayContaining(["task", "lead", "prospect", "job", "brief"]),
    );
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

  it("connects the T3 Code handoff to setup and a finished result without a player", () => {
    const integrations = readFileSync(new URL("integrations/index.html", root), "utf8");
    const cases = readFileSync(new URL("use-cases/index.html", root), "utf8");
    const example = cases.match(/<section\b[^>]*id="coding"[\s\S]*?<\/section>/)![0];
    expect(integrations).toContain('href="../use-cases/#coding"');
    expect(html).toContain('href="use-cases/#coding"');
    expect(example).toContain('href="../docs/#t3-code"');
    expect(example).toContain("The test passed.");
    expect(example).toContain("$16");
    expect(html).not.toMatch(/<audio\b|<video\b|play the band/i);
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
    expect([...new Set(values(pricing, "data-tier"))].sort()).toEqual(tiers);
    const form = pricing.match(/<form\b[\s\S]*?<\/form>/)![0];
    expect(values(form, "action")).toEqual(["https://clawtrate-waitlist.vercel.app/api/join"]);
    expect(values(form, "method")).toEqual(["post"]);
    expect(values(form, "value").sort()).toEqual(tiers);
    expect(values(form, "name")).toEqual(["tier", "email", "message", "website"]);
  });
});

it("#3724: each editable example offers its own bot without the sample's customer details", () => {
  const stories = [...html.matchAll(/<dialog\b[^>]*data-owner="([^"]+)"[\s\S]*?<\/dialog\s*>/g)];
  expect(stories.map(([, owner]) => owner)).toEqual(["leasing", "bakery", "outreach"]);
  const names = ["Leasing follow-up", "Bakery marketing", "X outreach"];
  for (const [i, [dialog, owner]] of stories.entries()) {
    const path = "bots/" + owner + ".clawtrate-bot.json";
    expect(dialog).toContain('contenteditable="plaintext-only"');
    expect(dialog).toContain('href="' + path + '" download');
    const bytes = readFileSync(new URL(path, root));
    const parsed = readBotFile(bytes);
    if (!parsed.ok) throw new Error(parsed.reason);
    expect(parsed.file.name).toBe(names[i]);
    expect(parsed.file.job?.trim()).toBeTruthy();
    expect(parsed.file.job).not.toMatch(/\b(?:Maya|Eli|Jo|Somerville|4B|2A|3C)\b/);
    expect(JSON.parse(bytes.toString("utf8")).bot).toEqual({
      name: names[i],
      job: parsed.file.job,
    });
  }
});

it("#3632: every starter job has a prompt, example reply and matching importable bot", () => {
  const jobs = html.match(/<section\b[^>]*id="jobs"[\s\S]*?<\/section>/)![0];
  const panels = jobs.match(/<article\b[\s\S]*?<\/article>/g)!;
  expect(panels.map((panel) => /<h3>(.*?)<\/h3>/.exec(panel)?.[1])).toEqual([
    "Inbox triage",
    "Meeting prep",
    "Research",
    "Daily brief",
  ]);
  for (const panel of panels) {
    const name = /<h3>(.*?)<\/h3>/.exec(panel)![1]!;
    const slug = name.toLowerCase().replaceAll(" ", "-");
    expect(jobs).toContain(`aria-controls="job-${slug}"`);
    expect(jobs).toContain(`id="job-${slug}"`);
    expect(panel).toMatch(/<code\s*>[^<]+<\/code/);
    expect(panel).toContain("Copy prompt");
    expect(panel).toContain("Example reply");
    const path = `bots/${slug}.clawtrate-bot.json`;
    expect(panel).toContain(`href="${path}" download`);
    const file = readFileSync(new URL(path, root));
    const result = readBotFile(file);
    if (!result.ok) throw new Error(result.reason);
    expect(result.file.name).toBe(name);
    expect(result.file.job?.trim()).toBeTruthy();
    expect(JSON.parse(file.toString("utf8")).bot).toEqual({ name, job: result.file.job });
  }
});

it("#8152: every internal link and media file on the site resolves", () => {
  const origin = "https://clawtrate.dev";
  for (const path of readdirSync(root, { recursive: true, encoding: "utf8" })) {
    if (!path.endsWith(".html")) continue;
    const page = readFileSync(new URL(path, root), "utf8");
    for (const ref of [
      ...values(page, "href"),
      ...values(page, "src"),
      ...values(page, "srcset").flatMap((set) =>
        set.split(",").map((source) => source.trim().split(/\s+/)[0]!),
      ),
    ]) {
      // The release feed fills in the installer and release links at deploy time.
      if (ref.startsWith("__CLAWTRATE_")) continue;
      const url = new URL(ref, origin + "/" + path);
      if (url.origin !== origin) continue;
      if (url.pathname.endsWith("/")) url.pathname += "index.html";
      const file = new URL(url.pathname.slice(1), root);
      expect(existsSync(file), path + " " + ref).toBe(true);
      if (url.hash)
        expect(values(readFileSync(file, "utf8"), "id"), ref).toContain(url.hash.slice(1));
    }
  }
});

it("#8152: every marketplace task opens the matching example, job and importable file", () => {
  const market = new URL("marketplace/", root);
  const index = readFileSync(new URL("index.html", market), "utf8");
  const list = index.match(/<ul class="bot-list">([\s\S]*?)<\/ul>/)![1]!;
  const files = readdirSync(new URL("bots/", root)).filter((file) =>
    file.endsWith(".clawtrate-bot.json"),
  );
  const listings = list.match(/<li>[\s\S]*?<\/li>/g)!;
  expect(files).toHaveLength(7);
  expect(listings.map((listing) => values(listing, "href")[0]).sort()).toEqual(
    files.map((file) => file.replace(".clawtrate-bot.json", "/")).sort(),
  );
  for (const listing of listings) {
    const path = values(listing, "href")[0]!;
    const url = new URL(path, market);
    const page = readFileSync(new URL("index.html", url), "utf8");
    const task = listing.match(/<h2>([^<]+)<\/h2>/)![1]!;
    expect(page).toContain(`<h1>${task}</h1>`);
    const file = new URL(`bots/${path.slice(0, -1)}.clawtrate-bot.json`, root);
    const parsed = readBotFile(readFileSync(file));
    if (!parsed.ok) throw new Error(parsed.reason);
    const downloads = page.match(/<a\b[^>]*\sdownload\b[^>]*>/g)!;
    expect(downloads).toHaveLength(1);
    expect(new URL(values(downloads[0]!, "href")[0]!, url).href).toBe(file.href);
    const words = page.replace(/\s+/g, " ");
    expect(words).toContain(`${parsed.file.name} · Example reply`);
    expect(words).toMatch(/<code\s*>[^<]+<\/code\s*> <button [^>]*data-copy/);
    const job = words.match(/<section class="bot-job">.*?<p>([^<]+)<\/p>/)![1]!.trim();
    expect(job).toBe(parsed.file.job);
  }
});

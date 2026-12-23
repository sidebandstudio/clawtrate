// Check the use cases, setup instructions and links without running a bot.
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SITE = new URL("../site/", import.meta.url);
const HERE = new URL("use-cases/", SITE);
const page = readFileSync(new URL("index.html", HERE), "utf8");
const read = (path: string) => readFileSync(new URL(path, SITE), "utf8");

/** Every value of one attribute, in page order. */
const values = (html: string, name: string) =>
  [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((match) => match[1]!);

/** Where a link or picture of the page lands on the site, or null when it leaves the site. */
function onSite(ref: string): URL | null {
  if (/^[a-z]+:/.test(ref) || ref.startsWith("#")) return null;
  const url = new URL(ref.split("#")[0]!, HERE);
  return url.pathname.endsWith("/") ? new URL("index.html", url) : url;
}

describe("the use cases page (site/use-cases/index.html)", () => {
  const ids = values(page, "id");

  it("gives every id once", () => {
    expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
  });

  it("lands every link inside the page on something", () => {
    const inside = values(page, "href").filter((href) => href.startsWith("#"));
    expect(inside.length).toBeGreaterThan(0);
    expect(inside.filter((href) => !ids.includes(href.slice(1)))).toEqual([]);
  });

  it("names what each labelled part points at", () => {
    expect(values(page, "aria-labelledby").filter((id) => !ids.includes(id))).toEqual([]);
  });

  it("lands every link and picture on the site on a file", () => {
    const refs = [...values(page, "href"), ...values(page, "src")];
    const local = refs.map((ref) => [ref, onSite(ref)] as const).filter(([, url]) => url);
    expect(local.length).toBeGreaterThan(0);
    expect(local.filter(([, url]) => !existsSync(url!)).map(([ref]) => ref)).toEqual([]);
  });

  it("gives every use case a prompt and a way to see the result", () => {
    const samples = page.match(/<article class="field-prompt">[\s\S]*?<\/article>/g)!;
    expect(samples).toHaveLength(3);
    const home = read("index.html");
    for (const [i, story] of ["leasing", "bakery", "outreach"].entries()) {
      const sample = samples[i]!;
      expect(sample).toContain('href="../#' + story + '"');
      expect(values(home, "data-owner")).toContain(story);
    }
    const cases = page.match(/<section class="case"[\s\S]*?<\/section>/g)!;
    expect(cases.map((block) => values(block, "id")[0])).toEqual([
      "research",
      "routines",
      "coding",
      "home-server",
    ]);
    for (const block of cases) {
      expect(block).toMatch(/<details class="instructions">\s*<summary>\s*How to set it up/);
      expect(block).toMatch(/<ol>[\s\S]*?<li>[\s\S]*?<\/ol>/);
      expect(block).toMatch(/<figure\b[\s\S]*?class="mini-result [\s\S]*?<\/figure>/);
    }
    for (const block of [...samples, ...cases]) {
      expect(block).toMatch(/<code\s*>[^<]{25,}<\/code\s*>/);
      expect(block).toContain("data-copy");
      expect(block).toContain("Copy prompt");
    }
  });

  it("describes each illustration and keeps the avatars decorative", () => {
    const pictures = page.match(/<img\b[^>]*>/g)!;
    expect(pictures.length).toBeGreaterThan(0);
    for (const tag of pictures) {
      const alt = /\balt="([^"]*)"/.exec(tag)?.[1];
      if (
        tag.includes('class="face"') ||
        tag.includes('class="symbol"') ||
        tag.includes('class="mark-img ')
      ) {
        expect(alt, tag).toBe("");
      } else {
        expect(alt?.length, tag).toBeGreaterThan(12);
      }
      expect(values(tag, "width")).toHaveLength(1);
      expect(values(tag, "height")).toHaveLength(1);
    }
  });

  it("points at the Mac download page's Terminal commands", () => {
    expect(page).toContain('href="../download/mac/#terminal"');
    expect(read("download/mac/index.html")).toContain('id="terminal"');
  });

  it("keeps the details about working in a task behind short named summaries", () => {
    const extras = page.match(/<details name="inside">[\s\S]*?<\/details>/g)!;
    expect(extras).toHaveLength(4);
    const labels = extras.map((block) => {
      const title = /<summary>([\s\S]*?)<\/summary>/
        .exec(block)![1]!
        .replace(/<[^>]+>/g, "")
        .trim();
      expect(title.length).toBeGreaterThan(3);
      expect(title.length).toBeLessThanOrEqual(50);
      expect(block).toMatch(/<p>[\s\S]{20,}<\/p>/);
      return title;
    });
    expect(new Set(labels).size).toBe(labels.length);
  });

  it("says only what a released build does, and promises nothing to come (#1914)", () => {
    const words = page.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(words.match(/[^.>]*\b(?:coming|yet|soon|planned)\b[^.]*(?:\.|$)/gi) ?? []).toEqual([]);
  });

  it("holds no template token, so the Site workflow deploys it as written", () => {
    expect(page).not.toMatch(/__CLAWTRATE_[A-Z0-9_]+__/);
  });

  it("is linked with Docs in the bar and in the footer of the site's other pages", () => {
    const pages: [string, string, string][] = [
      ["index.html", "use-cases/", "docs/"],
      ["docs/index.html", "../use-cases/", "../docs/"],
      ["integrations/index.html", "../use-cases/", "../docs/"],
      ["pricing/index.html", "../use-cases/", "../docs/"],
      ["privacy/index.html", "../use-cases/", "../docs/"],
      ["download/mac/index.html", "../../use-cases/", "../../docs/"],
    ];
    for (const [path, link, docs] of pages) {
      const html = read(path);
      const bar = /<header\b[\s\S]*?<\/header>/.exec(html)![0];
      expect(values(bar, "href"), path).toEqual(expect.arrayContaining([link, docs]));
      expect(bar, path).toContain("Use cases");
      if (path !== "docs/index.html") {
        const foot = /<footer\b[\s\S]*?<\/footer>/.exec(html)![0];
        expect(values(foot, "href"), path).toContain(link);
      }
    }
  });
});

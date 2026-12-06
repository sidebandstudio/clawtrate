// The use cases page at clawtrate.dev/use-cases/ is one hand-kept page. These hold what its
// readers rely on: every link and picture on the site lands on a file, each picture shows in
// both themes with words for it, the install commands are the home page's, and the site's
// other pages link to it beside Docs.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SITE = new URL("../site/", import.meta.url);
const HERE = new URL("use-cases/", SITE);
const page = readFileSync(new URL("index.html", HERE), "utf8");
const read = (path: string) => readFileSync(new URL(path, SITE), "utf8");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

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

  /** The screens of the app, one img each, in page order. */
  const pictures = [...page.matchAll(/<img\b[^>]*>/g)]
    .map((match) => match[0])
    .filter((tag) => /\sclass="uc-shot\b/.test(tag));

  it("has each picture in both themes, and keeps no picture it doesn't show", () => {
    const shown = pictures.map((tag) => /\ssrc="([^"]*)"/.exec(tag)![1]!);
    expect(shown.length).toBeGreaterThan(0);
    const scenes = new Set(shown.map((src) => src.replace(/-(dark|light)\.webp$/, "")));
    for (const scene of scenes) {
      expect(shown, scene).toContain(`${scene}-dark.webp`);
      expect(shown, scene).toContain(`${scene}-light.webp`);
    }
    const kept = readdirSync(new URL("shots/", HERE)).map((file) => `shots/${file}`);
    expect(kept.filter((file) => !shown.includes(file))).toEqual([]);
  });

  it("describes every picture, and gives both themes the same words", () => {
    expect(pictures.length).toBeGreaterThan(0);
    const alt = (tag: string) => /\salt=(?:"([^"]*)"|'([^']*)')/.exec(tag)?.slice(1).join("");
    expect(pictures.filter((tag) => (alt(tag) ?? "").length < 12)).toEqual([]);
    for (let index = 0; index < pictures.length; index += 2)
      expect(alt(pictures[index]!)).toBe(alt(pictures[index + 1]!));
  });

  it("gives the home page's install commands", () => {
    const home = read("index.html");
    for (const command of [
      "brew install --cask sidebandstudio/tap/clawtrate",
      "curl -fsSL https://clawtrate.dev/install.sh | sh",
    ]) {
      expect(home).toContain(`<code>${command}</code>`);
      expect(page).toContain(`<code>${command}</code>`);
    }
  });

  it("gives each card one short grey line, and its longer words behind a named info control", () => {
    const list = /<ul class="uc-adds-list[^"]*">([\s\S]*?)<\/ul>/.exec(page)![1]!;
    const cards = [...list.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]!);
    expect(cards.length).toBeGreaterThan(0);
    const text = (html: string) =>
      html
        .replace(/<[^>]+>/g, "")
        .replace(/\s+/g, " ")
        .trim();
    for (const card of cards) {
      const title = text(/<h3>([\s\S]*?)<\/h3>/.exec(card)![1]!);
      const control = /<details class="uc-more">([\s\S]*?)<\/details>/.exec(card);
      expect(control, title).not.toBeNull();
      const lines = [...card.replace(control![0], "").matchAll(/<p>([\s\S]*?)<\/p>/g)];
      expect(lines.length, title).toBe(1);
      expect(text(lines[0]![1]!).length, title).toBeLessThanOrEqual(50);
      const summary = /<summary>([\s\S]*?)<\/summary>/.exec(control![1]!)![1]!;
      expect(text(/<span class="uc-sr">([\s\S]*?)<\/span>/.exec(summary)![1]!), title).toBe(
        `More about ${title[0]!.toLowerCase()}${title.slice(1)}`,
      );
      expect(text(control![1]!.split("</summary>")[1]!).length, title).toBeGreaterThan(12);
    }
  });

  it("draws nothing on the page in the warning's colour, since nothing on it is a fault", () => {
    expect(read("use-cases/use-cases.css")).not.toMatch(/--warn/);
  });

  it("says only what a released build does, and promises nothing to come (#1914)", () => {
    const words = page.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
    expect(words.match(/[^.>]*\b(?:coming|yet|soon|planned)\b[^.]*(?:\.|$)/gi) ?? []).toEqual([]);
  });

  it("holds no template token, so the Site workflow deploys it as written", () => {
    expect(page).not.toMatch(/__CLAWTRATE_[A-Z0-9_]+__/);
  });

  it("is linked beside Docs in the bar and the footer of the site's other pages", () => {
    const pages: [string, string, string][] = [
      ["index.html", "use-cases/", "docs/"],
      ["docs/index.html", "../use-cases/", "./"],
      ["download/mac/index.html", "../../use-cases/", "../../docs/"],
    ];
    for (const [path, link, docs] of pages) {
      const html = read(path);
      const bar = /<header\b[\s\S]*?<\/header>/.exec(html)![0];
      expect(bar, path).toMatch(
        new RegExp(`href="${escape(link)}">Use cases</a>\\s*<a href="${escape(docs)}"`),
      );
      if (path !== "docs/index.html") {
        const foot = /<footer\b[\s\S]*?<\/footer>/.exec(html)![0];
        expect(values(foot, "href"), path).toContain(link);
      }
    }
  });
});

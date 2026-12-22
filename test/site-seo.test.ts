// Technical SEO metadata, crawler files, structured data and 404 page checks
// for clawtrate.dev.
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sitemapXml } from "../apps/desktop/packaging/site-feed.ts";

const SITE = new URL("../site/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SITE), "utf8");

function metaContent(html: string, attr: "name" | "property", key: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
    const k = new RegExp(`\\s${attr}="${key}"`, "i");
    if (!k.test(tag)) continue;
    const content = /\scontent="([^"]*)"/i.exec(tag);
    if (content) return content[1]!;
  }
  return null;
}

function canonicalHref(html: string): string | null {
  for (const tag of html.match(/<link\b[^>]*>/gi) ?? []) {
    if (!/\srel="canonical"/i.test(tag)) continue;
    const href = /\shref="([^"]*)"/i.exec(tag);
    if (href) return href[1]!;
  }
  return null;
}

function jsonLdBlocks(html: string): unknown[] {
  return [...html.matchAll(/<script\s+type="application\/ld\+json">([\s\S]*?)<\/script>/gi)].map(
    (match) => JSON.parse(match[1]!) as unknown,
  );
}

describe("clawtrate.dev technical SEO metadata", () => {
  const PAGES = [
    ["index.html", "https://clawtrate.dev/"],
    ["integrations/index.html", "https://clawtrate.dev/integrations/"],
    ["pricing/index.html", "https://clawtrate.dev/pricing/"],
    ["use-cases/index.html", "https://clawtrate.dev/use-cases/"],
    ["privacy/index.html", "https://clawtrate.dev/privacy/"],
    ["docs/index.html", "https://clawtrate.dev/docs/"],
    ["download/mac/index.html", "https://clawtrate.dev/download/mac/"],
    ["download/windows/index.html", "https://clawtrate.dev/download/windows/"],
  ] as const;

  it.each(PAGES)(
    "%s defines title, description, absolute canonical, social tags and valid JSON-LD",
    (path, url) => {
      const html = read(path);
      const title = /<title>([^<]+)<\/title>/i.exec(html)?.[1]?.trim() ?? "";
      expect(title.length).toBeGreaterThan(10);

      const description = metaContent(html, "name", "description");
      expect(description, "meta description").toBeTruthy();
      expect(description!.length).toBeGreaterThanOrEqual(60);

      expect(canonicalHref(html)).toBe(url);
      expect(metaContent(html, "property", "og:url")).toBe(url);
      expect(metaContent(html, "name", "twitter:card")).toBe("summary_large_image");
      expect(metaContent(html, "name", "twitter:title")).toBeTruthy();
      expect(metaContent(html, "name", "twitter:description")).toBeTruthy();
      const image = metaContent(html, "property", "og:image");
      expect(image).toMatch(/^https:\/\/clawtrate\.dev\/(media\/)?social[\w-]*\.png$/);
      expect(metaContent(html, "name", "twitter:image")).toBe(image);
      expect(existsSync(new URL(new URL(image!).pathname.slice(1), SITE))).toBe(true);

      const blocks = jsonLdBlocks(html);
      expect(blocks.length).toBeGreaterThan(0);
    },
  );

  it("gives /download/ an absolute canonical pointing at /download/mac/", () => {
    expect(canonicalHref(read("download/index.html"))).toBe("https://clawtrate.dev/download/mac/");
  });

  it("keeps the home page FAQPage JSON-LD aligned with the visible FAQ questions", () => {
    const html = read("index.html");
    const faqSection = /<section id="faq"[\s\S]*?<\/section>/.exec(html)![0];
    const visibleQuestions = [...faqSection.matchAll(/<summary>([^<]+)<\/summary>/g)].map((m) =>
      m[1]!.trim(),
    );
    const graph = (jsonLdBlocks(html)[0] as { "@graph": Array<Record<string, unknown>> })["@graph"];
    const faq = graph.find((node) => node["@type"] === "FAQPage") as {
      mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }>;
    };
    expect(faq.mainEntity.map((item) => item.name)).toEqual(visibleQuestions);
    for (const item of faq.mainEntity) {
      expect(item.acceptedAnswer.text.length).toBeGreaterThan(20);
    }
  });

  it("fills Mac download SoftwareApplication version and releaseNotes from the release tokens", () => {
    const html = read("download/mac/index.html");
    const app = jsonLdBlocks(html)[0] as Record<string, unknown>;
    expect(app["@type"]).toBe("SoftwareApplication");
    expect(app.softwareVersion).toBe("__CLAWTRATE_BETA_VERSION__");
    expect(app.releaseNotes).toBe("__CLAWTRATE_RELEASE_PAGE__");
  });

  it("ships robots.txt pointing to the generated sitemap and disallowing update feeds", () => {
    const robots = read("robots.txt");
    expect(robots).toContain("User-agent: *");
    expect(robots).toContain("Allow: /");
    expect(robots).toContain("Disallow: /updates/");
    expect(robots).toContain("Sitemap: https://clawtrate.dev/sitemap.xml");
    // sitemap.xml is generated on deploy by apps/desktop/packaging/site-feed.ts.
    expect(existsSync(new URL("sitemap.xml", SITE))).toBe(false);
  });

  it("generates sitemap.xml for the indexable pages and omits /download/ and 404.html", () => {
    const xml = sitemapXml(fileURLToPath(SITE), "2026-12-14");
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]!);
    expect(locs).toEqual([
      "https://clawtrate.dev/",
      "https://clawtrate.dev/docs/",
      "https://clawtrate.dev/download/mac/",
      "https://clawtrate.dev/download/windows/",
      "https://clawtrate.dev/integrations/",
      "https://clawtrate.dev/pricing/",
      "https://clawtrate.dev/privacy/",
      "https://clawtrate.dev/use-cases/",
    ]);
  });

  it("ships llms.txt with current install commands and links to every main page", () => {
    const llms = read("llms.txt");
    expect(llms).toContain("brew install --cask sidebandstudio/tap/clawtrate");
    expect(llms).toContain("curl -fsSL https://clawtrate.dev/install.sh | sh");
    for (const [, url] of PAGES) expect(llms).toContain(url);
    expect(llms).toContain("https://github.com/sidebandstudio/clawtrate");
  });

  it("ships a noindex 404.html with root-relative assets and valid destinations", () => {
    const html = read("404.html");
    expect(metaContent(html, "name", "robots")).toContain("noindex");
    const refs = [
      ...[...html.matchAll(/\shref="([^"]+)"/g)].map((m) => m[1]!),
      ...[...html.matchAll(/\ssrc="([^"]+)"/g)].map((m) => m[1]!),
    ];
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) {
      if (ref.startsWith("https:")) continue;
      if (ref.startsWith("#")) {
        expect(html, ref).toContain(`id="${ref.slice(1)}"`);
        continue;
      }
      expect(ref.startsWith("/"), `${ref} must be root-relative for nested 404 URLs`).toBe(true);
      const local =
        ref === "/" ? "index.html" : ref.endsWith("/") ? `${ref.slice(1)}index.html` : ref.slice(1);
      expect(existsSync(new URL(local, SITE)), ref).toBe(true);
    }
  });

  it("explains a missing page and links home even without the illustration or scripts", () => {
    const main = /<main\b[^>]*>([\s\S]*?)<\/main>/.exec(read("404.html"))![1]!;
    const content = main.replace(/<svg\b[\s\S]*?<\/svg\s*>/g, "");
    const heading = /<h1\b[^>]*>([\s\S]*?)<\/h1>/.exec(content)![1]!;
    expect(heading.replace(/<[^>]+>/g, "")).toMatch(/404.*page not found/i);
    expect(content).toMatch(/<a\b[^>]*href="\/"[^>]*>\s*Back home\s*<\/a\s*>/i);
  });

  it("keeps the mobile hero image lighter than the desktop hero image", () => {
    const home = read("index.html");
    for (const theme of ["session", "session-day"]) {
      const file = "media/" + theme;
      expect(home).toContain(file + "-small.webp 800w");
      expect(home).toContain(file + ".webp 1402w");
      const mobile = statSync(new URL(file + "-small.webp", SITE)).size;
      const desktop = statSync(new URL(file + ".webp", SITE)).size;
      expect(mobile).toBeLessThan(desktop);
    }
  });
});

it("#3718: the iPhone policy names the providers, notification storage, removal and a contact", () => {
  const section =
    read("privacy/index.html").match(/<section id="iphone">([\s\S]+?)<\/section>/)?.[1] ?? "";
  const words = section.replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
  for (const detail of [
    "OpenAI",
    "Anthropic",
    "Keychain",
    "device token",
    "Forget this computer",
    "Apple Push Notification service",
    "identifiers for the run and the approval request",
    "sample bots",
  ])
    expect(words).toContain(detail);
  expect(section).toContain('href="https://sideband.studio/contact"');
});

it("#3641: the Mac guide, downloads and waitlist lead to the current privacy page", () => {
  const page = read("privacy/index.html");
  for (const [path, prefix] of [
    ["index.html", ""],
    ["use-cases/index.html", "../"],
    ["integrations/index.html", "../"],
    ["pricing/index.html", "../"],
    ["docs/index.html", "../"],
    ["download/mac/index.html", "../../"],
  ] as const) {
    expect(read(path).replace(/<\/a\s+>/g, "</a>"), path).toContain(
      `href="${prefix}privacy/">Privacy</a>`,
    );
  }
  expect(read("index.html")).toContain('id="waitlist" data-moved href="pricing/#waitlist"');
  const waitlist = read("pricing/index.html").match(
    /<section\b[^>]*id="waitlist"[\s\S]*?<\/section>/,
  )![0];
  expect(waitlist).toContain('href="../privacy/#waitlist"');
  expect(page).toContain('id="waitlist"');
  expect(page).toContain('href="../pricing/#waitlist"');
  expect(page.replace(/\s+/g, " ")).toContain("Remove me");
  for (const [, ref] of page.matchAll(/\s(?:href|src)="([^"]+)"/g)) {
    if (ref!.startsWith("https:")) continue;
    const url = new URL(ref!, new URL("privacy/index.html", SITE));
    if (url.pathname.endsWith("/")) url.pathname += "index.html";
    expect(existsSync(url), ref).toBe(true);
    if (url.hash) expect(readFileSync(url, "utf8"), ref).toContain(`id="${url.hash.slice(1)}"`);
  }
});

// Technical SEO metadata, crawler files, structured data and 404 page checks
// for clawtrate.dev.
import { existsSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sitemapXml } from "../apps/desktop/packaging/site-feed.ts";
import {
  CHATGPT_SETTINGS,
  CLAUDE_SETTINGS,
  GOOGLE_CONNECTIONS,
} from "../packages/ui/src/connections/connect-words.ts";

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
    ["marketplace/index.html", "https://clawtrate.dev/marketplace/"],
    ["marketplace/bakery/index.html", "https://clawtrate.dev/marketplace/bakery/"],
    ["marketplace/daily-brief/index.html", "https://clawtrate.dev/marketplace/daily-brief/"],
    ["marketplace/inbox-triage/index.html", "https://clawtrate.dev/marketplace/inbox-triage/"],
    ["marketplace/leasing/index.html", "https://clawtrate.dev/marketplace/leasing/"],
    ["marketplace/meeting-prep/index.html", "https://clawtrate.dev/marketplace/meeting-prep/"],
    ["marketplace/outreach/index.html", "https://clawtrate.dev/marketplace/outreach/"],
    ["marketplace/research/index.html", "https://clawtrate.dev/marketplace/research/"],
    ["pricing/index.html", "https://clawtrate.dev/pricing/"],
    ["use-cases/index.html", "https://clawtrate.dev/use-cases/"],
    ["privacy/index.html", "https://clawtrate.dev/privacy/"],
    ["docs/index.html", "https://clawtrate.dev/docs/"],
    ["download/mac/index.html", "https://clawtrate.dev/download/mac/"],
    ["download/windows/index.html", "https://clawtrate.dev/download/windows/"],
    ["download/linux/index.html", "https://clawtrate.dev/download/linux/"],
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

  it("#8152: the shared desktop and mobile menu on every page links to the marketplace", () => {
    for (const path of [...PAGES.map(([path]) => path), "404.html"]) {
      const menu = read(path).match(/<nav id="links"[^>]*>([\s\S]*?)<\/nav>/)![1]!;
      const href = menu.match(/<a href="([^"]+)"[^>]*>Marketplace<\/a/)![1]!;
      expect(new URL(href, "https://clawtrate.dev/" + path).href).toBe(
        "https://clawtrate.dev/marketplace/",
      );
    }
  });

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
    expect(locs).toEqual(PAGES.map(([, url]) => url).sort());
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

it("#5566: the privacy page says what happens with calendar data, and links to the settings the app names", () => {
  const section =
    read("privacy/index.html").match(/<section id="calendar">([\s\S]+?)<\/section>/)?.[1] ?? "";
  const words = section.replace(/<[^>]*>/g, "").replace(/\s+/g, " ");
  for (const detail of [
    "Every bot starts with no access",
    "Clawtrate reads only the main one.",
    "No Clawtrate server gets it.",
    "Anthropic",
    "OpenAI",
    "Only bots on Claude Code, Codex or OpenCode’s own paid models can read your calendar.",
    "We don’t sell your Google data, use it for ads or train AI with it.",
    "Clawtrate asks Google to end its own access",
    // Google asks for this sentence.
    "use and transfer of information received from Google APIs to any other app will adhere to the",
    "including the Limited Use requirements.",
  ])
    expect(words).toContain(detail);
  for (const link of [CLAUDE_SETTINGS, CHATGPT_SETTINGS, GOOGLE_CONNECTIONS])
    expect(section).toContain(`href="${link}"`);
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

const SERVICES = {
  slack: "Slack",
  discord: "Discord",
  gmail: "Gmail",
  calendar: "Google Calendar",
};

describe("#4796: services no released build has yet", () => {
  // The rule in public.css is the one list of what is still coming.
  const rule = /\.soon:not\(([^{]*)\)\s*\{\s*display: none;/.exec(read("public.css"))?.[1] ?? "";
  const coming = [...rule.matchAll(/data-service="([a-z]+)"/g)].map(
    (match) => match[1] as keyof typeof SERVICES,
  );
  const names = coming.map((service) => SERVICES[service]);
  const home = read("index.html");
  const integrations = read("integrations/index.html");
  const text = (html: string) => html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
  const labels = (html: string) =>
    [...html.matchAll(/<span class="soon" data-service="([a-z]+)">Coming soon<\/span>/g)].map(
      (match) => match[1],
    );
  const chat = coming.filter((service) => service === "slack" || service === "discord");

  it("#4796: each of the four names carries its own Coming soon", () => {
    expect(names).not.toEqual([]);
    const demo = /<section\s+id="demo"[\s\S]*?<\/section>/.exec(home)![0];
    const channels = /<section class="channels"[\s\S]*?<\/section>/.exec(home)![0];
    expect(labels(demo)).toEqual(expect.arrayContaining(chat));
    expect(labels(channels)).toEqual(expect.arrayContaining(chat));
    expect(labels(integrations)).toEqual(expect.arrayContaining(coming));
    // What is free on a Mac today is all that Pricing lists.
    for (const name of names) expect(text(read("pricing/index.html"))).not.toContain(name);
  });

  it("#4796: the home page's example opens on the Mac, which works today", () => {
    const tabs = /data-switch="task"[\s\S]*?data-key="([a-z]+)"/.exec(home);
    expect(tabs?.[1]).toBe("mac");
  });

  it("#4796: what a search result or a first line promises works today", () => {
    expect(names).not.toEqual([]);
    const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
    const first = [
      metaContent(home, "name", "description")!,
      metaContent(home, "property", "og:description")!,
      metaContent(home, "name", "twitter:description")!,
      JSON.stringify(jsonLdBlocks(home)),
      text(/<p class="standfirst">[\s\S]*?<\/p>/.exec(home)![0]),
      metaContent(integrations, "property", "og:title")!,
      metaContent(integrations, "property", "og:image:alt")!,
      readme.split("## Get started")[0]!,
    ].join("\n");
    for (const name of names) expect(first).not.toContain(name);
  });

  it("#4796: llms.txt and the integrations page say the same services are coming", () => {
    expect(names).not.toEqual([]);
    const list = new Intl.ListFormat("en-GB").format(names);
    expect(read("llms.txt")).toContain(`Coming soon: ${list}. No released build has them yet.`);
    expect(metaContent(integrations, "name", "description")).toContain(`${list} are coming soon.`);
  });

  it("#4796: the site keeps what Google's check of the app looks for", () => {
    expect(home).not.toMatch(/http-equiv="refresh"/i);
    expect(home).toContain('<a href="privacy/">Read about privacy</a>');
    const privacy = text(read("privacy/index.html"));
    expect(privacy).toContain("The owner will choose what each bot can read");
    expect(privacy).toContain("The person who connected the email account will review each send");
    expect(read("google880fdb09ef1dd331.html").trim()).toBe(
      "google-site-verification: google880fdb09ef1dd331.html",
    );
    for (const words of [
      "prepare Gmail drafts for one account you allow",
      "The account holder will approve each send on their paired device.",
      "read your calendar",
    ])
      expect(text(integrations)).toContain(words);
  });
});

// The theme is set in the page's head, before the stylesheet and the bundle, so a
// person who chose Light, Match the system on a light system, or a theme from the
// gallery, never sees a dark first frame. Both entries carry the same script, and
// their policy allows it.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";

const ENTRIES = ["src/renderer/index.html", "src/fixture/index.html"];
const read = (entry: string) => readFileSync(join(import.meta.dirname, "..", entry), "utf8");

/** The inline script right after the color-scheme meta tag, as the browser hashes it. */
function earlyScript(html: string): string {
  const match =
    /<meta name="color-scheme" content="dark" \/>\s*(?:<!--[^]*?-->\s*)?<script>([^]*?)<\/script>/.exec(
      html,
    );
  if (!match) throw new Error("no script follows the color-scheme meta tag");
  return match[1]!;
}

/** Run the script against a stand-in page and say what it set. */
function run(
  script: string,
  page: {
    search?: string;
    stored?: string | null;
    paint?: string | null;
    systemLight?: boolean;
    storageThrows?: boolean;
    /** The id of the app's second copy that the storage has, and the theme in that copy. */
    id?: string;
    copied?: { id: string; theme: string | null; paint: string | null } | null;
  },
) {
  const painted: Record<string, string> = {};
  const root = {
    dataset: {} as Record<string, string>,
    style: { setProperty: (name: string, value: string) => (painted[name] = value) },
  };
  const meta = { content: "dark" };
  runInNewContext(script, {
    URLSearchParams,
    location: { search: page.search ?? "" },
    localStorage: {
      getItem: (key: string) => {
        if (page.storageThrows) throw new Error("blocked");
        if (key === "clawtrate.theme") return page.stored ?? null;
        if (key === "clawtrate.draft-copy-id") return page.id ?? null;
        return key === "clawtrate.paint" ? (page.paint ?? null) : null;
      },
    },
    ...(page.copied !== undefined && {
      clawtrateHost: { copiedTheme: () => page.copied },
    }),
    matchMedia: (query: string) => ({
      matches: query === "(prefers-color-scheme: light)" && page.systemLight === true,
    }),
    document: {
      documentElement: root,
      querySelector: (selector: string) => (selector === 'meta[name="color-scheme"]' ? meta : null),
    },
  });
  return { theme: root.dataset.theme, scheme: meta.content, painted };
}

/** What the script set, without the colours when it painted none. */
function chosen(...args: Parameters<typeof run>) {
  const { painted, ...rest } = run(...args);
  return Object.keys(painted).length ? { ...rest, painted } : rest;
}

describe.each(ENTRIES)("%s", (entry) => {
  const html = read(entry);
  const script = earlyScript(html);

  it("allows only the early theme and the fixed page display by hash", () => {
    const hash = createHash("sha256").update(script).digest("base64");
    const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)![1]!;
    const scriptSrc = policy
      .split(";")
      .map((d) => d.trim())
      .find((d) => d.startsWith("script-src "));
    const display = read("../../packages/engine/pages/display.js").replaceAll("\r\n", "\n");
    const pageHash = createHash("sha256").update(display).digest("base64");
    expect(scriptSrc).toBe(`script-src 'self' 'sha256-${hash}' 'sha256-${pageHash}'`);
    expect(policy).toContain("worker-src 'self' blob:;");
    expect(html.match(/<script>/g)).toHaveLength(1);
  });

  it("is the same script in both entries", () => {
    expect(script).toBe(earlyScript(read(ENTRIES[0]!)));
  });

  it("applies the stored choice, and dark when there is none", () => {
    expect(chosen(script, { stored: "light" })).toEqual({ theme: "light", scheme: "light" });
    expect(chosen(script, { stored: "dark", systemLight: true })).toEqual({
      theme: "dark",
      scheme: "dark",
    });
    expect(chosen(script, { systemLight: true })).toEqual({ theme: "dark", scheme: "dark" });
    expect(chosen(script, { stored: "sepia", systemLight: true })).toEqual({
      theme: "dark",
      scheme: "dark",
    });
    expect(chosen(script, { stored: "light", storageThrows: true })).toEqual({
      theme: "dark",
      scheme: "dark",
    });
  });

  it("follows the system for Match the system", () => {
    expect(chosen(script, { stored: "system", systemLight: true })).toEqual({
      theme: "system",
      scheme: "light",
    });
    expect(chosen(script, { stored: "system" })).toEqual({ theme: "system", scheme: "dark" });
  });

  it("lets the address override the stored choice", () => {
    expect(chosen(script, { search: "?theme=light", stored: "dark" })).toEqual({
      theme: "light",
      scheme: "light",
    });
    expect(chosen(script, { search: "?scene=main&theme=dark", stored: "light" })).toEqual({
      theme: "dark",
      scheme: "dark",
    });
  });

  it("paints a chosen theme's colours for the appearance shown, and only colours", () => {
    const paint = JSON.stringify({
      light: { "--bg": "#f4f7fb", "--text": "#1b1d22" },
      dark: { "--bg": "#14202c", "bad name": "#000000", "--text": 12 },
    });
    expect(run(script, { stored: "light", paint }).painted).toEqual({
      "--bg": "#f4f7fb",
      "--text": "#1b1d22",
    });
    expect(run(script, { stored: "system", paint }).painted).toEqual({ "--bg": "#14202c" });
    expect(run(script, { stored: "system", paint, systemLight: true }).painted).toEqual({
      "--bg": "#f4f7fb",
      "--text": "#1b1d22",
    });
  });

  it("paints only a plain colour: no url(), var(), declarations or long strings from storage", () => {
    const paint = JSON.stringify({
      dark: {
        "--bg": "#14202c",
        "--bg-hover": "#ffffff0f",
        "--button-line": "transparent",
        "--bg-rail": "url(https://example.com/x.png)",
        "--bg-raised": "var(--bg)",
        "--text": "#fff; background: url(https://example.com/y)",
        "--text-muted": "#ffffff}",
        "--text-faint": `#${"a".repeat(300)}`,
        "--accent": "red",
        "--accent-on": "#FFFFFF",
      },
    });
    expect(run(script, { paint }).painted).toEqual({
      "--bg": "#14202c",
      "--bg-hover": "#ffffff0f",
      "--button-line": "transparent",
    });
  });

  it("#6863: paints the theme in the app's second copy only for another storage than it is of", () => {
    const colours = (bg: string) => JSON.stringify({ light: { "--bg": bg } });
    const copied = { id: "a", theme: "light", paint: colours("#f4f7fb") };
    const own = { stored: "light", paint: colours("#ffffff") };
    const [theirs, mine] = ["#f4f7fb", "#ffffff"].map((bg) => ({
      theme: "light",
      scheme: "light",
      painted: { "--bg": bg },
    }));
    // Emptied, or an old one that came back.
    expect(run(script, { copied })).toEqual(theirs);
    expect(run(script, { ...own, id: "b", copied })).toEqual(theirs);
    // The same one, one with a theme chosen since, and no theme in the copy.
    expect(run(script, { ...own, id: "a", copied })).toEqual(mine);
    expect(run(script, { ...own, copied })).toEqual(mine);
    expect(run(script, { ...own, id: "b", copied: null })).toEqual(mine);
    expect(run(script, { search: "?theme=dark", copied }).theme).toBe("dark");
  });

  it("paints nothing from colours it cannot read", () => {
    for (const paint of ["{not json", "null", "[]", JSON.stringify({ dark: "#000000" })]) {
      expect(chosen(script, { paint })).toEqual({ theme: "dark", scheme: "dark" });
    }
  });
});

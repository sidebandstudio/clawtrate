// The Windows download page, the /download/ index and the home page's download choices. The page
// is a template the site assembly fills from the Windows beta it serves (site-feed.ts).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fillWindowsPage, type WindowsBeta } from "../apps/desktop/packaging/site-feed.ts";

const SITE = new URL("../site/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SITE), "utf8");
const TEMPLATE = read("download/windows/index.html");
const BETA: WindowsBeta = {
  tag: "v0.3.0",
  url: "https://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/Clawtrate-0.3.0-win-x64.exe",
  size: 113_258_536,
  sha256: "e".repeat(64),
  trial: {
    run: "https://github.com/sidebandstudio/clawtrate/actions/runs/202/attempts/1",
    commit: "c".repeat(40),
  },
};
/** The page's words, without its markup. */
const words = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>|<svg[\s\S]*?<\/svg\s*>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

describe("the Windows download page", () => {
  it("#4005: says plainly it is an unsigned beta and what Windows shows the first time it runs", () => {
    const text = words(TEMPLATE);
    expect(text).toContain("An early beta that isn't signed yet.");
    expect(text).toContain("An unsigned beta");
    expect(text).toContain("The installer has no publisher signature yet");
    expect(text).toContain(
      'Microsoft Defender SmartScreen shows "Windows protected your PC" and names an unknown publisher. Choose More info , then Run anyway .',
    );
    expect(text).toContain("Your browser may say the file isn't commonly downloaded.");
    expect(TEMPLATE).toContain(
      '<link rel="canonical" href="https://clawtrate.dev/download/windows/" />',
    );
  });

  it("#4005: names the installer only inside the parts kept when there is one", () => {
    const outside = TEMPLATE.replace(
      /<!-- windows-installer -->[\s\S]*?<!-- \/windows-installer -->/g,
      "",
    );
    expect(outside).not.toMatch(/__CLAWTRATE_[A-Z0-9_]+__|\.exe/);
    expect(TEMPLATE.match(/href="__CLAWTRATE_WINDOWS_INSTALLER__"/g)).toHaveLength(1);
    expect(TEMPLATE).toMatch(/<!-- windows-none -->[\s\S]*?<!-- \/windows-none -->/);
  });

  it("#4005: the assembled page offers the Windows beta's installer, version, release page and SHA-256", () => {
    const page = fillWindowsPage(TEMPLATE, BETA);
    expect(page).not.toMatch(/__CLAWTRATE_|windows-installer|windows-none/);
    expect(page).toContain(`href="${BETA.url}"`);
    expect(page).toContain(
      'href="https://github.com/sidebandstudio/clawtrate/releases/tag/v0.3.0"',
    );
    const text = words(page);
    expect(text).toContain("Windows beta 0.3.0");
    expect(text).toContain("The installer is 113 MB.");
    expect(text).toContain(`SHA-256 ${BETA.sha256}`);
    expect(text).toContain(
      "gh attestation verify Clawtrate-0.3.0-win-x64.exe --repo sidebandstudio/clawtrate",
    );
    expect(text).not.toContain("No Windows installer is published right now.");
  });

  it("#4005: with no Windows beta the page says so, names no installer, and still deploys", () => {
    const page = fillWindowsPage(TEMPLATE, null);
    expect(page).not.toMatch(/__CLAWTRATE_|windows-installer|windows-none|\.exe/);
    const text = words(page);
    expect(text).toContain("No Windows installer is published right now.");
    expect(text).toContain("An unsigned beta");
    expect(text).not.toContain("Check the installer");
  });
});

describe("the ways to the Windows page", () => {
  it("#5950: both guides explain what survives uninstalling only when a Windows installer is available", () => {
    for (const template of [read("docs/index.html"), TEMPLATE]) {
      const available = words(fillWindowsPage(template, BETA));
      expect(available).toContain("leaves your local bots and chats on this PC");
      expect(available).toContain("reappear when you reinstall");
      expect(available).toContain("each bot's memory and files");
      expect(available).toContain("open %APPDATA%\\Clawtrate in File Explorer after uninstalling");
      expect(available).toContain("delete only the engine folder");
      expect(words(fillWindowsPage(template, null))).not.toMatch(
        /Uninstalling Clawtrate on Windows|%APPDATA%|delete only the engine folder/,
      );
    }
  });

  it("#4005: the install guide offers the Windows beta only when the download page has an installer", () => {
    const guide = read("docs/index.html");
    const link = 'href="../download/windows/"';
    const available = fillWindowsPage(guide, BETA);
    expect(available).toContain(link);
    expect(words(available)).toContain("It isn't signed yet");
    const waiting = fillWindowsPage(guide, null);
    expect(waiting.includes(link)).toBe(false);
    expect(words(waiting)).not.toContain("early Windows beta");
    expect(waiting.includes('href="#iphone-beta"')).toBe(true);
  });

  it("#8991: the guide says how to start, update and fix things on Windows only when there is an installer", () => {
    const guide = read("docs/index.html");
    const available = fillWindowsPage(guide, BETA);
    const text = words(available);
    for (const said of [
      "Start on Windows",
      "Open PowerShell from the Start menu, paste the command and press Enter.",
      "Do the same if your proxy asks for a name and password.",
      "winget upgrade Anthropic.ClaudeCode",
      "PowerShell says that your company blocks scripts",
    ]) {
      expect(text, said).toContain(said);
      expect(words(fillWindowsPage(guide, null)), said).not.toContain(said);
    }
    // Either way the chapters list has each section the page has, and no link goes nowhere.
    for (const page of [available, fillWindowsPage(guide, null)]) {
      const ids = new Set([...page.matchAll(/\sid="([^"]+)"/g)].map((match) => match[1]!));
      const inside = [...page.matchAll(/\shref="#([^"]+)"/g)].map((match) => match[1]!);
      expect(inside.filter((id) => !ids.has(id))).toEqual([]);
      const rail = /<nav\b[^>]*\bid="rail"[\s\S]*?<\/nav>/.exec(page)![0];
      expect(rail.includes('href="#start-windows"')).toBe(page === available);
    }
  });

  it("#8991: the Windows page says that Claude Code or Codex is set up before the first task", () => {
    expect(words(TEMPLATE)).toContain(
      "Set up Claude Code or Codex. Clawtrate shows the command that installs it, then you sign in.",
    );
  });

  /** Where /download/ sends a browser reporting `userAgent`. */
  function sent(userAgent: string): string {
    const html = read("download/index.html");
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    let to = "";
    new Function("location", "navigator", script)(
      { replace: (url: string) => (to = url) },
      { userAgent },
    );
    return to;
  }

  it("#4005: /download/ sends a visitor on Windows to the Windows page and others to the Mac page", () => {
    expect(sent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36")).toBe("windows/");
    expect(sent("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15")).toBe(
      "mac/",
    );
    expect(sent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)")).toBe("mac/");
    const html = read("download/index.html");
    expect(html).toContain(
      '<noscript><meta http-equiv="refresh" content="0; url=mac/" /></noscript>',
    );
    expect(html).toContain('href="windows/"');
  });

  it("#4005: the home page offers the Windows beta beside the Mac download, at the top and the end", () => {
    const home = read("index.html");
    const hero = home.slice(
      home.indexOf('<div class="actions">'),
      home.indexOf('<div class="notes">'),
    );
    expect(hero).toContain('href="download/mac/"');
    expect(hero).toMatch(/href="download\/windows\/"[\s\S]*Windows beta<\/a/);
    const end = home.slice(home.indexOf('<section id="get" class="closeout">'));
    expect(end.slice(0, end.indexOf("</section>"))).toMatch(
      /href="download\/windows\/"[\s\S]*Windows beta<\/a/,
    );
  });
});

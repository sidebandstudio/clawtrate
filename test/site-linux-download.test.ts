// The Linux download page and the /download/ index's way to it. The page is a template the site
// assembly fills with the Linux beta it serves, or with none (site-feed.ts).

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fillLinuxPage, type LinuxBeta } from "../apps/desktop/packaging/site-feed.ts";

/** What the page takes of a served Linux beta: its tag and packages, not its trial. */
type PageBeta = Omit<LinuxBeta, "trial">;

const SITE = new URL("../site/", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, SITE), "utf8");
const TEMPLATE = read("download/linux/index.html");
const deb = (architecture: string, digit: string) => {
  const name = `Clawtrate-0.3.0-linux-${architecture}.deb`;
  const url = `https://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/${name}`;
  return { name, url, size: 104_368_210, sha256: digit.repeat(64) };
};
const BETA: PageBeta = {
  tag: "v0.3.0",
  packages: { amd64: deb("amd64", "a"), arm64: deb("arm64", "b") },
};
/** The page's words, without its markup: a word set off in a sentence keeps its place in it. */
const words = (html: string) =>
  html
    .replace(/<script[\s\S]*?<\/script>|<svg[\s\S]*?<\/svg\s*>/g, " ")
    .replace(/<\/?(?:a|b|code)\b[^>]*>/g, "")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ");

describe("the Linux download page", () => {
  it("#6985: with no Linux build, says so plainly and how to keep your bots on a Linux computer meanwhile", () => {
    const page = fillLinuxPage(TEMPLATE, null);
    expect(page).not.toMatch(/__CLAWTRATE_|linux-package|linux-none|\.deb|apt install|attestation/);
    const text = words(page);
    expect(text).toContain(
      "There's no Linux app yet. Your bots can still live on a Linux computer, and you use them from Clawtrate on a Mac or an iPhone.",
    );
    expect(text).toContain(
      "Add the computer. In Clawtrate on your Mac, open Settings → Computers → Add computer and choose Over SSH. Enter the name you use with ssh, then follow the steps to start the engine there.",
    );
    expect(text).toContain(
      "Give your bot a job. When you make it, choose the Linux computer under Machine on the Runs on step.",
    );
    // A computer added over SSH makes a phone's code only through Tailscale there.
    expect(text).toContain(
      "Use it on your iPhone. This needs Tailscale, signed in on the Linux computer and your iPhone. On the Linux computer's page in Settings → Computers, choose Make a code. Then tap Scan a setup code in Clawtrate on your iPhone.",
    );
    expect(text).not.toMatch(/Download for Linux|Check the package|Ubuntu|Debian/);
    // The header's Download goes to the Mac page, as on the home page and the guide, not back here.
    expect(page.match(/class="pill navget"/g)).toHaveLength(1);
    expect(page).toContain(
      '<a href="../../download/mac/" class="pill navget">Download for Mac</a>',
    );
    expect(page).not.toContain('href="../../download/linux/"');
    expect(page).toContain('href="../mac/"');
    expect(page).toContain('href="https://testflight.apple.com/join/eHGeScRV"');
    expect(TEMPLATE).toContain(
      '<link rel="canonical" href="https://clawtrate.dev/download/linux/" />',
    );
  });

  it("#6985: every link to the Mac page names the Mac, with a Linux build or without", () => {
    for (const beta of [null, BETA]) {
      const page = fillLinuxPage(TEMPLATE, beta);
      const toMac = [
        ...page.matchAll(
          /<a\b[^>]*href="(?:\.\.\/\.\.\/download\/)?(?:\.\.\/)?mac\/[^"]*"[^>]*>([\s\S]*?)<\/a\s*>/g,
        ),
      ];
      expect(toMac.length, String(beta?.tag)).toBeGreaterThanOrEqual(3);
      for (const [link, label] of toMac) expect(words(label!).trim(), link).toMatch(/\bMac\b/);
    }
    const footer = words(fillLinuxPage(TEMPLATE, null).split("<footer")[1]!);
    expect(footer).toContain("Install on a Mac in Terminal");
    expect(footer).not.toContain("Install in Terminal");
  });

  it("#6985: sends a reader to the guide's own account of another machine", () => {
    const page = fillLinuxPage(TEMPLATE, null);
    const guide = read("docs/index.html");
    expect(page).toContain('href="../../docs/#other-machines"');
    expect(guide).toContain('id="other-machines"');
    // The guide says the same of a computer added over SSH and of a bot's place.
    const other = words(guide.split('id="other-machines"')[1]!.split("</section>")[0]!);
    expect(other).toContain("choose Over SSH and enter its name");
    expect(other).toContain("follow the steps to start the engine there");
    expect(other).toContain("choose where it lives under Machine on the Runs on step");
    expect(page).toContain('href="../../integrations/#platforms"');
    expect(read("integrations/index.html")).toContain('id="platforms"');
  });

  it("#6985: names a package only inside the parts kept when there is one", () => {
    const outside = TEMPLATE.replace(/<!-- linux-package -->[\s\S]*?<!-- \/linux-package -->/g, "");
    expect(outside).not.toMatch(/__CLAWTRATE_[A-Z0-9_]+__|\.deb|apt install|attestation/);
    expect(TEMPLATE.match(/href="__CLAWTRATE_LINUX_AMD64_DEB__"/g)).toHaveLength(1);
    expect(TEMPLATE.match(/href="__CLAWTRATE_LINUX_ARM64_DEB__"/g)).toHaveLength(1);
    expect(TEMPLATE).toMatch(/<!-- linux-none -->[\s\S]*?<!-- \/linux-none -->/);
  });

  it("#6985: with a Linux build, offers both packages, and the attestation check before the apt line", () => {
    const page = fillLinuxPage(TEMPLATE, BETA);
    expect(page).not.toMatch(/__CLAWTRATE_|linux-package|linux-none/);
    expect(page.match(/class="pill navget"/g)).toHaveLength(1);
    expect(page).toContain('<a href="../../download/linux/" class="pill navget">Download</a>');
    expect(page).toContain(`href="${BETA.packages.amd64.url}"`);
    expect(page).toContain(`href="${BETA.packages.arm64.url}"`);
    expect(page).toContain(
      'href="https://github.com/sidebandstudio/clawtrate/releases/tag/v0.3.0"',
    );
    const text = words(page);
    expect(text).toContain(
      "Free and open source for Ubuntu 22.04 or later and Debian 12 or later. An early beta.",
    );
    expect(text).toContain("Download for Linux");
    expect(text).toContain("For PCs with an Intel or AMD processor. The package is 104 MB.");
    expect(text).toContain("Have an ARM computer? Download this version.");
    expect(text).toContain("Linux beta 0.3.0");
    for (const architecture of ["amd64", "arm64"] as const) {
      const { name, sha256 } = BETA.packages[architecture];
      expect(text).toContain(`sudo apt install ./${name}`);
      expect(text).toContain(`gh attestation verify ${name} --repo sidebandstudio/clawtrate`);
      expect(text).toContain(`${architecture} SHA-256 ${sha256}`);
    }
    // The check says to run it before you install, so it comes first.
    expect(text).toContain(
      "GitHub keeps a record of the build that made each package. Check yours with the GitHub CLI before you install it.",
    );
    expect(page.indexOf('id="check"')).toBeLessThan(page.indexOf('id="install"'));
    expect(text.lastIndexOf("gh attestation verify")).toBeLessThan(
      text.indexOf("sudo apt install"),
    );
    // sudo asks for the password, not apt.
    expect(text).toContain(
      "In Terminal, go to the folder you saved the package in and run its line. Enter your password when asked, and apt adds Clawtrate to your apps.",
    );
    expect(text).not.toContain("There's no Linux app yet.");
    expect(text).not.toContain("Bots on a Linux computer");
  });

  it("#6985: refuses a package whose name isn't plain, so a copied command runs only what it says", () => {
    const withAmd64 = (change: Partial<LinuxBeta["packages"]["amd64"]>): PageBeta => ({
      ...BETA,
      packages: { ...BETA.packages, amd64: { ...BETA.packages.amd64, ...change } },
    });
    const folder = "https://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/";
    for (const name of [
      "Clawtrate 0.3.0.deb",
      "Clawtrate-$(id).deb",
      "Clawtrate-`id`.deb",
      "Clawtrate-0.3.0;id.deb",
      "Clawtrate-'0.3.0'.deb",
      'Clawtrate-"0.3.0".deb',
      "Clawtrate-0.3.0|id.deb",
      "Clawtrate-0.3.0&id.deb",
      "Clawtrate-<x>.deb",
      "Clawtrate-*.deb",
      "Clawtrate-0.3.0.deb\nid",
      "../Clawtrate-0.3.0.deb",
      "-Clawtrate-0.3.0.deb",
      ".Clawtrate-0.3.0.deb",
      "+Clawtrate-0.3.0.deb",
      "Clawtrate-0.3.0.AppImage",
      "",
    ]) {
      const beta = withAmd64({ name, url: `${folder}${name}` });
      expect(() => fillLinuxPage(TEMPLATE, beta), name).toThrow(
        `The Linux page can't offer v0.3.0: the amd64 package's name ${JSON.stringify(name)} is not plain.`,
      );
    }
    // Plain names pass: the release's own, and one with a plus sign or an underscore.
    for (const name of ["Clawtrate-0.3.0-linux-amd64.deb", "clawtrate_0.3.0+1_amd64.deb"])
      expect(fillLinuxPage(TEMPLATE, withAmd64({ name, url: `${folder}${name}` }))).toContain(
        `./${name}</span>`,
      );
  });

  it("#6985: refuses a package that isn't the release's own download, or whose digest, size or tag is off", () => {
    const { name } = BETA.packages.amd64;
    const withAmd64 = (change: Partial<LinuxBeta["packages"]["amd64"]>): PageBeta => ({
      ...BETA,
      packages: { ...BETA.packages, amd64: { ...BETA.packages.amd64, ...change } },
    });
    const refused = (beta: PageBeta, why: string) =>
      expect(() => fillLinuxPage(TEMPLATE, beta), why).toThrow(why);
    for (const url of [
      `https://example.com/releases/download/v0.3.0/${name}`,
      `https://github.com/someone/clawtrate/releases/download/v0.3.0/${name}`,
      `https://github.com/sidebandstudio/clawtrate/releases/download/v0.2.9/${name}`,
      `http://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/${name}`,
      `https://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/other.deb`,
      `https://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/${name}?x=1`,
    ])
      refused(
        withAmd64({ url }),
        `the amd64 package is not at https://github.com/sidebandstudio/clawtrate/releases/download/v0.3.0/${name}.`,
      );
    for (const sha256 of ["A".repeat(64), "a".repeat(63), `${"a".repeat(63)}g`])
      refused(withAmd64({ sha256 }), "the amd64 package's SHA-256 is not 64 lowercase hex digits.");
    for (const size of [0, -1, 1.5, Number.NaN])
      refused(withAmd64({ size }), "the amd64 package's size is not a number of bytes.");
    for (const tag of ["0.3.0", "v0.3.0 x", "v$(id)"])
      expect(() => fillLinuxPage(TEMPLATE, { ...BETA, tag }), tag).toThrow(
        `${JSON.stringify(tag)} is not a beta's tag.`,
      );
  });
});

describe("the way to the Linux page", () => {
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

  it("#6985: /download/ sends a browser on Linux to the Linux page, and one on Android, ChromeOS, Windows or a Mac where it went before", () => {
    for (const linux of [
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
      "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
      "Mozilla/5.0 (X11; Linux aarch64; rv:146.0) Gecko/20100101 Firefox/146.0",
    ])
      expect(sent(linux), linux).toBe("linux/");
    for (const [agent, page] of [
      [
        "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36",
        "mac/",
      ],
      ["Mozilla/5.0 (Android 15; Mobile; rv:146.0) Gecko/146.0 Firefox/146.0", "mac/"],
      [
        "Mozilla/5.0 (X11; CrOS x86_64 16433.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
        "mac/",
      ],
      ["Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36", "windows/"],
      ["Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15", "mac/"],
      ["Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", "mac/"],
    ])
      expect(sent(agent!), agent).toBe(page);
    const html = read("download/index.html");
    expect(html).toContain('href="linux/"');
    // Without scripts it still opens the Mac page.
    expect(html).toContain(
      '<noscript><meta http-equiv="refresh" content="0; url=mac/" /></noscript>',
    );
  });
});

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runPiped, standIns } from "./install-stand-ins.ts";

const script = readFileSync(new URL("../site/install.sh", import.meta.url), "utf8");
const site = new URL("../site/", import.meta.url);
const page = readFileSync(new URL("download/mac/index.html", site), "utf8");
const BREW = "brew install --cask sidebandstudio/tap/clawtrate";
const CURL = "curl -fsSL https://clawtrate.dev/install.sh | sh";

describe("the install commands on the Mac download page", () => {
  it("offers Homebrew and curl from both Terminal links on the home page", () => {
    const home = readFileSync(new URL("index.html", site), "utf8");
    expect(home.match(/href="download\/mac\/#terminal"/g)).toHaveLength(2);
    const install = /<section\b[^>]*id="terminal"[\s\S]*?<\/section>/.exec(page)![0];
    const commands = [...install.matchAll(/<code\s*>([^<]*)<\/code\s*>/g)];
    expect(commands.map((match) => match[1])).toEqual([BREW, CURL]);
    for (const slug of ["brew", "curl"]) {
      expect(install).toContain('aria-controls="install-' + slug + '"');
      expect(install).toContain('id="install-' + slug + '"');
    }
    expect(install.match(/\bdata-copy\b/g)).toHaveLength(2);
  });

  it("shows install.sh's own command, and not the old one or its note", () => {
    expect(script.match(/^# +(curl -fsSL .+)$/m)?.[1]).toBe(CURL);
    expect(page).not.toContain("mktemp");
    expect(page).not.toContain("cmd-note");
    expect(page).not.toContain("It downloads the installer whole before running it");
  });
});

// Every tool install.sh's main uses, as a stand-in that only records that it ran.
const TOOLS = (
  "uname id sysctl curl shasum osascript zipinfo unzip cmp ditto find readlink file " +
  "plutil codesign spctl stat mktemp mkdir rmdir rm mv ls sed awk grep sort uniq wc cat tr head"
).split(" ");

describe("install.sh piped into sh", () => {
  it("runs nothing and fails when the download is cut off anywhere", () => {
    const root = mkdtempSync(join(tmpdir(), "clawtrate-pipe-"));
    try {
      const ran = join(root, "ran");
      for (const tool of TOOLS)
        writeFileSync(join(root, tool), `#!/bin/sh\n: >"${ran}"\nexit 1\n`, { mode: 0o700 });
      const lines = script.split("\n");
      const lastLine = lines.lastIndexOf("main 'clawtrate-installer-complete'");
      expect(lastLine).toBeGreaterThan(0);
      const beforeMain = lines.slice(0, lastLine).join("\n");
      const cuts = [
        // Past the trap on its third line, every cut must fail. A cut within the
        // first two lines, the shebang and a comment, can only run nothing.
        ...lines
          .map((_, index) => lines.slice(0, index).join("\n"))
          .filter((_, i) => i >= 3 && i <= lastLine),
        beforeMain,
        `${beforeMain}\nmain`,
        `${beforeMain}\nmain 'clawtrate-installer-com`,
        `${beforeMain}\nmain 'clawtrate-installer-complete`,
      ];
      for (const prefix of cuts) {
        const result = spawnSync("/bin/sh", [], {
          input: prefix,
          env: { PATH: root, HOME: root },
        });
        expect(result.status, `cut at ${prefix.length} bytes`).not.toBe(0);
        expect(existsSync(ran), `cut at ${prefix.length} bytes ran a tool`).toBe(false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
    // One run of sh for each line of the script.
  }, 60_000);
});

// Betas have three numbers from 0.2.0 on; the dated ones before them still install.
describe.skipIf(process.platform !== "darwin")("install.sh and the beta's version", () => {
  it.each(["0.2.0", "0.2.10", "0.1.1-beta.20261211.5"])("installs %s", async (version) => {
    const s = await standIns(version);
    try {
      const run = await runPiped("/bin/sh", s.env);
      expect(run.stderr).toBe("");
      expect(run.stdout).toContain(`Latest beta: Clawtrate ${version} for `);
      expect(run.stdout).toContain(
        `Installed Clawtrate ${version} in ${s.applications}/Clawtrate.app.`,
      );
      expect(run.status).toBe(0);
    } finally {
      await s.close();
    }
  });

  it.each(["0.2", "0.2.01", "0.2.0-beta.1", "0.2.0-beta.20260230.1"])(
    "refuses a feed naming %s",
    async (version) => {
      const s = await standIns(version);
      try {
        const run = await runPiped("/bin/sh", s.env);
        expect(run.status).not.toBe(0);
        expect(existsSync(join(s.applications, "Clawtrate.app"))).toBe(false);
      } finally {
        await s.close();
      }
    },
  );
});

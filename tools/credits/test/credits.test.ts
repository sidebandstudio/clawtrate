// Guards Clawtrate's official crediting and third-party notices pipeline:
// 1. Every generated file (CREDITS.md, THIRD_PARTY_NOTICES.md, desktop and engine notices, UI
//    module, and iPhone licenses) matches tools/credits/src/generate.ts byte for byte.
// 2. Every tracked file that carries a third-party copyright notice or external "ported from"
//    header is listed in tools/credits/manual.json, and every listed file exists.
// 3. Embedded font OFL 1.1 notices ship on desktop, web, iPhone, and clawtrate.dev.
// 4. Generated public notice files carry no raw contact email addresses.
// 5. README.md and the website footers link to credits, notices, and the font license.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LIBATOMIC_VERSION } from "../../../apps/desktop/packaging/engine-pins.ts";
import {
  buildDesktopNotices,
  buildEngineNotices,
  DESKTOP_FONT_PACKAGES,
  engineWorkspaces,
  generateAll,
  MOBILE_FONT_PACKAGES,
  readManual,
  REPO_ROOT,
} from "../src/generate.ts";

const EMAIL_IN_GENERATED = /[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;

const GENERATED_EXEMPT = new Set([
  "apps/desktop/src/renderer/public/third-party-notices.txt",
  "apps/mobile/src/font-licenses.ts",
  "packages/ui/src/credits-notices.ts",
  "tools/credits/test/credits.test.ts",
  "tools/credits/src/generate.ts",
  "apps/mobile/test/licenses.test.ts",
]);

function trackedFiles(...paths: string[]): string[] {
  const out = execFileSync("git", ["ls-files", "-z", "--", ...paths], {
    cwd: REPO_ROOT,
    encoding: "utf8",
  });
  return out.split("\0").filter(Boolean);
}

describe("official credits and third-party notices", () => {
  const generated = generateAll(REPO_ROOT);

  it("keeps every generated credits and notices file in sync with pnpm credits:build", () => {
    for (const [relPath, expected] of Object.entries(generated)) {
      const fullPath = join(REPO_ROOT, relPath);
      expect(existsSync(fullPath), `${relPath} exists; run pnpm credits:build`).toBe(true);
      const actual = readFileSync(fullPath, "utf8");
      expect(actual, `${relPath} is out of date; run pnpm credits:build`).toBe(expected);
    }
  });

  it("gives the engine notices for every runtime package of it and the workspace packages it bundles", () => {
    expect(engineWorkspaces(REPO_ROOT).sort()).toEqual(
      ["packages/agents", "packages/engine", "packages/import"].sort(),
    );
    const shipped = new Set(
      buildEngineNotices(REPO_ROOT).flatMap((notice) =>
        (notice.packages ?? []).map((label) => label.slice(0, label.lastIndexOf(" "))),
      ),
    );
    for (const dir of engineWorkspaces(REPO_ROOT)) {
      const pkg = JSON.parse(readFileSync(join(REPO_ROOT, dir, "package.json"), "utf8")) as {
        dependencies?: Record<string, string>;
      };
      for (const [name, spec] of Object.entries(pkg.dependencies ?? {}))
        if (!spec.startsWith("workspace:")) expect(shipped.has(name), `${dir}: ${name}`).toBe(true);
    }
    // A saved React page embeds the renderer. UI-only libraries stay out.
    for (const name of ["react", "react-dom", "linkedom", "sucrase"])
      expect(shipped.has(name)).toBe(true);
    expect(shipped.has("pdfjs-dist")).toBe(false);
    const desktop = generated["apps/desktop/src/renderer/public/third-party-notices.txt"];
    expect(desktop).toContain("linkedom ");
    expect(desktop).toContain("sucrase ");
    const engine = generated["packages/engine/third-party-notices.txt"];
    expect(engine).toContain("croner 10.0.1");
    expect(engine).toContain("packages/engine/src/mac/driver.ts");
    expect(desktop).toContain("Cua Driver (ported code)");
    expect(engine).not.toContain("Cua Driver (ported code)");
    expect(engine).not.toContain("apps/desktop/packaging/");
    expect(desktop).not.toContain("apps/desktop/packaging/mac/engine-host.m");
  });

  it("ships a notice for every package version Vite bundles into engine.mjs", async () => {
    // Capture Vite's module ids for the embedded page bundles as well as the engine itself.
    const vite = createRequire(join(REPO_ROOT, "packages/engine/package.json")).resolve("vite");
    type Output = { output: { moduleIds?: string[] }[] };
    const modules = new Set<string>();
    vi.doMock(vite, async (importOriginal) => {
      const { build } = await importOriginal<{
        build(options: unknown): Promise<Output | Output[]>;
      }>();
      return {
        async build(options: unknown) {
          const result = await build(options);
          for (const { output } of [result].flat())
            for (const chunk of output) for (const id of chunk.moduleIds ?? []) modules.add(id);
          return result;
        },
      };
    });
    const { buildEngine } = await import("../../../packages/engine/scripts/build.ts");
    vi.doUnmock(vite);
    await buildEngine(tempDir("notices-engine-"), undefined);
    const shipped = new Set(
      buildEngineNotices(REPO_ROOT).flatMap((notice) => notice.packages ?? []),
    );
    const dirs = new Set<string>();
    for (const id of modules) {
      const dir = id.replaceAll("\\", "/").match(/^.*\/node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
      if (dir) dirs.add(dir);
    }
    const bundled = new Set<string>();
    for (const dir of dirs) {
      const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
      bundled.add(`${pkg.name} ${pkg.version}`);
    }
    expect([...bundled]).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^croner /),
        expect.stringMatching(/^scheduler /),
      ]),
    );
    expect([...bundled].filter((label) => !shipped.has(label))).toEqual([]);
  }, 120_000);

  it("links libatomic to the Ubuntu source build the engine ships", () => {
    const library = readManual(REPO_ROOT).runtimeNotes.find((note) =>
      note.name.startsWith("libatomic,"),
    );
    expect(library?.sourceUrl).toBe(
      `https://launchpad.net/ubuntu/+source/gcc-12/${LIBATOMIC_VERSION}`,
    );
  });

  it("lists every existing ported-code and third-party-logo file in tools/credits/manual.json", () => {
    const manual = readManual(REPO_ROOT);
    const listed = new Set<string>();
    for (const project of manual.portedCode) {
      for (const file of project.files) {
        expect(
          existsSync(join(REPO_ROOT, file.repoPath)),
          `listed ported file ${file.repoPath} exists`,
        ).toBe(true);
        listed.add(file.repoPath);
      }
    }
    for (const logo of manual.logos) {
      expect(
        existsSync(join(REPO_ROOT, logo.repoPath)),
        `listed logo file ${logo.repoPath} exists`,
      ).toBe(true);
      listed.add(logo.repoPath);
    }

    const candidates = trackedFiles("packages/", "apps/", "plugins/", "tools/").filter(
      (file) => !GENERATED_EXEMPT.has(file) && /\.(?:[cm]?[jt]sx?|swift|sh|c|m)$/i.test(file),
    );
    const unlisted: string[] = [];
    for (const file of candidates) {
      const text = readFileSync(join(REPO_ROOT, file), "utf8");
      const hasThirdPartyCopyright =
        /Copyright\s*(?:\(c\)|©)?\s*\d{4}/i.test(text) &&
        !/Copyright\s*(?:\(c\)|©)?\s*\d{4}\s+(?:Ali Younes|Clawtrate)/i.test(text);
      const hasExternalPortComment =
        /\/\/[^\n]*(?:ported|copied) from\s+(?:OpenClaw|T3 Code|https?:\/\/)/i.test(text);
      if ((hasThirdPartyCopyright || hasExternalPortComment) && !listed.has(file)) {
        unlisted.push(file);
      }
    }
    expect(
      unlisted,
      "files with third-party copyright or ported-from headers must be listed in tools/credits/manual.json",
    ).toEqual([]);
  });

  it("ships complete SIL OFL 1.1 notices for embedded fonts across desktop, mobile, and site", () => {
    const desktopText = generated["apps/desktop/src/renderer/public/third-party-notices.txt"];
    const desktopNotices = buildDesktopNotices(REPO_ROOT);
    for (const font of DESKTOP_FONT_PACKAGES) {
      const entry = desktopNotices.find((notice) => notice.name.startsWith(`${font.name} (`));
      expect(entry, `desktop notices include ${font.name}`).toBeDefined();
      expect(entry!.text).toContain("SIL OPEN FONT LICENSE Version 1.1");
      expect(desktopText).toContain(font.name);
    }

    const mobileSource = generated["apps/mobile/src/font-licenses.ts"];
    for (const font of MOBILE_FONT_PACKAGES) {
      expect(mobileSource).toContain(`name: "${font.name}"`);
    }
    expect(mobileSource).toContain("SIL OPEN FONT LICENSE Version 1.1");

    const siteOfl = readFileSync(join(REPO_ROOT, "site/fonts/OFL.txt"), "utf8");
    expect(siteOfl).toContain("The Figtree Project Authors");
    expect(siteOfl).toContain("SIL OPEN FONT LICENSE Version 1.1");
  });

  it("includes no raw email addresses in generated public credit and notice files", () => {
    for (const [relPath, content] of Object.entries(generated)) {
      const match = EMAIL_IN_GENERATED.exec(content);
      expect(match, `unexpected email address in ${relPath}: ${match?.[0]}`).toBeNull();
    }
  });

  it("links credits, notices, and the font license from README.md and the website", () => {
    const readme = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
    expect(readme).toContain("[CREDITS.md](CREDITS.md)");
    expect(readme).toContain("[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)");

    const sitePages: Array<[string, string]> = [
      ["site/index.html", "fonts/OFL.txt"],
      ["site/docs/index.html", "../fonts/OFL.txt"],
      ["site/download/mac/index.html", "../../fonts/OFL.txt"],
    ];
    for (const [pagePath, fontHref] of sitePages) {
      const html = readFileSync(join(REPO_ROOT, pagePath), "utf8");
      expect(html, `${pagePath} links CREDITS.md`).toContain("/blob/main/CREDITS.md");
      expect(html, `${pagePath} links THIRD_PARTY_NOTICES.md`).toContain(
        "/blob/main/THIRD_PARTY_NOTICES.md",
      );
      expect(html, `${pagePath} links ${fontHref}`).toContain(`href="${fontHref}"`);
    }
  });
});

// Generates Clawtrate's credits and third-party notices from manual.json and resolved
// production dependencies in node_modules. Run `pnpm credits:build` after adding or updating
// ported code, third-party marks, embedded fonts, or runtime dependencies.

import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";

export const REPO_ROOT = resolve(import.meta.dirname, "../../..");

export type TargetPlatform = "desktop" | "mobile" | "engine";

export interface PortedFile {
  repoPath: string;
  upstream: string;
  shipsIn: TargetPlatform[];
}

export interface PortedProject {
  id: string;
  name: string;
  sourceUrl: string;
  version: string;
  license: string;
  copyright?: string;
  licenseText?: string;
  note?: string;
  shipsIn: TargetPlatform[];
  files: PortedFile[];
}

export interface ThirdPartyLogo {
  id: string;
  name: string;
  sourceUrl: string;
  sourceDetail: string;
  repoPath: string;
  marks: string[];
  license: string;
  copyright?: string;
  licenseText?: string;
  note?: string;
  shipsIn: TargetPlatform[];
}

export interface RuntimeNote {
  name: string;
  sourceUrl: string;
  license: string;
  shipsIn: TargetPlatform[];
  text: string;
}

export interface CreditItem {
  name: string;
  url: string;
  license: string;
  credit: string;
}

export interface CreditSection {
  title: string;
  items: CreditItem[];
}

export interface ManualCredits {
  mitTemplate: string;
  portedCode: PortedProject[];
  logos: ThirdPartyLogo[];
  runtimeNotes: RuntimeNote[];
  creditsSections: CreditSection[];
}

export interface NoticeEntry {
  name: string;
  category: "ported" | "fonts" | "logos" | "runtime" | "libraries";
  license: string;
  sourceUrl?: string;
  packages?: string[];
  text: string;
}

export interface MobileLicenseEntry {
  name: string;
  text: string;
}

interface PackageJson {
  name?: string;
  version?: string;
  author?: string | { name?: string };
  license?: string | { type?: string };
  repository?: string | { url?: string };
  homepage?: string;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
}

interface ResolvedPackage {
  name: string;
  version: string;
  license: string;
  sourceUrl: string | undefined;
  dir: string;
  noticeText: string;
}

/** The embedded iOS font packages, in the order Settings shows them. */
export const MOBILE_FONT_PACKAGES = [
  { name: "Figtree", pkg: "@expo-google-fonts/figtree" },
  { name: "JetBrains Mono", pkg: "@expo-google-fonts/jetbrains-mono" },
] as const;

/** The embedded desktop font packages, in display order. */
export const DESKTOP_FONT_PACKAGES = [
  {
    name: "Figtree",
    pkg: "@fontsource-variable/figtree",
    url: "https://github.com/erikdkennedy/figtree",
  },
  {
    name: "JetBrains Mono",
    pkg: "@fontsource-variable/jetbrains-mono",
    url: "https://github.com/JetBrains/JetBrainsMono",
  },
] as const;

/**
 * Packages whose transitive dependency subtrees in npm include build, bundler, or CLI tools
 * (Metro, Babel, Gradle, debugger UI) that do not ship inside the compiled iOS binary.
 * The packages themselves are still included in the iOS notices.
 */
const MOBILE_STOP_WALK = new Set(["expo", "react-native", "expo-constants"]);

/**
 * Dependencies of expo-notifications that never reach the iOS binary: its config plugin's image
 * tool, and a badge library only its web build imports (`BadgeModule.web.js`).
 */
const MOBILE_NOT_SHIPPED = new Set(["@expo/image-utils", "badgin"]);

/** Matches contact email addresses while leaving npm scopes (`@scope/pkg`) and handles untouched. */
const EMAIL_PATTERN =
  /[ \t]*[<([]?[A-Za-z0-9][A-Za-z0-9._%+-]*@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+[>)\]]?/g;

export function readManual(root = REPO_ROOT): ManualCredits {
  return JSON.parse(readFileSync(join(root, "tools/credits/manual.json"), "utf8")) as ManualCredits;
}

export function sanitizeText(raw: string): string {
  return raw
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .replace(EMAIL_PATTERN, "")
    .replace(/[ \t]+$/gm, "")
    .trim();
}

function expandLicense(
  manual: ManualCredits,
  entry: { license: string; copyright?: string; licenseText?: string; note?: string },
): string {
  if (entry.licenseText) return sanitizeText(entry.licenseText);
  if (entry.license === "MIT" && entry.copyright) {
    return sanitizeText(manual.mitTemplate.replace("{copyright}", entry.copyright));
  }
  if (entry.note) return sanitizeText(entry.note);
  throw new Error(`Missing license text or note for license "${entry.license}".`);
}

function normalizeRepoUrl(pkg: PackageJson): string | undefined {
  const raw = typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url;
  if (raw) {
    const cleaned = raw
      .trim()
      .replace(/^git\+/, "")
      .replace(/^git:\/\//, "https://")
      // A user name before the host is no part of the source's address.
      .replace(/^https:\/\/git@/, "https://")
      .replace(/^ssh:\/\/git@github\.com\//, "https://github.com/")
      .replace(/^git@github\.com:/, "https://github.com/")
      .replace(/^github:/, "https://github.com/")
      .replace(/\.git$/, "");
    if (/^https?:\/\//.test(cleaned)) return cleaned;
    if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(cleaned)) {
      return `https://github.com/${cleaned}`;
    }
  }
  if (pkg.homepage && /^https?:\/\//.test(pkg.homepage)) {
    return pkg.homepage.replace(/#.*$/, "");
  }
  return undefined;
}

function licenseIdOf(pkg: PackageJson): string {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license.type === "string") return pkg.license.type;
  return "Unknown";
}

function findPackageDir(fromDir: string, depName: string, root: string): string | null {
  let dir = fromDir;
  for (;;) {
    const candidate = join(dir, "node_modules", depName);
    if (existsSync(join(candidate, "package.json"))) {
      return realpathSync(candidate);
    }
    const parent = resolve(dir, "..");
    if (parent === dir || !dir.startsWith(root)) break;
    dir = parent;
  }
  return null;
}

function extractNoVncNotice(noVncDir: string): string {
  const mpl = readFileSync(join(noVncDir, "docs/LICENSE.MPL-2.0"), "utf8");
  const desRaw = readFileSync(join(noVncDir, "core/crypto/des.js"), "utf8");
  const desStart = desRaw.indexOf("Ported from Flashlight VNC");
  const desEnd = desRaw.indexOf("*/", desStart);
  if (desStart === -1 || desEnd === -1) {
    throw new Error("Could not extract des.js attribution header from @novnc/novnc.");
  }
  const desAttribution = desRaw
    .slice(desStart, desEnd)
    .split(/\r?\n/)
    .map((line) => line.replace(/^[ \t]*\* ?/, ""))
    .join("\n")
    .trim();
  const pako = readFileSync(join(noVncDir, "vendor/pako/LICENSE"), "utf8").trim();

  return sanitizeText(
    [
      "https://github.com/novnc/noVNC (the source of the files shipped here)",
      "",
      "noVNC is Copyright (C) 2022 The noVNC authors. Its core library is licensed under",
      "the Mozilla Public License 2.0, below. Its DES cipher (core/crypto/des.js) and pako",
      "(vendor/pako), which it includes, carry the notices that follow the licence.",
      "",
      mpl.trim(),
      "",
      "noVNC's core/crypto/des.js:",
      "",
      desAttribution,
      "",
      "pako, in noVNC's vendor/pako:",
      "",
      pako,
    ].join("\n"),
  );
}

const ISC_TEMPLATE = `ISC License

Copyright (c) {author}

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES WITH
REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF MERCHANTABILITY
AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR ANY SPECIAL, DIRECT,
INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES WHATSOEVER RESULTING FROM
LOSS OF USE, DATA OR PROFITS, WHETHER IN AN ACTION OF CONTRACT, NEGLIGENCE OR
OTHER TORTIOUS ACTION, ARISING OUT OF OR IN CONNECTION WITH THE USE OR
PERFORMANCE OF THIS SOFTWARE.`;

const MIT_TEMPLATE = `The MIT License (MIT)

Copyright (c) {author}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.`;

function authorNameOf(pkg: PackageJson): string {
  const raw = typeof pkg.author === "string" ? pkg.author : (pkg.author?.name ?? "");
  return (
    sanitizeText(raw.replace(/\s*\(https?:\/\/[^)]+\)/g, "")) || `${pkg.name ?? "Package"} authors`
  );
}

function readPackageNotice(pkgDir: string, pkg: PackageJson): string {
  const pkgName = pkg.name ?? pkgDir;
  if (pkgName === "@novnc/novnc") return extractNoVncNotice(pkgDir);

  const files = readdirSync(pkgDir);
  const licenseCandidates = files
    .filter((file) => /^(?:licen[cs]e|copying)(?:[.-].+)?$/i.test(file))
    .filter((file) => !/^license_font$/i.test(file))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));
  const noticeCandidates = files
    .filter((file) => /^notice(?:[.-].+)?$/i.test(file))
    .sort((a, b) => a.length - b.length || a.localeCompare(b));

  const parts: string[] = [];
  if (licenseCandidates[0]) {
    parts.push(readFileSync(join(pkgDir, licenseCandidates[0]), "utf8"));
  }
  if (noticeCandidates[0]) {
    parts.push(`NOTICE:\n\n${readFileSync(join(pkgDir, noticeCandidates[0]), "utf8")}`);
  }
  if (parts.length === 0) {
    const declared = licenseIdOf(pkg);
    if (declared === "ISC") {
      return sanitizeText(ISC_TEMPLATE.replace("{author}", authorNameOf(pkg)));
    }
    // Some packages, such as @expo/ui, are published without the license file they declare.
    if (declared === "MIT") {
      return sanitizeText(MIT_TEMPLATE.replace("{author}", authorNameOf(pkg)));
    }
    throw new Error(
      `No license file found for runtime package ${pkgName} (${declared}) at ${pkgDir}.`,
    );
  }
  return sanitizeText(parts.join("\n\n"));
}

function walkRuntimePackages(
  rootDirs: string[],
  root: string,
  options?: {
    stopWalk?: ReadonlySet<string>;
    skipRootWorkspaces?: ReadonlySet<string>;
    notShipped?: ReadonlySet<string>;
  },
): ResolvedPackage[] {
  const stopWalk = options?.stopWalk ?? new Set<string>();
  const notShipped = options?.notShipped ?? new Set<string>();
  const skipRootWorkspaces = options?.skipRootWorkspaces ?? new Set<string>();
  const visitedDirs = new Set<string>();
  const resolved = new Map<string, ResolvedPackage>();

  function visit(pkgDir: string, isWorkspaceRoot: boolean) {
    const real = realpathSync(pkgDir);
    if (visitedDirs.has(real)) return;
    visitedDirs.add(real);

    const pkg = JSON.parse(readFileSync(join(real, "package.json"), "utf8")) as PackageJson;
    const name = pkg.name ?? real;
    if (notShipped.has(name)) return;

    if (!isWorkspaceRoot) {
      const version = pkg.version ?? "0.0.0";
      const key = `${name}@${version}`;
      if (!resolved.has(key)) {
        resolved.set(key, {
          name,
          version,
          license: licenseIdOf(pkg),
          sourceUrl: normalizeRepoUrl(pkg),
          dir: real,
          noticeText: readPackageNotice(real, pkg),
        });
      }
      if (stopWalk.has(name)) return;
    }

    const depNames = Object.keys(pkg.dependencies ?? {});
    const optNames = Object.keys(pkg.optionalDependencies ?? {});
    // debug imports supports-color but lists it only in peerDependenciesMeta.
    if (rootDirs.includes("packages/engine"))
      for (const [peer, meta] of Object.entries(pkg.peerDependenciesMeta ?? {}))
        if (meta.optional) optNames.push(peer);

    for (const dep of depNames) {
      if (isWorkspaceRoot && skipRootWorkspaces.has(dep)) continue;
      if (pkg.dependencies?.[dep]?.startsWith("workspace:")) continue;
      const depDir = findPackageDir(real, dep, root);
      if (!depDir) {
        throw new Error(`Could not resolve dependency "${dep}" from ${real}.`);
      }
      visit(depDir, false);
    }

    for (const dep of optNames) {
      const depDir = findPackageDir(real, dep, root);
      if (depDir) visit(depDir, false);
    }
  }

  for (const rel of rootDirs) {
    visit(join(root, rel), true);
  }

  return [...resolved.values()].sort(
    (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
  );
}

/**
 * Groups packages that share byte-identical normalized license text so repeated MIT blocks
 * (such as the unified/micromark ecosystem or Expo packages) stay readable while naming every
 * package and version verbatim.
 */
function groupPackagesByNotice(
  packages: ResolvedPackage[],
  category: NoticeEntry["category"],
): NoticeEntry[] {
  const byText = new Map<string, ResolvedPackage[]>();
  for (const pkg of packages) {
    const bucket = byText.get(pkg.noticeText);
    if (bucket) bucket.push(pkg);
    else byText.set(pkg.noticeText, [pkg]);
  }

  const entries: NoticeEntry[] = [];
  for (const [text, group] of byText) {
    const sorted = [...group].sort(
      (a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version),
    );
    const labels = sorted.map((p) => `${p.name} ${p.version}`);
    const first = sorted[0]!;
    const uniqueLicenses = [...new Set(sorted.map((p) => p.license))];
    const otherCount = sorted.length - 1;
    const name =
      sorted.length === 1
        ? labels[0]!
        : `${first.name} and ${otherCount} other ${uniqueLicenses.join("/")} ${otherCount === 1 ? "package" : "packages"}`;
    entries.push({
      name,
      category,
      license: uniqueLicenses.join(", "),
      ...(sorted.length === 1 && first.sourceUrl ? { sourceUrl: first.sourceUrl } : {}),
      packages: labels,
      text,
    });
  }

  return entries.sort((a, b) => a.name.localeCompare(b.name));
}

function buildPortedNotices(manual: ManualCredits, target: TargetPlatform): NoticeEntry[] {
  return manual.portedCode
    .filter((project) => project.shipsIn.includes(target))
    .map((project) => {
      const shippedFiles = project.files
        .filter((file) => file.shipsIn.includes(target))
        .map((file) => `${file.repoPath} (${file.upstream})`);
      return {
        name: `${project.name} (ported code)`,
        category: "ported" as const,
        license: project.license,
        sourceUrl: project.sourceUrl,
        ...(shippedFiles.length > 0 ? { packages: shippedFiles } : {}),
        text: expandLicense(manual, project),
      };
    });
}

function buildLogoNotices(manual: ManualCredits, target: TargetPlatform): NoticeEntry[] {
  return manual.logos
    .filter((logo) => logo.shipsIn.includes(target))
    .map((logo) => ({
      name: `${logo.name} (${logo.marks.join(", ")})`,
      category: "logos" as const,
      license: logo.license,
      sourceUrl: logo.sourceUrl,
      text: expandLicense(manual, logo),
    }));
}

export function buildDesktopNotices(root = REPO_ROOT): NoticeEntry[] {
  const manual = readManual(root);
  const allPackages = walkRuntimePackages(
    ["apps/desktop", "packages/ui", "packages/core", ...engineWorkspaces(root)],
    root,
  );

  const fontSet = new Set<string>(DESKTOP_FONT_PACKAGES.map((font) => font.pkg));
  const highlightedNames = new Set<string>([
    "pdfjs-dist",
    "@novnc/novnc",
    "highlight.js",
    "lowlight",
    "@ungap/structured-clone",
  ]);

  const fontEntries: NoticeEntry[] = DESKTOP_FONT_PACKAGES.map((font) => {
    const resolved = allPackages.find((pkg) => pkg.name === font.pkg);
    if (!resolved) throw new Error(`Desktop font package ${font.pkg} was not found.`);
    return {
      name: `${font.name} (${resolved.name} ${resolved.version})`,
      category: "fonts",
      license: resolved.license,
      sourceUrl: font.url,
      text: resolved.noticeText,
    };
  });

  const portedEntries = buildPortedNotices(manual, "desktop");
  const logoEntries = buildLogoNotices(manual, "desktop");
  const runtimeEntries: NoticeEntry[] = manual.runtimeNotes
    .filter((note) => note.shipsIn.includes("desktop"))
    .map((note) => ({
      name: note.name,
      category: "runtime",
      license: note.license,
      sourceUrl: note.sourceUrl,
      text: sanitizeText(note.text),
    }));

  const highlightedOrder = [
    "pdfjs-dist",
    "lowlight",
    "highlight.js",
    "@novnc/novnc",
    "@ungap/structured-clone",
  ];
  const highlightedEntries: NoticeEntry[] = [];
  for (const pkgName of highlightedOrder) {
    const pkg = allPackages.find((item) => item.name === pkgName);
    if (!pkg) continue;
    const displayName =
      pkg.name === "pdfjs-dist"
        ? `pdf.js (pdfjs-dist ${pkg.version})`
        : pkg.name === "@novnc/novnc"
          ? `noVNC ${pkg.version}`
          : `${pkg.name} ${pkg.version}`;
    highlightedEntries.push({
      name: displayName,
      category: "libraries",
      license: pkg.license,
      ...(pkg.sourceUrl ? { sourceUrl: pkg.sourceUrl } : {}),
      packages: [`${pkg.name} ${pkg.version}`],
      text: pkg.noticeText,
    });
  }

  const remainingPackages = allPackages.filter(
    (pkg) => !fontSet.has(pkg.name) && !highlightedNames.has(pkg.name),
  );
  const groupedLibraries = groupPackagesByNotice(remainingPackages, "libraries");

  return [
    ...portedEntries,
    ...logoEntries,
    ...fontEntries,
    ...runtimeEntries,
    ...highlightedEntries,
    ...groupedLibraries,
  ];
}

export function buildDesktopNoticesText(root = REPO_ROOT): string {
  const header = [
    "Third-party notices",
    "",
    "Clawtrate ships these ported components, third-party marks, embedded fonts, and",
    "open-source libraries with the copyright notices and licences below.",
    "Generated by pnpm credits:build from tools/credits/manual.json and resolved runtime dependencies.",
  ].join("\n");
  return noticesText(header, buildDesktopNotices(root));
}

/**
 * The workspace packages `pnpm engine:build` bundles into packages/engine/dist/engine.mjs, as
 * folders under `root`: the engine and its workspace dependencies, transitively.
 */
export function engineWorkspaces(root = REPO_ROOT): string[] {
  const dirs: string[] = [];
  const visit = (dir: string) => {
    if (dirs.includes(dir)) return;
    dirs.push(dir);
    const pkg = JSON.parse(readFileSync(join(root, dir, "package.json"), "utf8")) as PackageJson;
    for (const [name, spec] of Object.entries(pkg.dependencies ?? {})) {
      if (!spec.startsWith("workspace:")) continue;
      const found = findPackageDir(join(root, dir), name, root);
      if (!found) throw new Error(`Could not resolve workspace package "${name}" from ${dir}.`);
      visit(relative(realpathSync(root), found));
    }
  };
  visit("packages/engine");
  return dirs;
}

/** Every runtime package bundled into the engine, grouped by licence text. */
export function buildEngineNotices(root = REPO_ROOT): NoticeEntry[] {
  return [
    ...buildPortedNotices(readManual(root), "engine"),
    ...groupPackagesByNotice(walkRuntimePackages(engineWorkspaces(root), root), "libraries"),
  ];
}

/** The engine's notices, shipped in each engine package as LICENSES/THIRD-PARTY-NOTICES.txt. */
export function buildEngineNoticesText(root = REPO_ROOT): string {
  const header = [
    "Third-party notices",
    "",
    "Clawtrate’s engine includes these ported components and libraries. The Mac",
    "package also includes the computer driver. Their notices and licences follow.",
    "Generated by pnpm credits:build from tools/credits/manual.json and resolved runtime dependencies.",
  ].join("\n");
  return noticesText(header, buildEngineNotices(root));
}

function noticesText(header: string, notices: readonly NoticeEntry[]): string {
  const sep = "=".repeat(80);
  const blocks = notices.map((notice) => {
    const meta: string[] = [notice.name];
    if (notice.sourceUrl) meta.push(notice.sourceUrl);
    if (notice.packages && notice.packages.length > 1) {
      meta.push(`Includes: ${notice.packages.join(", ")}`);
    }
    return `${sep}\n${meta.join("\n")}\n\n${notice.text}`;
  });

  return `${header}\n\n${blocks.join("\n\n")}\n`;
}

export function mobileFontLicenseText(pkg: string, root = REPO_ROOT): string {
  return readFileSync(join(root, "apps/mobile/node_modules", pkg, "LICENSE_FONT"), "utf8");
}

export function buildMobileLicenses(root = REPO_ROOT): {
  fonts: MobileLicenseEntry[];
  desktop: MobileLicenseEntry[];
  thirdParty: MobileLicenseEntry[];
} {
  const manual = readManual(root);
  const mobileDir = join(root, "apps/mobile");

  const fonts: MobileLicenseEntry[] = MOBILE_FONT_PACKAGES.map(({ name, pkg }) => ({
    name,
    text: mobileFontLicenseText(pkg, root),
  }));

  const noVncDir = realpathSync(join(mobileDir, "node_modules/@novnc/novnc"));
  const noVncVersion = (
    JSON.parse(readFileSync(join(noVncDir, "package.json"), "utf8")) as PackageJson
  ).version!;
  const webViewDir = realpathSync(join(mobileDir, "node_modules/react-native-webview"));
  const desktop: MobileLicenseEntry[] = [
    { name: `noVNC ${noVncVersion}`, text: extractNoVncNotice(noVncDir) },
    {
      name: "React Native WebView",
      text: readFileSync(join(webViewDir, "LICENSE"), "utf8"),
    },
  ];

  // Ported code shipped on iPhone, followed by runtime npm libraries outside FONT_LICENSES and DESKTOP_LICENSES.
  const ported: MobileLicenseEntry[] = buildPortedNotices(manual, "mobile").map((entry) => ({
    name: entry.name,
    text: entry.sourceUrl ? `${entry.sourceUrl}\n\n${entry.text}` : entry.text,
  }));

  const handledOnMobile = new Set<string>([
    ...MOBILE_FONT_PACKAGES.map((font) => font.pkg),
    "@novnc/novnc",
    "react-native-webview",
  ]);
  const mobilePackages = walkRuntimePackages(["apps/mobile", "packages/core"], root, {
    stopWalk: MOBILE_STOP_WALK,
    notShipped: MOBILE_NOT_SHIPPED,
    // apps/mobile imports only pure helper modules from packages/ui, not its web dependencies.
    skipRootWorkspaces: new Set(["@clawtrate/ui"]),
  }).filter((pkg) => !handledOnMobile.has(pkg.name));

  const grouped = groupPackagesByNotice(mobilePackages, "libraries").map((entry) => {
    const headerLines: string[] = [];
    if (entry.sourceUrl) headerLines.push(entry.sourceUrl);
    if (entry.packages && entry.packages.length > 1) {
      headerLines.push(`Includes: ${entry.packages.join(", ")}`);
    }
    return {
      name: entry.name,
      text: headerLines.length > 0 ? `${headerLines.join("\n")}\n\n${entry.text}` : entry.text,
    };
  });

  return { fonts, desktop, thirdParty: [...ported, ...grouped] };
}

function markdownTable(headers: string[], rows: string[][]): string {
  const widths = headers.map((header, i) =>
    Math.max(header.length, ...rows.map((row) => (row[i] ?? "").length)),
  );
  const line = (cells: string[]) =>
    `| ${cells.map((cell, i) => cell.padEnd(widths[i]!)).join(" | ")} |`;
  const rule = `| ${widths.map((w) => "-".repeat(w)).join(" | ")} |`;
  return [line(headers), rule, ...rows.map(line)].join("\n");
}

export function buildThirdPartyNoticesMarkdown(root = REPO_ROOT): string {
  const manual = readManual(root);
  const lines: string[] = [
    "# Third-party notices",
    "",
    "Code and assets brought into this repository from other projects, and the notices their licences require. Generated by `pnpm credits:build` from [`tools/credits/manual.json`](tools/credits/manual.json). Shipped runtime library and embedded font notices are generated into [`apps/desktop/src/renderer/public/third-party-notices.txt`](apps/desktop/src/renderer/public/third-party-notices.txt) and [`apps/mobile/src/font-licenses.ts`](apps/mobile/src/font-licenses.ts), and can be read inside the desktop and iPhone apps. See [`CREDITS.md`](CREDITS.md) for project credits.",
    "",
    "## Ported code and test vectors",
    "",
  ];

  for (const project of manual.portedCode) {
    lines.push(`### ${project.name}`, "");
    lines.push(
      `Source: ${project.sourceUrl}, ${project.version}. Licence: ${project.license}.`,
      "",
    );
    lines.push(
      markdownTable(
        ["File in this repository", "Ported from"],
        project.files.map((file) => [`\`${file.repoPath}\``, `\`${file.upstream}\``]),
      ),
      "",
    );
    if (project.copyright || project.licenseText) {
      lines.push("```text", expandLicense(manual, project), "```", "");
    } else if (project.note) {
      lines.push(project.note, "");
    }
  }

  lines.push("## Third-party logos", "");
  lines.push(
    markdownTable(
      ["Source", "Marks", "File in this repository", "Licence"],
      manual.logos.map((logo) => [
        `${logo.name} (${logo.sourceUrl})`,
        logo.marks.join(", "),
        `\`${logo.repoPath}\``,
        logo.license,
      ]),
    ),
    "",
  );

  for (const logo of manual.logos) {
    lines.push(`### ${logo.name}`, "");
    lines.push(`Source: ${logo.sourceUrl} (${logo.sourceDetail}).`, "");
    if (logo.copyright || logo.licenseText) {
      lines.push("```text", expandLicense(manual, logo), "```", "");
    } else if (logo.note) {
      lines.push(logo.note, "");
    }
  }

  lines.push("## Embedded fonts and shipped runtime libraries", "");
  lines.push(
    "- **Desktop and web builds:** [`apps/desktop/src/renderer/public/third-party-notices.txt`](apps/desktop/src/renderer/public/third-party-notices.txt) carries the notices for Figtree and JetBrains Mono (SIL OFL 1.1), pdf.js (Apache-2.0), noVNC (MPL-2.0, including its bundled DES cipher and pako notices), highlight.js (BSD-3-Clause), ported code, third-party marks, and every bundled runtime npm package. Packaged Electron builds also include `LICENSE.electron.txt` and `LICENSES.chromium.html` beside the app binary.",
  );
  lines.push(
    "- **Engine packages:** [`packages/engine/third-party-notices.txt`](packages/engine/third-party-notices.txt) carries the notices for every runtime npm package bundled into the engine. Each engine package ships it as `LICENSES/THIRD-PARTY-NOTICES.txt`.",
  );
  lines.push(
    "- **iPhone builds:** [`apps/mobile/src/font-licenses.ts`](apps/mobile/src/font-licenses.ts) carries the full SIL OFL 1.1 texts for Figtree and JetBrains Mono, noVNC, React Native WebView, ported code, and bundled mobile runtime libraries, displayed under **Settings** → **Licenses**.",
  );
  lines.push(
    "- **Website:** [`site/fonts/OFL.txt`](site/fonts/OFL.txt) carries the SIL OFL 1.1 license for Figtree served on clawtrate.dev.",
    "",
  );

  return `${lines.join("\n").trimEnd()}\n`;
}

export function buildCreditsMarkdown(root = REPO_ROOT): string {
  const manual = readManual(root);
  const lines: string[] = [
    "# Credits",
    "",
    "Clawtrate builds on open-source software, specifications, typefaces, and icon sets created by other teams and individuals. Generated by `pnpm credits:build` from [`tools/credits/manual.json`](tools/credits/manual.json). Full copyright and license texts live in [`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md) and inside the app.",
    "",
  ];

  for (const section of manual.creditsSections) {
    lines.push(`## ${section.title}`, "");
    for (const item of section.items) {
      lines.push(`- **[${item.name}](${item.url})** (${item.license}). ${item.credit}`);
    }
    lines.push("");
  }

  lines.push(
    "## Updating credits",
    "",
    "Add ported code, third-party marks, and project credits to [`tools/credits/manual.json`](tools/credits/manual.json), then run `pnpm credits:build`. Unit tests verify that generated credits and notices stay in sync with the repository and resolved runtime dependencies.",
    "",
  );

  return `${lines.join("\n").trimEnd()}\n`;
}

/** Formats a string literal matching Prettier's quote selection rule (`singleQuote: false`). */
function jsString(value: string): string {
  const doubles = (value.match(/"/g) ?? []).length;
  const singles = (value.match(/'/g) ?? []).length;
  const escaped = JSON.stringify(value).slice(1, -1);
  if (doubles > singles) {
    return `'${escaped.replace(/\\"/g, '"').replace(/'/g, "\\'")}'`;
  }
  return `"${escaped}"`;
}

function jsProp(indent: string, key: string, value: string): string {
  const inline = `${indent}${key}: ${value},`;
  if (inline.length <= 100) return inline;
  return `${indent}${key}:\n${indent}  ${value},`;
}

function formatStringArray(items: readonly string[], indent: string): string {
  const inline = `[${items.map((item) => jsString(item)).join(", ")}]`;
  if (indent.length + "packages: ".length + inline.length + 1 <= 100) return inline;
  return `[\n${items.map((item) => `${indent}  ${jsString(item)},`).join("\n")}\n${indent}]`;
}

export function buildDesktopUiModule(root = REPO_ROOT): string {
  const manual = readManual(root);
  const notices = buildDesktopNotices(root);
  const sectionLines = manual.creditsSections.map((section) => {
    const items = section.items.map(
      (item) =>
        `      {\n${jsProp("        ", "name", jsString(item.name))}\n${jsProp("        ", "url", jsString(item.url))}\n${jsProp("        ", "license", jsString(item.license))}\n${jsProp("        ", "credit", jsString(item.credit))}\n      },`,
    );
    return `  {\n${jsProp("    ", "title", jsString(section.title))}\n    items: [\n${items.join("\n")}\n    ],\n  },`;
  });

  const noticeLines = notices.map((notice) => {
    const fields = [
      jsProp("    ", "name", jsString(notice.name)),
      jsProp("    ", "category", jsString(notice.category)),
      jsProp("    ", "license", jsString(notice.license)),
      ...(notice.sourceUrl ? [jsProp("    ", "sourceUrl", jsString(notice.sourceUrl))] : []),
      ...(notice.packages ? [`    packages: ${formatStringArray(notice.packages, "    ")},`] : []),
      `    text: ${jsString(notice.text)},`,
    ];
    return `  {\n${fields.join("\n")}\n  },`;
  });

  return `// Generated by pnpm credits:build (tools/credits/src/generate.ts). Do not edit.

export interface CreditEntry {
  readonly name: string;
  readonly url: string;
  readonly license: string;
  readonly credit: string;
}

export interface CreditGroup {
  readonly title: string;
  readonly items: readonly CreditEntry[];
}

export interface ShippedNotice {
  readonly name: string;
  readonly category: "ported" | "fonts" | "logos" | "runtime" | "libraries";
  readonly license: string;
  readonly sourceUrl?: string;
  readonly packages?: readonly string[];
  readonly text: string;
}

export const CREDITS_SECTIONS: readonly CreditGroup[] = [
${sectionLines.join("\n")}
];

export const DESKTOP_NOTICES: readonly ShippedNotice[] = [
${noticeLines.join("\n")}
];
`;
}

export function buildMobileLicensesModule(root = REPO_ROOT): string {
  const { fonts, desktop, thirdParty } = buildMobileLicenses(root);
  const formatEntries = (items: MobileLicenseEntry[]) =>
    items
      .map(
        ({ name, text }) => `  {\n    name: ${jsString(name)},\n    text: ${jsString(text)},\n  },`,
      )
      .join("\n");

  return `// Generated by pnpm credits:build (tools/credits/src/generate.ts). Do not edit.

/** The license of each font this app embeds, whole. */
export const FONT_LICENSES: ReadonlyArray<{ name: string; text: string }> = [
${formatEntries(fonts)}
];

export const DESKTOP_LICENSES: ReadonlyArray<{ name: string; text: string }> = [
${formatEntries(desktop)}
];

/** Ported code and bundled runtime libraries shipped in the iPhone app. */
export const THIRD_PARTY_LICENSES: ReadonlyArray<{ name: string; text: string }> = [
${formatEntries(thirdParty)}
];
`;
}

export interface GeneratedFiles {
  "CREDITS.md": string;
  "THIRD_PARTY_NOTICES.md": string;
  "apps/desktop/src/renderer/public/third-party-notices.txt": string;
  "packages/engine/third-party-notices.txt": string;
  "packages/ui/src/credits-notices.ts": string;
  "apps/mobile/src/font-licenses.ts": string;
}

export function generateAll(root = REPO_ROOT): GeneratedFiles {
  return {
    "CREDITS.md": buildCreditsMarkdown(root),
    "THIRD_PARTY_NOTICES.md": buildThirdPartyNoticesMarkdown(root),
    "apps/desktop/src/renderer/public/third-party-notices.txt": buildDesktopNoticesText(root),
    "packages/engine/third-party-notices.txt": buildEngineNoticesText(root),
    "packages/ui/src/credits-notices.ts": buildDesktopUiModule(root),
    "apps/mobile/src/font-licenses.ts": buildMobileLicensesModule(root),
  };
}

export function writeAll(root = REPO_ROOT): string[] {
  const outputs = generateAll(root);
  const written: string[] = [];
  for (const [relPath, content] of Object.entries(outputs)) {
    writeFileSync(join(root, relPath), content);
    written.push(relPath);
  }
  return written;
}

if (process.argv[1] === import.meta.filename) {
  const written = writeAll();
  for (const file of written) console.log(`Wrote ${file}`);
}

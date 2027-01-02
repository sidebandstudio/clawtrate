// Reads back a Debian package that `pnpm package:linux` built, without dpkg, and names what is
// wrong with it (docs/development/packaging.md, Linux): its control fields and the scripts dpkg
// runs, what it installs and where, its menu entry, the processor each of its programs and
// libraries is for, the app's Electron fuses and the menu entry it gives its window
// (`desktopName`), and any file that would turn Chromium's sandbox off. build.ts runs it on each
// package it builds.
//
//   node packaging/deb-check.ts <file.deb>...   # each file's architecture comes from its name

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix } from "node:path";
import { gunzipSync } from "node:zlib";
import { CHAT_LINK_SCHEME } from "../../../packages/core/src/chat-link.ts";
import { LINUX, LINUX_AFTER_REMOVE, PRODUCT_NAME } from "./config.ts";
import { EM_AARCH64, EM_X86_64, readElf } from "./engine-binary.ts";
import { readAr, readTar, type ArMember, type ReadEntry } from "./engine-tar.ts";
import { fuseWire, wireMismatches } from "./fuse-check.ts";

const APP_DIR = join(import.meta.dirname, "..");
const APP = JSON.parse(readFileSync(join(APP_DIR, "package.json"), "utf8")) as {
  version: string;
  homepage: string;
};

/** A Debian architecture the packages are built for. */
export type DebArch = (typeof LINUX.architectures)[number];

/** The name of the package electron-builder writes for `arch`. */
export const debName = (arch: DebArch) => `${LINUX.package}_${APP.version}_${arch}.deb`;

const MACHINE: Record<DebArch, number> = { amd64: EM_X86_64, arm64: EM_AARCH64 };

/** Well past what a package unpacks to (some 300 MB): past it the package is refused. */
const MAX_UNPACKED = 2 ** 30;

/** Each switch that turns a part of Chromium's sandbox off, and Electron's variable that does. */
export const SANDBOX_OFF = [
  "no-sandbox",
  "disable-setuid-sandbox",
  "disable-namespace-sandbox",
  "disable-seccomp-filter-sandbox",
  "disable-gpu-sandbox",
  "ELECTRON_DISABLE_SANDBOX",
];

const ELF_MAGIC = Buffer.from("\x7fELF", "latin1");

/**
 * The AppArmor profile electron-builder writes into the app's resources. Where AppArmor 4 runs,
 * the postinst installs and loads it: it lets the app make the user namespaces Chromium's sandbox
 * needs, and confines it no further.
 */
export const APPARMOR_PROFILE = `abi <abi/4.0>,
include <tunables/global>

profile "${LINUX.executable}" "${LINUX.folder}/${LINUX.executable}" flags=(unconfined) {
  userns,

  # Site-specific additions and overrides. See local/README for details.
  include if exists <local/${LINUX.executable}>
}`;

/** Each field of the control file, and its value; null where any value will do. */
export function controlFields(arch: DebArch): Record<string, string | null> {
  return {
    Package: LINUX.package,
    // dpkg sorts a version with `~` before the release, as a prerelease is.
    Version: APP.version.replaceAll("-", "~"),
    License: LINUX.license,
    Vendor: LINUX.maintainer,
    Architecture: arch,
    Maintainer: LINUX.maintainer,
    "Installed-Size": null,
    Depends: LINUX.depends.join(", "),
    Section: LINUX.section,
    Priority: "optional",
    Homepage: APP.homepage,
    // Its first line, the synopsis, is checked on its own.
    Description: null,
  };
}

/** electron-builder's after-install, filled in for the app as electron-builder does. */
export function afterInstall(): string {
  const builder = createRequire(join(APP_DIR, "package.json")).resolve("electron-builder");
  const library = dirname(createRequire(builder).resolve("app-builder-lib/package.json"));
  const template = readFileSync(join(library, "templates/linux/after-install.tpl"), "utf8");
  const values: Record<string, string> = {
    executable: LINUX.executable,
    sanitizedProductName: PRODUCT_NAME,
    productFilename: PRODUCT_NAME,
  };
  return template.replace(/\$\{([a-zA-Z]+)\}/g, (_, name: string) => {
    if (!(name in values)) throw new Error(`electron-builder's after-install names ${name}`);
    return values[name]!;
  });
}

/** Every problem with the Debian package `bytes`, built for `arch`; none when it is as it should be. */
export function checkDeb(bytes: Uint8Array, arch: DebArch): string[] {
  let members: ArMember[];
  try {
    members = readAr(bytes);
  } catch (error) {
    return [`it is not a Debian package: ${(error as Error).message}`];
  }
  const names = members.map((member) => member.name).join(", ");
  const parts = `debian-binary, control.tar.${LINUX.compression}, data.tar.${LINUX.compression}`;
  if (names !== parts) return [`its parts are ${names}, not ${parts}`];
  const problems: string[] = [];
  if (members[0]!.data.toString("latin1") !== "2.0\n") problems.push("it is not in format 2.0");
  const control = unpack(members[1]!, problems);
  const data = unpack(members[2]!, problems);
  if (control) checkControl(control, arch, problems);
  if (data) checkData(data, arch, problems);
  return problems;
}

function unpack(member: ArMember, problems: string[]): ReadEntry[] | null {
  try {
    return readTar(gunzipSync(member.data, { maxOutputLength: MAX_UNPACKED }));
  } catch (error) {
    problems.push(`its ${member.name} cannot be read: ${(error as Error).message}`);
    return null;
  }
}

/** The fields of a control file; a field's later lines stay in its value. */
function readFields(text: string, problems: string[]): Map<string, string> {
  const fields = new Map<string, string>();
  let last: string | null = null;
  for (const line of text.split("\n")) {
    if (!line) continue;
    if (/^[ \t]/.test(line) && last !== null) {
      fields.set(last, `${fields.get(last)}\n${line}`);
      continue;
    }
    const field = /^([^\s:]+):[ \t]*(.*)$/.exec(line);
    if (!field || fields.has(field[1]!)) {
      problems.push(`its control file has the line "${line}"`);
      continue;
    }
    fields.set(field[1]!, field[2]!);
    last = field[1]!;
  }
  return fields;
}

function checkControl(entries: ReadEntry[], arch: DebArch, problems: string[]) {
  const files = new Map<string, ReadEntry>();
  for (const entry of entries) {
    if (entry.path === "./" && entry.type === "5") continue;
    const name = entry.path.replace(/^\.\//, "");
    if (!["control", "md5sums", "postinst", "postrm"].includes(name) || entry.type !== "0")
      problems.push(`its control part holds ${entry.path}, which dpkg would read or run`);
    else files.set(name, entry);
  }
  for (const [name, entry] of files) checkSandbox(`its ${name}`, entry.data, problems);

  const control = files.get("control");
  if (!control) problems.push("it has no control file");
  else {
    const fields = readFields(control.data.toString("utf8"), problems);
    const wanted = controlFields(arch);
    for (const [name, value] of fields)
      if (!(name in wanted)) problems.push(`it has the control field ${name}: ${value}`);
    for (const [name, value] of Object.entries(wanted)) {
      const actual = fields.get(name);
      if (actual === undefined) problems.push(`it has no control field ${name}`);
      else if (value !== null && actual !== value)
        problems.push(`its control field ${name} is "${actual}", not "${value}"`);
    }
    const synopsis = fields.get("Description")?.split("\n")[0];
    if (synopsis !== undefined && synopsis !== LINUX.synopsis)
      problems.push(`its description starts "${synopsis}", not "${LINUX.synopsis}"`);
    if (!/^\d+$/.test(fields.get("Installed-Size") ?? "0"))
      problems.push("its control field Installed-Size is not a number");
  }

  // What dpkg runs as root: electron-builder's after-install, and an after-remove of ours.
  const scripts: [string, () => string, string][] = [
    ["postinst", afterInstall, "electron-builder's after-install for the app"],
    ["postrm", () => readFileSync(join(APP_DIR, LINUX_AFTER_REMOVE), "utf8"), LINUX_AFTER_REMOVE],
  ];
  for (const [name, expected, source] of scripts) {
    const script = files.get(name);
    if (!script) problems.push(`it has no ${name}`);
    else if (!matches(script.data.toString("utf8"), expected, problems))
      problems.push(`its ${name} is not ${source}`);
    else if ((script.mode & 0o755) !== 0o755) problems.push(`its ${name} is not a program`);
  }
}

/** Whether `text` is what `expected` gives; where that throws, a problem says why, and it is not. */
function matches(text: string, expected: () => string, problems: string[]): boolean {
  try {
    return text === expected();
  } catch (error) {
    problems.push((error as Error).message);
    return false;
  }
}

/** The folders the package installs into, which other packages share. */
const SHARED_FOLDERS = new Set([
  "./",
  "./opt/",
  "./usr/",
  "./usr/share/",
  "./usr/share/applications/",
  "./usr/share/icons/",
  "./usr/share/icons/hicolor/",
  "./usr/share/doc/",
]);

const ICON = new RegExp(
  `^\\./usr/share/icons/hicolor/(\\d+)x\\1/(apps/(${LINUX.executable}\\.png)?)?$`,
);

/** Whether the package may install `path`: the app's folder, its menu entry, icons and notes. */
function installs(path: string): boolean {
  return (
    SHARED_FOLDERS.has(path) ||
    path.startsWith(`.${LINUX.folder}/`) ||
    path === `./usr/share/applications/${LINUX.desktopFile}` ||
    ICON.test(path) ||
    path === `./usr/share/doc/${LINUX.package}/` ||
    path === `./usr/share/doc/${LINUX.package}/changelog.gz`
  );
}

const modeOf = (entry: ReadEntry) => entry.mode.toString(8).padStart(4, "0");

function checkData(entries: ReadEntry[], arch: DebArch, problems: string[]) {
  const seen = new Map<string, ReadEntry>();
  let programs = 0;
  for (const entry of entries) {
    const { path } = entry;
    const shown = path.replace(/^\./, "");
    if (seen.has(path)) problems.push(`it installs ${shown} twice`);
    seen.set(path, entry);
    if (!installs(path)) problems.push(`it installs ${shown}, outside what it should`);
    if (entry.type !== "0" && entry.type !== "5" && entry.type !== "2")
      problems.push(`${shown} is neither a file, a folder nor a link (type ${entry.type})`);
    if (entry.uid || entry.gid || !/^(root)?$/.test(entry.uname) || !/^(root)?$/.test(entry.gname))
      problems.push(`${shown} does not belong to root`);
    if (entry.mode & 0o7000)
      problems.push(`${shown} has mode ${modeOf(entry)}: setuid, setgid or sticky`);
    // A link's own mode means nothing: what it leads to has the mode that counts.
    if (entry.type !== "2" && entry.mode & 0o022)
      problems.push(`${shown} has mode ${modeOf(entry)}: others may change it`);
    if (
      entry.type === "2" &&
      !posix.resolve(posix.dirname(shown), entry.linkname).startsWith(`${LINUX.folder}/`)
    )
      problems.push(`${shown} links to ${entry.linkname}, outside ${LINUX.folder}`);
    if (entry.type !== "0") continue;
    if (!entry.data.subarray(0, 4).equals(ELF_MAGIC)) {
      checkSandbox(shown, entry.data, problems);
      continue;
    }
    programs++;
    try {
      const { machine } = readElf(entry.data);
      if (machine !== MACHINE[arch])
        problems.push(`${shown} is for ELF machine ${machine}, not ${arch}'s ${MACHINE[arch]}`);
    } catch (error) {
      problems.push(`${shown} ${(error as Error).message}`);
    }
  }
  if (programs === 0) problems.push("it holds no program");

  const file = (path: string, mode?: number): Buffer | null => {
    const entry = seen.get(`.${path}`);
    if (!entry || entry.type !== "0") {
      problems.push(`it does not install ${path}`);
      return null;
    }
    if (mode !== undefined && entry.mode !== mode)
      problems.push(`${path} has mode ${modeOf(entry)}, not ${mode.toString(8).padStart(4, "0")}`);
    return entry.data;
  };

  // The app, with its fuses, and its sandbox helper: setuid only where the postinst finds that it
  // has to be.
  const app = file(`${LINUX.folder}/${LINUX.executable}`, 0o755);
  file(`${LINUX.folder}/chrome-sandbox`, 0o755);
  if (app) {
    try {
      for (const fuse of wireMismatches(fuseWire(app), "linux"))
        problems.push(`the app's fuse ${fuse} is not as packaging sets it`);
    } catch (error) {
      problems.push(`the app ${(error as Error).message}`);
    }
  }

  const profile = file(`${LINUX.folder}/resources/apparmor-profile`);
  if (profile && profile.toString("utf8") !== APPARMOR_PROFILE)
    problems.push(
      "its AppArmor profile is not the one that only lets the app make user namespaces",
    );

  const archive = file(`${LINUX.folder}/resources/app.asar`);
  if (archive) {
    try {
      const manifest = asarFile(archive, "package.json");
      const desktopName =
        manifest &&
        (JSON.parse(manifest.toString("utf8")) as { desktopName?: unknown }).desktopName;
      if (!manifest) problems.push("the app's archive has no package.json");
      else if (desktopName !== LINUX.desktopFile)
        problems.push(
          `the app names its menu entry ${String(desktopName)}, not ${LINUX.desktopFile}`,
        );
    } catch (error) {
      problems.push(`the app's archive ${(error as Error).message}`);
    }
  }

  const entry = file(`/usr/share/applications/${LINUX.desktopFile}`);
  if (entry) checkMenuEntry(entry.toString("utf8"), problems);
  if (![...seen.keys()].some((path) => /\/apps\/[^/]+\.png$/.test(path) && ICON.test(path)))
    problems.push("it installs no icon for its menu entry");

  // fpm's changelog, dated in UTC (build.ts) rather than in the build computer's time zone.
  const changelog = file(`/usr/share/doc/${LINUX.package}/changelog.gz`);
  if (changelog) {
    try {
      const text = gunzipSync(changelog, { maxOutputLength: 1 << 20 }).toString("utf8");
      if (!/ \+0000\n$/.test(text)) problems.push("its changelog is not dated in UTC");
      checkSandbox(`/usr/share/doc/${LINUX.package}/changelog`, Buffer.from(text), problems);
    } catch (error) {
      problems.push(`its changelog cannot be read: ${(error as Error).message}`);
    }
  }
}

function checkSandbox(name: string, data: Buffer, problems: string[]) {
  for (const word of SANDBOX_OFF)
    if (data.includes(word)) problems.push(`${name} holds "${word}", which turns the sandbox off`);
}

/** What the menu entry has to say: how the app starts, opens links and finds its window. */
function checkMenuEntry(text: string, problems: string[]) {
  const wanted: Record<string, string> = {
    Type: "Application",
    Name: PRODUCT_NAME,
    Exec: LINUX.exec,
    Terminal: "false",
    Icon: LINUX.executable,
    StartupWMClass: LINUX.wmClass,
    MimeType: `x-scheme-handler/${CHAT_LINK_SCHEME};`,
    Categories: `${LINUX.category};`,
  };
  if (!text.startsWith("[Desktop Entry]\n")) problems.push("its menu entry is not a desktop entry");
  const fields = new Map<string, string>();
  for (const line of text.split("\n").slice(1)) {
    if (!line.trim() || line.startsWith("#")) continue;
    // A second group, such as an action, has a command of its own.
    const field = /^([A-Za-z0-9-]+(?:\[[^\]]+\])?)=(.*)$/.exec(line);
    if (!field || fields.has(field[1]!)) problems.push(`its menu entry has the line "${line}"`);
    else fields.set(field[1]!, field[2]!);
  }
  for (const [name, value] of Object.entries(wanted))
    if (fields.get(name) !== value)
      problems.push(`its menu entry's ${name} is "${fields.get(name) ?? ""}", not "${value}"`);
}

interface AsarNode {
  files?: Record<string, AsarNode>;
  offset?: string;
  size?: number;
  unpacked?: boolean;
}

/**
 * A file's bytes in an asar archive, or null where the archive does not hold it. The archive
 * starts with two pickles: the header's size, then the header, a JSON string after its length.
 * The files follow, each at its offset from the header's end.
 */
export function asarFile(archive: Buffer, path: string): Buffer | null {
  if (archive.length < 16 || archive.readUInt32LE(0) !== 4)
    throw new Error("is not an asar archive");
  const headerSize = archive.readUInt32LE(4);
  const length = archive.readUInt32LE(12);
  if (16 + length > archive.length || 8 + headerSize > archive.length)
    throw new Error("ends inside its header");
  let node: AsarNode | undefined = JSON.parse(archive.subarray(16, 16 + length).toString("utf8"));
  for (const part of path.split("/")) node = node?.files?.[part];
  if (!node || node.unpacked || typeof node.offset !== "string" || typeof node.size !== "number")
    return null;
  const start = 8 + headerSize + Number(node.offset);
  if (start + node.size > archive.length) throw new Error(`ends inside ${path}`);
  return archive.subarray(start, start + node.size);
}

if (import.meta.main) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error("usage: node packaging/deb-check.ts <file.deb>...");
    process.exit(2);
  }
  for (const path of files) {
    const arch = /_(amd64|arm64)\.deb$/.exec(path)?.[1] as DebArch | undefined;
    const problems = arch
      ? checkDeb(readFileSync(path), arch)
      : ["its name does not end in _amd64.deb or _arm64.deb"];
    for (const problem of problems) console.error(`${path}: ${problem}`);
    if (problems.length) process.exitCode = 1;
    else console.log(`${path} installs what it should, for ${arch}.`);
  }
}

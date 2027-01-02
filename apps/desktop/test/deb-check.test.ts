// The Debian package check (packaging/deb-check.ts), run on made-up packages: one laid out as
// electron-builder and fpm lay out Clawtrate's, and others that each differ from it in one way.
import { createPackage } from "@electron/asar";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { beforeAll, describe, expect, it } from "vitest";
import { tempDir } from "../../../test/temp-dir.ts";
import { LINUX, LINUX_AFTER_REMOVE } from "../packaging/config.ts";
import {
  afterInstall,
  APPARMOR_PROFILE,
  asarFile,
  checkDeb,
  controlFields,
  type DebArch,
} from "../packaging/deb-check.ts";
import { EM_AARCH64, EM_X86_64 } from "../packaging/engine-binary.ts";

const APP = join(import.meta.dirname, "..");
const FUSE_SENTINEL = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX";
/** The fuses as packaging flips them on Linux: Node's entry points off, the archive only. */
const LINUX_WIRE = "000001011";
const MACHINE = { amd64: EM_X86_64, arm64: EM_AARCH64 };

/** A 64-bit little-endian ELF file for `machine` with no program headers, then `rest`. */
function elf(machine: number, rest = ""): Buffer {
  const header = Buffer.alloc(64);
  header.write("\x7fELF", 0, "latin1");
  header[4] = 2;
  header[5] = 1;
  header[6] = 1;
  header.writeUInt16LE(machine, 18);
  header.writeUInt16LE(56, 54);
  return Buffer.concat([header, Buffer.from(rest, "latin1")]);
}

const app = (machine: number, wire = LINUX_WIRE) =>
  elf(machine, `${FUSE_SENTINEL}\x01${String.fromCharCode(wire.length)}${wire}`);

interface Entry {
  path: string;
  mode: number;
  data?: Uint8Array | string;
  type?: string;
  linkname?: string;
  uid?: number;
}

/** A ustar archive of `entries` in their order, as GNU tar writes fpm's. */
function tar(entries: Entry[]): Buffer {
  const parts: Buffer[] = [];
  for (const entry of entries) {
    const data = Buffer.from(entry.data ?? "");
    const header = Buffer.alloc(512);
    header.write(entry.path, 0, 100);
    header.write(entry.mode.toString(8).padStart(7, "0"), 100);
    header.write((entry.uid ?? 0).toString(8).padStart(7, "0"), 108);
    header.write("0000000", 116);
    header.write(data.length.toString(8).padStart(11, "0"), 124);
    header.write("00000000000", 136);
    header.write(entry.type ?? (entry.path.endsWith("/") ? "5" : "0"), 156);
    header.write(entry.linkname ?? "", 157, 100);
    header.write("ustar  \0", 257, "latin1");
    header.fill(0x20, 148, 156);
    let sum = 0;
    for (const byte of header) sum += byte;
    header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, "latin1");
    parts.push(header, data, Buffer.alloc((512 - (data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

/** An `ar` archive of `members`, as a Debian package is one. */
function ar(members: [string, Uint8Array][]): Buffer {
  const parts: Uint8Array[] = [Buffer.from("!<arch>\n")];
  for (const [name, data] of members) {
    const fields = [
      name.padEnd(16),
      "0".padEnd(12),
      "0".padEnd(6),
      "0".padEnd(6),
      "100644".padEnd(8),
    ];
    parts.push(Buffer.from(`${fields.join("")}${String(data.length).padEnd(10)}\`\n`), data);
    if (data.length % 2) parts.push(Buffer.from("\n"));
  }
  return Buffer.concat(parts);
}

const DESKTOP = [
  "[Desktop Entry]",
  "Name=Clawtrate",
  "Exec=/opt/Clawtrate/clawtrate -- %u",
  "Terminal=false",
  "Type=Application",
  "Icon=clawtrate",
  "StartupWMClass=clawtrate",
  "Comment=Your agents, orchestrated.",
  "MimeType=x-scheme-handler/clawtrate;",
  "Categories=Utility;",
  "",
].join("\n");

const CHANGELOG = (zone: string) =>
  "clawtrate (0.2.0) ; urgency=medium\n\n  * Package created with FPM.\n\n" +
  ` -- Clawtrate contributors  Mon, 28 Dec 2026 23:56:30 ${zone}\n`;

const FOLDERS = [
  "./",
  "./opt/",
  "./opt/Clawtrate/",
  "./opt/Clawtrate/resources/",
  "./usr/",
  "./usr/share/",
  "./usr/share/applications/",
  "./usr/share/icons/",
  "./usr/share/icons/hicolor/",
  "./usr/share/icons/hicolor/512x512/",
  "./usr/share/icons/hicolor/512x512/apps/",
  "./usr/share/doc/",
  "./usr/share/doc/clawtrate/",
];

let ARCHIVE: Buffer;

/** A control file as fpm writes the package's: every field, the description's second line too. */
function control(arch: DebArch, edit: Record<string, string | null> = {}): string {
  const fields = {
    ...controlFields(arch),
    "Installed-Size": "294792",
    Description: `${LINUX.synopsis}\n  Your agents, orchestrated.`,
    ...edit,
  };
  return Object.entries(fields)
    .filter(([, value]) => value !== null)
    .map(([name, value]) => `${name}: ${value}`)
    .join("\n")
    .concat("\n");
}

type Edit = (entries: Entry[]) => Entry[];
const change =
  (path: string, values: Partial<Entry>): Edit =>
  (entries) =>
    entries.map((entry) => (entry.path === path ? { ...entry, ...values } : entry));
const add =
  (...added: Entry[]): Edit =>
  (entries) => [...entries, ...added];

/** A package for `arch`, as electron-builder builds Clawtrate's, with `edits` made to it. */
function deb(arch: DebArch, edits: { control?: Edit; data?: Edit } = {}): Buffer {
  const machine = MACHINE[arch];
  const controlPart: Entry[] = [
    { path: "./", mode: 0o755 },
    { path: "./control", mode: 0o644, data: control(arch) },
    { path: "./md5sums", mode: 0o644, data: "" },
    { path: "./postinst", mode: 0o755, data: afterInstall() },
    { path: "./postrm", mode: 0o755, data: readFileSync(join(APP, LINUX_AFTER_REMOVE)) },
  ];
  const dataPart: Entry[] = [
    ...FOLDERS.map((path) => ({ path, mode: 0o755 })),
    { path: "./opt/Clawtrate/clawtrate", mode: 0o755, data: app(machine) },
    { path: "./opt/Clawtrate/chrome-sandbox", mode: 0o755, data: elf(machine) },
    { path: "./opt/Clawtrate/libffmpeg.so", mode: 0o755, data: elf(machine) },
    { path: "./opt/Clawtrate/resources.pak", mode: 0o644, data: "resources" },
    { path: "./opt/Clawtrate/resources/app.asar", mode: 0o644, data: ARCHIVE },
    { path: "./opt/Clawtrate/resources/apparmor-profile", mode: 0o644, data: APPARMOR_PROFILE },
    { path: "./usr/share/applications/clawtrate.desktop", mode: 0o644, data: DESKTOP },
    { path: "./usr/share/icons/hicolor/512x512/apps/clawtrate.png", mode: 0o644, data: "png" },
    {
      path: "./usr/share/doc/clawtrate/changelog.gz",
      mode: 0o644,
      data: gzipSync(CHANGELOG("+0000")),
    },
  ];
  return ar([
    ["debian-binary", Buffer.from("2.0\n")],
    ["control.tar.gz", gzipSync(tar(edits.control?.(controlPart) ?? controlPart))],
    ["data.tar.gz", gzipSync(tar(edits.data?.(dataPart) ?? dataPart))],
  ]);
}

/** The app's archive, made by Electron's own asar, holding `files`. */
async function archive(files: Record<string, string>): Promise<Buffer> {
  const dir = tempDir("clawtrate-deb-check-");
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(dir, "app", path, ".."), { recursive: true });
    writeFileSync(join(dir, "app", path), text);
  }
  await createPackage(join(dir, "app"), join(dir, "app.asar"));
  return readFileSync(join(dir, "app.asar"));
}

const MANIFEST = { name: "@clawtrate/desktop", version: "0.2.0", desktopName: "clawtrate.desktop" };

beforeAll(async () => {
  ARCHIVE = await archive({
    "package.json": JSON.stringify(MANIFEST),
    "out/main/index.js": "app.enableSandbox();\n",
  });
});

const withArchive = (buffer: Buffer): Edit =>
  change("./opt/Clawtrate/resources/app.asar", { data: buffer });

describe("the Debian package check", () => {
  it("#6985: passes a package laid out as electron-builder lays out Clawtrate's, for each architecture", () => {
    for (const arch of LINUX.architectures) expect(checkDeb(deb(arch), arch), arch).toEqual([]);
    expect(asarFile(ARCHIVE, "out/main/index.js")?.toString()).toBe("app.enableSandbox();\n");
    expect(asarFile(ARCHIVE, "out/main/missing.js")).toBeNull();
  });

  it("#6985: refuses a package with a program or library for another processor", () => {
    expect(checkDeb(deb("arm64"), "amd64")).toEqual(
      expect.arrayContaining([
        'its control field Architecture is "arm64", not "amd64"',
        "/opt/Clawtrate/clawtrate is for ELF machine 183, not amd64's 62",
        "/opt/Clawtrate/chrome-sandbox is for ELF machine 183, not amd64's 62",
      ]),
    );
    const library = change("./opt/Clawtrate/libffmpeg.so", { data: elf(EM_AARCH64) });
    expect(checkDeb(deb("amd64", { data: library }), "amd64")).toEqual([
      "/opt/Clawtrate/libffmpeg.so is for ELF machine 183, not amd64's 62",
    ]);
    const short = change("./opt/Clawtrate/libffmpeg.so", { data: "\x7fELF" });
    expect(checkDeb(deb("amd64", { data: short }), "amd64")).toEqual([
      "/opt/Clawtrate/libffmpeg.so is not an ELF file",
    ]);
  });

  it("#6985: refuses a package that installs anything but the app's folder, its menu entry, icons and notes", () => {
    const outside = add(
      { path: "./etc/", mode: 0o755 },
      { path: "./etc/apparmor.d/", mode: 0o755 },
      { path: "./etc/apparmor.d/clawtrate", mode: 0o644, data: APPARMOR_PROFILE },
      { path: "./usr/bin/clawtrate", mode: 0o777, type: "2", linkname: "/opt/Clawtrate/clawtrate" },
      { path: "./usr/share/icons/hicolor/512x512/apps/other.png", mode: 0o644, data: "png" },
    );
    expect(checkDeb(deb("amd64", { data: outside }), "amd64")).toEqual([
      "it installs /etc/, outside what it should",
      "it installs /etc/apparmor.d/, outside what it should",
      "it installs /etc/apparmor.d/clawtrate, outside what it should",
      "it installs /usr/bin/clawtrate, outside what it should",
      "it installs /usr/share/icons/hicolor/512x512/apps/other.png, outside what it should",
    ]);
    // A link in the app's folder stays inside it.
    const links = add(
      { path: "./opt/Clawtrate/libGLESv2.so", mode: 0o755, type: "2", linkname: "libffmpeg.so" },
      { path: "./opt/Clawtrate/system", mode: 0o755, type: "2", linkname: "../../usr/lib/x.so" },
      {
        path: "./opt/Clawtrate/hard",
        mode: 0o755,
        type: "1",
        linkname: "./opt/Clawtrate/clawtrate",
      },
    );
    expect(checkDeb(deb("amd64", { data: links }), "amd64")).toEqual([
      "/opt/Clawtrate/system links to ../../usr/lib/x.so, outside /opt/Clawtrate",
      "/opt/Clawtrate/hard is neither a file, a folder nor a link (type 1)",
    ]);
  });

  it("#6985: refuses a package with a file that is not root's, is setuid or that others may change", () => {
    const sandbox = change("./opt/Clawtrate/chrome-sandbox", { mode: 0o4755 });
    expect(checkDeb(deb("amd64", { data: sandbox }), "amd64")).toEqual([
      "/opt/Clawtrate/chrome-sandbox has mode 4755: setuid, setgid or sticky",
      "/opt/Clawtrate/chrome-sandbox has mode 4755, not 0755",
    ]);
    const owned = change("./opt/Clawtrate/resources.pak", { uid: 1000 });
    expect(checkDeb(deb("amd64", { data: owned }), "amd64")).toEqual([
      "/opt/Clawtrate/resources.pak does not belong to root",
    ]);
    const writable = change("./opt/Clawtrate/resources/", { mode: 0o775 });
    expect(checkDeb(deb("amd64", { data: writable }), "amd64")).toEqual([
      "/opt/Clawtrate/resources/ has mode 0775: others may change it",
    ]);
  });

  it("#6985: refuses a package in which anything turns Chromium's sandbox off", async () => {
    const entry = change("./usr/share/applications/clawtrate.desktop", {
      data: DESKTOP.replace("clawtrate -- %u", "clawtrate --no-sandbox -- %u"),
    });
    expect(checkDeb(deb("amd64", { data: entry }), "amd64")).toEqual([
      '/usr/share/applications/clawtrate.desktop holds "no-sandbox", which turns the sandbox off',
      'its menu entry\'s Exec is "/opt/Clawtrate/clawtrate --no-sandbox -- %u", not "/opt/Clawtrate/clawtrate -- %u"',
    ]);
    const switched = await archive({
      "package.json": JSON.stringify(MANIFEST),
      "out/main/index.js": 'app.commandLine.appendSwitch("no-sandbox");\n',
    });
    expect(checkDeb(deb("amd64", { data: withArchive(switched) }), "amd64")).toEqual([
      '/opt/Clawtrate/resources/app.asar holds "no-sandbox", which turns the sandbox off',
    ]);
    const script = change("./postinst", {
      data: `${afterInstall()}\necho 'export ELECTRON_DISABLE_SANDBOX=1' > /etc/profile.d/clawtrate.sh\n`,
    });
    expect(checkDeb(deb("amd64", { control: script }), "amd64")).toEqual([
      'its postinst holds "ELECTRON_DISABLE_SANDBOX", which turns the sandbox off',
      "its postinst is not electron-builder's after-install for the app",
    ]);
  });

  it("#6985: the menu entry has to start the app with a link after --, take clawtrate: links and name the window's class", () => {
    const entry = (text: string) =>
      checkDeb(
        deb("amd64", {
          data: change("./usr/share/applications/clawtrate.desktop", { data: text }),
        }),
        "amd64",
      );
    expect(entry(DESKTOP.replace("clawtrate -- %u", "clawtrate %U"))).toEqual([
      'its menu entry\'s Exec is "/opt/Clawtrate/clawtrate %U", not "/opt/Clawtrate/clawtrate -- %u"',
    ]);
    expect(entry(DESKTOP.replace("MimeType=x-scheme-handler/clawtrate;\n", ""))).toEqual([
      `its menu entry's MimeType is "", not "x-scheme-handler/clawtrate;"`,
    ]);
    expect(entry(DESKTOP.replace("StartupWMClass=clawtrate", "StartupWMClass=Clawtrate"))).toEqual([
      'its menu entry\'s StartupWMClass is "Clawtrate", not "clawtrate"',
    ]);
    expect(
      entry(`${DESKTOP}\n[Desktop Action Open]\nExec=/opt/Clawtrate/clawtrate --no-sandbox\n`),
    ).toEqual([
      '/usr/share/applications/clawtrate.desktop holds "no-sandbox", which turns the sandbox off',
      'its menu entry has the line "[Desktop Action Open]"',
      'its menu entry has the line "Exec=/opt/Clawtrate/clawtrate --no-sandbox"',
    ]);
  });

  it("#6985: the app has to give its window the menu entry's name and load only from its archive", async () => {
    const unnamed = await archive({
      "package.json": JSON.stringify({ ...MANIFEST, desktopName: undefined }),
    });
    expect(checkDeb(deb("amd64", { data: withArchive(unnamed) }), "amd64")).toEqual([
      "the app names its menu entry undefined, not clawtrate.desktop",
    ]);
    expect(
      checkDeb(deb("amd64", { data: withArchive(Buffer.from("not an archive")) }), "amd64"),
    ).toEqual(["the app's archive is not an asar archive"]);
    // Electron's own defaults, with nothing flipped: Node's entry points on, any folder loaded.
    const unflipped = change("./opt/Clawtrate/clawtrate", { data: app(EM_X86_64, "101100011") });
    expect(checkDeb(deb("amd64", { data: unflipped }), "amd64")).toEqual([
      "the app's fuse RunAsNode is not as packaging sets it",
      "the app's fuse EnableNodeOptionsEnvironmentVariable is not as packaging sets it",
      "the app's fuse EnableNodeCliInspectArguments is not as packaging sets it",
      "the app's fuse OnlyLoadAppFromAsar is not as packaging sets it",
    ]);
    const unmarked = change("./opt/Clawtrate/clawtrate", { data: elf(EM_X86_64) });
    expect(checkDeb(deb("amd64", { data: unmarked }), "amd64")).toEqual([
      "the app does not have one fuse marker",
    ]);
  });

  it("#6985: the control fields have to name the package, its maintainer and all it needs", () => {
    const fields = (edit: Record<string, string | null>) =>
      checkDeb(
        deb("amd64", { control: change("./control", { data: control("amd64", edit) }) }),
        "amd64",
      );
    expect(
      fields({ Depends: LINUX.depends.filter((name) => name !== "libgbm1").join(", ") }),
    ).toEqual([
      `its control field Depends is "${LINUX.depends.slice(0, -1).join(", ")}", not "${LINUX.depends.join(", ")}"`,
    ]);
    expect(fields({ Recommends: "libappindicator3-1" })).toEqual([
      "it has the control field Recommends: libappindicator3-1",
    ]);
    expect(fields({ Section: "default", License: "unknown", Homepage: null })).toEqual([
      'its control field License is "unknown", not "MIT"',
      'its control field Section is "default", not "utils"',
      "it has no control field Homepage",
    ]);
    expect(fields({ Maintainer: "Someone else" })).toEqual([
      'its control field Maintainer is "Someone else", not "Clawtrate contributors"',
    ]);
    expect(fields({ Description: "Clawtrate\n  Your agents, orchestrated." })).toEqual([
      `its description starts "Clawtrate", not "${LINUX.synopsis}"`,
    ]);
  });

  it("#6985: dpkg may run electron-builder's after-install and Clawtrate's own after-remove, and nothing else", () => {
    const builder = createRequire(
      createRequire(join(APP, "package.json")).resolve("electron-builder"),
    );
    const theirs = readFileSync(
      join(builder.resolve("app-builder-lib/package.json"), "../templates/linux/after-remove.tpl"),
      "utf8",
    )
      .replaceAll("${executable}", "clawtrate")
      .replaceAll("${sanitizedProductName}", "Clawtrate");
    expect(
      checkDeb(deb("amd64", { control: change("./postrm", { data: theirs }) }), "amd64"),
    ).toEqual([`its postrm is not ${LINUX_AFTER_REMOVE}`]);
    const preinst = add({ path: "./preinst", mode: 0o755, data: "#!/bin/sh\n" });
    expect(checkDeb(deb("amd64", { control: preinst }), "amd64")).toEqual([
      "its control part holds ./preinst, which dpkg would read or run",
    ]);
    const plain = change("./postrm", { mode: 0o644 });
    expect(checkDeb(deb("amd64", { control: plain }), "amd64")).toEqual([
      "its postrm is not a program",
    ]);
  });

  it("#6985: Clawtrate's own after-remove removes what electron-builder's after-install made, by the names packaging gives", () => {
    const script = readFileSync(join(APP, LINUX_AFTER_REMOVE), "utf8");
    const program = `${LINUX.folder}/${LINUX.executable}`;
    expect(script).toContain(`update-alternatives --remove ${LINUX.executable} ${program}`);
    expect(script).toContain(
      `if [ "$(readlink /usr/bin/${LINUX.executable})" = ${program} ]; then`,
    );
    expect(script).toContain(`rm -f /usr/bin/${LINUX.executable}`);
    expect(script).toContain(`profile=/etc/apparmor.d/${LINUX.executable}`);
    expect(script).toContain(
      `rm -f /var/cache/apparmor/*/${LINUX.executable} /etc/apparmor.d/cache/${LINUX.executable}`,
    );
    // The after-install makes the link and the profile under these same names.
    expect(afterInstall()).toContain(
      `'/usr/bin/${LINUX.executable}' '${LINUX.executable}' '${program}'`,
    );
    expect(afterInstall()).toContain(
      `APPARMOR_PROFILE_TARGET='/etc/apparmor.d/${LINUX.executable}'`,
    );
  });

  it("#6985: the AppArmor profile is electron-builder's, which lets the app alone make user namespaces", () => {
    const builder = createRequire(
      createRequire(join(APP, "package.json")).resolve("electron-builder"),
    );
    const template = readFileSync(
      join(
        builder.resolve("app-builder-lib/package.json"),
        "../templates/linux/apparmor-profile.tpl",
      ),
      "utf8",
    );
    expect(
      template
        .replaceAll("${executable}", "clawtrate")
        .replaceAll("${sanitizedProductName}", "Clawtrate"),
    ).toBe(APPARMOR_PROFILE);
    expect(APPARMOR_PROFILE).toContain(
      'profile "clawtrate" "/opt/Clawtrate/clawtrate" flags=(unconfined) {\n  userns,\n',
    );
    const wider = change("./opt/Clawtrate/resources/apparmor-profile", {
      data: APPARMOR_PROFILE.replace('"/opt/Clawtrate/clawtrate"', '"/opt/Clawtrate/**"'),
    });
    expect(checkDeb(deb("amd64", { data: wider }), "amd64")).toEqual([
      "its AppArmor profile is not the one that only lets the app make user namespaces",
    ]);
  });

  it("#6985: refuses anything but a gzipped package, and a changelog dated in the build computer's time zone", () => {
    expect(checkDeb(Buffer.from("not a package"), "amd64")).toEqual([
      "it is not a Debian package: it does not start as an ar archive",
    ]);
    const zstd = ar([
      ["debian-binary", Buffer.from("2.0\n")],
      ["control.tar.zst", Buffer.alloc(0)],
      ["data.tar.zst", Buffer.alloc(0)],
    ]);
    expect(checkDeb(zstd, "amd64")).toEqual([
      "its parts are debian-binary, control.tar.zst, data.tar.zst, not debian-binary, control.tar.gz, data.tar.gz",
    ]);
    const local = change("./usr/share/doc/clawtrate/changelog.gz", {
      data: gzipSync(CHANGELOG("-0500")),
    });
    expect(checkDeb(deb("amd64", { data: local }), "amd64")).toEqual([
      "its changelog is not dated in UTC",
    ]);
  });
});

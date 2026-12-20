// Who gets the microphone in the signed Mac app: the app and its speech helper, and nothing else.
//
// Developer ID builds are signed by electron-builder 26.18.1 through @electron/osx-sign, inside out,
// the app last. Its options for each file (`getOptionsForFile` in MacTargetHelper.js) give
// `mac.entitlements` to the app alone and electron-builder's default entitlements to every piece of
// nested code, so `mac.sign` (`doSign` in macPackager.js) wraps those options for exactly one path,
// the speech helper, and leaves every other option and every other file as they were. The signed
// app is checked before it is notarized.
//
// Ad hoc builds are signed here, in afterPack: each piece of nested code where it is accounted for,
// as `codesign --deep` signed it before, the speech helper with its own entitlement, then the app
// with its own and without --deep, so nothing signed after the helper re-signs it.

import { execFileSync, spawnSync } from "node:child_process";
import { closeSync, lstatSync, openSync, readdirSync, readFileSync, readSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { PRODUCT_NAME } from "../src/main/identity.ts";
import { SPEECH_FILE, SPEECH_ID } from "./speech.ts";

export const AUDIO_INPUT = "com.apple.security.device.audio-input";
/** electron-builder's default entitlements and the microphone. */
export const APP_ENTITLEMENTS = join(import.meta.dirname, "mac", "app.entitlements.plist");
/** The microphone only. */
export const SPEECH_ENTITLEMENTS = join(import.meta.dirname, "mac", "speech.entitlements.plist");

/** The speech helper in an app bundle. */
export const speechHelper = (app: string) => resolve(app, "Contents", "Helpers", SPEECH_FILE);

/** What electron-builder hands `mac.sign`: osx-sign's options, with its options for each file. */
export type SignOptions = { app: string; optionsForFile?: (file: string) => object };

/**
 * electron-builder's own signing options, with the helper's entitlements for the helper alone:
 * every other option, and every other file's options, are electron-builder's.
 */
export function speechOptions<T extends SignOptions>(options: T): T {
  const helper = speechHelper(options.app);
  const given = options.optionsForFile;
  return {
    ...options,
    optionsForFile: (file: string) => {
      const own = given?.(file) ?? {};
      return resolve(file) === helper ? { ...own, entitlements: SPEECH_ENTITLEMENTS } : own;
    },
  };
}

/**
 * The signing electron-builder does when `mac.sign` is not set (`sign` in macCodeSign.js:
 * osx-sign's signAsync, tried again on a failure). Only a signed build loads it.
 */
export function electronBuilderSign(): (options: SignOptions) => Promise<void> {
  const builder = createRequire(import.meta.url).resolve("electron-builder");
  return (
    createRequire(builder)("app-builder-lib/out/codeSign/macCodeSign.js") as {
      sign(options: SignOptions): Promise<void>;
    }
  ).sign;
}

/**
 * `mac.sign` for Developer ID builds: `sign`, electron-builder's own, with the helper's options,
 * then the signed app checked, before electron-builder notarizes it.
 */
export async function signDeveloperId<T extends SignOptions>(
  options: T,
  sign: (options: T) => Promise<unknown>,
): Promise<void> {
  await sign(speechOptions(options));
  checkMicrophone(options.app, "developer-id");
}

/** What codesign says of a file that has no signature; any other failure is an error. */
const NOT_SIGNED = "code object is not signed at all";

/** Whether `file` (its `arch` slice when given) has no signature at all. Throws on any other failure. */
export function unsigned(file: string, arch?: string): boolean {
  const shown = spawnSync("codesign", ["--display", ...(arch ? ["--arch", arch] : []), file], {
    encoding: "utf8",
  });
  if (shown.status === 0) return false;
  if (shown.stderr.includes(NOT_SIGNED)) return true;
  throw new Error(`codesign could not read ${file}: ${shown.stderr.trim()}`);
}

/** The keys of a property list whose value is true, sorted. */
function trueKeys(plist: string): string[] {
  if (!plist.trim()) return [];
  const json = execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], {
    input: plist,
    encoding: "utf8",
  });
  const values = JSON.parse(json) as Record<string, unknown>;
  return Object.keys(values)
    .filter((key) => values[key] === true)
    .sort();
}

/**
 * The entitlements a signature turns on (set to true), for one architecture when `arch` is given.
 * Code with no signature at all carries none; any other failure to read one throws.
 */
export function entitlementKeys(target: string, arch?: string): string[] {
  const shown = spawnSync(
    "codesign",
    ["--display", "--entitlements", "-", "--xml", ...(arch ? ["--arch", arch] : []), target],
    { encoding: "utf8" },
  );
  if (shown.status !== 0) {
    if (shown.stderr.includes(NOT_SIGNED)) return [];
    throw new Error(`codesign could not read ${target}'s entitlements: ${shown.stderr.trim()}`);
  }
  return trueKeys(shown.stdout);
}

/** The architectures of a Mach-O file's slices. */
export function slices(file: string): string[] {
  return execFileSync("/usr/bin/lipo", ["-archs", file], { encoding: "utf8" }).trim().split(/\s+/);
}

/** The entitlements an entitlements file turns on. */
export function fileKeys(file: string): string[] {
  return trueKeys(readFileSync(file, "utf8"));
}

const MACH_O = new Set(["feedface", "feedfacf", "cefaedfe", "cffaedfe", "cafebabe", "bebafeca"]);

function machO(file: string): boolean {
  const fd = openSync(file, "r");
  try {
    const head = Buffer.alloc(4);
    return readSync(fd, head, 0, 4, 0) === 4 && MACH_O.has(head.toString("hex"));
  } finally {
    closeSync(fd);
  }
}

/**
 * Every bundle and Mach-O file inside `folder` (an app's Contents by default), each listed after
 * what it encloses; links are not followed.
 */
export function nestedCode(app: string, folder = join(app, "Contents")): string[] {
  const found: string[] = [];
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder)) {
      const path = join(folder, entry);
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        walk(path);
        if (entry.endsWith(".app") || entry.endsWith(".framework")) found.push(path);
      } else if (stat.isFile() && machO(path)) found.push(path);
    }
  };
  walk(folder);
  return found;
}

/** Whether `file` is a bundle's own executable, which the bundle's signature signs. */
const mainExecutable = (file: string) =>
  /\.app\/Contents\/MacOS\/[^/]+$/.test(file) ||
  /\/([^/]+)\.framework\/Versions\/[^/]+\/\1$/.test(file);

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

/**
 * The microphone in a signed app: the app carries its own entitlements, the speech helper only the
 * microphone, on both architectures, and nothing else carries the microphone. Every slice of every
 * piece of code is signed. Ad hoc, nothing else
 * carries any entitlement, as before the helper; with a Developer ID, the app and the helper are
 * signed by one team with the hardened runtime. Throws naming what differs.
 */
export function checkMicrophone(app: string, plan: "developer-id" | "ad-hoc"): void {
  const helper = speechHelper(app);
  const executable = resolve(app, "Contents", "MacOS", PRODUCT_NAME);
  for (const arch of [undefined, ...slices(executable)])
    if (!same(entitlementKeys(arch ? executable : app, arch), fileKeys(APP_ENTITLEMENTS)))
      throw new Error(
        `${app}${arch ? ` (${arch})` : ""} is not signed with the app's entitlements.`,
      );
  for (const arch of ["arm64", "x86_64"] as const)
    if (!same(entitlementKeys(helper, arch), [AUDIO_INPUT]))
      throw new Error(`${SPEECH_FILE} (${arch}) carries more or less than the microphone.`);
  // The app's own executable carries the app's signature.
  const itself = [helper, executable];
  // Every slice of every Mach-O file, signed, and each bundle as codesign shows it.
  for (const code of nestedCode(app)) {
    if (itself.includes(resolve(code))) continue;
    for (const arch of lstatSync(code).isFile() ? slices(code) : [undefined]) {
      if (unsigned(code, arch))
        throw new Error(`${code}${arch ? ` (${arch})` : ""} has no signature.`);
      const keys = entitlementKeys(code, arch);
      if (plan === "ad-hoc" ? keys.length > 0 : keys.includes(AUDIO_INPUT))
        throw new Error(
          `${code}${arch ? ` (${arch})` : ""} carries ${plan === "ad-hoc" ? "entitlements" : "the microphone"}.`,
        );
    }
  }
  if (plan === "ad-hoc") return;
  const signature = (target: string, arch?: string) => {
    const shown = spawnSync(
      "codesign",
      ["--display", "--verbose=2", ...(arch ? ["--arch", arch] : []), target],
      { encoding: "utf8" },
    );
    const field = (name: string) => new RegExp(`^${name}=(.*)$`, "m").exec(shown.stderr)?.[1];
    return {
      identifier: field("Identifier"),
      team: field("TeamIdentifier"),
      runtime: /flags=0x[0-9a-f]+\([^)]*\bruntime\b/.test(shown.stderr),
    };
  };
  const own = signature(app);
  if (!own.team || own.team === "not set" || !own.runtime)
    throw new Error(`${app} is not signed by a team with the hardened runtime.`);
  for (const arch of ["arm64", "x86_64"]) {
    const { identifier, team, runtime } = signature(helper, arch);
    if (identifier !== SPEECH_ID || team !== own.team || !runtime)
      throw new Error(
        `${SPEECH_FILE} (${arch}) is not signed as ${SPEECH_ID} by the app's team with the hardened runtime.`,
      );
  }
}

/**
 * Sign an unsigned build ad hoc ("-": no certificate, no keychain). `helpers` is every file
 * afterPack put in Contents/Helpers; anything there or elsewhere that is not accounted for stops
 * the build. Inside out, the app last: each helper file, the speech helper with the microphone;
 * in each bundle in Frameworks, each Mach-O file with no signature at all (Electron's Intel
 * libraries and Squirrel's ShipIt come so), then the bundle with everything inside it; then the
 * app with its own entitlements. Only the app and the speech helper get entitlements.
 */
export function signAdHoc(app: string, helpers: readonly string[]): void {
  const contents = join(app, "Contents");
  const unexpected = (where: string, entries: string[]) => {
    if (entries.length)
      throw new Error(`Nested code not accounted for in ${where}: ${entries.join(", ")}.`);
  };
  const known = [
    "Frameworks",
    "Helpers",
    "Info.plist",
    "MacOS",
    "PkgInfo",
    "Resources",
    "_CodeSignature",
  ];
  unexpected(
    "Contents",
    readdirSync(contents).filter((entry) => !known.includes(entry)),
  );
  unexpected(
    "MacOS",
    readdirSync(join(contents, "MacOS")).filter((entry) => entry !== PRODUCT_NAME),
  );
  const staged = readdirSync(join(contents, "Helpers"));
  unexpected(
    "Helpers",
    staged.filter((entry) => !helpers.includes(entry)),
  );
  unexpected(
    "Helpers (missing)",
    helpers.filter((entry) => !staged.includes(entry)),
  );
  const frameworks = readdirSync(join(contents, "Frameworks"));
  unexpected(
    "Frameworks",
    frameworks.filter((entry) => !/\.(app|framework)$/.test(entry)),
  );
  const codesign = (args: string[]) => execFileSync("codesign", args, { stdio: "inherit" });
  for (const entry of staged)
    codesign([
      "--force",
      "--sign",
      "-",
      ...(entry === SPEECH_FILE ? ["--entitlements", SPEECH_ENTITLEMENTS] : []),
      join(contents, "Helpers", entry),
    ]);
  for (const entry of frameworks) {
    const bundle = join(contents, "Frameworks", entry);
    for (const code of nestedCode(app, bundle))
      if (lstatSync(code).isFile() && !mainExecutable(code) && unsigned(code))
        codesign(["--force", "--sign", "-", code]);
    codesign(["--force", "--deep", "--sign", "-", bundle]);
  }
  codesign(["--force", "--sign", "-", "--entitlements", APP_ENTITLEMENTS, app]);
  codesign(["--verify", "--deep", "--strict", app]);
}

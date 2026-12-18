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
import { closeSync, lstatSync, openSync, readdirSync, readSync } from "node:fs";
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

/** The entitlements' keys a signature carries, for one architecture when `arch` is given. */
export function entitlementKeys(target: string, arch?: "arm64" | "x86_64"): string[] {
  const shown = execFileSync(
    "codesign",
    ["--display", "--entitlements", "-", "--xml", ...(arch ? ["--arch", arch] : []), target],
    { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  );
  return [...shown.matchAll(/<key>([^<]+)<\/key>/g)].map(([, key]) => key!).sort();
}

/** The keys of an entitlements file. */
export function fileKeys(file: string): string[] {
  const text = execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", file], {
    encoding: "utf8",
  });
  return [...text.matchAll(/<key>([^<]+)<\/key>/g)].map(([, key]) => key!).sort();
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

/** Every bundle and Mach-O file inside an app, the app itself excluded; links are not followed. */
export function nestedCode(app: string): string[] {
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
  walk(join(app, "Contents"));
  return found.sort();
}

const same = (a: readonly string[], b: readonly string[]) =>
  a.length === b.length && a.every((key, index) => key === b[index]);

/**
 * The microphone in a signed app: the app carries its own entitlements, the speech helper only the
 * microphone, on both architectures, and nothing else carries the microphone. Ad hoc, nothing else
 * carries any entitlement, as before the helper; with a Developer ID, the app and the helper are
 * signed by one team with the hardened runtime. Throws naming what differs.
 */
export function checkMicrophone(app: string, plan: "developer-id" | "ad-hoc"): void {
  const helper = speechHelper(app);
  if (!same(entitlementKeys(app), fileKeys(APP_ENTITLEMENTS)))
    throw new Error(`${app} is not signed with the app's entitlements.`);
  for (const arch of ["arm64", "x86_64"] as const)
    if (!same(entitlementKeys(helper, arch), [AUDIO_INPUT]))
      throw new Error(`${SPEECH_FILE} (${arch}) carries more or less than the microphone.`);
  // The app's own executable carries the app's signature.
  const itself = [helper, resolve(app, "Contents", "MacOS", PRODUCT_NAME)];
  for (const code of nestedCode(app)) {
    if (itself.includes(resolve(code))) continue;
    const keys = entitlementKeys(code);
    if (plan === "ad-hoc" ? keys.length > 0 : keys.includes(AUDIO_INPUT))
      throw new Error(`${code} carries ${plan === "ad-hoc" ? "entitlements" : "the microphone"}.`);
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
 * the build. Inside out, the app last: each helper file, the speech helper with the microphone,
 * each bundle in Frameworks with everything inside it, then the app with its own entitlements.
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
  for (const entry of frameworks)
    codesign(["--force", "--deep", "--sign", "-", join(contents, "Frameworks", entry)]);
  codesign(["--force", "--sign", "-", "--entitlements", APP_ENTITLEMENTS, app]);
  codesign(["--verify", "--deep", "--strict", app]);
}

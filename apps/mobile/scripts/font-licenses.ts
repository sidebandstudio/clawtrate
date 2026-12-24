// Writes the notices Settings shows for embedded fonts, React Native WebView, ported code,
// and bundled mobile libraries. Delegates to tools/credits/src/generate.ts (`pnpm credits:build`).

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildMobileLicenses,
  buildMobileLicensesModule,
  MOBILE_FONT_PACKAGES,
  mobileFontLicenseText,
  REPO_ROOT,
} from "../../../tools/credits/src/generate.ts";

export const APP_DIR = join(import.meta.dirname, "..");

/** The embedded fonts' packages, and the name Settings gives each. */
export const FONT_PACKAGES = MOBILE_FONT_PACKAGES;

export function licenseText(pkg: string): string {
  return mobileFontLicenseText(pkg, REPO_ROOT);
}

export function desktopNotices(): { name: string; text: string }[] {
  return buildMobileLicenses(REPO_ROOT).desktop;
}

export function thirdPartyNotices(): { name: string; text: string }[] {
  return buildMobileLicenses(REPO_ROOT).thirdParty;
}

export function moduleSource(): string {
  return buildMobileLicensesModule(REPO_ROOT);
}

if (process.argv[1] === import.meta.filename) {
  writeFileSync(join(APP_DIR, "src/font-licenses.ts"), moduleSource());
  console.log("Wrote src/font-licenses.ts");
}

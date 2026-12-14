import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  desktopNotices,
  FONT_PACKAGES,
  licenseText,
  thirdPartyNotices,
} from "../scripts/font-licenses.ts";
import { DESKTOP_LICENSES, FONT_LICENSES, THIRD_PARTY_LICENSES } from "../src/font-licenses.ts";

describe("the fonts' licenses travel with the app", () => {
  it("carries each embedded font's whole license, as its package ships it", () => {
    expect(FONT_LICENSES.map((license) => license.name)).toEqual(
      FONT_PACKAGES.map((font) => font.name),
    );
    for (const [index, font] of FONT_PACKAGES.entries()) {
      const text = licenseText(font.pkg);
      expect(text).toContain("SIL OPEN FONT LICENSE Version 1.1");
      expect(FONT_LICENSES[index]!.text).toBe(text);
    }
  });

  it("covers every font the app embeds", () => {
    const app = JSON.parse(readFileSync(join(import.meta.dirname, "../app.json"), "utf8")) as {
      expo: { plugins: Array<string | [string, { fonts: string[] }]> };
    };
    const fonts = app.expo.plugins.flatMap((plugin) =>
      Array.isArray(plugin) && plugin[0] === "expo-font" ? plugin[1].fonts : [],
    );
    expect(fonts.length).toBeGreaterThan(0);
    for (const font of fonts)
      expect(
        FONT_PACKAGES.some(({ pkg }) => font.includes(`/${pkg}/`)),
        font,
      ).toBe(true);
  });
});

it("carries the desktop viewer's licenses and notices", () => {
  expect(DESKTOP_LICENSES).toEqual(desktopNotices());
  expect(DESKTOP_LICENSES[0]?.text).toContain("Mozilla Public License Version 2.0");
  expect(DESKTOP_LICENSES[0]?.text).toContain("Exhibit B -");
  expect(DESKTOP_LICENSES[0]?.text).toContain("noVNC's core/crypto/des.js:");
  expect(DESKTOP_LICENSES[0]?.text).toContain("pako, in noVNC's vendor/pako:\n\n(The MIT License)");
});

it("carries ported-code and bundled runtime library notices for iPhone", () => {
  expect(THIRD_PARTY_LICENSES).toEqual(thirdPartyNotices());
  const names = THIRD_PARTY_LICENSES.map((entry) => entry.name);
  expect(names).toContain("OpenClaw (ported code)");
  expect(names).toContain("T3 Code (ported code)");
  expect(THIRD_PARTY_LICENSES.some((entry) => entry.name.startsWith("expo"))).toBe(true);
  expect(THIRD_PARTY_LICENSES.some((entry) => entry.name.startsWith("react"))).toBe(true);
});

it("carries the mobile workspace notice whole", () => {
  const license = THIRD_PARTY_LICENSES.find((entry) => entry.name.includes("mobile layout"));
  const original = readFileSync(join(import.meta.dirname, "../licenses/mobile-layout.txt"), "utf8");
  expect(license?.text.trim().endsWith(original.trim())).toBe(true);
});

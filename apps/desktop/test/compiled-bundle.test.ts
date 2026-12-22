// What the release reads out of a built main bundle: the Beta feed address and the engine package,
// each as one whole string literal in whatever spelling the bundler emits, minified or not.
import { describe, expect, it } from "vitest";
import { BETA_FEED_URL, LEGACY_BETA_FEED_URL } from "../packaging/beta-files.ts";
import { carriesPackage, readsBetaFeedAlone } from "../packaging/release-beta.ts";
import type { EnginePackage } from "../src/main/engine-package.ts";

const file = (target: string) => ({
  url: `https://example.invalid/clawtrate-engine-0.2.79-${target}.tar.gz`,
  size: 1024,
  sha256: "a".repeat(64),
});
const PKG: EnginePackage = {
  version: "0.2.79",
  files: {
    "darwin-arm64": file("darwin-arm64"),
    "darwin-x64": file("darwin-x64"),
    "linux-x64": file("linux-x64"),
    "linux-arm64": file("linux-arm64"),
  },
};
const json = JSON.stringify(PKG);

describe("the Beta feed address in a built main bundle", () => {
  it("is found in each spelling a bundler emits", () => {
    expect(readsBetaFeedAlone(`var a=${JSON.stringify(BETA_FEED_URL)};`)).toBe(true);
    expect(readsBetaFeedAlone(`var a='${BETA_FEED_URL}';`)).toBe(true);
    // The minified form: a template literal with nothing interpolated.
    expect(readsBetaFeedAlone(`var a=\`${BETA_FEED_URL}\`;`)).toBe(true);
  });

  it("is refused beside the legacy address, in any spelling", () => {
    const both = `var a=\`${BETA_FEED_URL}\`,b=\`${LEGACY_BETA_FEED_URL}\`;`;
    expect(readsBetaFeedAlone(both)).toBe(false);
    expect(readsBetaFeedAlone(`var b=${JSON.stringify(LEGACY_BETA_FEED_URL)};`)).toBe(false);
  });

  it("is refused when another address, a longer one or an interpolated one stands in its place", () => {
    expect(readsBetaFeedAlone(`var a=\`${BETA_FEED_URL.replace("feed", "other")}\`;`)).toBe(false);
    expect(readsBetaFeedAlone(`var a=\`${BETA_FEED_URL}?x\`;`)).toBe(false);
    expect(readsBetaFeedAlone(`var a=\`x${BETA_FEED_URL}\`;`)).toBe(false);
    const [head, tail] = [BETA_FEED_URL.slice(0, 20), BETA_FEED_URL.slice(20)];
    expect(readsBetaFeedAlone(`var a=\`${head}\${b}${tail}\`;`)).toBe(false);
    expect(readsBetaFeedAlone("var a=1;")).toBe(false);
  });
});

describe("the engine package in a built main bundle", () => {
  it("is found as the JSON text the build defines, in each spelling a bundler emits", () => {
    expect(carriesPackage(`JSON.parse(${JSON.stringify(json)})`, PKG)).toBe(true);
    expect(carriesPackage(`JSON.parse('${json}')`, PKG)).toBe(true);
    // The minified form seen in a failed build: the four-target package as a template literal.
    expect(carriesPackage(`JSON.parse(\`${json}\`)`, PKG)).toBe(true);
  });

  it("is refused when the package differs in any field", () => {
    const changed = (pkg: EnginePackage) => `JSON.parse(\`${JSON.stringify(pkg)}\`)`;
    expect(carriesPackage(changed({ ...PKG, version: "0.2.78" }), PKG)).toBe(false);
    const fewer = { ...PKG.files } as Record<string, unknown>;
    delete fewer["linux-arm64"];
    expect(carriesPackage(changed({ ...PKG, files: fewer } as EnginePackage), PKG)).toBe(false);
    const sha = { ...PKG.files, "darwin-x64": { ...file("darwin-x64"), sha256: "b".repeat(64) } };
    expect(carriesPackage(changed({ ...PKG, files: sha }), PKG)).toBe(false);
  });

  it("is refused when its text is only part of a longer literal", () => {
    expect(carriesPackage(`JSON.parse(\`${json} \`)`, PKG)).toBe(false);
    expect(carriesPackage(`JSON.parse(\`\${x}${json}\`)`, PKG)).toBe(false);
  });
});

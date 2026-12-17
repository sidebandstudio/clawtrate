import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { GUIDES_SECTION } from "../../core/src/guides.ts";
import { PUBLISHED_SECTIONS } from "../../core/test/guides-published.ts";
import { withoutGatewayGuides } from "../src/index.ts";

it("F-751: recognises only the gateway guides a released build wrote", () => {
  for (const section of [...PUBLISHED_SECTIONS.map((entry) => entry.section), GUIDES_SECTION]) {
    const rest = Buffer.from([0x23, 0x20, 0xff, 0x0d, 0x0a]);
    const bytes = Buffer.concat([Buffer.from(section + "\n"), rest]);
    expect(withoutGatewayGuides("AGENTS.md", bytes)).toEqual(rest);
    expect(withoutGatewayGuides("SOUL.md", bytes)).toBe(bytes);
    const windows = Buffer.from("\uFEFF" + section.replaceAll("\n", "\r\n") + "\r\n# Hello\r\n");
    expect(withoutGatewayGuides("AGENTS.md", windows)).toEqual(Buffer.from("\uFEFF# Hello\r\n"));
  }
});

it("F-751: leaves edited, moved, duplicated and unknown sections alone", () => {
  const hash = createHash("sha256").update("Custom text.\n").digest("hex");
  for (const file of [
    GUIDES_SECTION.replace("\n", "\nMy change.\n"),
    "# Personal rules\n" + GUIDES_SECTION,
    GUIDES_SECTION + GUIDES_SECTION,
    GUIDES_SECTION.replace(/begin v\d+/, "begin v100"),
    GUIDES_SECTION.replace("guides end", "guides missing"),
    `<!-- clawtrate:guides begin v10 sha256=${hash} -->\nCustom text.\n<!-- clawtrate:guides end -->\n`,
  ]) {
    const bytes = Buffer.from(file);
    expect(withoutGatewayGuides("AGENTS.md", bytes)).toBe(bytes);
  }
});

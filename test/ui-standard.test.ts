import { execFileSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const edge =
  /\bborder-?(left|right|top|bottom|start|end|(?:inline|block)-?(?:start|end))(?:-?(?:color|width))?["']?\s*:\s*([^;{}\n,]+)/gi;
const shadow = /\bbox-?shadow["']?\s*:\s*([^;{}]+)/gi;
const inset =
  /\binset\s+(-?[\d.]+)(?:px|rem|em)?\s+(-?[\d.]+)(?:px|rem|em)?(?:\s+([\d.]+)(?:px|rem|em)?)?\b/gi;
const accent = /\b(?:accent|signal|warn|danger|success|error)\b/i;

function stripes(source: string): number[] {
  const lines = new Set<number>();
  function report(at: number, side?: string) {
    const open = source.lastIndexOf("{", at);
    const selector = source.slice(source.lastIndexOf("}", open) + 1, open);
    if (open >= 0 && /:focus\b/.test(selector)) return;
    if (side) {
      // Keycaps have a bottom face. A rotated pair of borders draws a chevron.
      if (/bottom/i.test(side) && /\bkbd\b/.test(selector)) return;
      const block = source.slice(open + 1, source.indexOf("}", at));
      if (/\brotate\(/.test(block) && [...block.matchAll(edge)].length > 1) return;
    }
    lines.add(source.slice(0, at).split("\n").length);
  }
  for (const match of source.matchAll(edge)) {
    const value = match[2]!;
    if (/\btransparent\b/i.test(value)) continue;
    const width = value.match(/\b[\d.]+px\b/)?.[0] ?? value.replace(/^["']/, "");
    if (accent.test(value) || Number.parseFloat(width) >= 2) report(match.index, match[1]);
  }
  for (const match of source.matchAll(shadow)) {
    for (const offset of match[1]!.matchAll(inset)) {
      if (Number(offset[3])) continue;
      const x = Number(offset[1]);
      const y = Number(offset[2]);
      // A zero offset on both axes draws a ring. Text marks have a one-pixel underline.
      if ((x !== 0 && y === 0) || (x === 0 && Math.abs(y) > 1)) report(match.index);
    }
  }
  for (const match of source.matchAll(/\{([^{}]+)\}/g)) {
    const block = match[1]!;
    if (!/\bposition\s*:\s*["']?absolute\b/i.test(block)) continue;
    if (!/\b(?:width|height)\s*:\s*["']?[1-6](?:px)?["']?\s*(?:[,;]|$)/i.test(block)) continue;
    const spansEdge =
      /\binset\s*:|\b(?:width|height)\s*:\s*["']?100%/.test(block) ||
      (/\btop\s*:/.test(block) && /\bbottom\s*:/.test(block)) ||
      (/\bleft\s*:/.test(block) && /\bright\s*:/.test(block));
    if (!spansEdge) continue;
    const fill = block.match(/\bbackground(?:-?color)?\s*:\s*([^;,\n]+)/i)?.[1];
    if (fill && (accent.test(fill) || fill.includes("#"))) report(match.index);
  }
  return [...lines];
}

describe("the UI standard in AGENTS.md", () => {
  it("is loaded from the same file by both agent entry points", () => {
    expect(readFileSync(join(root, "CLAUDE.md"), "utf8")).toMatch(/^@AGENTS\.md$/m);
    expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toContain("## UI standard");
  });

  it.each([
    ".quote { box-shadow:\n inset 3px 0 var(--accent-line); }",
    "border-inline-start: 3px solid #38ecbd",
    ".row::before { border-bottom: solid 4px #38ecbd; }",
    ".quote { box-shadow: inset 0 0 0 1px #999, inset -2px 0 red; }",
    "borderRightWidth: 2, borderRightColor: c[color]",
    "borderTopColor: c.accent",
    'borderLeftColor: c["accent-line"]',
    'boxShadow: "inset 0 -3px 0 red"',
    ".item::before { position: absolute; top: 0; bottom: 0; width: 2px; background: var(--accent-line); }",
    '{ position: "absolute", left: 0, width: 3, height: "100%", backgroundColor: c.accent }',
  ])("rejects a decorative stripe in %s", (source) => {
    expect(stripes(source)).toHaveLength(1);
  });

  it("keeps dividers, chevrons, focus marks and full rings", () => {
    expect(
      stripes(`.pane { border-left: 1px solid var(--border); }
      .arrow { border-right: 2px solid; border-bottom: 2px solid; transform: rotate(45deg); }
      .field:focus-within { box-shadow: inset 0 -2px 0 var(--accent-line); }
      .selected { box-shadow: inset 0 0 0 2px var(--accent); }
      kbd { border-bottom: 3px solid #414247; }
      .resize:focus-visible::before { position: absolute; width: 2px; background: var(--accent); }
      .dot { position: absolute; top: 0; right: 0; width: 6px; height: 6px; background: var(--accent); }
      .caret { width: 2px; height: 1em; background: var(--accent); }
      .depth { box-shadow: inset 2px 0 6px #000; }`),
    ).toEqual([]);
  });

  it("F-471: uses spacing, text weight or neutral fill instead of a decorative edge", () => {
    const patterns = ["*.css", "*.html", "*.md", "*.[jt]s", "*.[jt]sx", "*.[cm][jt]s"];
    const paths = execFileSync(
      "git",
      ["ls-files", "-coz", "--exclude-standard", "--", ...patterns],
      { cwd: root, encoding: "utf8" },
    );
    const failures: string[] = [];
    for (const path of paths.split("\0").filter(Boolean)) {
      const file = join(root, path);
      if (file === import.meta.filename || !lstatSync(file, { throwIfNoEntry: false })?.isFile())
        continue;
      for (const line of stripes(readFileSync(file, "utf8"))) failures.push(path + ":" + line);
    }
    expect(failures, "See AGENTS.md#ui-standard, rule 27").toEqual([]);
  });
});

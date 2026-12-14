// A secondary button reads as a button in both themes, and grey stays the disabled look (#2817).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const styles = join(import.meta.dirname, "../src/styles");
const tokens = readFileSync(join(styles, "tokens.css"), "utf8");
const app = readFileSync(join(styles, "app.css"), "utf8");

/** The declarations of the first rule whose selector starts with `selector`. */
function rule(css: string, selector: string): Record<string, string> {
  const start = css.indexOf(selector);
  expect(start, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf("{", start) + 1, css.indexOf("}", start));
  return Object.fromEntries(
    [...body.matchAll(/^\s*([\w-]+):\s*([^;]+);/gm)].map((m) => [m[1], m[2]!.trim()]),
  );
}

describe("a secondary button (#2817)", () => {
  it("draws its fill, its line and full-contrast text from the theme's tokens", () => {
    expect(rule(app, "\n.button {")).toMatchObject({
      background: "var(--button-fill)",
      "box-shadow": "inset 0 0 0 1px var(--button-line)",
      color: "var(--text)",
    });
  });

  it.each([':root[data-theme="light"]', ':root[data-theme="system"]'])(
    "takes the surface fill and a hairline in light (%s)",
    (selector) => {
      expect(rule(tokens, selector)).toMatchObject({
        "--button-fill": "var(--bg-raised)",
        "--button-line": "var(--border-strong)",
      });
    },
  );

  it("keeps the grey pill with no line in dark", () => {
    expect(rule(tokens, ':root[data-theme="dark"]')).toMatchObject({
      "--button-fill": "color-mix(in srgb, var(--bg-bubble) 84%, var(--text))",
      "--button-line": "transparent",
    });
  });

  it("stays apart from a disabled one, which keeps the grey and drops the line", () => {
    const disabled = rule(app, "\n.button:disabled,");
    expect(disabled.background).toBe("color-mix(in srgb, var(--bg-bubble) 90%, var(--text))");
    expect(disabled["box-shadow"]).toBe("none");
  });
});

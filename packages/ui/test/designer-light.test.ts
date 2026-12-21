// The colours the theme designer's header light is drawn in: taken from a theme's six, the light a
// new theme starts from, the step between two sets, and the seeded numbers that pick a run's shape.
import { describe, expect, it } from "vitest";
import { luminanceOf, oklchOf, shifted } from "../src/appearance/colour.ts";
import {
  blend,
  ease,
  seeded,
  sizeCanvas,
  startingLight,
  themeLight,
} from "../src/appearance/designer/light.ts";

const SIX = {
  background: "#101828",
  sidebar: "#0b1220",
  accent: "#d4a84b",
  messages: "#26334d",
  text: "#f2ede1",
  secondary: "#7d93c7",
};

describe("the designer header's light", () => {
  it("#4061: a still preview draws once per size and again for new colours", () => {
    // A hidden preview can first appear at the canvas's default size.
    const box = { width: 300, height: 150, clientWidth: 0, clientHeight: 150 };
    const node = box as HTMLCanvasElement;
    expect(sizeCanvas(node, false)).toBe(false);
    box.clientWidth = 300;
    expect(sizeCanvas(node, false)).toBe(true);
    expect(sizeCanvas(node, true)).toBe(false);
    box.clientWidth = 280;
    expect(sizeCanvas(node, true)).toBe(true);
    expect(sizeCanvas(node, true)).toBe(false);
    expect(sizeCanvas(node, false)).toBe(true);
  });

  it("moves a colour in OKLCH: unchanged with nothing asked, turned by the hue asked", () => {
    expect(shifted("#7d93c7")).toBe("#7d93c7");
    const turned = oklchOf(shifted("#7d93c7", 0, 1, 90));
    expect(Math.round((turned.h - oklchOf("#7d93c7").h + 360) % 360)).toBe(90);
    expect(oklchOf(shifted("#7d93c7", 0.1)).L).toBeCloseTo(oklchOf("#7d93c7").L + 0.1, 2);
    expect(oklchOf(shifted("#ff00ff", 0, 10)).C).toBeLessThanOrEqual(0.4);
  });

  it("is drawn in a theme's own colours, each dark one lifted to glow on a dark ground", () => {
    const light = themeLight(SIX);
    expect(light.lip).toBe("#d4a84b");
    expect(light.first).toBe("#7d93c7");
    // The message fill is dark: it is lifted toward white, never left as it was.
    expect(light.second).not.toBe("#26334d");
    expect(luminanceOf(light.second)).toBeGreaterThan(luminanceOf("#26334d"));
    // The ground stays dark, whatever the background.
    expect(luminanceOf(themeLight({ ...SIX, background: "#ffffff" }).ground)).toBeLessThan(0.05);
    expect(luminanceOf(light.ground)).toBeLessThan(0.02);
  });

  it("starts a new theme from one light, the same every time, with no word of the prompt in it", () => {
    expect(startingLight()).toEqual(startingLight());
    expect(Object.values(startingLight()).every((colour) => /^#[0-9a-f]{6}$/.test(colour))).toBe(
      true,
    );
  });

  it("steps from one set of colours to the next, with its ends exact", () => {
    const from = startingLight();
    const to = themeLight(SIX);
    expect(blend(from, to, 0)).toBe(from);
    expect(blend(from, to, 1)).toBe(to);
    expect(blend(from, to, 0.5).lip).not.toBe(from.lip);
    expect([ease(-1), ease(0), ease(0.5), ease(1), ease(2)]).toEqual([0, 0, 0.5, 1, 1]);
  });

  it("picks a run's shape from its seed: the same seed, the same numbers", () => {
    const first = seeded(1_700_000_000_000);
    const again = seeded(1_700_000_000_000);
    const numbers = [first(), first(), first()];
    expect([again(), again(), again()]).toEqual(numbers);
    expect(numbers.every((n) => n >= 0 && n < 1)).toBe(true);
    expect(seeded(1)()).not.toBe(seeded(2)());
  });
});

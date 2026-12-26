import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { Button, Txt, type ButtonVariant } from "../src/components/ui.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

// Measured here, as `design.test.ts` does: CI runs phone tests on desktop appearance changes only
// for files the phone already reads.
const channels = (hex: string) => [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));
/** `over` laid on `base` at `amount`, as one colour. */
const mix = (base: string, over: string, amount: number) => {
  const a = channels(base);
  const b = channels(over);
  return `#${a
    .map((v, i) =>
      Math.round(v + (b[i]! - v) * amount)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
};
const luminance = (hex: string) => {
  const [r, g, b] = channels(hex).map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrastOf = (first: string, second: string) => {
  const [a, b] = [luminance(first), luminance(second)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
};

vi.mock("react-native", () => ({
  Pressable: "Pressable",
  Text: "Text",
  View: "View",
  useWindowDimensions: () => ({ width: 390, height: 844, fontScale: 1 }),
}));

let rendered: ReactTestRenderer | undefined;
afterEach(async () => {
  await act(async () => rendered?.unmount());
  rendered = undefined;
});

async function pill(
  scheme: "light" | "dark",
  disabled = false,
  variant: ButtonVariant = "default",
) {
  await act(async () => {
    rendered = create(
      createElement(
        ThemeContext.Provider,
        { value: themeFor(scheme) },
        createElement(Button, { label: "Edit", onPress: () => {}, disabled, variant }),
      ),
    );
  });
  const pressable = rendered!.root.find((node) => String(node.type) === "Pressable");
  const [face] = pressable.props.style({ pressed: false });
  return { face, label: rendered!.root.findByType(Txt).props.color };
}

it("a secondary pill on light takes the surface, a hairline and full-contrast text (#2817)", async () => {
  expect(await pill("light")).toMatchObject({
    face: {
      backgroundColor: "#ffffff",
      outlineWidth: 1,
      outlineOffset: -1,
      outlineColor: "rgba(17, 18, 19, 0.16)",
    },
    label: "text",
  });
});

it.each(["light", "dark"] as const)(
  "a secondary pill keeps its size on %s: its line takes no layout space (#2817)",
  async (scheme) => {
    const { face } = await pill(scheme);
    expect(face).toMatchObject({ minHeight: 40, paddingHorizontal: 20 });
    expect(face.borderWidth).toBeUndefined();
  },
);

it("a secondary pill on dark keeps its grey with no line (#2817)", async () => {
  expect(await pill("dark")).toMatchObject({
    face: { backgroundColor: "#3e3f41", outlineColor: "transparent" },
    label: "text",
  });
});

it.each(["light", "dark"] as const)(
  "a disabled pill on %s keeps the grey and loses the line, apart from a secondary one",
  async (scheme) => {
    const secondary = await pill(scheme);
    const disabled = await pill(scheme, true);
    expect(disabled).toMatchObject({
      face: { backgroundColor: themeFor(scheme).c["bg-bubble"] },
      label: "text-faint",
    });
    expect(disabled.face.outlineWidth).toBeUndefined();
    expect(disabled.face.backgroundColor).not.toBe(secondary.face.backgroundColor);
  },
);

it.each(["light", "dark"] as const)(
  "#1905: a pressed pill on %s takes a solid fill from the theme, not its resting one",
  async (scheme) => {
    await pill(scheme);
    const pressable = rendered!.root.find((node) => String(node.type) === "Pressable");
    const [pressed] = pressable.props.style({ pressed: true });
    const { c } = themeFor(scheme);
    expect(pressed.backgroundColor).toBe(c["bg-inset"]);
    expect(pressed.backgroundColor).toMatch(/^#[0-9a-f]{6}$/);
    expect(pressed.backgroundColor).not.toBe(c["button-fill"]);
  },
);

it.each(["light", "dark"] as const)(
  "#1905: a pressed primary pill on %s keeps its label at 4.5:1 or more against its pressed fill",
  async (scheme) => {
    const { label } = await pill(scheme, false, "primary");
    const pressable = rendered!.root.find((node) => String(node.type) === "Pressable");
    const [pressed] = pressable.props.style({ pressed: true });
    const { c } = themeFor(scheme);
    expect(pressed.backgroundColor).toMatch(/^#[0-9a-f]{6}$/);
    for (const surface of ["bg", "bg-rail", "bg-raised", "bg-bubble", "bg-inset"] as const) {
      // The pill's layer, fill and label together, as drawn over the surface behind it.
      const drawn = (color: string) => mix(c[surface], color, pressed.opacity ?? 1);
      expect(
        contrastOf(drawn(c[label as "text-inverse"]), drawn(pressed.backgroundColor)),
        surface,
      ).toBeGreaterThanOrEqual(4.5);
    }
  },
);

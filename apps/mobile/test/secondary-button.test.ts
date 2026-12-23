import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { contrastOf, mix } from "../../../packages/ui/src/appearance/colour.ts";
import { Button, Txt, type ButtonVariant } from "../src/components/ui.tsx";
import { ThemeContext, themeFor } from "../src/theme/index.ts";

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

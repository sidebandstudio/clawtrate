// A creature drawn large with no round crop (`Creature`'s `centred`): its body on the centre line,
// its drawing widened so a big claw is not cut off, its box unchanged.
import { avatarScene, avatarVariation, type AvatarChoice } from "@clawtrate/core";
import { createElement } from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { expect, it, vi } from "vitest";
import { Creature } from "../src/components/Creature.tsx";
import { fitTransform } from "../src/presentation/avatar.ts";

vi.mock("react-native", async () => ({
  ...(await import("./animated-native.ts")).animatedNative(),
  View: "View",
}));
vi.mock("react-native-svg", () => ({
  default: "Svg",
  Circle: "Circle",
  ClipPath: "ClipPath",
  Defs: "Defs",
  Ellipse: "Ellipse",
  G: "G",
  LinearGradient: "LinearGradient",
  Path: "Path",
  Rect: "Rect",
  Stop: "Stop",
}));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const fiddler: AvatarChoice = {
  family: "clawling",
  body: "dome",
  eyes: "pair",
  claws: "fiddler",
  color: "blue",
};
const variation = avatarVariation("pip");

async function drawn(centred?: boolean) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(
      createElement(Creature, {
        choice: fiddler,
        variation,
        size: 80,
        animate: false,
        ...(centred !== undefined && { centred }),
      }),
    );
  });
  const found = renderer.root.find((node) => (node.type as unknown) === "Svg");
  const { width, height, viewBox, style } = found.props;
  const svg = { width, height, viewBox, style };
  const box = (found.parent?.type as unknown) === "View" ? found.parent!.props.style : undefined;
  const fitted = renderer.root.find((node) => (node.type as unknown) === "G").props.transform;
  renderer.unmount();
  return { svg, box, fitted };
}

it("without centred, the creature is drawn in its square with the measured fit", async () => {
  const { svg, box, fitted } = await drawn();
  expect(svg).toEqual({ width: 80, height: 80, viewBox: "0 0 40 40", style: undefined });
  expect(box).toBeUndefined();
  expect(fitted).toBe(fitTransform(avatarScene(fiddler, "idle", variation)));
  expect(await drawn(false)).toEqual({ svg, box, fitted });
});

it("centred, it drops the sideways shift and widens its drawing by it on both sides", async () => {
  const { svg, box, fitted } = await drawn(true);
  const { fit, shift } = avatarScene(fiddler, "idle", variation);
  // 2.842 grid units each side, 2 points a unit at 80 points.
  expect(svg).toEqual({
    width: 80 + 4 * 2.842,
    height: 80,
    viewBox: "-2.842 0 45.684 40",
    style: undefined,
  });
  // The Svg takes no style or margin: a box of the creature's size centres the wider drawing.
  expect(box).toEqual({ width: 80, height: 80, alignItems: "center" });
  expect(fitted).toBe(fitTransform({ fit, shift: [0, shift[1]] }));
});

it("F-020: puts the laptop away as working ends, and draws none once the bot moves on", async () => {
  let renderer!: ReactTestRenderer;
  const at = (state: string) =>
    createElement(Creature, { choice: fiddler, variation, size: 80, animate: false, state });
  await act(async () => {
    renderer = create(at("working"));
  });
  const gradients = () =>
    renderer.root
      .findAll((node) => (node.type as unknown) === "LinearGradient")
      .map((n) => n.props.id);
  expect(gradients().map((id: string) => id.replace(/^.*-/, ""))).toEqual(["light", "case"]);
  await act(async () => renderer.update(at("done")));
  // Shut and put away, its screen dark: only the case is left to paint.
  expect(gradients().map((id: string) => id.replace(/^.*-/, ""))).toEqual(["case"]);
  await act(async () => renderer.update(at("idle")));
  expect(gradients()).toEqual([]);
  renderer.unmount();
});

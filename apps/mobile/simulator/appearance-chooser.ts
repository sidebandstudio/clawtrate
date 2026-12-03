import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import {
  env,
  screenText,
  see,
  simctlOnce,
  simctlRead,
  steps,
  tap,
  textSize,
  waitFor,
} from "./harness.ts";

const largest = "accessibility-extra-extra-extra-large";
const choices = ["Neutral", "Accent"] as const;
type Choice = (typeof choices)[number];
const id = (choice: Choice) => `bubbles-${choice.toLowerCase()}`;

type Node = { attributes?: Record<string, string>; children?: Node[] };

function find(node: Node, testId: string): Record<string, string> | undefined {
  if (node.attributes?.["resource-id"] === testId) return node.attributes;
  for (const child of node.children ?? []) {
    const found = find(child, testId);
    if (found) return found;
  }
}

function bounds(attributes: Record<string, string> | undefined) {
  const parts = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attributes?.bounds ?? "");
  return parts && { left: +parts[1]!, top: +parts[2]!, right: +parts[3]!, bottom: +parts[4]! };
}

async function capture(dir: string, scheme: string, choice: Choice) {
  const name = `chooser-ax5-${choice.toLowerCase()}-${scheme}`;
  const file = join(dir, `${name}.png`);
  simctlOnce(["io", env.device, "screenshot", file]);
  const png = readFileSync(file);
  const pixels = [png.readUInt32BE(16), png.readUInt32BE(20)];
  const raw = await screenText();
  const tree: Node = JSON.parse(raw.slice(raw.indexOf("{")));
  const viewport = bounds(find(tree, "settings"));
  const radios = choices.map((label) => {
    const row = find(tree, id(label));
    return {
      label: row?.accessibilityText,
      value: row?.value,
      enabled: row?.enabled,
      frame: bounds(row),
    };
  });
  const category = simctlRead(["ui", env.device, "content_size"]).trim();
  const style = simctlRead(["ui", env.device, "appearance"]).trim();
  console.log(
    "Chooser receipt",
    JSON.stringify({ name, style, category, pixels, viewport, radios }),
  );
  expect.soft(style).toBe(scheme);
  expect.soft(category).toBe(largest);
  expect.soft(pixels).toEqual([750, 1334]);
  expect.soft(viewport).toBeTruthy();
  if (!viewport) return;
  expect.soft(viewport.right - viewport.left).toBe(375);
  for (const [index, row] of radios.entries()) {
    const label = choices[index]!;
    expect.soft(row.label).toBe(label);
    expect.soft(row.enabled).toBe("true");
    expect.soft(row.value).toBe(`radio button, ${label === choice ? "checked" : "unchecked"}`);
    const frame = row.frame;
    expect.soft(frame, label).toBeTruthy();
    if (!frame) continue;
    expect.soft(frame.left).toBeGreaterThanOrEqual(Math.max(0, viewport.left));
    expect.soft(frame.right).toBeLessThanOrEqual(Math.min(375, viewport.right));
    expect.soft(frame.top).toBeGreaterThanOrEqual(Math.max(0, viewport.top));
    expect.soft(frame.bottom).toBeLessThanOrEqual(Math.min(667, viewport.bottom));
    expect.soft(frame.right - frame.left).toBeGreaterThanOrEqual(44);
    expect.soft(frame.bottom - frame.top).toBeGreaterThanOrEqual(44);
  }
  const [a, b] = radios.map((row) => row.frame);
  if (a && b) {
    expect
      .soft(
        a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top,
        "the two tap targets overlap",
      )
      .toBe(true);
  }
}

export async function checkAppearanceChooser() {
  const dir = process.env.CLAWTRATE_IOS_SHOTS;
  if (!dir) throw new Error("Enable screenshots for the SE chooser proof.");
  mkdirSync(dir, { recursive: true });
  textSize(largest);
  try {
    await steps("chooser-ax5-open", [
      tap({ id: "settings-button" }),
      waitFor({ id: "settings" }),
      {
        scrollUntilVisible: {
          element: { id: id("Neutral") },
          direction: "DOWN",
          centerElement: true,
          visibilityPercentage: 100,
          timeout: 180_000,
        },
      },
      see("Your messages"),
    ]);
    for (const scheme of ["light", "dark"]) {
      simctlOnce(["ui", env.device, "appearance", scheme]);
      for (const choice of choices) {
        const stepName = `chooser-ax5-${scheme}-tap-${choice.toLowerCase()}`;
        await steps(stepName, [tap({ id: id(choice), text: choice })]);
        await capture(dir, scheme, choice);
      }
    }
  } finally {
    simctlOnce(["ui", env.device, "appearance", "light"]);
    textSize("large");
  }
}

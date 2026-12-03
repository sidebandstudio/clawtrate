import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import {
  env,
  layout,
  screenText,
  shoot,
  simctlRead,
  steps,
  still,
  tap,
  textSize,
} from "./harness.ts";

type Element = { attributes?: Record<string, string>; children?: Element[] };
const largest = "accessibility-extra-extra-extra-large";
const families = [
  ["creature-clawling", "Clawlings"],
  ["creature-shellfolk", "Shellfolk"],
  ["creature-lantern", "Lanterns"],
] as const;

function radio(node: Element, id: string): Record<string, string> | undefined {
  if (node.attributes?.["resource-id"] === id) return node.attributes;
  for (const child of node.children ?? []) {
    const found = radio(child, id);
    if (found) return found;
  }
}

async function revealCard(id: string) {
  for (let drag = 0; drag <= 10; drag++) {
    const at = await layout();
    const save = at.get("profile-edit-save")?.[0];
    const cancel = at.get("profile-edit-cancel")?.[0];
    if (!save || !cancel) throw new Error("Missing the fixed profile actions.");
    const top = Math.max(save.y2, cancel.y2) + 12;
    const bottom = 647;
    const card = at.get(id)?.[0];
    if (card && card.y1 >= top && card.y2 <= bottom) return card;
    if (drag === 10)
      throw new Error(`Could not show ${id} in full: ${JSON.stringify({ card, top, bottom })}`);
    const middle = (bottom + top) / 2;
    const limit = (bottom - top) * 0.6;
    const offset = card ? (card.y1 + card.y2) / 2 - middle : limit;
    const shift = Math.sign(offset) * Math.min(Math.abs(offset) + 8, limit);
    await steps(`family-position-${id}-${drag}`, [
      {
        swipe: {
          start: `350,${Math.round(middle + shift / 2)}`,
          end: `350,${Math.round(middle - shift / 2)}`,
          duration: 1200,
        },
      },
      still,
    ]);
  }
  throw new Error(`Could not scroll to ${id}.`);
}

export async function checkCreatureFamilySize() {
  const shots = process.env.CLAWTRATE_IOS_SHOTS;
  if (!shots) throw new Error("Enable light and dark captures for the narrow phone check.");
  textSize(largest);
  try {
    expect(simctlRead(["ui", env.device, "content_size"]).trim()).toBe(largest);
    for (const [id, label] of families) {
      await revealCard(id);
      await steps(`family-select-${id}`, [tap({ id, text: label }), still]);
      const card = await revealCard(id);
      expect(card.x1).toBeGreaterThanOrEqual(0);
      expect(card.x2).toBeLessThanOrEqual(375);
      expect(card.y2 - card.y1).toBeGreaterThanOrEqual(44);
      const raw = await screenText();
      const node = radio(JSON.parse(raw.slice(raw.indexOf("{"))) as Element, id);
      expect(node?.accessibilityText).toBe(label);
      expect(node?.enabled).toBe("true");
      expect(node?.value).toBe("radio button, checked");
      await shoot(`family-ax5-${id}`);
      for (const mode of ["light", "dark"]) {
        const png = readFileSync(join(shots, `family-ax5-${id}-${mode}.png`));
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([750, 1334]);
      }
      console.log(
        "Selected family at AX5",
        JSON.stringify({ label, frame: card, checked: node?.value }),
      );
    }
  } finally {
    textSize("large");
  }
}

import { downloadBytes } from "../work/download.ts";
import type { ClawtrateBridge } from "@clawtrate/core";
import { LOOK_FIELDS, type Look } from "./theme-settings.ts";

export const interfaceNames: Record<keyof Look, string> = {
  depth: "Wallpaper",
  font: "Typeface",
  shape: "Bubbles",
  density: "Spacing",
  finish: "Surface",
  composer: "Composer",
  rail: "Sidebar",
};
const values: Record<Look[keyof Look], string> = {
  quiet: "Quiet",
  balanced: "Balanced",
  vivid: "Vivid",
  sans: "Sans",
  rounded: "Rounded",
  editorial: "Serif",
  mono: "Mono",
  angular: "Square",
  soft: "Soft",
  round: "Round",
  compact: "Compact",
  regular: "Regular",
  airy: "Airy",
  paper: "Paper",
  glass: "Glass",
  solid: "Solid",
  framed: "Framed",
  floating: "Floating",
  bar: "Bar",
  stripe: "Line",
  tile: "Tint",
  outline: "Outline",
};
export const interfaceValue = (value: Look[keyof Look]) => values[value];
export const changedLook = (before: Look, after: Look) =>
  LOOK_FIELDS.some((field) => before[field] !== after[field]);

export function canKeepLook() {
  const key = "clawtrate.adjust-probe";
  try {
    localStorage.setItem(key, "1");
    const kept = localStorage.getItem(key) === "1";
    localStorage.removeItem(key);
    return kept;
  } catch {
    return false;
  }
}

export const IMAGE_FAILURE = "Couldn’t render this image.";
const EXPORT_FAILURE = "Couldn’t export the image.";

export async function exportWallpaper(
  bridge: ClawtrateBridge,
  name: string,
  canvas: HTMLCanvasElement | undefined,
) {
  if (!canvas) return IMAGE_FAILURE;
  const filename = (name.replace(/[^\p{L}\p{N} -]/gu, "").trim() || "Clawtrate") + ".png";
  try {
    const png = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!png) return EXPORT_FAILURE;
    const outcome = await downloadBytes(bridge, filename, new Uint8Array(await png.arrayBuffer()));
    if (outcome && !outcome.ok) return EXPORT_FAILURE;
  } catch {
    return EXPORT_FAILURE;
  }
}

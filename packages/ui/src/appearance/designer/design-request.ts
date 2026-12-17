import { keepDetails } from "../draw-art.ts";
import type { DesignRequest, ExtendedTheme } from "./answer.ts";
import type { DesignedTheme } from "./host.ts";

// Constrain the answer for an explicit scope. Mixed and open-ended requests
// leave the choice with the designer. A local picture always stays on device.
export function designRequest(
  words: string,
  current?: DesignedTheme,
  picture = false,
): DesignRequest {
  if (!current) return "both";
  if (picture) return "ui";
  const text = words.toLowerCase().replaceAll("’", "'");
  const scene = "(?:art|artwork|drawing|illustration|scene|picture|wallpaper)";
  const app = "(?:ui|interface)";
  const only = (noun: string) =>
    new RegExp(`\\b(?:only (?:the )?${noun}|${noun} only)\\b`).test(text);
  const keep = (noun: string) =>
    new RegExp(
      `\\b(?:keep|preserve|retain|leave|don't (?:touch|change)|do not (?:touch|change)) (?:the |my |this |current )?${noun}\\b`,
    ).test(text);
  if (only(scene) || keep(app)) return "art";
  if (only(app) || keep(scene)) return "ui";
  const ui =
    /\b(?:ui|interface|sidebar|spacing|composer|font|typeface|bubbles?|typography|messages?|density|padding|layout|rail|accents?|palette|serif|mono|monospace|wallpaper strength|opacity|background|text|colou?rs?)\b/.test(
      text,
    );
  const drawing =
    /\b(?:draw|redraw|paint|illustrate|art|artwork|drawing|illustration|scene|landscape|birds?|trees?|pines?|moon|sun|mountains?|stars?|clouds?|horizon|waves?)\b/.test(
      text,
    );
  if (drawing && !ui) return "art";
  if (ui && !drawing) return "ui";
  return "refine";
}

export const UNCHANGED_ART = "The drawing didn’t change. Try asking for a specific improvement.";

// The checked change controls the merge. The model returns complete palettes,
// style and layout. Only a separate gallery copy uses the proposed name.
export function applyDesign(
  reply: ExtendedTheme,
  current?: DesignedTheme,
): DesignedTheme | undefined {
  const { change, name, light, dark, look, layout, scene } = reply;
  if (reply.change === "ui")
    return current && { ...current, change, name, light, dark, look, layout };
  let art = reply.art;
  if (current?.art) {
    const before = current.art;
    const same =
      before.top === art.top &&
      before.bottom === art.bottom &&
      before.layers.length === art.layers.length &&
      before.layers.every((line, i) => line === art.layers[i]);
    if (same && reply.change === "art") return;
    art = same ? before : keepDetails(before, art);
  }
  if (reply.change === "art" && current) return { ...current, change, name, art };
  return { change, name, light, dark, scene, look, layout, art };
}

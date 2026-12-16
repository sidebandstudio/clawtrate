import { keepDetails } from "../draw-art.ts";
import type { DesignRequest, ExtendedTheme } from "./answer.ts";
import type { DesignedTheme } from "./host.ts";

// The switch and an existing local picture put hard limits on the request.
// For mixed or ambiguous instructions let the answer choose which parts to edit.
export function designRequest(words: string, current?: DesignedTheme, picture = false): DesignRequest {
  if (!current) return "both";
  if (picture) return "ui";
  const text = words.toLowerCase();
  const art = "(?:art|artwork|drawing|illustration|scene|picture|wallpaper)";
  const ui = "(?:ui|interface|colou?rs?|palette|look|layout|style)";
  const only = (noun: string) => new RegExp(`\\b(?:only (?:the )?${noun}|${noun} only)\\b`).test(text);
  const keep = (noun: string) => new RegExp(`\\b(?:keep|preserve|retain|don't change|do not change) (?:the |my |this |current )?${noun}\\b`).test(text);
  if (only(art) || keep(ui)) return "art";
  if (only(ui) || keep(art)) return "ui";
  const interfaceEdit = /\b(?:ui|interface|sidebar|spacing|composer|font|typeface|bubbles?|typography|messages?|density|padding|layout|rail|accent|palette|serif|monospace|wallpaper strength|opacity)\b/.test(text);
  const drawingEdit = /\b(?:draw|redraw|paint|illustrate|artwork|drawing|illustration|scene|landscape|birds?|trees?|pines?|moon|sun|mountains?|stars?|clouds?|sky|horizon|waves?)\b/.test(text);
  if (interfaceEdit && !drawingEdit) return "ui";
  if (drawingEdit && !interfaceEdit && !/\b(?:theme|mode|appearance|colou?rs?|style)\b/.test(text)) return "art";
  return "refine";
}

export const UNCHANGED_ART = "The drawing didn’t change. Try asking for a specific improvement.";

// Keep the untouched half locally, even if the model returned different values
// for it. Scatter seeds belong to the app, not to a new version of a shared layer.
export function applyDesign(reply: ExtendedTheme, current?: DesignedTheme): DesignedTheme | undefined {
  const { light, dark, name, look, layout, change } = reply;
  const palette = { name, light, dark };
  if (change === "ui") {
    return { ...palette, look, layout, ...(current?.scene && { scene: current.scene }) };
  }
  let art = reply.art;
  if (current?.art) {
    const before = current.art;
    const same = before.top === art.top && before.bottom === art.bottom &&
      before.layers.length === art.layers.length &&
      before.layers.every((line, i) => line === art.layers[i]);
    if (same && change === "art") return;
    art = same ? before : keepDetails(before, art);
  }
  if (change === "art" && current) {
    return { ...current, art, drawingOnly: true };
  }
  return { ...palette, scene: reply.scene, look, layout, art };
}

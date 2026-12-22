import type { Mode } from "./colour.ts";
import { landscape } from "./landscape.ts";
import type { Theme } from "./themes.ts";

// The renderer and surface opacities form part of the check as well as the colours.
// Bump the version when changing the drawing or how the surfaces are composed.
export const fills = {
  pane: { quiet: 0.8, balanced: 0.46, vivid: 0.18 },
  paper: 0.05,
  bubble: 0.94,
  composer: 0.98,
} as const;

export function sceneKey(theme: Theme, mode: Mode, surfaces: readonly string[]) {
  return JSON.stringify(
    [1, theme, mode, landscape(theme, mode), surfaces, fills],
    // Saving and reopening a theme can change the order of its fields.
    (_, value: unknown) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
        : value,
  );
}

// Keep a bounded set of checked pixel bounds, never theme names or a trusted pass
// flag. The checksum binds each bound to its inputs. A damaged entry gets redrawn.
function checksum(text: string) {
  let a = 2166136261,
    b = 5381;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    a = Math.imul(a ^ ch, 16777619);
    b = Math.imul(b, 33) ^ ch;
  }
  return (a >>> 0).toString(16).padStart(8, "0") + (b >>> 0).toString(16).padStart(8, "0");
}

const CACHE = "clawtrate.scene-contrast";
const LIMIT = 32;
function entries() {
  try {
    const raw = globalThis.localStorage?.getItem(CACHE);
    if (raw && raw.length <= LIMIT * 27) {
      const list: unknown = JSON.parse(raw);
      if (
        Array.isArray(list) &&
        list.length <= LIMIT &&
        list.every((item) => typeof item === "string" && /^#[0-9a-f]{22}$/.test(item))
      )
        return list as string[];
    }
  } catch {
    // A blocked or damaged cache is a miss.
  }
  return [];
}

export function cachedBound(key: string) {
  const prefix = checksum(key);
  for (const entry of entries()) {
    const bound = entry.slice(0, 7);
    if (entry === bound + checksum(prefix + bound)) return bound;
  }
}

export function rememberBound(key: string, bound: string) {
  const entry = bound + checksum(checksum(key) + bound);
  try {
    globalThis.localStorage?.setItem(
      CACHE,
      JSON.stringify([entry, ...entries().slice(0, LIMIT - 1)]),
    );
  } catch {
    // This draw is still usable without storage.
  }
}

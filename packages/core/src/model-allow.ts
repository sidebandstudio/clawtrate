// A bot's chosen model on the model list that limits it (#799). OpenClaw checks every model a
// visible task is started on against the bot's model list (`modelPolicy.allow`), while the bot's
// own model runs its conversations off that list. So when the person chooses a bot's model, or
// presses "Allow <model>", the exact `<provider>/<model>` is appended to the one list that governs
// that bot, in the same `config.patch` as the model, and only when that list limits the bot and,
// read as the running version reads it, refuses the model. Undo takes that one entry out again,
// only from that list, held to the config revision read right after the addition. Nothing else is
// written: no pattern, no other model, no list where none was, no other bot's list, and nothing on
// the old `agents.defaults.models` layout. Where the app can't tell how the gateway reads a list,
// it claims nothing and writes nothing.

import { MAX_MODEL_ID_CHARS } from "./accounts.ts";

/** A model as a list entry names it: `<provider>/<model>`, the provider as the gateway lowercases it. */
export type AllowRef = { provider: string; model: string };

/**
 * A model reference without its auth profile, as both versions split one
 * (`splitTrailingAuthProfile`: 2026.10.6 `model-ref-profile-BNjB2hED.mjs:3`, 2026.11.10
 * `model-ref-profile-DFGpvDZX.mjs:2`): at the first `@` after the last `/`, passing over a date
 * (`@20250101`) or a quantization (`@q4_k_m`, `@8bit`) that is part of the model's own id.
 */
export function withoutProfile(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  let at = trimmed.indexOf("@", trimmed.lastIndexOf("/") + 1);
  if (at <= 0) return trimmed;
  for (const own of [/^\d{8}(?:@|$)/, /^(?:i?q\d+(?:_[a-z0-9]+)*|\d+bit)(?:@|$)/i]) {
    if (!own.test(trimmed.slice(at + 1))) continue;
    const next = trimmed.indexOf("@", at + 1);
    if (next < 0) return trimmed;
    at = next;
  }
  const model = trimmed.slice(0, at).trim();
  return model && trimmed.slice(at + 1).trim() ? model : trimmed;
}

/** A segment the gateway takes in a list entry (`hasValidSegments`, both versions). */
const validSegment = (segment: string) =>
  segment.length > 0 &&
  !segment.includes("*") &&
  !/\s/u.test(segment) &&
  ![...segment].some((char) => char.charCodeAt(0) < 0x20 || char.charCodeAt(0) === 0x7f);

/** A provider id as the bridge carries one, and the longest. */
const PROVIDER_ID = /^[\w.-]+$/;
const MAX_PROVIDER_ID_CHARS = 128;

/**
 * Whether a model, as a gateway's config names it, can be carried by "Allow" and written as one
 * exact entry: the one rule the refusal and the bridge both use (#799). `long` when it is past
 * what the bridge carries (`MAX_PROVIDER_ID_CHARS`, `MAX_MODEL_ID_CHARS`); `other` when no exact
 * entry can name it (a `*`, a space, an empty segment) or the provider isn't one the bridge
 * carries; null when it can be.
 */
export function allowRefProblem(ref: AllowRef): "long" | "other" | null {
  if (![ref.provider, ...ref.model.split("/")].every(validSegment)) return "other";
  if (!PROVIDER_ID.test(ref.provider)) return "other";
  if (ref.provider.length > MAX_PROVIDER_ID_CHARS || ref.model.length > MAX_MODEL_ID_CHARS)
    return "long";
  return null;
}

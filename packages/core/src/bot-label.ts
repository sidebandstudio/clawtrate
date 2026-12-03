// A bot's label, the line under its name (F-039; bots.md section 25): the bot's `identity.theme`
// in the gateway's config, which `agents.list` returns and `agents.update` doesn't take. Written
// with one `config.patch` of that one path, held to the config's hash (`baseHash`), and only while
// the label that config holds is the one the person's field started from: a label changed
// elsewhere meanwhile is said, not overwritten. A config changed meanwhile for another reason is
// read again, and the patch sent again while the label is still that one. Nothing is kept here.

import { asRecord } from "./mapping.ts";
import type { Bot } from "./types.ts";

/** A label is one short line: at most this many characters. */
export const MAX_BOT_LABEL_CHARS = 40;
/** Times the config is read and the patch sent again after another write changed its hash. */
export const LABEL_WRITE_ATTEMPTS = 3;

/**
 * A label as it is saved: control characters and line breaks become spaces, direction controls
 * and invisible spaces go, runs of space one, the ends trimmed. Null when nothing is left, which
 * takes the label away.
 */
export function plainLabel(raw: string): string | null {
  const text = raw
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ")
    .replace(/[\u061c\u200b\u200e\u200f\u202a-\u202e\u2060\u2066-\u2069\ufeff]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text || null;
}

/** The label was changed elsewhere while the person typed: `now` is what the gateway holds. */
export class LabelChangedError extends Error {
  readonly now: string | null;
  constructor(now: string | null) {
    super(labelChangedElsewhere(now));
    this.name = "LabelChangedError";
    this.now = now;
  }
}

/** What the label's field says when the label changed elsewhere. */
export const labelChangedElsewhere = (now: string | null) =>
  now === null
    ? "The label was taken away elsewhere. Press Enter to use yours."
    : `The label was changed elsewhere to ${now}. Press Enter to use yours.`;

export type LabelContext = {
  request: (method: string, params: unknown) => Promise<unknown>;
  /** Throws unless the connection is still the one the field was read on; `sent` once a write went. */
  sameConnection: (sent: boolean) => void;
  /** Read the bot list again: what it shows once the patch is in, or null when set aside. */
  refreshBots: () => Promise<readonly Pick<Bot, "id" | "theme">[] | null>;
};

/** A bot's entry in the config as `config.get` answers it, and that config's hash. */
function entryOf(answer: unknown, botId: string) {
  const read = asRecord(answer);
  const hash = typeof read?.hash === "string" && read.hash !== "" ? read.hash : null;
  const entries = asRecord(asRecord(asRecord(read?.config)?.agents)?.entries) ?? {};
  // The gateway takes a bot's id in any case (`normalizeAgentId`).
  const key = Object.keys(entries).find((each) => each.toLowerCase() === botId.toLowerCase());
  const entry = key === undefined ? null : asRecord(entries[key]);
  const theme = asRecord(entry?.identity)?.theme;
  return {
    hash,
    key,
    // Exactly as the configuration has it, as the bot list shows it (a blank one is none): a label
    // that differs by anything at all, a space included, was changed elsewhere.
    label: typeof theme === "string" && theme.trim() !== "" ? theme : null,
  };
}

/**
 * Whether a refused patch was refused for its hash: the config changed since it was read (both
 * versions: "config changed since last load; re-run config.get and retry").
 */
const staleHash = (error: unknown) =>
  error instanceof Error && /config changed since last load/i.test(error.message);

/**
 * Save `typed` as the bot's label (empty takes it away), while the config's label is `seen`, the
 * one the field started from. Answers the label saved and whether the bot list shows it.
 */
export async function saveBotLabel(
  ctx: LabelContext,
  botId: string,
  typed: string,
  seen: string | null,
): Promise<{ label: string | null; confirmed: boolean }> {
  const label = plainLabel(typed);
  if (label !== null && Array.from(label).length > MAX_BOT_LABEL_CHARS)
    throw new Error(`A label is at most ${MAX_BOT_LABEL_CHARS} characters.`);
  for (let attempt = 0; attempt < LABEL_WRITE_ATTEMPTS; attempt += 1) {
    ctx.sameConnection(false);
    const read = entryOf(await ctx.request("config.get", {}), botId);
    ctx.sameConnection(false);
    if (read.key === undefined)
      throw new Error("This bot isn't in the gateway's settings, so its label can't be set here.");
    if (read.hash === null)
      throw new Error("The gateway didn't give its settings' revision, so nothing was sent.");
    if (read.label !== seen) {
      // The list read again, so the screen shows the label it was changed to, and an Enter again
      // is held to that one.
      await ctx.refreshBots().catch(() => null);
      throw new LabelChangedError(read.label);
    }
    if (label === seen) return { label, confirmed: true };
    try {
      // Held to the connection the field was read on, checked as the request leaves.
      ctx.sameConnection(false);
      await ctx.request("config.patch", {
        raw: JSON.stringify({
          agents: { entries: { [read.key]: { identity: { theme: label } } } },
        }),
        baseHash: read.hash,
      });
    } catch (error) {
      // Another write changed the config since it was read: read it again and look again.
      if (staleHash(error)) continue;
      throw error;
    }
    ctx.sameConnection(true);
    const listed = await ctx.refreshBots().catch(() => null);
    ctx.sameConnection(true);
    const shown = listed?.find((each) => each.id === botId);
    return { label, confirmed: shown !== undefined && (shown.theme ?? null) === label };
  }
  throw new Error("The gateway's settings kept changing, so the label wasn't saved.");
}
